/*
 * DSP core. Pure functions on "channels" = Float32Array[] (one array per channel).
 * Nothing here mutates its inputs; every function returns new arrays.
 * Works in browsers (window.DSP) and Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DSP = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const D = {};
  const TWO_PI = Math.PI * 2;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const dbToLin = (db) => Math.pow(10, db / 20);
  const linToDb = (x) => 20 * Math.log10(Math.max(x, 1e-12));
  D.clamp = clamp; D.dbToLin = dbToLin; D.linToDb = linToDb;

  /* ------------------------------------------------------------------ */
  /* Buffer basics                                                       */
  /* ------------------------------------------------------------------ */
  const len = (ch) => (ch.length ? ch[0].length : 0);
  D.length = len;
  D.clone = (ch) => ch.map((c) => new Float32Array(c));
  D.slice = (ch, s, e) => ch.map((c) => c.slice(s, e));
  D.empty = (nch, n) => Array.from({ length: nch }, () => new Float32Array(n));

  /** Make a clip have exactly n channels (mono->dup, N->mono average, extra dropped). */
  function matchChannels(clip, n) {
    if (clip.length === n) return clip;
    if (clip.length === 0) return D.empty(n, 0);
    if (n === 1) {
      const m = new Float32Array(clip[0].length);
      for (const c of clip) for (let i = 0; i < m.length; i++) m[i] += c[i] / clip.length;
      return [m];
    }
    return Array.from({ length: n }, (_, i) => clip[Math.min(i, clip.length - 1)]);
  }
  D.matchChannels = matchChannels;

  D.removeRange = (ch, s, e) => ch.map((c) => {
    const o = new Float32Array(c.length - (e - s));
    o.set(c.subarray(0, s), 0); o.set(c.subarray(e), s);
    return o;
  });

  D.replaceRange = (ch, s, e, seg) => {
    seg = matchChannels(seg, ch.length);
    return ch.map((c, i) => {
      const o = new Float32Array(c.length - (e - s) + seg[i].length);
      o.set(c.subarray(0, s), 0); o.set(seg[i], s); o.set(c.subarray(e), s + seg[i].length);
      return o;
    });
  };

  D.insertAt = (ch, pos, clip) => {
    if (!ch.length) return D.clone(clip);
    return D.replaceRange(ch, pos, pos, clip);
  };

  /** Overlay `clip` on top of `ch` at pos (extends length if needed). */
  D.mixAt = (ch, pos, clip, gain) => {
    gain = gain === undefined ? 1 : gain;
    if (!ch.length) return D.clone(clip).map((c) => { for (let i = 0; i < c.length; i++) c[i] *= gain; return c; });
    clip = matchChannels(clip, ch.length);
    const n = Math.max(len(ch), pos + len(clip));
    return ch.map((c, k) => {
      const o = new Float32Array(n); o.set(c);
      const src = clip[k];
      for (let i = 0; i < src.length; i++) o[pos + i] += src[i] * gain;
      return o;
    });
  };

  D.concat = (a, b) => D.insertAt(a, len(a), b);

  /** Apply fn(segChannels)->newSegChannels to [s,e) and splice the result back. */
  D.processRange = (ch, s, e, fn, opts) => {
    const total = len(ch);
    s = clamp(s | 0, 0, total); e = clamp(e | 0, s, total);
    let seg = D.slice(ch, s, e);
    const tail = (opts && opts.tailSamples) | 0;
    if (tail > 0 && e === total) {
      seg = seg.map((c) => { const o = new Float32Array(c.length + tail); o.set(c); return o; });
    }
    return D.replaceRange(ch, s, e, fn(seg));
  };

  /* ------------------------------------------------------------------ */
  /* Measurements                                                        */
  /* ------------------------------------------------------------------ */
  D.peak = (ch, s, e) => {
    let p = 0;
    for (const c of ch) {
      const end = e === undefined ? c.length : e;
      for (let i = s || 0; i < end; i++) { const a = Math.abs(c[i]); if (a > p) p = a; }
    }
    return p;
  };

  D.rms = (ch, s, e) => {
    let sum = 0, cnt = 0;
    for (const c of ch) {
      const end = e === undefined ? c.length : e;
      for (let i = s || 0; i < end; i++) { sum += c[i] * c[i]; cnt++; }
    }
    return cnt ? Math.sqrt(sum / cnt) : 0;
  };

  D.stats = (ch, sampleRate, s, e) => {
    s = s || 0; e = e === undefined ? len(ch) : e;
    const per = ch.map((c) => {
      let pk = 0, sum = 0, sq = 0, clipped = 0;
      for (let i = s; i < e; i++) {
        const x = c[i], a = Math.abs(x);
        if (a > pk) pk = a;
        sum += x; sq += x * x;
        if (a >= 0.9999) clipped++;
      }
      const n = Math.max(1, e - s);
      return { peak: pk, peakDb: linToDb(pk), rms: Math.sqrt(sq / n), rmsDb: linToDb(Math.sqrt(sq / n)), dc: sum / n, clipped };
    });
    return {
      samples: e - s, seconds: (e - s) / sampleRate, sampleRate, channels: ch.length, per,
      peak: Math.max(0, ...per.map((p) => p.peak)),
      clipped: per.reduce((a, p) => a + p.clipped, 0),
    };
  };

  /* ------------------------------------------------------------------ */
  /* Simple amplitude edits                                              */
  /* ------------------------------------------------------------------ */
  D.silence = (ch, s, e) => D.processRange(ch, s, e, (seg) => seg.map((c) => new Float32Array(c.length)));
  D.reverse = (ch, s, e) => D.processRange(ch, s, e, (seg) => seg.map((c) => c.slice().reverse()));
  D.invert = (ch, s, e) => D.processRange(ch, s, e, (seg) => seg.map((c) => c.map((x) => -x)));
  D.gain = (ch, s, e, db) => {
    const g = dbToLin(db);
    return D.processRange(ch, s, e, (seg) => seg.map((c) => c.map((x) => x * g)));
  };

  D.normalize = (ch, s, e, targetDb, opts) => {
    opts = opts || {};
    const mode = opts.mode || 'peak';
    const measure = (cs) => (mode === 'rms' ? D.rms(cs) : D.peak(cs));
    const target = dbToLin(targetDb);
    if (opts.perChannel) {
      return D.processRange(ch, s, e, (seg) => seg.map((c) => {
        const m = measure([c]);
        const g = m > 1e-9 ? target / m : 1;
        return c.map((x) => x * g);
      }));
    }
    const m = measure(D.slice(ch, s, e));
    const g = m > 1e-9 ? target / m : 1;
    return D.processRange(ch, s, e, (seg) => seg.map((c) => c.map((x) => x * g)));
  };

  D.removeDC = (ch, s, e) => D.processRange(ch, s, e, (seg) => seg.map((c) => {
    let sum = 0; for (let i = 0; i < c.length; i++) sum += c[i];
    const m = sum / Math.max(1, c.length);
    return c.map((x) => x - m);
  }));

  const FADE_SHAPES = {
    linear: (t) => t,
    smooth: (t) => (1 - Math.cos(Math.PI * t)) / 2,
    quadratic: (t) => t * t,
    sqrt: (t) => Math.sqrt(t),
    exp: (t) => (Math.pow(100, t) - 1) / 99,
  };
  D.FADE_SHAPES = Object.keys(FADE_SHAPES);

  /** dir 'in' ramps 0->1 over the range, 'out' ramps 1->0. */
  D.fade = (ch, s, e, dir, shape) => {
    const f = FADE_SHAPES[shape] || FADE_SHAPES.linear;
    return D.processRange(ch, s, e, (seg) => seg.map((c) => {
      const n = c.length, o = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = n > 1 ? i / (n - 1) : 1;
        o[i] = c[i] * f(dir === 'in' ? t : 1 - t);
      }
      return o;
    }));
  };

  /** Stereo balance (-1 left .. +1 right), constant-power-ish. No-op for non-stereo. */
  D.pan = (ch, s, e, p) => {
    if (ch.length !== 2) return D.clone(ch);
    const gl = p > 0 ? Math.cos(p * Math.PI / 2) : 1;
    const gr = p < 0 ? Math.cos(-p * Math.PI / 2) : 1;
    return D.processRange(ch, s, e, (seg) => [seg[0].map((x) => x * gl), seg[1].map((x) => x * gr)]);
  };

  D.toMono = (ch) => (ch.length <= 1 ? D.clone(ch) : matchChannels(ch, 1));
  D.toStereo = (ch) => (ch.length === 1 ? [ch[0].slice(), ch[0].slice()] : D.clone(ch));
  D.swapChannels = (ch) => (ch.length === 2 ? [ch[1].slice(), ch[0].slice()] : D.clone(ch));

  /* ------------------------------------------------------------------ */
  /* Biquad filters (RBJ cookbook)                                       */
  /* ------------------------------------------------------------------ */
  D.biquadCoeffs = (type, fs, f0, Q, gainDb) => {
    Q = Q || Math.SQRT1_2; gainDb = gainDb || 0;
    f0 = clamp(f0, 1e-6 * fs, 0.499 * fs);
    const A = Math.pow(10, gainDb / 40);
    const w0 = TWO_PI * f0 / fs, cs = Math.cos(w0), sn = Math.sin(w0), alpha = sn / (2 * Q);
    let b0, b1, b2, a0, a1, a2;
    switch (type) {
      case 'lowpass': b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
      case 'highpass': b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
      case 'bandpass': b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
      case 'notch': b0 = 1; b1 = -2 * cs; b2 = 1; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
      case 'peaking': b0 = 1 + alpha * A; b1 = -2 * cs; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cs; a2 = 1 - alpha / A; break;
      case 'lowshelf': {
        const sq = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) - (A - 1) * cs + sq); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - sq);
        a0 = (A + 1) + (A - 1) * cs + sq; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sq; break;
      }
      case 'highshelf': {
        const sq = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) + (A - 1) * cs + sq); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - sq);
        a0 = (A + 1) - (A - 1) * cs + sq; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sq; break;
      }
      default: throw new Error('Unknown filter type ' + type);
    }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  };

  D.biquadProcess = (x, c) => {
    const out = new Float32Array(x.length);
    let z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const y = c.b0 * v + z1;
      z1 = c.b1 * v - c.a1 * y + z2;
      z2 = c.b2 * v - c.a2 * y;
      out[i] = y;
    }
    return out;
  };

  /** Magnitude response (linear) of a biquad at frequency f. */
  D.biquadResponse = (c, fs, f) => {
    const w = TWO_PI * f / fs, cw = Math.cos(w), sw = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = c.b0 + c.b1 * cw + c.b2 * c2, ni = -(c.b1 * sw + c.b2 * s2);
    const dr = 1 + c.a1 * cw + c.a2 * c2, di = -(c.a1 * sw + c.a2 * s2);
    return Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  };

  /** Cascaded filter. order = number of 2-pole sections (1 => 12 dB/oct, 2 => 24, 4 => 48). */
  D.filter = (ch, sr, s, e, type, f0, Q, sections) => {
    sections = sections || 1;
    const coeffs = [];
    for (let k = 0; k < sections; k++) {
      // Butterworth Q distribution for even-order cascades
      const q = Q && sections === 1 ? Q : (type === 'lowpass' || type === 'highpass')
        ? 1 / (2 * Math.cos(Math.PI * (2 * k + 1) / (4 * sections))) : (Q || Math.SQRT1_2);
      coeffs.push(D.biquadCoeffs(type, sr, f0, q));
    }
    return D.processRange(ch, s, e, (seg) => seg.map((c) => coeffs.reduce((x, co) => D.biquadProcess(x, co), c)));
  };

  /** Multi-band EQ: bands = [{type, f, q, gain}] */
  D.eq = (ch, sr, s, e, bands) => {
    const coeffs = bands.filter((b) => Math.abs(b.gain) > 0.01 || b.type === 'highpass' || b.type === 'lowpass')
      .map((b) => D.biquadCoeffs(b.type, sr, b.f, b.q, b.gain));
    if (!coeffs.length) return D.clone(ch);
    return D.processRange(ch, s, e, (seg) => seg.map((c) => coeffs.reduce((x, co) => D.biquadProcess(x, co), c)));
  };

  /* ------------------------------------------------------------------ */
  /* Dynamics                                                            */
  /* ------------------------------------------------------------------ */
  function maxAbsAt(seg, i) { let m = 0; for (let c = 0; c < seg.length; c++) { const a = Math.abs(seg[c][i]); if (a > m) m = a; } return m; }

  D.compressor = (ch, sr, s, e, p) => {
    const thr = p.threshold, ratio = Math.max(1, p.ratio), knee = Math.max(0, p.knee || 0), makeup = p.makeup || 0;
    const aA = Math.exp(-1 / Math.max(1, p.attack * 0.001 * sr)), aR = Math.exp(-1 / Math.max(1, p.release * 0.001 * sr));
    return D.processRange(ch, s, e, (seg) => {
      const n = len(seg), out = D.empty(seg.length, n);
      let g = 0;
      for (let i = 0; i < n; i++) {
        const xdb = linToDb(maxAbsAt(seg, i));
        const over = xdb - thr;
        let yd;
        if (2 * over < -knee) yd = xdb;
        else if (knee > 0 && 2 * Math.abs(over) <= knee) yd = xdb + (1 / ratio - 1) * Math.pow(over + knee / 2, 2) / (2 * knee);
        else yd = thr + over / ratio;
        const target = yd - xdb;
        const coef = target < g ? aA : aR;
        g = coef * g + (1 - coef) * target;
        const lin = dbToLin(g + makeup);
        for (let c = 0; c < seg.length; c++) out[c][i] = seg[c][i] * lin;
      }
      return out;
    });
  };

  D.gate = (ch, sr, s, e, p) => {
    const thr = dbToLin(p.threshold), floor = dbToLin(-Math.abs(p.reduction === undefined ? 80 : p.reduction));
    const aA = Math.exp(-1 / Math.max(1, p.attack * 0.001 * sr)), aR = Math.exp(-1 / Math.max(1, p.release * 0.001 * sr));
    const hold = Math.round((p.hold || 0) * 0.001 * sr);
    const lvlR = Math.exp(-1 / (0.005 * sr));
    return D.processRange(ch, s, e, (seg) => {
      const n = len(seg), out = D.empty(seg.length, n);
      let lvl = 0, g = floor, h = 0;
      for (let i = 0; i < n; i++) {
        const a = maxAbsAt(seg, i);
        lvl = a > lvl ? a : lvlR * lvl + (1 - lvlR) * a;
        let target;
        if (lvl > thr) { target = 1; h = hold; } else if (h > 0) { h--; target = 1; } else target = floor;
        const coef = target > g ? aA : aR;
        g = coef * g + (1 - coef) * target;
        for (let c = 0; c < seg.length; c++) out[c][i] = seg[c][i] * g;
      }
      return out;
    });
  };

  /** Look-ahead brick-wall-ish peak limiter. */
  D.limiter = (ch, sr, s, e, p) => {
    const ceil = dbToLin(p.ceiling === undefined ? -1 : p.ceiling);
    const L = Math.max(1, Math.round((p.lookahead || 5) * 0.001 * sr));
    const relC = Math.exp(-1 / Math.max(1, (p.release || 80) * 0.001 * sr));
    return D.processRange(ch, s, e, (seg) => {
      const n = len(seg), out = D.empty(seg.length, n);
      if (!n) return out;
      const t = new Float32Array(n);
      for (let i = 0; i < n; i++) { const m = maxAbsAt(seg, i); t[i] = m > ceil ? ceil / m : 1; }
      // sliding minimum over [i, i+L-1] (monotonic deque, right to left)
      const gmin = new Float32Array(n), dq = new Int32Array(n);
      let head = 0, tail = 0;
      for (let i = n - 1; i >= 0; i--) {
        while (tail > head && t[dq[tail - 1]] >= t[i]) tail--;
        dq[tail++] = i;
        while (dq[head] > i + L - 1) head++;
        gmin[i] = t[dq[head]];
      }
      // release smoothing (conservative: never above gmin)
      const r = new Float32Array(n);
      let cur = 1;
      for (let i = 0; i < n; i++) { cur = gmin[i] < cur ? gmin[i] : cur + (gmin[i] - cur) * (1 - relC); r[i] = cur; }
      // causal moving average spreads the gain drop over the look-ahead window.
      // Every r[j] in the window is <= the target at i, so the average is too.
      let sum = 0;
      for (let i = 0; i < n; i++) {
        sum += r[i]; if (i >= L) sum -= r[i - L];
        const g = sum / Math.min(L, i + 1);
        for (let c = 0; c < seg.length; c++) out[c][i] = seg[c][i] * g;
      }
      return out;
    });
  };

  /* ------------------------------------------------------------------ */
  /* Time-based effects                                                  */
  /* ------------------------------------------------------------------ */
  D.echo = (ch, sr, s, e, p) => {
    const D_ = Math.max(1, Math.round(p.delay * 0.001 * sr)), fb = clamp(p.feedback, 0, 0.98), mix = p.mix;
    const damp = p.damping ? Math.exp(-TWO_PI * p.damping / sr) : 0; // one-pole LP in feedback path (Hz)
    const tailSamples = p.tail ? Math.round(p.tail * sr) : 0;
    return D.processRange(ch, s, e, (seg) => seg.map((c) => {
      const out = new Float32Array(c.length), buf = new Float32Array(D_);
      let idx = 0, lp = 0;
      for (let i = 0; i < c.length; i++) {
        const d = buf[idx];
        lp = damp ? d * (1 - damp) + lp * damp : d;
        buf[idx] = c[i] + lp * fb;
        out[i] = c[i] + d * mix;
        if (++idx >= D_) idx = 0;
      }
      return out;
    }), { tailSamples });
  };

  D.reverb = (ch, sr, s, e, p) => {
    const scale = sr / 44100;
    const combT = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((x) => Math.round(x * scale));
    const apT = [556, 441, 341, 225].map((x) => Math.round(x * scale));
    const spread = Math.round(23 * scale);
    const feedback = clamp(p.room, 0, 1) * 0.28 + 0.7, damp = clamp(p.damping, 0, 1) * 0.4;
    const pre = Math.round((p.predelay || 0) * 0.001 * sr);
    const tailSamples = Math.round((p.tail === undefined ? 2 : p.tail) * sr);
    const wet = p.wet, dry = p.dry, width = p.width === undefined ? 1 : p.width;
    return D.processRange(ch, s, e, (seg) => {
      const n = len(seg);
      const wets = seg.map((c, k) => {
        const combs = combT.map((t) => ({ buf: new Float32Array(t + (k % 2) * spread), i: 0, st: 0 }));
        const aps = apT.map((t) => ({ buf: new Float32Array(t + (k % 2) * spread), i: 0 }));
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const inp = (i - pre >= 0 ? c[i - pre] : 0) * 0.015;
          let acc = 0;
          for (const cb of combs) {
            const y = cb.buf[cb.i];
            cb.st = y * (1 - damp) + cb.st * damp;
            cb.buf[cb.i] = inp + cb.st * feedback;
            if (++cb.i >= cb.buf.length) cb.i = 0;
            acc += y;
          }
          for (const ap of aps) {
            const bo = ap.buf[ap.i];
            const y = -acc + bo;
            ap.buf[ap.i] = acc + bo * 0.5;
            if (++ap.i >= ap.buf.length) ap.i = 0;
            acc = y;
          }
          out[i] = acc;
        }
        return out;
      });
      return seg.map((c, k) => {
        const o = new Float32Array(n);
        const w = wets[k], w2 = wets[seg.length === 2 ? 1 - k : k];
        const a = seg.length === 2 ? (width / 2 + 0.5) : 1, b = seg.length === 2 ? (1 - width) / 2 : 0;
        for (let i = 0; i < n; i++) o[i] = (i < c.length ? c[i] : 0) * dry + (w[i] * a + w2[i] * b) * wet * 3;
        return o;
      });
    }, { tailSamples });
  };

  /** Chorus / flanger: modulated delay line. */
  D.modDelay = (ch, sr, s, e, p) => {
    const maxD = Math.ceil((p.delay + p.depth) * 0.001 * sr) + 4;
    const fb = clamp(p.feedback || 0, -0.95, 0.95), mix = p.mix === undefined ? 0.5 : p.mix;
    const phaseSpread = (p.stereoPhase === undefined ? 90 : p.stereoPhase) * Math.PI / 180;
    return D.processRange(ch, s, e, (seg) => seg.map((c, k) => {
      const out = new Float32Array(c.length), buf = new Float32Array(maxD);
      let w = 0;
      for (let i = 0; i < c.length; i++) {
        const lfo = Math.sin(TWO_PI * p.rate * i / sr + k * phaseSpread);
        const d = (p.delay + p.depth * (lfo * 0.5 + 0.5)) * 0.001 * sr;
        let rp = w - d; if (rp < 0) rp += maxD;
        const i0 = Math.floor(rp), fr = rp - i0, i1 = i0 + 1 >= maxD ? 0 : i0 + 1;
        const del = buf[i0] * (1 - fr) + buf[i1] * fr;
        buf[w] = c[i] + del * fb;
        if (++w >= maxD) w = 0;
        out[i] = c[i] * (1 - mix) + del * mix;
      }
      return out;
    }));
  };

  D.distortion = (ch, s, e, p) => {
    const g = dbToLin(p.drive), mix = p.mix === undefined ? 1 : p.mix, outG = dbToLin(p.output || 0);
    const norm = Math.tanh(g);
    const f = p.mode === 'hard' ? (x) => clamp(x * g, -1, 1)
      : p.mode === 'fold' ? (x) => { let y = x * g; while (y > 1 || y < -1) y = y > 1 ? 2 - y : -2 - y; return y; }
        : (x) => Math.tanh(x * g) / norm;
    return D.processRange(ch, s, e, (seg) => seg.map((c) => c.map((x) => (f(x) * mix + x * (1 - mix)) * outG)));
  };

  /* ------------------------------------------------------------------ */
  /* Resampling, speed, time-stretch, pitch                              */
  /* ------------------------------------------------------------------ */
  /** Read x at positions i*step (cubic interpolation), low-passing first when step > 1. */
  D.resampleChannel = (x, step, outLen) => {
    if (step > 1) {
      const co = D.biquadCoeffs('lowpass', 1, 0.5 / step * 0.92, Math.SQRT1_2);
      x = D.biquadProcess(D.biquadProcess(x, co), co);
    }
    const n = x.length, out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * step, i1 = Math.floor(pos), t = pos - i1;
      if (i1 >= n) break;
      const p0 = x[i1 > 0 ? i1 - 1 : 0], p1 = x[i1], p2 = x[i1 + 1 < n ? i1 + 1 : n - 1], p3 = x[i1 + 2 < n ? i1 + 2 : n - 1];
      const a0 = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3, a1 = p0 - 2.5 * p1 + 2 * p2 - 0.5 * p3, a2 = -0.5 * p0 + 0.5 * p2;
      out[i] = ((a0 * t + a1) * t + a2) * t + p1;
    }
    return out;
  };

  D.resample = (ch, fromRate, toRate) => {
    if (fromRate === toRate) return D.clone(ch);
    const outLen = Math.max(1, Math.round(len(ch) * toRate / fromRate));
    return ch.map((c) => D.resampleChannel(c, fromRate / toRate, outLen));
  };

  /** Varispeed: factor 2 = twice as fast and one octave up. Length changes. */
  D.speed = (ch, s, e, factor) => D.processRange(ch, s, e, (seg) => {
    const outLen = Math.max(1, Math.round(len(seg) / factor));
    return seg.map((c) => D.resampleChannel(c, factor, outLen));
  });

  /** WSOLA time-stretch. ratio > 1 => longer/slower. Pitch is preserved. */
  D.timeStretchSeg = (seg, sr, ratio, frameMs) => {
    const n = len(seg);
    if (n < 64 || Math.abs(ratio - 1) < 1e-4) return D.clone(seg);
    let N = Math.round((frameMs || 40) * 0.001 * sr); N += N & 1; N = Math.max(64, N);
    const Hs = N / 2, tol = Math.round(N / 4), pad = N + tol;
    const M = Math.max(1, Math.round(n * ratio));
    const P = seg.map((c) => { const o = new Float32Array(n + 2 * pad); o.set(c, pad); return o; });
    const mono = new Float32Array(n + 2 * pad);
    for (const p of P) for (let i = 0; i < mono.length; i++) mono[i] += p[i] / P.length;
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(TWO_PI * i / N);
    const out = seg.map(() => new Float32Array(M + N)), wsum = new Float32Array(M + N);
    const frames = Math.ceil(M / Hs) + 1;
    let prev = -1;
    for (let k = 0; k < frames; k++) {
      const target = pad + Math.round(k * Hs / ratio);
      let best = target;
      if (prev >= 0) {
        const nat = prev + Hs;
        let bestScore = -Infinity;
        for (let off = -tol; off <= tol; off += 2) {
          const cs = target + off;
          let dot = 0, en = 0;
          for (let j = 0; j < Hs; j += 4) { const a = mono[nat + j], b = mono[cs + j]; dot += a * b; en += b * b; }
          const score = dot / Math.sqrt(en + 1e-9);
          if (score > bestScore) { bestScore = score; best = cs; }
        }
      }
      const base = k * Hs;
      for (let c = 0; c < P.length; c++) {
        const oc = out[c], pc = P[c];
        for (let i = 0; i < N; i++) oc[base + i] += win[i] * pc[best + i];
      }
      for (let i = 0; i < N; i++) wsum[base + i] += win[i];
      prev = best;
    }
    return out.map((oc) => {
      const o = new Float32Array(M);
      for (let i = 0; i < M; i++) o[i] = wsum[i] > 1e-6 ? oc[i] / wsum[i] : 0;
      return o;
    });
  };

  D.timeStretch = (ch, sr, s, e, ratio) => D.processRange(ch, s, e, (seg) => D.timeStretchSeg(seg, sr, ratio));

  /** Pitch shift by semitones keeping duration. */
  D.pitchShift = (ch, sr, s, e, semitones) => D.processRange(ch, s, e, (seg) => {
    const f = Math.pow(2, semitones / 12), n = len(seg);
    if (Math.abs(semitones) < 1e-3) return D.clone(seg);
    const stretched = D.timeStretchSeg(seg, sr, f);
    return stretched.map((c) => D.resampleChannel(c, f, n));
  });

  /* ------------------------------------------------------------------ */
  /* FFT / STFT                                                          */
  /* ------------------------------------------------------------------ */
  const twCache = {};
  function twiddles(N) {
    if (twCache[N]) return twCache[N];
    const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(TWO_PI * i / N); sin[i] = Math.sin(TWO_PI * i / N); }
    const rev = new Uint32Array(N), bits = Math.log2(N);
    for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    return (twCache[N] = { cos, sin, rev });
  }

  /** In-place radix-2 FFT. inverse=true computes the unscaled inverse. N must be a power of two. */
  D.fft = (re, im, inverse) => {
    const N = re.length, { cos, sin, rev } = twiddles(N), sgn = inverse ? 1 : -1;
    for (let i = 0; i < N; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = cos[k], wi = sgn * sin[k];
          const a = i + j, b = a + half;
          const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
  };

  D.hann = (N) => { const w = new Float64Array(N); for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(TWO_PI * i / N); return w; };

  /** Magnitude spectrum (N/2+1 bins) of N samples of x starting at `start` (zero padded outside). */
  D.magnitudeSpectrum = (x, start, N, win, out) => {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) { const j = start + i; re[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0; }
    D.fft(re, im, false);
    out = out || new Float32Array(N / 2 + 1);
    for (let k = 0; k <= N / 2; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]) * 2 / N;
    return out;
  };

  /** Averaged power spectrum (dB) of channels over [s,e). Returns Float32Array(N/2+1). */
  D.averageSpectrumDb = (ch, s, e, N) => {
    N = N || 4096;
    const win = D.hann(N), acc = new Float64Array(N / 2 + 1), tmp = new Float32Array(N / 2 + 1);
    const hop = N / 2;
    const frames = Math.max(1, Math.floor((e - s - N) / hop) + 1);
    const maxFrames = 400, stride = Math.max(1, Math.floor(frames / maxFrames));
    let cnt = 0;
    for (let f = 0; f < frames; f += stride) {
      for (const c of ch) { D.magnitudeSpectrum(c, s + f * hop, N, win, tmp); for (let k = 0; k < acc.length; k++) acc[k] += tmp[k] * tmp[k]; cnt++; }
    }
    const out = new Float32Array(acc.length);
    for (let k = 0; k < acc.length; k++) out[k] = 10 * Math.log10(Math.max(acc[k] / Math.max(1, cnt), 1e-14));
    return out;
  };

  /** Generic STFT processing. fn(re, im, frameIndex) mutates the spectrum. Returns same-length Float32Array. */
  function stftProcess(x, N, hop, fn) {
    const n = x.length, padded = n + 2 * N, win = D.hann(N);
    const acc = new Float64Array(padded), wsum = new Float64Array(padded);
    const re = new Float64Array(N), im = new Float64Array(N);
    let frame = 0;
    for (let st = 0; st + N <= padded; st += hop, frame++) {
      for (let i = 0; i < N; i++) { const j = st + i - N; re[i] = j >= 0 && j < n ? x[j] * win[i] : 0; im[i] = 0; }
      D.fft(re, im, false);
      fn(re, im, frame);
      D.fft(re, im, true);
      for (let i = 0; i < N; i++) { acc[st + i] += re[i] / N * win[i]; wsum[st + i] += win[i] * win[i]; }
    }
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) { const w = wsum[i + N]; out[i] = w > 1e-6 ? acc[i + N] / w : 0; }
    return out;
  }
  D.stftProcess = stftProcess;

  /** Learn a noise profile (mean power per bin) from [s,e). */
  D.noiseProfile = (ch, s, e, N) => {
    N = N || 2048;
    const win = D.hann(N), power = new Float64Array(N / 2 + 1), tmp = new Float32Array(N / 2 + 1), hop = N / 2;
    let cnt = 0;
    for (let st = s; st + N <= e || (cnt === 0 && st < e); st += hop) {
      for (const c of ch) { D.magnitudeSpectrum(c, st, N, win, tmp); for (let k = 0; k < power.length; k++) power[k] += tmp[k] * tmp[k]; cnt++; }
    }
    if (!cnt) throw new Error('Selection too short to learn a noise profile');
    for (let k = 0; k < power.length; k++) power[k] /= cnt;
    return { N, power: Float32Array.from(power) };
  };

  /** Spectral-subtraction noise reduction using a learned profile. */
  D.denoise = (ch, s, e, profile, p) => {
    const N = profile.N, hop = N / 4, floor = dbToLin(-Math.abs(p.reduction === undefined ? 12 : p.reduction));
    const alpha = p.sensitivity === undefined ? 3 : p.sensitivity;
    const bins = N / 2 + 1, gains = new Float64Array(bins), sm = new Float64Array(bins);
    return D.processRange(ch, s, e, (seg) => seg.map((c) => stftProcess(c, N, hop, (re, im) => {
      // Normalise like magnitudeSpectrum (x2/N) so the profile and live frames share a scale.
      const norm = (2 / N) * (2 / N);
      for (let k = 0; k < bins; k++) {
        const pw = (re[k] * re[k] + im[k] * im[k]) * norm;
        const g2 = pw > 1e-20 ? 1 - alpha * profile.power[k] / pw : 0;
        gains[k] = Math.sqrt(Math.max(floor * floor, g2));
      }
      for (let k = 0; k < bins; k++) {
        const a = gains[Math.max(0, k - 1)], b = gains[k], d = gains[Math.min(bins - 1, k + 1)];
        sm[k] = 0.25 * a + 0.5 * b + 0.25 * d;
      }
      for (let k = 0; k < bins; k++) {
        re[k] *= sm[k]; im[k] *= sm[k];
        if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
      }
    })));
  };

  /* ------------------------------------------------------------------ */
  /* Silence handling                                                    */
  /* ------------------------------------------------------------------ */
  /** Regions [start,end) where every channel stays below thresholdDb for at least minMs. */
  D.detectSilence = (ch, sr, thresholdDb, minMs, s, e) => {
    s = s || 0; e = e === undefined ? len(ch) : e;
    const thr = dbToLin(thresholdDb), minLen = Math.max(1, Math.round(minMs * 0.001 * sr));
    const regions = []; let start = -1;
    for (let i = s; i < e; i++) {
      let quiet = true;
      for (let c = 0; c < ch.length; c++) if (Math.abs(ch[c][i]) > thr) { quiet = false; break; }
      if (quiet) { if (start < 0) start = i; }
      else if (start >= 0) { if (i - start >= minLen) regions.push([start, i]); start = -1; }
    }
    if (start >= 0 && e - start >= minLen) regions.push([start, e]);
    return regions;
  };

  /** Remove leading/trailing silence, keeping padMs on each side. */
  D.trimSilence = (ch, sr, thresholdDb, padMs) => {
    const n = len(ch), thr = dbToLin(thresholdDb), pad = Math.round((padMs || 0) * 0.001 * sr);
    let a = 0, b = n;
    const loud = (i) => { for (let c = 0; c < ch.length; c++) if (Math.abs(ch[c][i]) > thr) return true; return false; };
    while (a < n && !loud(a)) a++;
    if (a === n) return D.clone(ch);
    while (b > a && !loud(b - 1)) b--;
    a = Math.max(0, a - pad); b = Math.min(n, b + pad);
    return D.slice(ch, a, b);
  };

  /** Shorten every silence longer than minMs down to keepMs (with short fades to avoid clicks). */
  D.truncateSilence = (ch, sr, thresholdDb, minMs, keepMs) => {
    const regions = D.detectSilence(ch, sr, thresholdDb, minMs);
    const keep = Math.round(keepMs * 0.001 * sr);
    let out = ch, shift = 0;
    for (const [a, b] of regions) {
      if (b - a <= keep) continue;
      const rs = a + shift + Math.floor(keep / 2), re = b + shift - Math.ceil(keep / 2);
      out = D.removeRange(out, rs, re); shift -= re - rs;
    }
    return out;
  };

  /* ------------------------------------------------------------------ */
  /* Generators                                                          */
  /* ------------------------------------------------------------------ */
  D.generateSilence = (nch, n) => D.empty(nch, n);

  D.generateTone = (nch, sr, seconds, p) => {
    const n = Math.round(seconds * sr), amp = dbToLin(p.amp === undefined ? -6 : p.amp), f = p.freq, shape = p.shape || 'sine';
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const ph = (f * i / sr) % 1;
      x[i] = amp * (shape === 'square' ? (ph < 0.5 ? 1 : -1)
        : shape === 'sawtooth' ? 2 * ph - 1
          : shape === 'triangle' ? 4 * Math.abs(ph - 0.5) - 1
            : Math.sin(TWO_PI * ph));
    }
    // 2 ms fades avoid clicks
    const fl = Math.min(Math.floor(n / 2), Math.round(0.002 * sr));
    for (let i = 0; i < fl; i++) { const g = i / fl; x[i] *= g; x[n - 1 - i] *= g; }
    return Array.from({ length: nch }, () => x.slice());
  };

  D.generateNoise = (nch, sr, seconds, p) => {
    const n = Math.round(seconds * sr), amp = dbToLin(p.amp === undefined ? -12 : p.amp), type = p.type || 'white';
    return Array.from({ length: nch }, () => {
      const x = new Float32Array(n);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, brown = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        if (type === 'pink') {
          b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
          b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
          x[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11 * amp; b6 = w * 0.115926;
        } else if (type === 'brown') {
          brown = (brown + 0.02 * w) / 1.02; x[i] = brown * 3.5 * amp;
        } else x[i] = w * amp;
      }
      return x;
    });
  };

  /* ------------------------------------------------------------------ */
  /* Waveform display helpers                                            */
  /* ------------------------------------------------------------------ */
  D.buildPeaks = (x, block) => {
    const nb = Math.ceil(x.length / block), mn = new Float32Array(nb), mx = new Float32Array(nb);
    for (let b = 0; b < nb; b++) {
      let lo = Infinity, hi = -Infinity;
      const end = Math.min(x.length, (b + 1) * block);
      for (let i = b * block; i < end; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      mn[b] = lo; mx[b] = hi;
    }
    return { block, min: mn, max: mx };
  };

  /** min/max per pixel column for [start,end). */
  D.peaksForRange = (x, pk, start, end, width) => {
    const mn = new Float32Array(width), mx = new Float32Array(width), spp = (end - start) / width;
    const useMip = pk && spp >= pk.block * 8; // coarse blocks only when error stays well under a pixel
    for (let px = 0; px < width; px++) {
      const a = Math.floor(start + px * spp);
      const b = Math.max(a + 1, Math.floor(start + (px + 1) * spp));
      let lo = Infinity, hi = -Infinity;
      if (useMip) {
        const ba = Math.floor(a / pk.block), bb = Math.min(pk.min.length - 1, Math.floor((b - 1) / pk.block));
        for (let k = ba; k <= bb; k++) { if (pk.min[k] < lo) lo = pk.min[k]; if (pk.max[k] > hi) hi = pk.max[k]; }
      } else {
        const bEnd = Math.min(b, x.length);
        for (let i = Math.max(0, a); i < bEnd; i++) { const v = x[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      }
      if (lo === Infinity) { lo = 0; hi = 0; }
      mn[px] = lo; mx[px] = hi;
    }
    return { min: mn, max: mx };
  };

  /** Nearest zero crossing (on the channel mix) to sample index i, searching +-maxDist samples. */
  D.nearestZeroCrossing = (ch, i, maxDist) => {
    const n = len(ch);
    const v = (k) => { let s = 0; for (const c of ch) s += c[k]; return s; };
    i = clamp(i, 0, n - 1);
    for (let d = 0; d <= maxDist; d++) {
      for (const k of [i - d, i + d]) {
        if (k > 0 && k < n && (v(k - 1) <= 0) !== (v(k) <= 0)) return k;
      }
    }
    return i;
  };

  return D;
});
