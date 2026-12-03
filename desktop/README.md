# Waveform Studio — desktop app

Electron wrapper around the editor in `../audio-editor`. The web code is copied into `app/` at build time, so there is one editor codebase.

| Command | What it does |
|---|---|
| `npm install` | Installs Electron and electron-builder (~300 MB once) |
| `npm start` | Runs the app in a window |
| `npm test` | Starts the app headless, checks the editor loads and an edit works |
| `npm run dist` | Builds installers for the current OS into `release/` |

Outputs: Linux → `.AppImage`, `.deb`; Windows → installer `.exe` and portable `.exe`; macOS → `.dmg`, `.zip`.

Security: the window is sandboxed, has no Node access in the page, only allows the microphone permission, and opens web links in your browser.

Building for Windows needs Windows, and building for macOS needs a Mac. The **Desktop app** GitHub workflow does both on every push.
