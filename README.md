# Stagetune

Free and Open Source music and video player for stageplays and liveshows

## Features

Stagetune is made to setup audio and video to play during live shows. It includes:

- automatic fade in and fade out
- non destructive editing of audio files
- unobstructed video playback on a projector
- keyboard shortcuts for fast navigation and blind operation
- assigning hotkeys to tracks
- annotations in the playlist

currently macOS 10.15+ and Windows 10+ are supported.

## Spotify setup

Spotify playback uses Spotify's Authorization Code with PKCE flow. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), register `http://127.0.0.1:8000/callback` as a Redirect URI, then enable Developer Features in Stagetune's Developer settings, enter its Client ID, and choose **Connect Spotify**. The app uses short-lived access tokens and refreshes them without storing a Client Secret. Spotify Web Playback requires a Premium account.

## Development Setup

Install the following dependencies:

- [git](https://git-scm.com/)
- [Rust](https://www.rust-lang.org/)
- [node.js LTS](https://nodejs.org/en)

other recomendet tools:

- vscode
- Svelte for vscode extension
- even better toml extension
- Prettier extension
- Rust analyser extension
- Tauri extension
- pnpm package manager to replace npm

## Project setup

clone the Repo from github

```
git clone --recursive-submodules https://github.com/fynn-gr/Stagetune.git
cd stagetune
```

install modules

```
pnpm install
```

### Compile and Hot-reload for development

```
pnpm tauri dev
```

### Compile for Production

```
pnpm tauri build
```
