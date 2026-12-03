# Waveform Studio

A complete audio editor that runs **entirely in your browser** — no server, no uploads, no build step, no runtime dependencies.

```bash
npm start            # serves audio-editor/ on http://localhost:8080  (or any static server)
npm test             # 31 unit tests for the DSP core, WAV codec and effect registry (Node, ~0.5 s)
npm run test:e2e     # 19-step browser test (needs `npm i -D playwright`; skipped if missing)
```

Microphone recording needs `localhost` or HTTPS (a browser rule). Opening `index.html` straight from disk works for everything else.

## Features

| Area | What you get |
|---|---|
| **Files** | Open WAV (8/16/24/32-bit, float) and anything the browser decodes (MP3, OGG, FLAC, M4A, WebM). Drag & drop. Insert or mix a second file at the cursor. Export WAV 16/24/32-bit float with TPDF dither, optional normalize, selection or whole project. |
| **Editing** | Select by dragging (edge handles, Shift-extend, optional zero-crossing snap, editable time fields), cut / copy / paste / paste-and-mix, delete, trim, duplicate, silence, markers. **Unlimited undo/redo** plus a clickable **history panel**. |
| **Recording** | Raw PCM capture from the mic (AudioWorklet, no lossy codec) inserted at the cursor or over the selection. |
| **View** | Stereo lanes, mip-mapped peaks (fast on long files), sample-level zoom, ruler, vertical zoom, **spectrogram** mode, level meters, live + average spectrum. |
| **Amplitude** | Gain, normalize (peak/RMS), fade in/out (5 curves), invert, DC removal, balance. |
| **Dynamics** | Compressor (soft knee), look-ahead limiter, noise gate. |
| **Filters & EQ** | Low/high-pass (12–48 dB/oct), band-pass, notch, 4-band parametric EQ. |
| **Time & pitch** | Varispeed, **tempo change keeping pitch** (WSOLA), **pitch shift keeping tempo**, reverse, resample. |
| **Space & colour** | Echo, reverb (Freeverb-style), chorus, flanger, distortion (soft/hard/fold). |
| **Repair** | **Spectral noise reduction** with a learned noise profile, trim / truncate silence. |
| **Generate** | Silence, tone (sine/square/saw/triangle), white/pink/brown noise. |
| **Analyze** | Peak / RMS / DC / clipped-sample stats, average spectrum, “find next clipped sample”. |

Every effect dialog is generated from a parameter spec and has a **▶ Preview** that renders up to 8 s without touching the project.

Press <kbd>?</kbd> in the app for the shortcut list (Space play/pause, M marker, Ctrl+Z/Y, Ctrl+X/C/V, G spectrogram, Ctrl+wheel zoom…).

## Layout

```
audio-editor/
  index.html, css/style.css
  js/wav.js      WAV encode/decode                      (UMD: browser + Node)
  js/dsp.js      all signal processing, pure functions  (UMD: browser + Node)
  js/effects.js  effect registry: params → dialog, apply()
  js/audio.js    playback, metering, recording (Web Audio)
  js/view.js     waveform / spectrogram canvas, zoom, mouse selection
  js/ui.js       menus, dialogs, parameter forms, toasts
  js/app.js      state, history, commands, shortcuts, I/O
  test/          node:test unit tests + Playwright e2e
```

`dsp.js` never mutates its inputs and has no DOM access, which is why it is unit-tested in plain Node. To add an effect, add a `DSP` function and one `add({...})` entry in `effects.js` — menu item, dialog, preview, undo and history come for free.

## Known limits

- Single stereo/mono track (no multitrack timeline or per-clip editing).
- Output is WAV only (no in-browser MP3/FLAC encoder, to stay dependency-free).
- Processing runs on the main thread: a 60-second stereo clip takes well under 2 s for every effect, but multi-hour files will make the UI pause while an effect renders.
- The side panel (selection fields, markers, history) is hidden below 860 px width; the editor itself stays fully usable by touch/keyboard.
