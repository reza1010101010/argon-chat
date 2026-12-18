# Argon Chat

A clean AI chat PWA powered by Google Gemini 4 Hydrogen (via the thesys.dev OpenUI-compatible API), with conversations saved locally in the browser.

## Run locally

Plain HTML, CSS and JavaScript with no build step, so any static file server runs it:

```sh
npx serve .
```

Then open the shown address (or `python -m http.server 8000`) in your browser. No login is needed — the app opens straight to the chat.

## Features

- Streaming chat replies in Markdown (marked + DOMPurify)
- Conversations saved in `localStorage` (per browser/device)
- Export / Import chats as a JSON backup (sidebar buttons next to "Chats") to move them between devices
- Settings (gear, bottom of sidebar): API URL, model, API key, and a live "Test connection" button

## Files

- `index.html` — app shell
- `js/app.js` — UI, storage, streaming client, settings
- `sw.js` — service worker (network-first, offline fallback)
- `manifest.json`, `icon.svg`, `icons/` — PWA install assets
