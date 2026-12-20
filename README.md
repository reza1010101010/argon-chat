# Argon Chat

A clean AI chat PWA powered by Google Gemini 4 Hydrogen (via the thesys.dev OpenUI-compatible API), protected by a login screen and synced across devices through this repository.

## Run locally

Plain HTML, CSS and JavaScript with no build step, so any static file server runs it:

```sh
npx serve .
```

Then open the shown address (or `python -m http.server 8000`) in your browser.

## How it works

- **Login** — the app is locked behind a username/password screen. The password itself is never stored in the project; only a PBKDF2-SHA256 verifier (salt + hash) is kept in `js/app.js`. Signing in on a device is remembered there (Settings → Sign out to leave).
- **Sync** — every chat is encrypted in the browser with AES-GCM (key derived from the password) and saved to `data/chats.json` inside this repository through the GitHub API, so the same history appears on every device that signs in with the same link. Deleting a chat on one device removes it on the others too. Saved API profiles travel in the same encrypted file, so signing in on any device brings them up automatically (the most recently saved list wins).
- **Offline copy** — chats are also kept in `localStorage` in each browser.

## Features

- Streaming chat replies in Markdown (marked + DOMPurify)
- Encrypted chat history and API profiles synced via the GitHub repo (`data/chats.json`)
- Export / Import chats as a JSON backup (sidebar buttons next to "Chats")
- Settings (gear, bottom of sidebar): saved **API profiles** — each with a name, API URL, model and key. Add as many as you like (any OpenAI-compatible site), tick the one the chat should use, edit or delete them; plus "Test connection", sync status and Sign out

## Files

- `index.html` — app shell and login screen
- `js/app.js` — UI, login/crypto, storage + sync, streaming client, settings
- `sw.js` — service worker (network-first, offline fallback)
- `manifest.json`, `icon.svg`, `icons/` — PWA install assets
