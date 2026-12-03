/* Waveform Studio — main controller: state, history, editing commands, playback, I/O, menus, shortcuts. */
(function () {
  'use strict';
  const D = DSP, E = Effects, W = WavIO, el = UI.el, $ = (id) => document.getElementById(id);

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */
  const state = {
    doc: { channels: [], sampleRate: 44100 }, markers: [], sel: { start: 0, end: 0 },
    undo: [], redo: [], baseLabel: 'Original', clipboard: null, noiseProfile: null,
    version: 0, fileName: '', exportedAt: -1,
    loop: false, follow: true, snap: false, playhead: null, resume: null, playMeta: null,
    lastEffect: null, previewing: false,
  };
  const engine = new Engine();
  const total = () => D.length(state.doc.channels);
  const rate = () => state.doc.sampleRate;
  const hasAudio = () => total() > 0;
  const hasSel = () => state.sel.end > state.sel.start;
  const dirty = () => state.undo.length > 0 && state.exportedAt !== state.version;
  const prefs = {
    get(k, d) { try { const v = localStorage.getItem('ws.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('ws.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };

  /* ------------------------------------------------------------------ */
  /* History                                                             */
  /* ------------------------------------------------------------------ */
  const MAX_HISTORY_BYTES = 700 * 1024 * 1024;
  const snapshot = () => ({ doc: state.doc, markers: state.markers, sel: { ...state.sel } });

  function historyBytes() {
    const seen = new Set(); let b = 0;
    for (const s of [...state.undo, ...state.redo, snapshot()]) for (const c of s.doc.channels) if (!seen.has(c)) { seen.add(c); b += c.byteLength; }
    return b;
  }

  /** label describes the action being performed. patch = {doc?, markers?, sel?}. */
  function commit(label, patch) {
    stopPlayback(true);
    state.undo.push({ ...snapshot(), label });
    state.redo = [];
    if (patch.doc && patch.doc !== state.doc) { state.doc = patch.doc; state.version++; }
    if (patch.markers) state.markers = patch.markers;
    if (patch.sel) state.sel = { start: patch.sel[0], end: patch.sel[1] };
    clampSel();
    while (state.undo.length > 1 && historyBytes() > MAX_HISTORY_BYTES) { state.baseLabel = 'Earlier state'; state.undo.shift(); }
    docChanged();
  }

  function restore(s) {
    stopPlayback(true);
    state.doc = s.doc; state.markers = s.markers; state.sel = { ...s.sel }; state.version++;
    docChanged();
  }
  function undo() {
    const top = state.undo.pop(); if (!top) return;
    state.redo.push({ ...snapshot(), label: top.label }); restore(top); UI.toast('Undid: ' + top.label);
  }
  function redo() {
    const top = state.redo.pop(); if (!top) return;
    state.undo.push({ ...snapshot(), label: top.label }); restore(top); UI.toast('Redid: ' + top.label);
  }

  function clampSel() {
    const n = total();
    let s = Math.max(0, Math.min(n, Math.round(state.sel.start))), e = Math.max(0, Math.min(n, Math.round(state.sel.end)));
    if (e < s) [s, e] = [e, s];
    state.sel = { start: s, end: e };
  }

  /** Markers after replacing [s,e) with newLen samples. */
  function remapMarkers(markers, s, e, newLen) {
    const delta = newLen - (e - s);
    return markers.map((m) => ({ ...m, pos: m.pos <= s ? m.pos : m.pos >= e ? m.pos + delta : s }));
  }

  /* ------------------------------------------------------------------ */
  /* View wiring                                                         */
  /* ------------------------------------------------------------------ */
  const view = new WaveView({
    wrap: $('wrap'), wave: $('wave'), overlay: $('overlay'), ruler: $('ruler'), scroll: $('scroll'), thumb: $('thumb'),
  }, {
    doc: () => state.doc, version: () => state.version, selection: () => state.sel, markers: () => state.markers,
    playhead: () => state.playhead, isPlaying: () => engine.playing,
    setSelection: (s, e, o) => setSelection(s, e, o),
    seek: (s) => seek(s),
    snap: (s) => (state.snap && hasAudio() ? D.nearestZeroCrossing(state.doc.channels, s, Math.round(8 * view.spp)) : s),
    onView: () => {},
    onMarkerContext: (i) => { const m = state.markers[i]; commit('Remove marker', { markers: state.markers.filter((_, k) => k !== i) }); UI.toast('Removed marker ' + (m.name || '')); },
  });

  function setSelection(s, e, opts) {
    state.sel = { start: s, end: e }; clampSel();
    if (!(opts && opts.drag)) state.resume = null;
    view.redrawOverlay(); syncSelectionUI(); scheduleAnalysis();
  }

  /* ------------------------------------------------------------------ */
  /* Playback                                                            */
  /* ------------------------------------------------------------------ */
  function startPlayback(from, meta) {
    const ok = engine.play({
      channels: state.doc.channels, sampleRate: rate(), start: from, end: meta.end, loop: meta.loop, loopStart: meta.start,
      key: state.version, onEnded: () => { state.playhead = null; state.resume = null; view.redrawOverlay(); syncTransport(); },
    });
    if (!ok) return;
    state.playMeta = meta; state.resume = null; state.previewing = false;
    syncTransport(); ensureTick();
  }

  function playPause() {
    if (engine.rec) return;
    if (!hasAudio()) { UI.toast('Nothing to play yet — open a file or record something.'); return; }
    if (engine.playing && !state.previewing) {
      const pos = engine.position(); engine.stopSource();
      state.resume = { pos, meta: state.playMeta }; state.playhead = pos;
      view.redrawOverlay(); syncTransport(); return;
    }
    if (state.resume) { startPlayback(state.resume.pos, state.resume.meta); return; }
    const n = total(), { start, end } = state.sel;
    if (end > start) startPlayback(start, { start, end, loop: state.loop });
    else startPlayback(Math.min(start, n - 1), { start: state.loop ? 0 : start, end: n, loop: state.loop });
  }

  function stopPlayback(silent) {
    const was = engine.playing || state.resume;
    engine.stopSource(); state.resume = null; state.playhead = null; state.previewing = false;
    if (was) { view.redrawOverlay(); syncTransport(); }
    return was;
  }

  function seek(sample) {
    state.resume = null;
    if (engine.playing && !state.previewing && state.playMeta) {
      const m = state.playMeta, end = m.end > sample ? m.end : total();
      startPlayback(sample, { start: m.loop ? m.start : sample, end, loop: m.loop });
    }
    syncTransport();
  }

  function moveCursor(sample) {
    sample = Math.max(0, Math.min(total(), sample));
    setSelection(sample, sample); view.ensureVisible(sample); seek(sample);
  }

  /** Shift+arrow: grow/shrink the selection around a fixed anchor. */
  function extendSelection(dir, step) {
    const { start, end } = state.sel, x = state.ext;
    let anchor, focus;
    if (start === end) { anchor = focus = start; }
    else if (x && x.start === start && x.end === end) { anchor = x.anchor; focus = x.focus; }
    else { anchor = dir > 0 ? start : end; focus = dir > 0 ? end : start; }
    focus = Math.max(0, Math.min(total(), focus + dir * step));
    setSelection(Math.min(anchor, focus), Math.max(anchor, focus));
    state.ext = { start: state.sel.start, end: state.sel.end, anchor, focus };
    view.ensureVisible(focus);
  }

  /* --- animation loop: playhead, clock, meters, live spectrum --- */
  let tickOn = false, mL = 0, mR = 0, hL = 0, hR = 0, hLt = 0, hRt = 0;
  function ensureTick() { if (!tickOn) { tickOn = true; requestAnimationFrame(tick); } }
  function tick(now) {
    const pos = engine.position(), rec = engine.rec;
    state.playhead = pos != null ? pos : state.resume ? state.resume.pos : null;
    if (pos != null) {
      if (state.follow && (pos < view.start || pos > view.start + view.visible * 0.98) && !view.drag) view.scrollTo(pos - view.visible * 0.05);
      view.redrawOverlay();
    }
    updateClock(rec ? rec.seconds() : pos != null ? pos / rate() : null);
    const lv = engine.levels();
    mL = Math.max(lv[0], mL * 0.86); mR = Math.max(lv[1], mR * 0.86);
    if (lv[0] >= hL || now - hLt > 1200) { hL = lv[0]; hLt = now; } if (lv[1] >= hR || now - hRt > 1200) { hR = lv[1]; hRt = now; }
    drawMeter();
    const spec = engine.spectrum();
    if (spec) drawLiveSpectrum(spec);
    if (rec) $('stInfo').textContent = 'Recording… ' + UI.fmtTime(rec.seconds(), false) + ' (' + rec.sampleRate + ' Hz, ' + rec.nch + ' ch)';
    if (engine.playing || rec || mL > 0.002 || mR > 0.002) requestAnimationFrame(tick);
    else { tickOn = false; mL = mR = hL = hR = 0; drawMeter(); updateClock(null); syncSelectionUI(); scheduleAnalysis(); }
  }

  const meterCtx = $('meterCanvas').getContext('2d');
  function drawMeter() {
    const w = 120, h = 28, c = meterCtx; c.clearRect(0, 0, w, h);
    const bar = (v, hold, y) => {
      const db = (x) => Math.max(0, Math.min(1, (20 * Math.log10(Math.max(x, 1e-5)) + 60) / 60));
      const g = c.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#2fd37b'); g.addColorStop(0.72, '#e8d84a'); g.addColorStop(1, '#ff5d6c');
      c.fillStyle = 'rgba(255,255,255,0.06)'; c.fillRect(0, y, w, 11);
      c.fillStyle = g; c.fillRect(0, y, db(v) * w, 11);
      c.fillStyle = hold >= 0.999 ? '#ff5d6c' : '#fff'; c.fillRect(Math.min(w - 2, db(hold) * w), y, 2, 11);
    };
    bar(mL, hL, 2); bar(mR, hR, 15);
  }

  function plotSpectrum(canvas, dbArr, sr, minDb, maxDb) {
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const c = canvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    const fmin = 20, fmax = Math.min(20000, sr / 2), N = (dbArr.length - 1) * 2;
    const X = (f) => (Math.log(f / fmin) / Math.log(fmax / fmin)) * w, Y = (db) => h - ((Math.max(minDb, Math.min(maxDb, db)) - minDb) / (maxDb - minDb)) * h;
    c.strokeStyle = 'rgba(255,255,255,0.08)'; c.fillStyle = 'rgba(255,255,255,0.4)'; c.font = '9px system-ui'; c.lineWidth = 1; c.beginPath();
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { if (f > fmax) continue; const x = Math.round(X(f)) + 0.5; c.moveTo(x, 0); c.lineTo(x, h); c.fillText(f >= 1000 ? f / 1000 + 'k' : f, x + 2, h - 3); }
    for (let db = Math.ceil(minDb / 20) * 20; db < maxDb; db += 20) { const y = Math.round(Y(db)) + 0.5; c.moveTo(0, y); c.lineTo(w, y); c.fillText(db + ' dB', 2, y - 2); }
    c.stroke();
    c.beginPath(); let started = false;
    for (let px = 0; px < w; px += 1) {
      const f = fmin * Math.pow(fmax / fmin, px / w), b = f / (sr / N), i0 = Math.min(dbArr.length - 2, Math.floor(b)), fr = b - i0;
      // take the max over the bins this pixel covers so narrow peaks stay visible at high frequencies
      const f1 = fmin * Math.pow(fmax / fmin, (px + 1) / w), i1 = Math.min(dbArr.length - 1, Math.max(i0 + 1, Math.floor(f1 / (sr / N))));
      let v = dbArr[i0] * (1 - fr) + dbArr[i0 + 1] * fr; for (let k = i0; k <= i1; k++) if (dbArr[k] > v) v = dbArr[k];
      started ? c.lineTo(px, Y(v)) : c.moveTo(px, Y(v)); started = true;
    }
    c.strokeStyle = '#5eead4'; c.lineWidth = 1.4; c.stroke();
    c.lineTo(w, h); c.lineTo(0, h); c.closePath(); c.fillStyle = 'rgba(94,234,212,0.12)'; c.fill();
  }
  function drawLiveSpectrum(spec) {
    const db = new Float32Array(spec.data.length); for (let i = 0; i < db.length; i++) db[i] = -100 + (spec.data[i] / 255) * 70;
    plotSpectrum($('specCanvas'), db, spec.sampleRate, -100, -20);
  }

  /* --- debounced analysis (peak/RMS + static spectrum) --- */
  let analysisTimer = 0;
  function scheduleAnalysis() { clearTimeout(analysisTimer); analysisTimer = setTimeout(runAnalysis, 140); }
  function runAnalysis() {
    const n = total();
    if (!n) { $('lvPeak').textContent = $('lvRms').textContent = '—'; plotSpectrum($('specCanvas'), new Float32Array(1025).fill(-120), 44100, -100, -20); return; }
    const s = hasSel() ? state.sel.start : 0, e = hasSel() ? state.sel.end : n;
    $('lvPeak').textContent = UI.fmtDb(D.peak(state.doc.channels, s, e)) + ' dB';
    $('lvRms').textContent = UI.fmtDb(D.rms(state.doc.channels, s, e)) + ' dB';
    if (!engine.playing) {
      const maxLen = Math.round(30 * rate());
      plotSpectrum($('specCanvas'), D.averageSpectrumDb(state.doc.channels, s, Math.min(e, s + maxLen), 2048), rate(), -100, -20);
    }
  }

  /* ------------------------------------------------------------------ */
  /* UI sync                                                             */
  /* ------------------------------------------------------------------ */
  function updateClock(sec) {
    const t = sec != null ? sec : state.resume ? state.resume.pos / rate() : state.sel.start / rate();
    $('clock').textContent = UI.fmtTime(hasAudio() || sec != null ? t : 0);
  }

  function syncSelectionUI() {
    const r = rate(), s = state.sel.start / r, e = state.sel.end / r;
    for (const [id, v] of [['selStart', s], ['selEnd', hasSel() ? e : s], ['selLen', e - s]]) { const i = $(id); if (document.activeElement !== i) i.value = UI.fmtTime(v); }
    if (!engine.playing && !engine.rec) { updateClock(null); }
    $('stInfo').textContent = !hasAudio() ? 'Ready' : hasSel() ? `Selection ${UI.fmtTime(s)} – ${UI.fmtTime(e)}  (${UI.fmtTime(e - s)})` : `Cursor ${UI.fmtTime(s)}`;
    syncButtons();
  }

  function syncButtons() {
    const has = hasAudio(), sel = hasSel();
    const dis = { undo: !state.undo.length, redo: !state.redo.length, cut: !sel, copy: !sel, paste: !state.clipboard, trim: !sel, silence: !sel,
      toStart: !has, toEnd: !has, zoomIn: !has, zoomOut: !has, zoomFit: !has, zoomSel: !sel, vzoomUp: !has, vzoomDown: !has, addMarker: !has };
    document.querySelectorAll('#toolbar [data-cmd]').forEach((b) => { if (b.dataset.cmd in dis) b.disabled = dis[b.dataset.cmd]; });
    $('btnLoop').setAttribute('aria-pressed', state.loop); $('btnSpec').setAttribute('aria-pressed', view.mode === 'spec');
  }

  function syncTransport() {
    const b = $('btnPlay'), playing = engine.playing && !state.previewing;
    b.innerHTML = UI.icon(playing ? 'pause' : 'play'); b.title = (playing ? 'Pause' : 'Play') + ' (Space)';
    $('btnRec').classList.toggle('on', !!engine.rec);
    syncButtons();
  }

  function renderHistory() {
    const list = $('histList'); list.textContent = '';
    const labels = [state.baseLabel, ...state.undo.map((u) => u.label), ...state.redo.slice().reverse().map((r) => r.label)];
    const cur = state.undo.length;
    labels.forEach((label, j) => {
      const li = el('li', { class: j === cur ? 'current' : j > cur ? 'future' : '' }, el('span', null, label));
      li.addEventListener('click', () => { for (let k = 0; k < Math.abs(j - cur); k++) (j < cur ? undo : redo)(); });
      list.append(li);
    });
    list.scrollTop = list.scrollHeight;
  }

  function renderMarkers() {
    const list = $('markerList'); list.textContent = '';
    $('markerEmpty').hidden = state.markers.length > 0;
    state.markers.forEach((m, i) => {
      const name = el('input', { type: 'text', value: m.name || '', placeholder: 'Marker ' + (i + 1), 'aria-label': 'Marker name' });
      name.addEventListener('change', () => { state.markers = state.markers.map((x, k) => (k === i ? { ...x, name: name.value } : x)); view.invalidate(); });
      name.addEventListener('click', (e) => e.stopPropagation());
      const del = el('button', { title: 'Delete marker', 'aria-label': 'Delete marker' }, '✕');
      del.addEventListener('click', (e) => { e.stopPropagation(); commit('Remove marker', { markers: state.markers.filter((_, k) => k !== i) }); });
      const li = el('li', null, '⚑', name, el('span', { class: 't' }, UI.fmtTime(m.pos / rate())), del);
      li.addEventListener('click', () => { moveCursor(m.pos); });
      list.append(li);
    });
  }

  function renderFileInfo() {
    const ch = state.doc.channels.length;
    $('fileinfo').textContent = hasAudio() ? `${state.fileName || 'Untitled'} · ${rate()} Hz · ${ch === 1 ? 'mono' : ch === 2 ? 'stereo' : ch + ' ch'} · ${UI.fmtTime(total() / rate(), false)}${dirty() ? ' •' : ''}` : '';
    document.title = (hasAudio() ? (state.fileName || 'Untitled') + (dirty() ? ' •' : '') + ' — ' : '') + 'Waveform Studio';
    $('stMem').textContent = hasAudio() ? `History ${(historyBytes() / 1048576).toFixed(0)} MB` : '';
    $('empty').hidden = hasAudio();
  }

  function docChanged() {
    view.setDoc(); renderFileInfo(); renderHistory(); renderMarkers(); syncSelectionUI(); syncTransport(); scheduleAnalysis();
  }

  /* ------------------------------------------------------------------ */
  /* Loading, importing, exporting                                       */
  /* ------------------------------------------------------------------ */
  async function decodeBuffer(buf) {
    const head = new Uint8Array(buf, 0, Math.min(12, buf.byteLength));
    const isWav = String.fromCharCode(...head.slice(0, 4)) === 'RIFF' && String.fromCharCode(...head.slice(8, 12)) === 'WAVE';
    if (isWav) { try { return W.decode(buf); } catch (e) { /* fall back to the browser decoder */ } }
    try { return await engine.decode(buf); } catch (e) { throw new Error('Could not decode this file. Is it a valid audio file?'); }
  }
  async function readFile(file) { return decodeBuffer(await file.arrayBuffer()); }

  function resetProject(decoded, name, label) {
    stopPlayback(true);
    state.doc = { channels: decoded.channels, sampleRate: decoded.sampleRate }; state.version++;
    state.markers = []; state.sel = { start: 0, end: 0 }; state.undo = []; state.redo = []; state.baseLabel = label || 'Original';
    state.fileName = name || ''; state.noiseProfile = null; state.exportedAt = state.version;
    docChanged(); view.fit(); view.draw();
  }

  async function openFile(file) {
    if (dirty() && !confirm('Discard the unsaved changes to the current project?')) return;
    await UI.busy('Decoding ' + file.name + '…', async () => {
      try { const d = await readFile(file); if (!d.channels[0] || !d.channels[0].length) throw new Error('The file contains no audio.'); resetProject(d, file.name); UI.toast(`Opened ${file.name}`, 'ok'); }
      catch (err) { UI.toast(err.message, 'error'); }
    });
  }

  async function insertFile(file, mix) {
    await UI.busy('Decoding ' + file.name + '…', async () => {
      try {
        let d = await readFile(file);
        if (!hasAudio()) { resetProject(d, file.name); return; }
        const ch = d.sampleRate === rate() ? d.channels : D.resample(d.channels, d.sampleRate, rate());
        const at = state.sel.start, n = D.length(ch);
        const channels = mix ? D.mixAt(state.doc.channels, at, ch) : D.insertAt(state.doc.channels, at, ch);
        commit(mix ? 'Mix file' : 'Insert file', { doc: { channels, sampleRate: rate() }, markers: mix ? undefined : remapMarkers(state.markers, at, at, n), sel: [at, at + n] });
        view.zoomToRange(0, total()); UI.toast((mix ? 'Mixed ' : 'Inserted ') + file.name, 'ok');
      } catch (err) { UI.toast(err.message, 'error'); }
    });
  }

  function pickFile(cb) {
    const inp = $('fileInput'); inp.value = '';
    inp.onchange = () => { if (inp.files[0]) cb(inp.files[0]); };
    inp.click();
  }

  function download(name, buf, type) {
    const a = el('a', { href: URL.createObjectURL(new Blob([buf], { type })), download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 15000);
  }

  function exportDialog() {
    if (!hasAudio()) { UI.toast('Nothing to export yet.'); return; }
    const base = (state.fileName || 'audio').replace(/\.[^.]+$/, '') + (state.undo.length ? '-edited' : '');
    const params = [
      { type: 'text', key: 'name', label: 'File name', value: base },
      { type: 'select', key: 'bits', label: 'Format', options: [[16, 'WAV 16-bit PCM'], [24, 'WAV 24-bit PCM'], [32, 'WAV 32-bit float']], value: 16 },
      ...(hasSel() ? [{ type: 'select', key: 'scope', label: 'Export', options: [['all', 'Whole project'], ['sel', 'Selection only']], value: 'all' }] : []),
      { type: 'check', key: 'dither', label: 'Dither (recommended for 16/24-bit)', value: true },
      { type: 'check', key: 'norm', label: 'Normalize to −1 dB peak', value: false },
    ];
    const form = UI.paramForm(params, Object.fromEntries(params.map((p) => [p.key, p.value])));
    const secs = (hasSel() ? (state.sel.end - state.sel.start) : total()) / rate(), ch = state.doc.channels.length;
    const info = el('div', { class: 'note' }, `${rate()} Hz · ${ch === 1 ? 'mono' : ch === 2 ? 'stereo' : ch + ' channels'} · ${UI.fmtTime(secs, false)} · files are written locally, nothing is uploaded.`);
    UI.dialog({
      title: 'Export audio', body: el('div', { class: 'modal-body' }, form.el, info),
      buttons: [{ label: 'Cancel', onClick: (d) => d.close() }, {
        label: 'Export', primary: true, onClick: async (d) => {
          const v = form.values(); d.close();
          await UI.busy('Encoding WAV…', () => {
            let ch2 = (hasSel() && v.scope === 'sel') ? D.slice(state.doc.channels, state.sel.start, state.sel.end) : state.doc.channels;
            if (v.norm) ch2 = D.normalize(ch2, 0, D.length(ch2), -1);
            const buf = W.encode(ch2, rate(), { bitDepth: +v.bits, dither: v.dither });
            const name = (v.name || 'audio').replace(/[\\/:*?"<>|]+/g, '_').replace(/\.wav$/i, '') + '.wav';
            download(name, buf, 'audio/wav'); state.exportedAt = state.version; renderFileInfo();
            UI.toast(`Exported ${name} (${(buf.byteLength / 1048576).toFixed(1)} MB)`, 'ok');
          });
        },
      }],
    });
  }

  /* ------------------------------------------------------------------ */
  /* Recording                                                           */
  /* ------------------------------------------------------------------ */
  async function toggleRecord() {
    if (engine.rec) {
      const r = engine.stopRecording(); syncTransport();
      if (!r || !r.channels[0].length) { UI.toast('Nothing was recorded.'); return; }
      if (!hasAudio()) { resetProject({ channels: r.channels, sampleRate: r.sampleRate }, 'Recording', 'Original'); UI.toast('Recording captured', 'ok'); return; }
      const clip = r.sampleRate === rate() ? r.channels : D.resample(r.channels, r.sampleRate, rate());
      const { start, end } = state.sel;
      const channels = D.replaceRange(state.doc.channels, start, end, clip), n = D.length(clip);
      commit('Record', { doc: { channels, sampleRate: rate() }, markers: remapMarkers(state.markers, start, end, n), sel: [start, start + n] });
      UI.toast(`Recorded ${UI.fmtTime(n / rate(), false)} at the cursor`, 'ok');
      return;
    }
    stopPlayback(true);
    try { await engine.startRecording(); } catch (err) { UI.toast(err.name === 'NotAllowedError' ? 'Microphone permission was denied.' : err.message, 'error'); return; }
    syncTransport(); ensureTick();
  }

  /* ------------------------------------------------------------------ */
  /* Editing commands                                                    */
  /* ------------------------------------------------------------------ */
  const needSel = () => { if (!hasSel()) { UI.toast('Select part of the audio first (drag on the waveform).'); return false; } return true; };

  function clipboardClip() {
    const c = state.clipboard; if (!c) return null;
    return c.sampleRate === rate() || !hasAudio() ? c.channels : D.resample(c.channels, c.sampleRate, rate());
  }

  const C = {
    open: () => pickFile(openFile),
    insertFile: () => pickFile((f) => insertFile(f, false)),
    mixFile: () => pickFile((f) => insertFile(f, true)),
    export: exportDialog,
    demo: () => resetProject({ channels: makeDemo(44100), sampleRate: 44100 }, 'demo-clip.wav'),
    closeDoc: () => { if (dirty() && !confirm('Discard unsaved changes?')) return; resetProject({ channels: [], sampleRate: 44100 }, ''); },

    undo, redo,
    copy: () => { if (!needSel()) return; state.clipboard = { channels: D.slice(state.doc.channels, state.sel.start, state.sel.end), sampleRate: rate() }; syncButtons(); UI.toast('Copied ' + UI.fmtTime((state.sel.end - state.sel.start) / rate(), false)); },
    cut: () => {
      if (!needSel()) return; const { start, end } = state.sel;
      state.clipboard = { channels: D.slice(state.doc.channels, start, end), sampleRate: rate() };
      commit('Cut', { doc: { channels: D.removeRange(state.doc.channels, start, end), sampleRate: rate() }, markers: remapMarkers(state.markers, start, end, 0), sel: [start, start] });
    },
    delete: () => {
      if (!needSel()) return; const { start, end } = state.sel;
      commit('Delete', { doc: { channels: D.removeRange(state.doc.channels, start, end), sampleRate: rate() }, markers: remapMarkers(state.markers, start, end, 0), sel: [start, start] });
    },
    paste: () => {
      const clip = clipboardClip(); if (!clip) { UI.toast('The clipboard is empty — copy or cut something first.'); return; }
      const { start, end } = state.sel, n = D.length(clip);
      if (!hasAudio()) { commit('Paste', { doc: { channels: D.clone(clip), sampleRate: state.clipboard.sampleRate }, sel: [0, n] }); view.fit(); return; }
      commit('Paste', { doc: { channels: D.replaceRange(state.doc.channels, start, end, clip), sampleRate: rate() }, markers: remapMarkers(state.markers, start, end, n), sel: [start, start + n] });
    },
    pasteMix: () => {
      const clip = clipboardClip(); if (!clip || !hasAudio()) { UI.toast('Copy something first, with audio open.'); return; }
      const at = state.sel.start, n = D.length(clip);
      commit('Paste & mix', { doc: { channels: D.mixAt(state.doc.channels, at, clip), sampleRate: rate() }, sel: [at, at + n] });
    },
    duplicate: () => {
      if (!needSel()) return; const { start, end } = state.sel, clip = D.slice(state.doc.channels, start, end);
      commit('Duplicate', { doc: { channels: D.insertAt(state.doc.channels, end, clip), sampleRate: rate() }, markers: remapMarkers(state.markers, end, end, end - start), sel: [end, end + (end - start)] });
    },
    trim: () => {
      if (!needSel()) return; const { start, end } = state.sel;
      commit('Trim to selection', { doc: { channels: D.slice(state.doc.channels, start, end), sampleRate: rate() },
        markers: state.markers.filter((m) => m.pos >= start && m.pos <= end).map((m) => ({ ...m, pos: m.pos - start })), sel: [0, 0] });
      view.fit();
    },
    silence: () => { if (!needSel()) return; commit('Silence', { doc: { channels: D.silence(state.doc.channels, state.sel.start, state.sel.end), sampleRate: rate() } }); },
    selectAll: () => { if (hasAudio()) setSelection(0, total()); },
    selectNone: () => { if (state.previewing) stopPlayback(); setSelection(state.sel.start, state.sel.start); },
    selectToStart: () => { if (hasAudio()) setSelection(0, state.sel.end > state.sel.start ? state.sel.end : state.sel.start); },
    selectToEnd: () => { if (hasAudio()) setSelection(state.sel.start, total()); },

    playPause, stop: () => { stopPlayback(); syncSelectionUI(); },
    loop: () => { state.loop = !state.loop; engine.setLoop(state.loop); if (state.playMeta) state.playMeta = { ...state.playMeta, loop: state.loop }; prefs.set('loop', state.loop); syncButtons(); },
    record: toggleRecord,
    toStart: () => { moveCursor(0); },
    toEnd: () => { moveCursor(total()); },

    zoomIn: () => view.zoom(2), zoomOut: () => view.zoom(0.5), zoomFit: () => view.fit(),
    zoomSel: () => { if (hasSel()) view.zoomToRange(state.sel.start, state.sel.end); else UI.toast('Select a region to zoom to.'); },
    vzoomUp: () => view.setVScale(view.vscale * 1.5), vzoomDown: () => view.setVScale(view.vscale / 1.5),
    toggleSpec: () => { view.setMode(view.mode === 'spec' ? 'wave' : 'spec'); prefs.set('spec', view.mode === 'spec'); syncButtons(); },
    toggleFollow: () => { state.follow = !state.follow; $('optFollow').checked = state.follow; prefs.set('follow', state.follow); },
    toggleSnap: () => { state.snap = !state.snap; $('optSnap').checked = state.snap; prefs.set('snap', state.snap); },

    addMarker: () => { if (!hasAudio()) return; const pos = state.playhead != null ? Math.round(state.playhead) : state.sel.start;
      commit('Add marker', { markers: [...state.markers, { pos, name: '' }].sort((a, b) => a.pos - b.pos) }); },
    nextMarker: () => { const m = state.markers.find((x) => x.pos > state.sel.start + 1); if (m) moveCursor(m.pos); else UI.toast('No further markers'); },
    prevMarker: () => { const m = [...state.markers].reverse().find((x) => x.pos < state.sel.start - 1); if (m) moveCursor(m.pos); else UI.toast('No earlier markers'); },
    clearMarkers: () => { if (state.markers.length) commit('Clear markers', { markers: [] }); },

    learnNoise: () => {
      if (!hasAudio()) return;
      if (!hasSel()) { UI.toast('Select a short stretch of pure background noise first (about 0.5 s or more).', 'error'); return; }
      try { state.noiseProfile = D.noiseProfile(state.doc.channels, state.sel.start, state.sel.end); UI.toast(`Noise profile learned from ${UI.fmtTime((state.sel.end - state.sel.start) / rate(), false)}. Now select everything (Ctrl+A) and run Noise Reduction.`, 'ok'); }
      catch (err) { UI.toast(err.message, 'error'); }
    },
    stats: statsDialog,
    findClipping: () => {
      if (!hasAudio()) return;
      const ch = state.doc.channels, n = total(); let from = state.sel.end > state.sel.start ? state.sel.end : state.sel.start + 1;
      const clipped = (i) => { for (const c of ch) if (Math.abs(c[i]) >= 0.9999) return true; return false; };
      for (let pass = 0; pass < 2; pass++) {
        for (let i = from; i < n; i++) if (clipped(i)) { let j = i + 1; while (j < n && clipped(j)) j++; setSelection(i, j); view.zoomToRange(Math.max(0, i - 2000), Math.min(n, j + 2000)); UI.toast('Clipping at ' + UI.fmtTime(i / rate())); return; }
        if (from === 0) break; from = 0;
      }
      UI.toast('No clipped samples found 🎉', 'ok');
    },
    repeatEffect: () => { if (state.lastEffect) applyEffect(state.lastEffect.effect, state.lastEffect.params); else UI.toast('No effect has been used yet.'); },
    help: helpDialog, about: aboutDialog,
  };

  /* ------------------------------------------------------------------ */
  /* Effects                                                             */
  /* ------------------------------------------------------------------ */
  async function applyEffect(effect, params) {
    const doc = state.doc, sel = { ...state.sel }, had = hasSel(), n0 = total();
    let res;
    try { res = await UI.busy((effect.name.replace(/…$/, '')) + '…', () => E.run(effect, doc, sel, params, state)); }
    catch (err) { UI.toast(err.message, 'error'); return false; }
    const n1 = D.length(res.channels), newRate = res.sampleRate || doc.sampleRate;
    let newSel, markers = state.markers;
    if (res.sel) newSel = res.sel;
    else if (effect.scope === 'doc') newSel = [0, 0];
    else if (!had) newSel = [sel.start, sel.start];
    else newSel = [sel.start, sel.end + (n1 - n0)];
    if (newRate !== doc.sampleRate) markers = markers.map((m) => ({ ...m, pos: Math.round(m.pos * newRate / doc.sampleRate) }));
    else if (effect.scope === 'doc' && n1 !== n0) markers = markers.filter((m) => m.pos <= n1);
    else if (n1 !== n0) markers = remapMarkers(markers, had ? sel.end : n0, had ? sel.end : n0, n1 - n0);
    commit(effect.name.replace(/…$/, ''), { doc: { channels: res.channels, sampleRate: newRate }, markers, sel: newSel });
    state.lastEffect = { effect, params };
    if (newRate !== doc.sampleRate || (effect.scope === 'doc' && n1 !== n0)) view.fit();
    return true;
  }

  function previewRender(effect, params) {
    const doc = state.doc, r = rate();
    if (effect.gen) return E.run(effect, { channels: [], sampleRate: r }, { start: 0, end: 0 }, params, state);
    let a = state.sel.start, b = state.sel.end; if (a === b) { a = 0; b = total(); }
    b = Math.min(b, a + 8 * r);
    const sub = { channels: D.slice(doc.channels, a, b), sampleRate: r };
    return E.run(effect, sub, { start: 0, end: b - a }, params, state);
  }

  function openEffect(effect) {
    if (!hasAudio() && !effect.gen) { UI.toast('Open or record some audio first.'); return; }
    if (!effect.params.length) { applyEffect(effect, {}); return; }
    const form = UI.paramForm(effect.params, E.defaults(effect));
    const scopeText = effect.gen ? (hasSel() ? 'Replaces the selection.' : 'Inserted at the cursor.')
      : effect.scope === 'doc' ? 'Applies to the whole project.'
        : hasSel() ? `Applies to the selection (${UI.fmtTime(state.sel.start / rate())} – ${UI.fmtTime(state.sel.end / rate())}).` : 'No selection: applies to the whole project.';
    const body = el('div', { class: 'modal-body' }, form.el, el('div', { class: 'note' }, scopeText));
    if (effect.needsProfile) body.append(el('div', { class: 'note' }, state.noiseProfile ? '✓ A noise profile is loaded. Select the audio to clean (or nothing for everything) and apply.' : '⚠ No noise profile yet. Select a stretch of pure noise and choose Effect ▸ Noise & Repair ▸ Learn Noise Profile first.'));
    let dlg, prevBtn;
    const stopPrev = () => { if (state.previewing) { engine.stopSource(); state.previewing = false; syncTransport(); } if (prevBtn) prevBtn.textContent = '▶ Preview'; };
    const buttons = [{ label: 'Cancel', onClick: (d) => { stopPrev(); d.close(); } }];
    if (effect.preview) buttons.splice(1, 0, {
      label: '▶ Preview', onClick: async (d, btn) => {
        prevBtn = btn;
        if (state.previewing) { stopPrev(); return; }
        try {
          const res = await UI.busy('Rendering preview…', () => previewRender(effect, form.values()));
          stopPlayback(true);
          engine.preview(res.channels, res.sampleRate || rate(), () => { state.previewing = false; btn.textContent = '▶ Preview'; syncTransport(); });
          state.previewing = true; btn.textContent = '■ Stop preview'; syncTransport(); ensureTick();
        } catch (err) { UI.toast(err.message, 'error'); }
      },
    });
    buttons.push({ label: 'Apply', primary: true, onClick: async (d) => { stopPrev(); const p = { ...form.values() }; d.close(); await applyEffect(effect, p); } });
    dlg = UI.dialog({ title: effect.name.replace(/…$/, ''), body, buttons, onClose: stopPrev });
  }

  /* ------------------------------------------------------------------ */
  /* Dialogs                                                             */
  /* ------------------------------------------------------------------ */
  function statsDialog() {
    if (!hasAudio()) { UI.toast('Nothing to analyze yet.'); return; }
    const s0 = hasSel() ? state.sel.start : 0, e0 = hasSel() ? state.sel.end : total();
    const st = D.stats(state.doc.channels, rate(), s0, e0);
    const name = (i) => (st.channels === 2 ? ['Left', 'Right'][i] : st.channels === 1 ? 'Mono' : 'Ch ' + (i + 1));
    const rows = st.per.map((p, i) => el('tr', null, el('td', null, name(i)), el('td', null, p.peakDb.toFixed(1)), el('td', null, p.rmsDb.toFixed(1)), el('td', null, (p.dc * 100).toFixed(3) + '%'), el('td', { class: p.clipped ? 'bad' : '' }, p.clipped)));
    const canvas = el('canvas', { id: 'analysisCanvas' });
    const body = el('div', { class: 'modal-body' },
      el('p', null, `${hasSel() ? 'Selection' : 'Whole project'}: ${UI.fmtTime(st.seconds)} · ${st.samples.toLocaleString()} samples · ${rate()} Hz`),
      el('table', { class: 'stats' }, el('thead', null, el('tr', null, ...['Channel', 'Peak dBFS', 'RMS dBFS', 'DC offset', 'Clipped'].map((h) => el('th', null, h)))), el('tbody', null, rows)),
      el('p', null, 'Average spectrum'), canvas);
    UI.dialog({ title: 'Statistics & Spectrum', wide: true, body, buttons: [{ label: 'Close', primary: true, onClick: (d) => d.close() }] });
    requestAnimationFrame(() => plotSpectrum(canvas, D.averageSpectrumDb(state.doc.channels, s0, e0, 4096), rate(), -120, 0));
  }

  const SHORTCUTS = [
    ['Space', 'Play / pause'], ['S', 'Stop'], ['L', 'Toggle loop'], ['R', 'Record / stop recording'], ['Home / End', 'Jump to start / end'],
    ['← / →', 'Move cursor (Shift: extend selection)'], ['Shift+Home / End', 'Select to start / end'], ['Ctrl+A', 'Select all'], ['Esc', 'Deselect / stop preview'],
    ['Ctrl+Z', 'Undo'], ['Ctrl+Shift+Z / Ctrl+Y', 'Redo'], ['Ctrl+X / C / V', 'Cut / copy / paste'], ['Ctrl+Shift+V', 'Paste & mix'],
    ['Delete', 'Delete selection'], ['Alt+T', 'Trim to selection'], ['Alt+S', 'Silence selection'], ['Alt+D', 'Duplicate selection'],
    ['M', 'Add marker'], ['[ / ]', 'Previous / next marker'], ['+ / −', 'Zoom in / out'], ['F', 'Fit project'], ['Z', 'Zoom to selection'],
    ['G', 'Waveform ⇄ spectrogram'], ['Ctrl+wheel', 'Zoom at pointer'], ['Alt+wheel', 'Vertical zoom'], ['Wheel / Shift+wheel', 'Scroll horizontally'],
    ['Ctrl+O', 'Open file'], ['Ctrl+Shift+E', 'Export WAV'], ['Alt+R', 'Repeat last effect'], ['Double-click', 'Select all'], ['Right-click marker', 'Remove marker'],
  ];
  function helpDialog() {
    UI.dialog({ title: 'Keyboard shortcuts & tips', wide: true, body: el('div', { class: 'modal-body' },
      el('div', { class: 'shortcuts' }, SHORTCUTS.map(([k, d]) => el('div', null, el('span', null, d), el('kbd', null, k)))),
      el('div', { class: 'note' }, 'Noise reduction: select a second of silence/background hiss ▸ Effect ▸ Noise & Repair ▸ Learn Noise Profile, then select all and run Noise Reduction. Effects with a ▶ Preview button let you audition up to 8 s before applying.')),
    buttons: [{ label: 'Close', primary: true, onClick: (d) => d.close() }] });
  }
  function aboutDialog() {
    UI.dialog({ title: 'Waveform Studio', body: el('div', { class: 'modal-body' },
      el('p', null, 'A complete audio editor that runs entirely in your browser — no uploads, no accounts, no dependencies.'),
      el('p', null, 'Editing with unlimited undo, 25+ effects (EQ, compressor, limiter, gate, reverb, echo, chorus, flanger, distortion, time-stretch, pitch shift, noise reduction…), spectrogram, markers, recording, and WAV export (16/24/32-bit).'),
      el('p', null, 'Edits are non-destructive until you export: use the History panel to jump back to any earlier state.')),
    buttons: [{ label: 'Close', primary: true, onClick: (d) => d.close() }] });
  }

  /* ------------------------------------------------------------------ */
  /* Demo clip                                                           */
  /* ------------------------------------------------------------------ */
  function makeDemo(sr) {
    const secs = 12, n = sr * secs, L = new Float32Array(n), R = new Float32Array(n), bpm = 100, beat = 60 / bpm;
    const midi = (m) => 440 * Math.pow(2, (m - 69) / 12), chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
    let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
    for (let i = 0; i < n; i++) { const hiss = rnd() * 0.012; L[i] = hiss; R[i] = rnd() * 0.012; } // quiet noise bed for the noise-reduction demo
    const lead = Math.round(0.8 * sr); // first 0.8 s: noise only
    const addNote = (t0, f, dur, amp, pan) => {
      const s0 = Math.round(t0 * sr), len = Math.round(dur * sr), gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
      for (let k = 0; k < len && s0 + k < n; k++) {
        const t = k / sr, env = Math.min(1, t / 0.008) * Math.exp(-t * 3.2);
        const v = amp * env * (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) + 0.15 * Math.sin(6 * Math.PI * f * t));
        L[s0 + k] += v * gl * 1.4; R[s0 + k] += v * gr * 1.4;
      }
    };
    let t = lead / sr;
    for (let bar = 0; t < secs - 1; bar++) {
      const ch = chords[bar % 4];
      addNote(t, midi(ch[0] - 12), beat * 4, 0.14, 0);
      for (let k = 0; k < 8; k++) addNote(t + k * beat / 2, midi(ch[k % 3] + 12), beat * 1.2, 0.09, -0.6 + 0.2 * (k % 7) / 3);
      for (let b = 0; b < 4; b++) { // kick + hat
        const s0 = Math.round((t + b * beat) * sr);
        for (let k = 0; k < sr * 0.18 && s0 + k < n; k++) { const tt = k / sr, v = 0.55 * Math.sin(2 * Math.PI * (45 * tt + 90 * (1 - Math.exp(-30 * tt)) / 30)) * Math.exp(-tt * 18); L[s0 + k] += v; R[s0 + k] += v; }
        const h0 = Math.round((t + b * beat + beat / 2) * sr);
        for (let k = 0; k < sr * 0.05 && h0 + k < n; k++) { const v = rnd() * 0.12 * Math.exp(-k / sr * 70); L[h0 + k] += v; R[h0 + k] += v * 0.9; }
      }
      t += beat * 4;
    }
    let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
    const g = 0.85 / pk; for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
    return [L, R];
  }

  /* ------------------------------------------------------------------ */
  /* Menus, toolbar, keyboard, drag & drop                               */
  /* ------------------------------------------------------------------ */
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const fxItems = (group) => E.list.filter((e) => e.group === group).map((e) => ({ label: e.name, id: 'fx:' + e.id, disabled: e.gen ? undefined : () => !hasAudio() }));
  const menus = [
    { label: 'File', items: [
      { label: 'Open…', id: 'open', shortcut: mod + 'O' }, { label: 'Insert audio file at cursor…', id: 'insertFile' }, { label: 'Mix audio file at cursor…', id: 'mixFile' },
      { sep: true }, { label: 'Export WAV…', id: 'export', shortcut: mod + 'Shift+E', disabled: () => !hasAudio() },
      { sep: true }, { label: 'Load demo clip', id: 'demo' }, { label: 'Close project', id: 'closeDoc', disabled: () => !hasAudio() } ] },
    { label: 'Edit', items: [
      { label: () => 'Undo' + (state.undo.length ? ' ' + state.undo[state.undo.length - 1].label : ''), id: 'undo', shortcut: mod + 'Z', disabled: () => !state.undo.length },
      { label: () => 'Redo' + (state.redo.length ? ' ' + state.redo[state.redo.length - 1].label : ''), id: 'redo', shortcut: mod + 'Shift+Z', disabled: () => !state.redo.length },
      { sep: true },
      { label: 'Cut', id: 'cut', shortcut: mod + 'X', disabled: () => !hasSel() }, { label: 'Copy', id: 'copy', shortcut: mod + 'C', disabled: () => !hasSel() },
      { label: 'Paste', id: 'paste', shortcut: mod + 'V', disabled: () => !state.clipboard }, { label: 'Paste & mix', id: 'pasteMix', shortcut: mod + 'Shift+V', disabled: () => !state.clipboard || !hasAudio() },
      { label: 'Delete', id: 'delete', shortcut: 'Del', disabled: () => !hasSel() }, { label: 'Duplicate', id: 'duplicate', shortcut: 'Alt+D', disabled: () => !hasSel() },
      { sep: true }, { label: 'Trim to selection', id: 'trim', shortcut: 'Alt+T', disabled: () => !hasSel() }, { label: 'Silence selection', id: 'silence', shortcut: 'Alt+S', disabled: () => !hasSel() },
      { sep: true }, { label: 'Select all', id: 'selectAll', shortcut: mod + 'A', disabled: () => !hasAudio() }, { label: 'Select none', id: 'selectNone', shortcut: 'Esc' },
      { label: 'Select to start', id: 'selectToStart', shortcut: 'Shift+Home' }, { label: 'Select to end', id: 'selectToEnd', shortcut: 'Shift+End' } ] },
    { label: 'View', items: [
      { label: 'Zoom in', id: 'zoomIn', shortcut: '+' }, { label: 'Zoom out', id: 'zoomOut', shortcut: '−' }, { label: 'Fit project', id: 'zoomFit', shortcut: 'F' }, { label: 'Zoom to selection', id: 'zoomSel', shortcut: 'Z' },
      { sep: true }, { label: 'Taller waveform', id: 'vzoomUp' }, { label: 'Shorter waveform', id: 'vzoomDown' },
      { sep: true }, { label: 'Spectrogram view', id: 'toggleSpec', shortcut: 'G', checked: () => view.mode === 'spec' },
      { label: 'Follow playhead', id: 'toggleFollow', checked: () => state.follow }, { label: 'Snap to zero-crossings', id: 'toggleSnap', checked: () => state.snap } ] },
    { label: 'Transport', items: [
      { label: 'Play / Pause', id: 'playPause', shortcut: 'Space' }, { label: 'Stop', id: 'stop', shortcut: 'S' }, { label: 'Loop', id: 'loop', shortcut: 'L', checked: () => state.loop },
      { label: 'Record', id: 'record', shortcut: 'R' }, { sep: true }, { label: 'Go to start', id: 'toStart', shortcut: 'Home' }, { label: 'Go to end', id: 'toEnd', shortcut: 'End' },
      { sep: true }, { label: 'Add marker', id: 'addMarker', shortcut: 'M' }, { label: 'Next marker', id: 'nextMarker', shortcut: ']' }, { label: 'Previous marker', id: 'prevMarker', shortcut: '[' }, { label: 'Clear all markers', id: 'clearMarkers' } ] },
    { label: 'Effect', items: [
      { label: 'Repeat last effect', id: 'repeatEffect', shortcut: 'Alt+R', disabled: () => !state.lastEffect }, { sep: true },
      ...E.groups().filter((g) => g !== 'Generate').map((g) => ({ label: g, submenu: [...fxItems(g), ...(g === 'Noise & Repair' ? [{ sep: true }, { label: 'Learn Noise Profile (from selection)', id: 'learnNoise', disabled: () => !hasSel() }] : [])] })) ] },
    { label: 'Generate', items: fxItems('Generate') },
    { label: 'Analyze', items: [{ label: 'Statistics & spectrum…', id: 'stats', disabled: () => !hasAudio() }, { label: 'Find next clipped sample', id: 'findClipping', disabled: () => !hasAudio() }, { label: 'Learn noise profile (from selection)', id: 'learnNoise', disabled: () => !hasSel() }] },
    { label: 'Help', items: [{ label: 'Keyboard shortcuts', id: 'help', shortcut: '?' }, { label: 'About', id: 'about' }] },
  ];

  function run(id) {
    try {
      if (id.startsWith('fx:')) { openEffect(E.byId(id.slice(3))); return; }
      if (!C[id]) throw new Error('Unknown command ' + id);
      C[id]();
    } catch (err) { console.error(err); UI.toast(err.message || String(err), 'error'); }
  }
  UI.menubar($('menubar'), menus, run);
  UI.hydrateIcons(document);
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-cmd]'); if (b && !b.disabled) { run(b.dataset.cmd); if (b.classList.contains('tb')) b.blur(); } });

  const KEYMAP = {
    ' ': 'playPause', s: 'stop', l: 'loop', r: 'record', m: 'addMarker', g: 'toggleSpec', f: 'zoomFit', z: 'zoomSel', home: 'toStart', end: 'toEnd',
    '+': 'zoomIn', '=': 'zoomIn', '-': 'zoomOut', '_': 'zoomOut', '[': 'prevMarker', ']': 'nextMarker', escape: 'selectNone', '?': 'help', f1: 'help',
    delete: 'delete', backspace: 'delete',
    'ctrl+z': 'undo', 'ctrl+y': 'redo', 'ctrl+shift+z': 'redo', 'ctrl+x': 'cut', 'ctrl+c': 'copy', 'ctrl+v': 'paste', 'ctrl+shift+v': 'pasteMix',
    'ctrl+a': 'selectAll', 'ctrl+o': 'open', 'ctrl+shift+e': 'export', 'alt+t': 'trim', 'alt+s': 'silence', 'alt+d': 'duplicate', 'alt+r': 'repeatEffect',
    'shift+home': 'selectToStart', 'shift+end': 'selectToEnd',
  };
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.modal-back') || e.isComposing) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
    const key = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (key === 'arrowleft' || key === 'arrowright') {
      if (!hasAudio()) return;
      e.preventDefault();
      const dir = key === 'arrowleft' ? -1 : 1, step = Math.max(1, Math.round(view.spp * (ctrl ? 40 : 4)));
      if (e.shiftKey) extendSelection(dir, step);
      else if (hasSel()) moveCursor(dir < 0 ? state.sel.start : state.sel.end);
      else moveCursor(state.sel.start + dir * step);
      return;
    }
    // '+', '?' and '_' need Shift on most layouts, so fall back to the bare key for them
    let id = KEYMAP[(ctrl ? 'ctrl+' : '') + (e.altKey ? 'alt+' : '') + (e.shiftKey ? 'shift+' : '') + key];
    if (!id && e.shiftKey && !ctrl && !e.altKey && '+?_'.includes(key)) id = KEYMAP[key];
    if (!id) return;
    e.preventDefault();
    if (e.repeat && !'+=-_'.includes(key)) return;
    run(id);
  });

  // side panel inputs
  const parseField = (id, fn) => $(id).addEventListener('change', () => { const v = UI.parseTime($(id).value); if (isFinite(v) && hasAudio()) fn(Math.round(v * rate())); syncSelectionUI(); });
  parseField('selStart', (v) => setSelection(v, Math.max(v, state.sel.end)));
  parseField('selEnd', (v) => setSelection(Math.min(state.sel.start, v), v));
  parseField('selLen', (v) => setSelection(state.sel.start, state.sel.start + v));
  for (const id of ['selStart', 'selEnd', 'selLen']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(id).blur(); e.stopPropagation(); });
  $('optSnap').addEventListener('change', (e) => { state.snap = e.target.checked; prefs.set('snap', state.snap); });
  $('optFollow').addEventListener('change', (e) => { state.follow = e.target.checked; prefs.set('follow', state.follow); });
  $('volume').addEventListener('input', (e) => { engine.setVolume(+e.target.value); prefs.set('volume', +e.target.value); });

  // drag & drop
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; $('dropveil').hidden = false; } });
  window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $('dropveil').hidden = true; } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; $('dropveil').hidden = true;
    const f = e.dataTransfer.files[0]; if (!f) return;
    if (!hasAudio()) { openFile(f); return; }
    UI.dialog({ title: 'Add ' + f.name, body: el('div', { class: 'modal-body' }, el('p', null, 'What should happen with this file?')), buttons: [
      { label: 'Cancel', onClick: (d) => d.close() },
      { label: 'Mix at cursor', onClick: (d) => { d.close(); insertFile(f, true); } },
      { label: 'Insert at cursor', onClick: (d) => { d.close(); insertFile(f, false); } },
      { label: 'Open as new project', primary: true, onClick: (d) => { d.close(); openFile(f); } }] });
  });
  window.addEventListener('beforeunload', (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */
  state.loop = prefs.get('loop', false); state.follow = prefs.get('follow', true); state.snap = prefs.get('snap', false);
  $('optFollow').checked = state.follow; $('optSnap').checked = state.snap;
  const vol = prefs.get('volume', 1); $('volume').value = vol; engine.setVolume(vol);
  if (prefs.get('spec', false)) view.setMode('spec');
  docChanged(); drawMeter();

  // test / debugging hook (not part of the public UI)
  window.__studio = { state, commands: C, run, view, engine, openEffect, applyEffect, makeDemo, resetProject };
})();
