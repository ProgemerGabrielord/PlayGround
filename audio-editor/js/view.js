/* Waveform / spectrogram view: drawing, zooming, scrolling and mouse selection. */
(function (root) {
  'use strict';
  const D = root.DSP;
  const PEAK_BLOCK = 256;

  class WaveView {
    /**
     * host: { doc(), version(), selection(), playhead(), markers(), setSelection(s,e), seek(sample),
     *         snap(sample), onView(), isPlaying(), onMarkerContext(index, ev) }
     */
    constructor(els, host) {
      this.els = els; this.host = host;
      this.start = 0; this.spp = 256; this.vscale = 1; this.mode = 'wave';
      this.peaks = []; this.peakKey = null; this.specCache = null;
      this.ctxW = els.wave.getContext('2d'); this.ctxO = els.overlay.getContext('2d'); this.ctxR = els.ruler.getContext('2d');
      this.w = 0; this.h = 0; this.rulerH = 26; this.dpr = 1; this.drag = null; this._raf = 0;
      this._bind();
      new ResizeObserver(() => this.resize()).observe(els.wrap);
      this.resize();
    }

    /* ------------ geometry ------------ */
    get total() { const d = this.host.doc(); return d.channels.length ? d.channels[0].length : 0; }
    get rate() { return this.host.doc().sampleRate; }
    get visible() { return this.spp * this.w; }
    pxToSample(px) { return this.start + px * this.spp; }
    sampleToPx(s) { return (s - this.start) / this.spp; }
    clampView() {
      const total = Math.max(this.total, 1);
      this.spp = Math.max(1 / 64, Math.min(this.spp, Math.max(total / Math.max(this.w, 1), 1 / 64)));
      const maxStart = Math.max(0, total - this.visible);
      this.start = Math.max(0, Math.min(this.start, maxStart));
    }

    resize() {
      const { wrap, wave, overlay, ruler } = this.els;
      const dpr = this.dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
      const r = wrap.getBoundingClientRect();
      this.w = Math.max(1, Math.floor(r.width)); this.h = Math.max(1, Math.floor(r.height - this.rulerH - 14));
      for (const c of [wave, overlay]) { c.width = this.w * dpr; c.height = this.h * dpr; c.style.width = this.w + 'px'; c.style.height = this.h + 'px'; }
      ruler.width = this.w * dpr; ruler.height = this.rulerH * dpr; ruler.style.width = this.w + 'px'; ruler.style.height = this.rulerH + 'px';
      this.specCache = null; this.clampView(); this.invalidate();
    }

    /* ------------ view changes ------------ */
    setDoc() { this.peakKey = null; this.specCache = null; this.clampView(); this.invalidate(); }
    fit() { this.spp = Math.max(this.total, 1) / this.w; this.start = 0; this.changed(); }
    zoom(factor, anchorPx) {
      const a = anchorPx === undefined ? this.w / 2 : anchorPx, anchorSample = this.pxToSample(a);
      this.spp = this.spp / factor; this.clampView();
      this.start = anchorSample - a * this.spp; this.clampView(); this.changed();
    }
    zoomToRange(s, e) {
      if (e - s < 2) return;
      const pad = (e - s) * 0.04; this.spp = (e - s + 2 * pad) / this.w; this.start = s - pad; this.clampView(); this.changed();
    }
    scrollTo(startSample) { this.start = startSample; this.clampView(); this.changed(); }
    ensureVisible(sample) {
      if (sample < this.start || sample > this.start + this.visible) { this.start = sample - this.visible * 0.1; this.clampView(); this.changed(); }
    }
    setVScale(v) { this.vscale = Math.max(0.25, Math.min(32, v)); this.invalidate(); }
    setMode(m) { this.mode = m; this.invalidate(); }
    changed() { this.host.onView && this.host.onView(); this.invalidate(); }
    invalidate() { if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); }); }
    redrawOverlay() { this.drawOverlay(); }

    /* ------------ drawing ------------ */
    ensurePeaks() {
      const key = this.host.version();
      if (this.peakKey === key) return;
      this.peaks = this.host.doc().channels.map((c) => D.buildPeaks(c, PEAK_BLOCK)); this.peakKey = key;
    }

    draw() {
      this.drawWave(); this.drawRuler(); this.drawOverlay();
      const sb = this.els.thumb, track = this.els.scroll, tw = track.clientWidth;
      const total = Math.max(this.total, 1), frac = Math.min(1, this.visible / total), thumbW = Math.max(24, frac * tw);
      sb.style.width = thumbW + 'px';
      sb.style.left = Math.min(tw - thumbW, (this.start / total) * tw) + 'px';
      track.classList.toggle('full', frac >= 0.999);
    }

    drawWave() {
      const { w, h, dpr } = this, ctx = this.ctxW, doc = this.host.doc(), nch = doc.channels.length;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const css = getComputedStyle(document.documentElement);
      ctx.fillStyle = css.getPropertyValue('--wave-bg').trim() || '#101216'; ctx.fillRect(0, 0, w, h);
      if (!nch) return;
      if (this.mode === 'spec') return this.drawSpectrogram(ctx, doc, css);
      this.ensurePeaks();
      const laneH = h / nch, color = css.getPropertyValue('--wave').trim() || '#5eead4', clipC = css.getPropertyValue('--clip').trim() || '#ff5d5d';
      const end = Math.min(this.total, this.start + this.visible);
      for (let c = 0; c < nch; c++) {
        const top = c * laneH, mid = top + laneH / 2, amp = (laneH / 2 - 3) * this.vscale;
        // grid
        ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.lineWidth = 1; ctx.beginPath();
        for (const g of [0.5, -0.5]) { const y = Math.round(mid - g * (laneH / 2 - 3)) + 0.5; ctx.moveTo(0, y); ctx.lineTo(w, y); }
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.beginPath(); ctx.moveTo(0, Math.round(mid) + 0.5); ctx.lineTo(w, Math.round(mid) + 0.5); ctx.stroke();
        if (c > 0) { ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.beginPath(); ctx.moveTo(0, Math.round(top) + 0.5); ctx.lineTo(w, Math.round(top) + 0.5); ctx.stroke(); }
        const x = doc.channels[c];
        ctx.save(); ctx.beginPath(); ctx.rect(0, top, w, laneH); ctx.clip();
        if (this.spp < 1.5) this.drawSamples(ctx, x, mid, amp, color);
        else {
          const wpx = Math.min(w, Math.ceil((end - this.start) / this.spp));
          const p = D.peaksForRange(x, this.peaks[c], this.start, this.start + wpx * this.spp, wpx);
          ctx.fillStyle = color;
          for (let px = 0; px < wpx; px++) {
            let y0 = mid - p.max[px] * amp, y1 = mid - p.min[px] * amp;
            if (y1 - y0 < 1) { y0 -= 0.5; y1 += 0.5; }
            ctx.fillRect(px, y0, 1, y1 - y0);
          }
          ctx.fillStyle = clipC;
          for (let px = 0; px < wpx; px++) {
            if (p.max[px] >= 0.999) ctx.fillRect(px, mid - amp, 1, 2);
            if (p.min[px] <= -0.999) ctx.fillRect(px, mid + amp - 2, 1, 2);
          }
        }
        ctx.restore();
        // amplitude labels
        ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.font = '10px system-ui, sans-serif'; ctx.textBaseline = 'middle';
        if (laneH > 60) { ctx.fillText('1.0', 3, top + 7); ctx.fillText('0', 3, mid - 7); ctx.fillText('-1.0', 3, top + laneH - 7); }
      }
    }

    drawSamples(ctx, x, mid, amp, color) {
      const s0 = Math.max(0, Math.floor(this.start) - 1), s1 = Math.min(x.length - 1, Math.ceil(this.start + this.visible) + 1);
      ctx.strokeStyle = color; ctx.lineWidth = 1.4; ctx.beginPath();
      for (let i = s0; i <= s1; i++) { const px = (i - this.start) / this.spp, y = mid - x[i] * amp; i === s0 ? ctx.moveTo(px, y) : ctx.lineTo(px, y); }
      ctx.stroke();
      if (1 / this.spp > 8) { ctx.fillStyle = color; for (let i = s0; i <= s1; i++) { ctx.beginPath(); ctx.arc((i - this.start) / this.spp, mid - x[i] * amp, 2.5, 0, 6.3); ctx.fill(); } }
    }

    drawSpectrogram(ctx, doc, css) {
      const { w, h, dpr } = this, nch = doc.channels.length, laneH = Math.floor(h / nch), sr = doc.sampleRate;
      const key = [this.host.version(), this.start, this.spp, w, h, nch].join('|');
      if (!this.specCache || this.specCache.key !== key) {
        const N = this.spp > 4096 ? 4096 : this.spp > 512 ? 2048 : 1024, win = D.hann(N), mag = new Float32Array(N / 2 + 1);
        const off = document.createElement('canvas'); off.width = w; off.height = laneH * nch;
        const octx = off.getContext('2d'), img = octx.createImageData(w, laneH);
        const fmin = 30, fmax = sr / 2, bins = new Float32Array(laneH);
        for (let y = 0; y < laneH; y++) bins[y] = fmin * Math.pow(fmax / fmin, 1 - y / (laneH - 1)) / (sr / N);
        for (let c = 0; c < nch; c++) {
          const x = doc.channels[c];
          for (let px = 0; px < w; px++) {
            D.magnitudeSpectrum(x, Math.round(this.start + (px + 0.5) * this.spp - N / 2), N, win, mag);
            for (let y = 0; y < laneH; y++) {
              const b = Math.min(N / 2 - 1, bins[y]), i0 = Math.floor(b), f = b - i0;
              const m = mag[i0] * (1 - f) + mag[i0 + 1] * f;
              const db = 20 * Math.log10(m + 1e-9), t = Math.max(0, Math.min(1, (db + 100) / 80));
              const o = (y * w + px) * 4, col = heat(t);
              img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
            }
          }
          octx.putImageData(img, 0, c * laneH);
        }
        this.specCache = { key, canvas: off };
      }
      ctx.drawImage(this.specCache.canvas, 0, 0);
      ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.font = '10px system-ui, sans-serif'; ctx.textBaseline = 'middle';
      for (let c = 0; c < nch; c++) for (const f of [100, 1000, 10000]) {
        if (f >= sr / 2) continue;
        const y = c * laneH + laneH * (1 - Math.log(f / 30) / Math.log(sr / 2 / 30));
        ctx.fillText(f >= 1000 ? f / 1000 + 'k' : f, 8, y);
        ctx.fillRect(0, y, 5, 1);
      }
    }

    drawRuler() {
      const { w, dpr, rulerH } = this, ctx = this.ctxR, rate = this.rate || 44100;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const css = getComputedStyle(document.documentElement);
      ctx.fillStyle = css.getPropertyValue('--ruler-bg').trim() || '#181b20'; ctx.fillRect(0, 0, w, rulerH);
      if (!this.total) return;
      const pxPerSec = rate / this.spp;
      const steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
      const major = steps.find((s) => s * pxPerSec >= 80) || 3600;
      const minor = major / (major >= 1 ? (major === 15 || major === 30 || major === 60 ? 3 : 5) : 5);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.fillStyle = 'rgba(255,255,255,0.65)'; ctx.font = '10px ui-monospace, monospace'; ctx.textBaseline = 'top'; ctx.lineWidth = 1;
      const t0 = this.start / rate, t1 = (this.start + this.visible) / rate;
      ctx.beginPath();
      for (let t = Math.floor(t0 / minor) * minor; t <= t1 + minor; t += minor) {
        const x = Math.round((t * rate - this.start) / this.spp) + 0.5, isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
        ctx.moveTo(x, rulerH); ctx.lineTo(x, rulerH - (isMajor ? 12 : 5));
        if (isMajor) { const label = window.UI.fmtTime(Math.max(0, t), major < 1); ctx.fillText(label, x + 3, 3); }
      }
      ctx.stroke();
      // markers
      const mk = this.host.markers();
      ctx.fillStyle = '#ffb454'; ctx.textBaseline = 'alphabetic';
      for (const m of mk) {
        const x = (m.pos - this.start) / this.spp;
        if (x < -50 || x > w + 50) continue;
        ctx.beginPath(); ctx.moveTo(x, rulerH); ctx.lineTo(x - 5, rulerH - 9); ctx.lineTo(x + 5, rulerH - 9); ctx.closePath(); ctx.fill();
      }
    }

    drawOverlay() {
      const { w, h, dpr } = this, ctx = this.ctxO;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      if (!this.total) return;
      const sel = this.host.selection(), css = getComputedStyle(document.documentElement);
      if (sel.end > sel.start) {
        const x0 = this.sampleToPx(sel.start), x1 = this.sampleToPx(sel.end);
        ctx.fillStyle = css.getPropertyValue('--sel').trim() || 'rgba(90,150,255,0.28)'; ctx.fillRect(x0, 0, x1 - x0, h);
        ctx.fillStyle = css.getPropertyValue('--sel-edge').trim() || '#6ea8ff'; ctx.fillRect(Math.round(x0), 0, 1, h); ctx.fillRect(Math.round(x1) - 1, 0, 1, h);
      } else {
        const x = Math.round(this.sampleToPx(sel.start)) + 0.5;
        if (x >= 0 && x <= w) { ctx.strokeStyle = css.getPropertyValue('--cursor').trim() || '#fff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
      }
      ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(255,180,84,0.7)'; ctx.fillStyle = '#ffb454'; ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'top'; ctx.lineWidth = 1;
      for (const m of this.host.markers()) {
        const x = Math.round(this.sampleToPx(m.pos)) + 0.5;
        if (x < 0 || x > w) continue;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        if (m.name) ctx.fillText(m.name, x + 4, 3);
      }
      ctx.setLineDash([]);
      const ph = this.host.playhead();
      if (ph != null) {
        const x = Math.round(this.sampleToPx(ph)) + 0.5;
        ctx.strokeStyle = css.getPropertyValue('--playhead').trim() || '#ff7ab6'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      }
    }

    /* ------------ interaction ------------ */
    _x(e) { const r = this.els.overlay.getBoundingClientRect(); return e.clientX - r.left; }

    _bind() {
      const { overlay, ruler, scroll, thumb } = this.els, self = this;
      const edgeHit = (px) => {
        const s = this.host.selection(); if (s.end <= s.start) return null;
        const x0 = this.sampleToPx(s.start), x1 = this.sampleToPx(s.end);
        if (Math.abs(px - x0) <= 6) return 'start'; if (Math.abs(px - x1) <= 6) return 'end'; return null;
      };
      const pointerDown = (e) => {
        if (!this.total || e.button !== 0) return;
        const px = this._x(e), sample = this.host.snap(Math.max(0, Math.min(this.total, this.pxToSample(px))));
        const sel = this.host.selection(), edge = e.target === overlay ? edgeHit(px) : null;
        let anchor;
        if (edge) anchor = edge === 'start' ? sel.end : sel.start;
        else if (e.shiftKey && (sel.end > sel.start || true)) anchor = sample < (sel.start + sel.end) / 2 ? sel.end : sel.start;
        else anchor = sample;
        this.drag = { anchor, moved: false, startX: px, fromRuler: e.currentTarget === ruler };
        if (!edge && !e.shiftKey) this.host.setSelection(sample, sample, { drag: true });
        else this.host.setSelection(Math.min(anchor, sample), Math.max(anchor, sample), { drag: true });
        e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault();
      };
      const pointerMove = (e) => {
        const px = this._x(e);
        if (!this.drag) { overlay.style.cursor = edgeHit(px) ? 'ew-resize' : 'text'; return; }
        if (Math.abs(px - this.drag.startX) > 2) this.drag.moved = true;
        // auto-scroll when dragging beyond the edges
        if (px < 0) { this.start -= (-px) * this.spp * 0.2; this.clampView(); this.changed(); }
        else if (px > this.w) { this.start += (px - this.w) * this.spp * 0.2; this.clampView(); this.changed(); }
        const sample = this.host.snap(Math.max(0, Math.min(this.total, this.pxToSample(px))));
        this.host.setSelection(Math.min(this.drag.anchor, sample), Math.max(this.drag.anchor, sample), { drag: true });
      };
      const pointerUp = (e) => {
        if (!this.drag) return;
        const d = this.drag; this.drag = null;
        const s = this.host.selection();
        this.host.setSelection(s.start, s.end, { drag: false });
        if (!d.moved && s.start === s.end) this.host.seek(s.start);
      };
      for (const t of [overlay, ruler]) {
        t.addEventListener('pointerdown', pointerDown); t.addEventListener('pointermove', pointerMove);
        t.addEventListener('pointerup', pointerUp); t.addEventListener('pointercancel', pointerUp);
      }
      overlay.addEventListener('dblclick', () => this.host.setSelection(0, this.total, { drag: false }));
      ruler.addEventListener('contextmenu', (e) => {
        e.preventDefault(); const px = this._x(e);
        const idx = this.host.markers().findIndex((m) => Math.abs(this.sampleToPx(m.pos) - px) < 8);
        if (idx >= 0) this.host.onMarkerContext(idx, e);
      });
      this.els.wrap.addEventListener('wheel', (e) => {
        if (!this.total) return;
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(-e.deltaY * 0.01), this._x(e));
        else if (e.altKey) this.setVScale(this.vscale * Math.exp(-e.deltaY * 0.005));
        else { this.start += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * this.spp; this.clampView(); this.changed(); }
      }, { passive: false });
      // scrollbar
      let tDrag = null;
      thumb.addEventListener('pointerdown', (e) => { tDrag = { x: e.clientX, start: this.start }; thumb.setPointerCapture(e.pointerId); e.preventDefault(); });
      thumb.addEventListener('pointermove', (e) => { if (!tDrag) return; this.start = tDrag.start + (e.clientX - tDrag.x) / scroll.clientWidth * Math.max(this.total, 1); this.clampView(); this.changed(); });
      thumb.addEventListener('pointerup', () => { tDrag = null; });
      scroll.addEventListener('pointerdown', (e) => {
        if (e.target !== scroll || !this.total) return;
        const x = e.clientX - scroll.getBoundingClientRect().left, frac = x / scroll.clientWidth * this.total;
        this.start += (frac > this.start ? 1 : -1) * this.visible * 0.9; this.clampView(); this.changed();
      });
    }
  }

  /** Perceptual-ish heat colormap, t in 0..1. */
  function heat(t) {
    const stops = [[0, [8, 8, 24]], [0.25, [60, 20, 110]], [0.5, [170, 40, 100]], [0.75, [250, 140, 30]], [1, [255, 250, 190]]];
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const [t0, a] = stops[i - 1], [t1, b] = stops[i], f = (t - t0) / (t1 - t0);
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      }
    }
    return stops[stops.length - 1][1];
  }

  root.WaveView = WaveView;
})(typeof self !== 'undefined' ? self : this);
