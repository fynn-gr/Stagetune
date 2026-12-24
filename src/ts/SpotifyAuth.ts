import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-shell";

const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API_URL = "https://api.spotify.com/v1/";
const TOKEN_STORAGE_KEY = "stagetune.spotify.tokens";
const VERIFIER_KEY = "stagetune.spotify.verifier";
const STATE_KEY = "stagetune.spotify.state";
const EXPIRY_MARGIN_MS = 60_000;
const SCOPES = [
	"streaming",
	"user-read-email",
	"user-read-private",
	"user-read-playback-state",
	"user-modify-playback-state",
].join(" ");

type StoredTokens = {
	accessToken: string;
	refreshToken: string;
	expiresAt: number;
};

type TokenResponse = {
	access_token: string;
	refresh_token?: string;
	expires_in: number;
};

let refreshInFlight: Promise<string | null> | null = null;

function randomString(byteLength: number): string {
	const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
	return base64Url(bytes);
}

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createCodeChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	return base64Url(new Uint8Array(digest));
}

function readTokens(): StoredTokens | null {
	const stored = localStorage.getItem(TOKEN_STORAGE_KEY);
	if (!stored) return null;

	let value: unknown;
	try {
		value = JSON.parse(stored);
	} catch {
		localStorage.removeItem(TOKEN_STORAGE_KEY);
		throw new Error("Stored Spotify authorization data is invalid. Sign in again.");
	}

	if (
		typeof value !== "object" ||
		value === null ||
		!("accessToken" in value) ||
		typeof value.accessToken !== "string" ||
		!("refreshToken" in value) ||
		typeof value.refreshToken !== "string" ||
		!("expiresAt" in value) ||
		typeof value.expiresAt !== "number"
	) {
		localStorage.removeItem(TOKEN_STORAGE_KEY);
		throw new Error("Stored Spotify authorization data is invalid. Sign in again.");
	}

	return value as StoredTokens;
}

function saveTokens(response: TokenResponse, refreshToken: string): StoredTokens {
	if (
		typeof response.access_token !== "string" ||
		typeof response.expires_in !== "number" ||
		!Number.isFinite(response.expires_in) ||
		response.expires_in <= 0
	) {
		throw new Error("Spotify returned an invalid token response.");
	}

	const tokens = {
		accessToken: response.access_token,
		refreshToken,
		expiresAt: Date.now() + response.expires_in * 1000,
	};
	localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(tokens));
	return tokens;
}

async function readTokenError(
	response: Response,
): Promise<{ code?: string; message: string }> {
	const body = (await response.json()) as {
		error?: string;
		error_description?: string;
	};
	return {
		code: body.error,
		message: body.error_description || body.error || `HTTP ${response.status}`,
	};
}

async function requestToken(body: Record<string, string>): Promise<Response> {
	return fetch(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(body),
	});
}

export function hasSpotifySession(): boolean {
	return localStorage.getItem(TOKEN_STORAGE_KEY) !== null;
}

export function signOutSpotify(): void {
	localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export async function authorizeSpotify(clientId: string): Promise<void> {
	const normalizedClientId = clientId.trim();
	if (!normalizedClientId) {
		throw new Error("Enter your Spotify Client ID before connecting.");
	}

	const verifier = randomString(32);
	const state = randomString(16);
	sessionStorage.setItem(VERIFIER_KEY, verifier);
	sessionStorage.setItem(STATE_KEY, state);

	let unlisten: (() => void) | undefined;
	let callbackUrl: string | undefined;
	let resolveCallback: ((value: string) => void) | undefined;

	try {
		unlisten = await listen<string>("spotify-oauth-callback", event => {
			callbackUrl = event.payload;
			resolveCallback?.(event.payload);
		});

		const port = await invoke<number>("spotify_auth_start");
		const redirectUri = `http://127.0.0.1:${port}/callback`;
		const params = new URLSearchParams({
			client_id: normalizedClientId,
			response_type: "code",
			redirect_uri: redirectUri,
			state,
			scope: SCOPES,
			code_challenge_method: "S256",
			code_challenge: await createCodeChallenge(verifier),
		});

		await open(`https://accounts.spotify.com/authorize?${params}`);

		const callback = callbackUrl ?? await new Promise<string>((resolve, reject) => {
			const timeout = setTimeout(
				() => reject(new Error("Spotify sign-in timed out. Please try again.")),
				5 * 60 * 1000,
			);
			resolveCallback = value => {
				clearTimeout(timeout);
				resolve(value);
			};
		});
		const callbackParams = new URL(callback).searchParams;

		const callbackError = callbackParams.get("error");
		if (callbackError === "timeout") {
			throw new Error("Spotify sign-in timed out. Please try again.");
		}
		if (callbackError === "callback_failed") {
			throw new Error("Spotify sign-in callback failed. Please try again.");
		}
		if (callbackParams.get("state") !== state) {
			throw new Error("Spotify sign-in could not be verified. Please try again.");
		}
		if (callbackError) {
			throw new Error(`Spotify authorization failed: ${callbackError}`);
		}

		const code = callbackParams.get("code");
		if (!code) throw new Error("Spotify did not return an authorization code.");

		const response = await requestToken({
			client_id: normalizedClientId,
			grant_type: "authorization_code",
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
		});
		if (!response.ok) {
			const error = await readTokenError(response);
			throw new Error(`Spotify token request failed: ${error.message}`);
		}

		const tokens = (await response.json()) as TokenResponse;
		if (!tokens.refresh_token) {
			throw new Error("Spotify did not return a refresh token. Please sign in again.");
		}
		saveTokens(tokens, tokens.refresh_token);
	} finally {
		sessionStorage.removeItem(VERIFIER_KEY);
		sessionStorage.removeItem(STATE_KEY);
		unlisten?.();
	}
}

export async function getSpotifyAccessToken(
	clientId: string,
): Promise<string | null> {
	const tokens = readTokens();
	if (!tokens) return null;

	if (Date.now() < tokens.expiresAt - EXPIRY_MARGIN_MS) {
		return tokens.accessToken;
	}

	if (refreshInFlight) return refreshInFlight;

	refreshInFlight = (async () => {
		const response = await requestToken({
			client_id: clientId.trim(),
			grant_type: "refresh_token",
			refresh_token: tokens.refreshToken,
		});
		if (!response.ok) {
			const error = await readTokenError(response);
			if (error.code === "invalid_grant") {
				signOutSpotify();
				throw new Error("Spotify sign-in expired. Connect your account again.");
			}
			throw new Error(`Spotify token refresh failed: ${error.message}`);
		}

		const refreshed = (await response.json()) as TokenResponse;
		return saveTokens(
			refreshed,
			refreshed.refresh_token ?? tokens.refreshToken,
		).accessToken;
	})().finally(() => {
		refreshInFlight = null;
	});

	return refreshInFlight;
}

export async function spotifyApiRequest<T>(
	path: string,
	clientId: string,
	init: RequestInit = {},
): Promise<T> {
	const accessToken = await getSpotifyAccessToken(clientId);
	if (!accessToken) {
		throw new Error("Connect your Spotify account before using the Spotify API.");
	}

	const url = new URL(path.replace(/^\/+/, ""), API_URL);
	if (url.origin !== new URL(API_URL).origin || !url.pathname.startsWith("/v1/")) {
		throw new Error("Spotify API requests must use a Spotify API path.");
	}
	const headers = new Headers(init.headers);
	headers.set("Authorization", `Bearer ${accessToken}`);
	const response = await fetch(url, { ...init, headers });
	if (!response.ok) {
		throw new Error(`Spotify API request failed (HTTP ${response.status}).`);
	}

	return (await response.json()) as T;
}
