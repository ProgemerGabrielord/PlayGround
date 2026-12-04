/*
 * Effect registry. Each effect declares its parameters (the UI builds the dialog from them)
 * and an apply(ctx, p) that returns { channels, sampleRate?, sel? } without mutating ctx.
 *   ctx = { channels, sampleRate, start, end, state }
 * start/end are the already-resolved range (whole document when nothing is selected),
 * unless the effect has scope:'doc'.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./dsp.js'));
  else root.Effects = factory(root.DSP);
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  const num = (key, label, min, max, value, o) => Object.assign({ type: 'number', key, label, min, max, value, step: (max - min) > 50 ? 1 : 0.01 }, o);
  const sel = (key, label, options, value) => ({ type: 'select', key, label, options, value });
  const chk = (key, label, value) => ({ type: 'check', key, label, value });
  const FADE = D.FADE_SHAPES.map((s) => [s, { linear: 'Linear', smooth: 'Smooth (S-curve)', quadratic: 'Quadratic', sqrt: 'Square root', exp: 'Exponential' }[s]]);
  const pct = (x) => x / 100;

  const list = [];
  const add = (e) => { e.preview = e.preview !== false; list.push(e); return e; };
  const wrap = (ctx, channels) => ({ channels });

  /* ---------------- Amplitude ---------------- */
  add({ id: 'gain', group: 'Amplitude', name: 'Amplify / Gain…', params: [num('db', 'Gain', -60, 40, 3, { unit: 'dB', step: 0.1 })],
    apply: (c, p) => wrap(c, D.gain(c.channels, c.start, c.end, p.db)) });
  add({ id: 'normalize', group: 'Amplitude', name: 'Normalize…', params: [
    num('target', 'Target level', -60, 0, -1, { unit: 'dB', step: 0.1 }),
    sel('mode', 'Measure', [['peak', 'Peak'], ['rms', 'RMS (average loudness)']], 'peak'),
    chk('perChannel', 'Normalize channels independently', false)],
    apply: (c, p) => wrap(c, D.normalize(c.channels, c.start, c.end, p.target, { mode: p.mode, perChannel: p.perChannel })) });
  add({ id: 'fadeIn', group: 'Amplitude', name: 'Fade In…', params: [sel('shape', 'Curve', FADE, 'smooth')],
    apply: (c, p) => wrap(c, D.fade(c.channels, c.start, c.end, 'in', p.shape)) });
  add({ id: 'fadeOut', group: 'Amplitude', name: 'Fade Out…', params: [sel('shape', 'Curve', FADE, 'smooth')],
    apply: (c, p) => wrap(c, D.fade(c.channels, c.start, c.end, 'out', p.shape)) });
  add({ id: 'invert', group: 'Amplitude', name: 'Invert (flip polarity)', params: [], apply: (c) => wrap(c, D.invert(c.channels, c.start, c.end)) });
  add({ id: 'removeDC', group: 'Amplitude', name: 'Remove DC offset', params: [], apply: (c) => wrap(c, D.removeDC(c.channels, c.start, c.end)) });
  add({ id: 'pan', group: 'Amplitude', name: 'Stereo Balance…', params: [num('pan', 'Balance (L ← → R)', -100, 100, 0, { unit: '%', step: 1 })],
    apply: (c, p) => { if (c.channels.length !== 2) throw new Error('Balance needs a stereo file'); return wrap(c, D.pan(c.channels, c.start, c.end, pct(p.pan))); } });

  /* ---------------- Dynamics ---------------- */
  add({ id: 'compressor', group: 'Dynamics', name: 'Compressor…', params: [
    num('threshold', 'Threshold', -60, 0, -18, { unit: 'dB', step: 0.5 }), num('ratio', 'Ratio', 1, 20, 3, { unit: ':1', step: 0.1 }),
    num('attack', 'Attack', 0.1, 200, 10, { unit: 'ms', log: true, step: 0.1 }), num('release', 'Release', 10, 2000, 150, { unit: 'ms', log: true, step: 1 }),
    num('knee', 'Knee', 0, 24, 6, { unit: 'dB', step: 0.5 }), num('makeup', 'Make-up gain', 0, 24, 3, { unit: 'dB', step: 0.5 })],
    apply: (c, p) => wrap(c, D.compressor(c.channels, c.sampleRate, c.start, c.end, p)) });
  add({ id: 'limiter', group: 'Dynamics', name: 'Limiter…', params: [
    num('ceiling', 'Ceiling', -20, 0, -1, { unit: 'dB', step: 0.1 }), num('release', 'Release', 5, 500, 80, { unit: 'ms', step: 1 }),
    num('lookahead', 'Look-ahead', 1, 20, 5, { unit: 'ms', step: 0.5 })],
    apply: (c, p) => wrap(c, D.limiter(c.channels, c.sampleRate, c.start, c.end, p)) });
  add({ id: 'gate', group: 'Dynamics', name: 'Noise Gate…', params: [
    num('threshold', 'Threshold', -90, -5, -45, { unit: 'dB', step: 0.5 }), num('attack', 'Attack', 0.1, 100, 2, { unit: 'ms', log: true, step: 0.1 }),
    num('hold', 'Hold', 0, 500, 40, { unit: 'ms', step: 1 }), num('release', 'Release', 5, 1000, 80, { unit: 'ms', log: true, step: 1 }),
    num('reduction', 'Reduction when closed', 0, 90, 60, { unit: 'dB', step: 1 })],
    apply: (c, p) => wrap(c, D.gate(c.channels, c.sampleRate, c.start, c.end, p)) });

  /* ---------------- Filters & EQ ---------------- */
  const SLOPES = [[1, '12 dB/oct'], [2, '24 dB/oct'], [4, '48 dB/oct']];
  const fil = (type, name, defF, hasSlope, hasQ, defQ) => add({ id: type, group: 'Filters & EQ', name, params: [
    num('freq', 'Frequency', 20, 20000, defF, { unit: 'Hz', log: true, step: 1 }),
    ...(hasSlope ? [sel('slope', 'Slope', SLOPES, 2)] : []),
    ...(hasQ ? [num('q', 'Q (narrowness)', 0.3, 30, defQ, { step: 0.1, log: true })] : [])],
    apply: (c, p) => wrap(c, D.filter(c.channels, c.sampleRate, c.start, c.end, type, p.freq, p.q, +p.slope || 1)) });
  fil('lowpass', 'Low-pass Filter…', 8000, true, false);
  fil('highpass', 'High-pass Filter…', 80, true, false);
  fil('bandpass', 'Band-pass Filter…', 1000, false, true, 1);
  fil('notch', 'Notch Filter…', 50, false, true, 10);
  add({ id: 'eq', group: 'Filters & EQ', name: 'Parametric EQ (4 band)…', params: [
    num('lsF', 'Low shelf — frequency', 20, 1000, 100, { unit: 'Hz', log: true, step: 1 }), num('lsG', 'Low shelf — gain', -18, 18, 0, { unit: 'dB', step: 0.1 }),
    num('m1F', 'Mid 1 — frequency', 100, 5000, 400, { unit: 'Hz', log: true, step: 1 }), num('m1G', 'Mid 1 — gain', -18, 18, 0, { unit: 'dB', step: 0.1 }), num('m1Q', 'Mid 1 — Q', 0.3, 10, 1, { step: 0.1 }),
    num('m2F', 'Mid 2 — frequency', 500, 12000, 2500, { unit: 'Hz', log: true, step: 1 }), num('m2G', 'Mid 2 — gain', -18, 18, 0, { unit: 'dB', step: 0.1 }), num('m2Q', 'Mid 2 — Q', 0.3, 10, 1, { step: 0.1 }),
    num('hsF', 'High shelf — frequency', 2000, 18000, 8000, { unit: 'Hz', log: true, step: 1 }), num('hsG', 'High shelf — gain', -18, 18, 0, { unit: 'dB', step: 0.1 })],
    apply: (c, p) => wrap(c, D.eq(c.channels, c.sampleRate, c.start, c.end, [
      { type: 'lowshelf', f: p.lsF, q: 0.7071, gain: p.lsG }, { type: 'peaking', f: p.m1F, q: p.m1Q, gain: p.m1G },
      { type: 'peaking', f: p.m2F, q: p.m2Q, gain: p.m2G }, { type: 'highshelf', f: p.hsF, q: 0.7071, gain: p.hsG }])) });

  /* ---------------- Time & Pitch ---------------- */
  add({ id: 'speed', group: 'Time & Pitch', name: 'Change Speed (and pitch)…', params: [num('factor', 'Speed', 0.25, 4, 1.25, { unit: '×', step: 0.01, log: true })],
    apply: (c, p) => wrap(c, D.speed(c.channels, c.start, c.end, p.factor)) });
  add({ id: 'stretch', group: 'Time & Pitch', name: 'Change Tempo (keep pitch)…', params: [num('tempo', 'Tempo', 25, 400, 125, { unit: '%', step: 1, log: true })],
    apply: (c, p) => wrap(c, D.timeStretch(c.channels, c.sampleRate, c.start, c.end, 100 / p.tempo)) });
  add({ id: 'pitch', group: 'Time & Pitch', name: 'Change Pitch (keep tempo)…', params: [num('semitones', 'Shift', -24, 24, 2, { unit: 'semitones', step: 0.1 })],
    apply: (c, p) => wrap(c, D.pitchShift(c.channels, c.sampleRate, c.start, c.end, p.semitones)) });
  add({ id: 'reverse', group: 'Time & Pitch', name: 'Reverse', params: [], apply: (c) => wrap(c, D.reverse(c.channels, c.start, c.end)) });

  /* ---------------- Space & Modulation ---------------- */
  add({ id: 'echo', group: 'Space & Modulation', name: 'Echo / Delay…', params: [
    num('delay', 'Delay', 10, 2000, 350, { unit: 'ms', log: true, step: 1 }), num('feedback', 'Feedback', 0, 95, 40, { unit: '%', step: 1 }),
    num('mix', 'Echo level', 0, 100, 50, { unit: '%', step: 1 }), num('damping', 'Darken repeats (low-pass)', 0, 12000, 0, { unit: 'Hz (0 = off)', step: 50 }),
    num('tail', 'Extra tail at end of file', 0, 10, 2, { unit: 's', step: 0.1 })],
    apply: (c, p) => wrap(c, D.echo(c.channels, c.sampleRate, c.start, c.end, { delay: p.delay, feedback: pct(p.feedback), mix: pct(p.mix), damping: p.damping, tail: p.tail })) });
  add({ id: 'reverb', group: 'Space & Modulation', name: 'Reverb…', params: [
    num('room', 'Room size', 0, 100, 70, { unit: '%', step: 1 }), num('damping', 'Damping', 0, 100, 50, { unit: '%', step: 1 }),
    num('wet', 'Wet', 0, 100, 30, { unit: '%', step: 1 }), num('dry', 'Dry', 0, 100, 80, { unit: '%', step: 1 }),
    num('width', 'Stereo width', 0, 100, 100, { unit: '%', step: 1 }), num('predelay', 'Pre-delay', 0, 200, 20, { unit: 'ms', step: 1 }),
    num('tail', 'Extra tail at end of file', 0, 10, 2.5, { unit: 's', step: 0.1 })],
    apply: (c, p) => wrap(c, D.reverb(c.channels, c.sampleRate, c.start, c.end, { room: pct(p.room), damping: pct(p.damping), wet: pct(p.wet), dry: pct(p.dry), width: pct(p.width), predelay: p.predelay, tail: p.tail })) });
  add({ id: 'chorus', group: 'Space & Modulation', name: 'Chorus…', params: [
    num('rate', 'Rate', 0.05, 5, 0.8, { unit: 'Hz', log: true }), num('depth', 'Depth', 0.5, 10, 4, { unit: 'ms', step: 0.1 }),
    num('delay', 'Base delay', 5, 40, 20, { unit: 'ms', step: 0.5 }), num('mix', 'Mix', 0, 100, 50, { unit: '%', step: 1 })],
    apply: (c, p) => wrap(c, D.modDelay(c.channels, c.sampleRate, c.start, c.end, { rate: p.rate, depth: p.depth, delay: p.delay, feedback: 0, mix: pct(p.mix) })) });
  add({ id: 'flanger', group: 'Space & Modulation', name: 'Flanger…', params: [
    num('rate', 'Rate', 0.05, 5, 0.25, { unit: 'Hz', log: true }), num('depth', 'Depth', 0.2, 8, 3, { unit: 'ms', step: 0.1 }),
    num('delay', 'Base delay', 0.2, 10, 1, { unit: 'ms', step: 0.1 }), num('feedback', 'Feedback', -95, 95, 60, { unit: '%', step: 1 }),
    num('mix', 'Mix', 0, 100, 50, { unit: '%', step: 1 })],
    apply: (c, p) => wrap(c, D.modDelay(c.channels, c.sampleRate, c.start, c.end, { rate: p.rate, depth: p.depth, delay: p.delay, feedback: pct(p.feedback), mix: pct(p.mix) })) });
  add({ id: 'distortion', group: 'Space & Modulation', name: 'Distortion…', params: [
    num('drive', 'Drive', 0, 48, 12, { unit: 'dB', step: 0.5 }), sel('mode', 'Type', [['soft', 'Soft clip (tube-ish)'], ['hard', 'Hard clip'], ['fold', 'Wave folder']], 'soft'),
    num('mix', 'Mix', 0, 100, 100, { unit: '%', step: 1 }), num('output', 'Output', -30, 6, -3, { unit: 'dB', step: 0.5 })],
    apply: (c, p) => wrap(c, D.distortion(c.channels, c.start, c.end, { drive: p.drive, mode: p.mode, mix: pct(p.mix), output: p.output })) });

  /* ---------------- Noise & Repair ---------------- */
  add({ id: 'denoise', group: 'Noise & Repair', name: 'Noise Reduction…', needsProfile: true, params: [
    num('reduction', 'Noise reduction', 0, 60, 24, { unit: 'dB', step: 1 }), num('sensitivity', 'Sensitivity', 0.5, 6, 3, { step: 0.1 })],
    apply: (c, p) => {
      const prof = c.state && c.state.noiseProfile;
      if (!prof) throw new Error('Learn a noise profile first: select a section of pure noise, then use Effect ▸ Noise & Repair ▸ Learn Noise Profile.');
      return wrap(c, D.denoise(c.channels, c.start, c.end, prof, p));
    } });
  add({ id: 'trimSilence', group: 'Noise & Repair', name: 'Trim Leading/Trailing Silence…', scope: 'doc', preview: false, params: [
    num('threshold', 'Silence threshold', -90, -10, -50, { unit: 'dB', step: 1 }), num('pad', 'Keep padding', 0, 2000, 50, { unit: 'ms', step: 10 })],
    apply: (c, p) => wrap(c, D.trimSilence(c.channels, c.sampleRate, p.threshold, p.pad)) });
  add({ id: 'truncateSilence', group: 'Noise & Repair', name: 'Truncate Silence…', scope: 'doc', preview: false, params: [
    num('threshold', 'Silence threshold', -90, -10, -50, { unit: 'dB', step: 1 }), num('minMs', 'Only if longer than', 50, 5000, 400, { unit: 'ms', step: 10 }),
    num('keepMs', 'Shorten to', 0, 2000, 150, { unit: 'ms', step: 10 })],
    apply: (c, p) => wrap(c, D.truncateSilence(c.channels, c.sampleRate, p.threshold, p.minMs, Math.min(p.keepMs, p.minMs))) });

  /* ---------------- Channels & Format (whole document) ---------------- */
  add({ id: 'toMono', group: 'Channels & Format', name: 'Mix Down to Mono', scope: 'doc', params: [], apply: (c) => wrap(c, D.toMono(c.channels)) });
  add({ id: 'toStereo', group: 'Channels & Format', name: 'Mono → Stereo', scope: 'doc', params: [], apply: (c) => wrap(c, D.toStereo(c.channels)) });
  add({ id: 'swap', group: 'Channels & Format', name: 'Swap Left/Right', scope: 'doc', params: [], apply: (c) => wrap(c, D.swapChannels(c.channels)) });
  add({ id: 'resample', group: 'Channels & Format', name: 'Resample (change sample rate)…', scope: 'doc', preview: false, params: [
    sel('rate', 'New sample rate', [8000, 11025, 16000, 22050, 32000, 44100, 48000, 88200, 96000].map((r) => [r, r + ' Hz']), 44100)],
    apply: (c, p) => ({ channels: D.resample(c.channels, c.sampleRate, +p.rate), sampleRate: +p.rate }) });

  /* ---------------- Generate (inserts at cursor / replaces selection) ---------------- */
  const gen = (id, name, params, make) => add({ id, group: 'Generate', name, gen: true, params, apply: (c, p) => {
    const nch = c.channels.length || 2, sr = c.sampleRate;
    const clip = make(nch, sr, p);
    const ch = c.channels.length ? D.replaceRange(c.channels, c.start, c.end, clip) : clip;
    return { channels: ch, sel: [c.start, c.start + D.length(clip)] };
  } });
  gen('genSilence', 'Silence…', [num('seconds', 'Duration', 0.01, 600, 1, { unit: 's', step: 0.01 })], (n, sr, p) => D.generateSilence(n, Math.round(p.seconds * sr)));
  gen('genTone', 'Tone…', [
    sel('shape', 'Waveform', [['sine', 'Sine'], ['square', 'Square'], ['sawtooth', 'Sawtooth'], ['triangle', 'Triangle']], 'sine'),
    num('freq', 'Frequency', 20, 20000, 440, { unit: 'Hz', log: true, step: 1 }), num('amp', 'Amplitude', -60, 0, -6, { unit: 'dB', step: 0.5 }),
    num('seconds', 'Duration', 0.01, 600, 3, { unit: 's', step: 0.01 })], (n, sr, p) => D.generateTone(n, sr, p.seconds, p));
  gen('genNoise', 'Noise…', [
    sel('type', 'Colour', [['white', 'White'], ['pink', 'Pink'], ['brown', 'Brown']], 'white'),
    num('amp', 'Amplitude', -60, 0, -12, { unit: 'dB', step: 0.5 }), num('seconds', 'Duration', 0.01, 600, 3, { unit: 's', step: 0.01 })],
    (n, sr, p) => D.generateNoise(n, sr, p.seconds, p));

  /* ---------------- helpers ---------------- */
  function defaults(effect) { const o = {}; for (const p of effect.params) o[p.key] = p.value; return o; }

  /** Resolve the working range and run the effect. Returns the effect's result (never mutates input). */
  function run(effect, doc, selection, params, state) {
    const total = D.length(doc.channels);
    let start = selection.start, end = selection.end;
    if (effect.scope === 'doc') { start = 0; end = total; }
    else if (effect.gen) { /* start/end = cursor or selection */ }
    else if (start === end) { start = 0; end = total; }
    if (!doc.channels.length && !effect.gen) throw new Error('Nothing to process – open or record some audio first.');
    return effect.apply({ channels: doc.channels, sampleRate: doc.sampleRate, start, end, state }, params);
  }

  const byId = (id) => list.find((e) => e.id === id);
  const groups = () => [...new Set(list.map((e) => e.group))];
  return { list, byId, groups, defaults, run };
});
