# PlayGround

<!-- omgithub:readme:start -->
## 🚀 Build, play, and remix with OMGithub

**Created using [OMGithub.com](https://go.ondev.store/).**

[![OMGithub](https://img.shields.io/badge/OMGithub-Open%20project-orange?style=for-the-badge)](https://go.ondev.store/ProgemerGabrielord/PlayGround)
[![GitHub](https://img.shields.io/badge/GitHub-Source-181717?logo=github&style=for-the-badge)](https://github.com/ProgemerGabrielord/PlayGround)

- 🎮 [Open the project](https://go.ondev.store/ProgemerGabrielord/PlayGround).
- ✨ [Remix this project](https://go.ondev.store/ProgemerGabrielord/PlayGround?remix=1).
- 💻 [Explore the source](https://github.com/ProgemerGabrielord/PlayGround).
- 🛠️ [Check build runs](https://github.com/ProgemerGabrielord/PlayGround/actions).
- 🐛 [Report an issue](https://github.com/ProgemerGabrielord/PlayGround/issues).
- 👤 [Explore the creator's projects](https://go.ondev.store/ProgemerGabrielord).
- 🌍 [Create with OMGithub](https://go.ondev.store/).
<!-- omgithub:readme:end -->

## 🎧 Waveform Studio — in-browser audio editor

A full audio editor lives in [`audio-editor/`](audio-editor/): waveform & spectrogram views, unlimited undo, cut/copy/paste, recording, 25+ effects (EQ, compressor, limiter, reverb, noise reduction, pitch & tempo…) and WAV export — all client-side, zero dependencies.

```bash
npm start     # → http://localhost:8080
npm test      # DSP / WAV / effects unit tests
```

See [`audio-editor/README.md`](audio-editor/README.md) for the feature list and architecture.

### 💻 Desktop app (Windows, macOS, Linux)

The same editor packaged with Electron, in [`desktop/`](desktop/):

```bash
cd desktop
npm install
npm start           # run the desktop app
npm run dist        # build installers for your current OS → desktop/release/
```

Installers for all three systems are built by the **Desktop app** workflow and uploaded as artifacts. macOS and Windows builds are not code-signed, so the first launch shows a security warning (macOS: right-click → Open; Windows: "More info" → "Run anyway").

