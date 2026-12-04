# Wavy

## 🎧 Wavy — in-browser audio editor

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

