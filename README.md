# Tapedeck

**Your queue, less noise.** Tapedeck is a lightweight desktop player that turns any YouTube channel or playlist into a focused, distraction-free queue — no comments, no recommendations, no rabbit holes.

[![CI](https://github.com/MelodicDevelopment/tapedeck/actions/workflows/ci.yml/badge.svg)](https://github.com/MelodicDevelopment/tapedeck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-8b7ff0.svg)](LICENSE)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://v2.tauri.app)
[![Melodic JS](https://img.shields.io/badge/Melodic_JS-3-8b7ff0)](https://framework.melodic.dev)
[![Rust](https://img.shields.io/badge/Rust-stable-DEA584?logo=rust&logoColor=white)](https://www.rust-lang.org)

![Tapedeck welcome screen with saved channels and mixtapes](web/screenshot.png)

Videos always play through the visible, official YouTube embedded player. Tapedeck never downloads or extracts anything — it is a *player*, not a downloader.

## Features

- **Paste a URL, get a queue** — channels (handles, IDs, legacy usernames), playlists, and YouTube Music links all resolve into a clean video queue
- **Mixtapes** — build your own playlists from videos across any channels; they play instantly and live entirely on your machine
- **Library** — every source you load is saved for one-click replay
- **Real player controls** — shuffle, repeat (playlist or single video), autoplay, and a queue that follows the playing track
- **OS integration** — hardware media keys (play/pause/next/previous), Now Playing metadata in the macOS Control Center, and background playback when the window is closed
- **Keyboard shortcuts** — Space to play/pause, arrow keys for volume
- **Privacy-respecting by design** — no Tapedeck account, no telemetry, no database; your Google login exists only to identify your account and optionally sync your library, and the refresh token lives in your OS credential vault

## Installation

Signed, notarized builds for macOS, Windows, and Linux are on the [Releases page](https://github.com/MelodicDevelopment/tapedeck/releases/latest) — download and run. Once installed, Tapedeck keeps itself up to date: new releases download in the background and a "Restart to update" prompt appears when one is ready.

### Linux: video codecs

The Linux build renders in WebKitGTK, which decodes all media through GStreamer. If the player shows a gray box reading *"Your browser can't play this video"*, the codec plugins are missing. The `.deb` and `.rpm` pull them in as dependencies and the AppImage ships its own copy, but on a minimal desktop you may need them explicitly:

```bash
# Debian / Ubuntu
sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
  gstreamer1.0-plugins-bad gstreamer1.0-libav

# Fedora (H.264 lives in RPM Fusion)
sudo dnf install gstreamer1-plugins-base gstreamer1-plugins-good gstreamer1-plugins-bad-free
sudo dnf install gstreamer1-libav   # requires RPM Fusion Free

# Arch
sudo pacman -S gst-plugins-base gst-plugins-good gst-plugins-bad gst-libav
```

Restart Tapedeck afterward — GStreamer scans for plugins at startup.

Prefer to build it yourself (needed if you want your own Google OAuth client, or to contribute)? It's about two minutes once the toolchain is installed.

### Prerequisites

- [Node.js](https://nodejs.org) 20 or newer
- [Rust](https://rustup.rs) stable
- Platform dependencies from the [Tauri setup guide](https://v2.tauri.app/start/prerequisites/)
- macOS packaging additionally requires Xcode 26+ (for the icon catalog)
- A Google OAuth **Desktop app** client (free — see [Google Cloud setup](#google-cloud-setup))

### Build and run

```sh
git clone https://github.com/MelodicDevelopment/tapedeck.git
cd tapedeck
cp .env.example .env   # add your Google OAuth client ID + secret + YouTube API key
npm install
npm run desktop        # development app
npm run desktop:build  # packaged .app / installer
```

The demo playlist works with zero configuration if you just want to see it run.

### Google Cloud setup

Only needed when building from source — the prebuilt release ships with its own client. Sign-in uses your **own** OAuth client, so your usage is never mixed with anyone else's:

1. Create a [Google Cloud](https://console.cloud.google.com) project and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen; add your Google account as a test user. To use **Save to YouTube**, also add the `https://www.googleapis.com/auth/youtube` scope under data access.
3. Create **Credentials → OAuth client ID → Desktop app**.
4. Create **Credentials → API key**, restricted to YouTube Data API v3.
5. Put these in `.env` as `TAPEDECK_GOOGLE_CLIENT_ID`, `TAPEDECK_GOOGLE_CLIENT_SECRET`, and `TAPEDECK_YOUTUBE_API_KEY`.

All three values are embedded at build time. Google requires the Desktop-app secret at the token endpoint even with PKCE and [documents installed-app secrets as non-confidential](https://developers.google.com/identity/protocols/oauth2#installed) — but keep `.env` out of source control regardless.

Loading channels, playlists, and videos only reads public data, so it uses a plain API key, not your Google account. Sign-in requests `openid`, `email`, and `profile` to identify your account, plus `drive.appdata` if you enable library sync — nothing that can modify your YouTube account.

The one exception is **Save to YouTube**, which creates a playlist on your account from a mixtape. The first time you use it, Tapedeck asks Google for the `youtube` scope; it is never requested at sign-in, and Tapedeck uses it only to create the playlists you save. Each video added costs 50 units of the project's 10,000-unit daily YouTube API quota, so a busy day can run it out.

## How it works

| Layer | Choice | Why |
|---|---|---|
| Shell | Tauri 2 (Rust) | Uses the OS webview instead of bundling Chromium — small binary, low idle memory |
| UI | [Melodic JS](https://framework.melodic.dev) (web components + signals) + TypeScript + Vite | No virtual DOM, native browser APIs, typed end to end |
| Playback | YouTube IFrame Player API | Official, visible embed — compliant playback with ads/analytics intact |
| Data | YouTube Data API v3 | Called directly from the Rust host with a build-embedded API key (public data only, no user auth) |
| Auth | OAuth installed-app flow | System browser + PKCE + loopback callback + state validation |
| Secrets | OS credential vault | Refresh token in Keychain/Credential Manager; access tokens stay in memory |
| Storage | JSON in the app data dir | Library and mixtapes; no server, no accounts |

A few deliberate architecture points:

- The packaged UI is served from a locked-down localhost origin so the YouTube player receives ordinary HTTP client identity; a single-instance guard keeps that origin private.
- The webview is granted **only** Tapedeck's compiled commands — no general filesystem or shell access.
- DNS resolves in-process (system nameservers with public fallback) and Google/YouTube requests retry transparently, so flaky networks don't surface as broken sign-ins.
- An optional Express server (`npm run dev`) provides an API-key-based fallback for running Tapedeck as a plain browser app.

## Development

```sh
npm run desktop     # Tauri dev app (Vite + native window)
npm run dev         # browser app + Express API fallback
npm test            # Vitest (store + DOM tests, happy-dom)
npm run lint        # ESLint
npm run typecheck   # tsc

cd src-tauri
cargo test
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
```

Project layout:

```text
src/                 Melodic JS UI (components, store = signals/actions, lib = pure logic, api = Tauri/HTTP bridges)
src-tauri/src/       Rust host: auth, youtube, media (OS media keys), library, dns
server/              optional Express fallback for the browser build
```

## Contributing

Contributions are welcome — bug reports, features, docs, and platform testing (Windows and Linux builds especially need eyes). Start with [CONTRIBUTING.md](CONTRIBUTING.md), then open an issue to discuss anything non-trivial before writing code.

One hard boundary: Tapedeck plays YouTube through the official embed and APIs. Pull requests that add downloading, audio extraction, ad blocking, or background/hidden playback of the video stream will be declined — they'd put every user of the project at odds with YouTube's Terms of Service.

## Roadmap

- Windows and Linux packaging verification
- Drag-to-reorder mixtapes
- Import/export of the library

## License

[MIT](LICENSE) © Rick Hopkins (Melodic Development)

Downloads and auto-updates are served from [GitHub Releases](https://github.com/MelodicDevelopment/tapedeck/releases). The marketing site in `web/` is not currently deployed.

Tapedeck is an independent project, not affiliated with or endorsed by YouTube or Google. YouTube is a trademark of Google LLC.
