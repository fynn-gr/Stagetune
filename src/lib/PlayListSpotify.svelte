<script lang="ts">
// Svelte, Tauri
import { onMount } from "svelte";
import Annotation from "./Annotation.svelte";
import { DropHandler } from "@/ts/Utils";
import {
	editMode,
	selectedItem,
	currentDragging,
	settings,
	draggingOrigin,
	playlistZoom,
} from "../ts/Stores.svelte";
import type { PlaylistSpotify } from "@/ts/Types";
import { listen } from "@tauri-apps/api/event";
import { getSpotifyAccessToken } from "@/ts/SpotifyAuth";
import { _ } from "svelte-i18n";

type SpotifyWindow = Window & {
	Spotify?: {
		Player: new (options: {
			name: string;
			getOAuthToken: (cb: (token: string) => void) => void;
			volume: number;
		}) => any;
	};
	onSpotifyWebPlaybackSDKReady?: () => void;
};

// Props
interface Props {
	track: PlaylistSpotify;
	id: number;
}
let { track = $bindable(), id }: Props = $props();

let player: any = null;
let playError = $state("");

//states
let dragging = $state(false);
let dragover: "top" | "bottom" | null = $state(null);

function handleDragStart(e: DragEvent) {
	//calc pointer position
	const target = e.target as HTMLElement;
	let rec = target.getBoundingClientRect();
	let x = e.clientX - rec.left;

	//drag if pointer on drag area
	if (x < 80) {
		const dataTransfer = e.dataTransfer as DataTransfer;
		dataTransfer.dropEffect = "copy";
		dataTransfer.setData("text/plain", "placehold");
		$currentDragging = track;
		$draggingOrigin = "playlist";
		dragging = true;
	} else {
		e.preventDefault();
	}
}

function handleDragEnd(e: DragEvent) {
	dragging = false;
}

function handleDrop(e: DragEvent) {
	e.preventDefault();
	e.stopPropagation();

	const target = e.target as HTMLElement;
	let rec = target.getBoundingClientRect();
	let y = e.clientY - rec.top;
	let newPosition = y > rec.height / 2 ? id + 1 : id;

	DropHandler(newPosition);
}

function handleDragEnter(e: DragEvent) {
	const target = e.target as HTMLElement;
	let rec = target.getBoundingClientRect();
	let y = e.clientY - rec.top;
	dragover = y > rec.height / 2 ? "top" : "bottom";
}

function handleDragLeave() {
	dragover = null;
}

export async function playPause() {
	if (!player) {
		playError = $_("spotifyPlayerUnavailable");
		return;
	}
	try {
		if (!(await player.getCurrentState())) {
			playError = $_("spotifyPlaybackTransfer");
			return;
		}
		playError = "";
		await player.togglePlay();
	} catch (error) {
		playError = error instanceof Error ? error.message : String(error);
		console.error("Spotify playback toggle failed:", error);
	}
}

export function play(_startTime?: number, _useFade?: boolean) {
	if (!player) return;
	void player.resume().catch((error: unknown) =>
		console.error("Spotify playback resume failed:", error),
	);
}

export function stop(_reset?: boolean, _useFade?: boolean) {
	if (!player) return;
	void player.pause().catch((error: unknown) =>
		console.error("Spotify playback pause failed:", error),
	);
}

export function getBuffer(): null {
	return null;
}

export function update() {}

async function initSpotifyPlayer() {
	if (typeof window === "undefined") return;
	if (!$settings.spotify_id.trim()) return;

	try {
		if (!(await getSpotifyAccessToken($settings.spotify_id))) return;
	} catch (error) {
		console.error("Could not get a Spotify access token:", error);
		return;
	}

	const win = window as SpotifyWindow;

	if (win.Spotify?.Player) {
		void createSpotifyPlayer();
		return;
	}

	if (document.getElementById("spotify-sdk")) {
		win.onSpotifyWebPlaybackSDKReady = () => void createSpotifyPlayer();
		return;
	}

	win.onSpotifyWebPlaybackSDKReady = () => void createSpotifyPlayer();

	const script = document.createElement("script");
	script.id = "spotify-sdk";
	script.src = new URL("../ts/Spotify.js", import.meta.url).href;
	script.async = true;
	script.onload = () => {
		if (win.Spotify?.Player) {
			void createSpotifyPlayer();
		}
	};
	document.head.appendChild(script);
}

async function createSpotifyPlayer() {
	if (typeof window === "undefined") return;
	const win = window as SpotifyWindow;
	if (!win.Spotify?.Player || player) return;

	const clientId = $settings.spotify_id;
	let token: string | null;
	try {
		token = await getSpotifyAccessToken(clientId);
	} catch (error) {
		console.error("Could not get a Spotify access token:", error);
		return;
	}
	if (!token || player) return;
	player = new win.Spotify.Player({
		name: "Stagetune Web Player",
		getOAuthToken: (cb: (token: string) => void) => {
			void getSpotifyAccessToken(clientId)
				.then(accessToken => {
					if (!accessToken) {
						console.error("Spotify access token is unavailable. Connect your account.");
						return;
					}
					cb(accessToken);
				})
				.catch(error => console.error("Could not refresh the Spotify access token:", error));
		},
		volume: 0.5,
	});

	player.addListener("ready", ({ device_id }: { device_id: string }) => {
		console.log("Spotify player ready:", device_id);
		playError = "";
	});

	player.addListener("not_ready", ({ device_id }: { device_id: string }) => {
		console.log("Spotify player lost connection:", device_id);
	});

	player.addListener(
		"initialization_error",
		({ message }: { message: string }) => {
			console.error("Spotify initialization error:", message);
		},
	);

	player.addListener(
		"authentication_error",
		({ message }: { message: string }) => {
			playError = message;
			console.error("Spotify authentication error:", message);
		},
	);

	player.addListener("account_error", ({ message }: { message: string }) => {
		playError = message;
		console.error("Spotify account error:", message);
	});

	void player
		.connect()
		.then((connected: boolean) => {
			if (!connected) console.error("Spotify Web Playback SDK could not connect.");
		})
		.catch((error: unknown) =>
			console.error("Spotify Web Playback SDK connection failed:", error),
		);
	console.log("Spotify Player initialized", player);
}

onMount(() => {
	let disposed = false;
	let unlisten: (() => void) | undefined;
	void listen("spotify-auth-changed", () => {
		playError = "";
		if (player && typeof player.disconnect === "function") {
			player.disconnect();
			player = null;
		}
		void initSpotifyPlayer();
	}).then(stopListening => {
		if (disposed) stopListening();
		else unlisten = stopListening;
	}).catch(error => console.error("Could not listen for Spotify auth changes:", error));
	void initSpotifyPlayer();

	return () => {
		disposed = true;
		unlisten?.();
		if (player && typeof player.disconnect === "function") {
			player.disconnect();
			player = null;
		}
	};
});

//reset dragover
$effect(() => {
	if ($currentDragging == null) {
		dragover = null;
	}
});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="playlist-item spotify"
	class:selected={$selectedItem == id}
	class:drag-top={dragover == "bottom"}
	class:drag-bottom={dragover == "top"}
	draggable={$editMode}
	ondragstart={handleDragStart}
	ondragend={handleDragEnd}
	ondragover={handleDragEnter}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
	onclick={() => selectedItem.set(id)}
>
	<div class="drag-area">
		<p>{id + 1}</p>
	</div>

	<!--annotation attached-->
	{#if $settings.showAnnotations}
		<Annotation bind:annotation={track.annotation} {id} />
	{/if}

	<div
		class="inner"
		style={`
			${$currentDragging == null ? "" : "pointer-events: none;"}
			height: ${$playlistZoom}rem;
			padding-bottom: ${$playlistZoom > 60 ? ($playlistZoom > 100 ? $playlistZoom - 80 : 20) : 0}rem;
			padding-left: ${$playlistZoom < 60 ? ($playlistZoom - 40) / 2 : Math.max(($playlistZoom - 60) / 2, 10)}px;
			padding-right: ${Math.max($playlistZoom < 60 ? ($playlistZoom - 40) / 2 : ($playlistZoom - 60) / 2, 12)}px;
		`}
	>
		<!--reset-btn-->
		{#if $settings.resetButton}
			<button id="btn-reset" class="play-btn" title="Reset" onclick={() => {}}>
				<img src="./icons/topbar/spotify.svg" alt="" draggable="false" />
			</button>
		{/if}

		<!--play Button-->
		<button
			id="btn-play"
			class="play-btn"
			title={playError || "Play or pause Spotify playback"}
			aria-label="Toggle Spotify playback"
			class:active={track.playing}
			onclick={playPause}
		>
			<img src="./icons/topbar/play.svg" alt="" draggable="false" />
		</button>

		<!--name-->
		<div class="title">
			<!--Icon-->
			<img
				src="./icons/topbar/spotify.svg"
				alt=""
				class="icon"
				style="translate: 0 4rem;"
			/>
			<span class="title-display">Spotify</span>
		</div>
		{#if playError}
			<span class="spotify-status" role="status">{playError}</span>
		{/if}
	</div>
</div>
