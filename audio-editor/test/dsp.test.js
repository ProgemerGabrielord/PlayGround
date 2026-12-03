const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../js/dsp.js');
const W = require('../js/wav.js');

const SR = 44100;
const sine = (f, sec, amp = 0.5, sr = SR) => {
  const x = new Float32Array(Math.round(sec * sr));
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin(2 * Math.PI * f * i / sr);
  return x;
};
const approx = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} expected ${b} ±${tol}, got ${a}`);
const noNaN = (ch) => ch.every((c) => c.every(Number.isFinite));
/** dominant frequency (Hz) of x via FFT */
const domFreq = (x, sr = SR) => {
  const N = 8192, win = D.hann(N), mag = D.magnitudeSpectrum(x, Math.max(0, (x.length - N) >> 1), N, win);
  let k = 0; for (let i = 1; i < mag.length; i++) if (mag[i] > mag[k]) k = i;
  return k * sr / N;
};

test('WAV round trip 16/24/32f', () => {
  const ch = [sine(440, 0.1), sine(660, 0.1, 0.3)];
  for (const bits of [16, 24, 32]) {
    const out = W.decode(W.encode(ch, SR, { bitDepth: bits, dither: false }));
    assert.equal(out.sampleRate, SR); assert.equal(out.channels.length, 2); assert.equal(out.channels[0].length, ch[0].length);
    let maxErr = 0;
    for (let c = 0; c < 2; c++) for (let i = 0; i < ch[c].length; i++) maxErr = Math.max(maxErr, Math.abs(out.channels[c][i] - ch[c][i]));
    assert.ok(maxErr < (bits === 16 ? 1e-4 : bits === 24 ? 1e-6 : 1e-9), `bits ${bits} err ${maxErr}`);
  }
});

test('WAV decode rejects garbage', () => {
  assert.throws(() => W.decode(new ArrayBuffer(10)));
});

test('edit primitives: remove/insert/mix/replace/silence/reverse', () => {
  const a = [Float32Array.from([1, 2, 3, 4, 5, 6])];
  assert.deepEqual([...D.removeRange(a, 2, 4)[0]], [1, 2, 5, 6]);
  assert.deepEqual([...D.insertAt(a, 3, [Float32Array.from([9, 9])])[0]], [1, 2, 3, 9, 9, 4, 5, 6]);
  assert.deepEqual([...D.mixAt(a, 4, [Float32Array.from([10, 10, 10])])[0]], [1, 2, 3, 4, 15, 16, 10]);
  assert.deepEqual([...D.silence(a, 1, 3)[0]], [1, 0, 0, 4, 5, 6]);
  assert.deepEqual([...D.reverse(a, 1, 5)[0]], [1, 5, 4, 3, 2, 6]);
  assert.deepEqual([...a[0]], [1, 2, 3, 4, 5, 6], 'input must not be mutated');
});

test('channel matching: mono clip into stereo doc and back', () => {
  const st = [new Float32Array(4), new Float32Array(4)];
  const out = D.insertAt(st, 2, [Float32Array.from([1, 1])]);
  assert.equal(out.length, 2); assert.equal(out[1].length, 6); assert.equal(out[1][2], 1);
  const mono = D.mixAt([new Float32Array(2)], 0, [Float32Array.from([1, 1]), Float32Array.from([3, 3])]);
  assert.equal(mono[0][0], 2);
});

test('gain / normalize / DC removal / pan / fades', () => {
  const x = [sine(440, 0.2, 0.25)];
  approx(D.peak(D.gain(x, 0, x[0].length, 6.0206)), 0.5, 0.01, 'gain +6dB');
  approx(D.peak(D.normalize(x, 0, x[0].length, -1)), D.dbToLin(-1), 1e-3, 'normalize');
  const dc = [x[0].map((v) => v + 0.2)];
  approx(D.stats(D.removeDC(dc, 0, dc[0].length), SR).per[0].dc, 0, 1e-6, 'dc');
  const st = [new Float32Array(100).fill(1), new Float32Array(100).fill(1)];
  const pr = D.pan(st, 0, 100, 1);   // hard right: left muted, right untouched
  approx(pr[0][0], 0, 1e-6); approx(pr[1][0], 1, 1e-6);
  const pl = D.pan(st, 0, 100, -1);  // hard left
  approx(pl[0][0], 1, 1e-6); approx(pl[1][0], 0, 1e-6);
  const pc = D.pan(st, 0, 100, 0); approx(pc[0][0], 1, 1e-6); approx(pc[1][0], 1, 1e-6);
  const f = D.fade([new Float32Array(1000).fill(1)], 0, 1000, 'in', 'linear')[0];
  approx(f[0], 0, 1e-6); approx(f[999], 1, 1e-6); approx(f[500], 0.5, 0.01);
  const fo = D.fade([new Float32Array(1000).fill(1)], 0, 1000, 'out', 'smooth')[0];
  approx(fo[0], 1, 1e-6); approx(fo[999], 0, 1e-6);
});

test('FFT finds the right bin and inverse restores signal', () => {
  const N = 1024, re = new Float64Array(N), im = new Float64Array(N), orig = new Float64Array(N);
  for (let i = 0; i < N; i++) orig[i] = re[i] = Math.sin(2 * Math.PI * 64 * i / N) + 0.3 * Math.cos(2 * Math.PI * 10 * i / N);
  D.fft(re, im, false);
  const mag = (k) => Math.hypot(re[k], im[k]);
  approx(mag(64), N / 2, 1e-6); approx(mag(10), 0.3 * N / 2, 1e-6);
  D.fft(re, im, true);
  for (let i = 0; i < N; i += 97) approx(re[i] / N, orig[i], 1e-9);
});

test('filters: low-pass kills highs, high-pass kills lows', () => {
  const hiTone = sine(8000, 1, 0.4);
  const mix = [sine(200, 1, 0.4).map((v, i) => v + hiTone[i])];
  const lp = D.filter(mix, SR, 0, mix[0].length, 'lowpass', 1000, 0.7071, 2);
  const hp = D.filter(mix, SR, 0, mix[0].length, 'highpass', 1000, 0.7071, 2);
  approx(domFreq(lp[0]), 200, 6, 'lp dominant'); approx(domFreq(hp[0]), 8000, 6, 'hp dominant');
  // 24 dB/oct: 8k through a 1k LP should be ~ -70 dB or lower relative
  const hi = D.filter([sine(8000, 0.5, 1)], SR, 0, 22050, 'lowpass', 1000, 0.7071, 2);
  assert.ok(D.peak(hi, 5000) < 0.005, 'steep rolloff');
  const notch = D.filter([sine(1000, 0.5, 1)], SR, 0, 22050, 'notch', 1000, 10, 1);
  assert.ok(D.peak(notch, 8000) < 0.02, 'notch');
});

test('EQ boost changes gain at target frequency', () => {
  const x = [sine(1000, 0.5, 0.1)];
  const out = D.eq(x, SR, 0, x[0].length, [{ type: 'peaking', f: 1000, q: 1, gain: 12 }]);
  approx(D.linToDb(D.peak(out, 10000) / 0.1), 12, 0.3, 'peaking +12dB');
});

test('compressor reduces loud peaks', () => {
  const x = [sine(440, 1, 0.9)];
  const out = D.compressor(x, SR, 0, x[0].length, { threshold: -20, ratio: 4, attack: 1, release: 50, knee: 0, makeup: 0 });
  const expectedDb = -20 + (D.linToDb(0.9) + 20) / 4; // steady state
  approx(D.linToDb(D.peak(out, 20000)), expectedDb, 0.6, 'steady state level');
  const quiet = [sine(440, 0.5, 0.01)];
  approx(D.peak(D.compressor(quiet, SR, 0, quiet[0].length, { threshold: -20, ratio: 4, attack: 1, release: 50, knee: 0, makeup: 0 })), 0.01, 1e-4, 'below threshold untouched');
});

test('limiter never exceeds ceiling', () => {
  const x = [sine(220, 1, 1.0).map((v, i) => (i > 20000 && i < 20400 ? v * 3 : v))];
  const out = D.limiter(x, SR, 0, x[0].length, { ceiling: -3, release: 50, lookahead: 5 });
  assert.ok(D.peak(out) <= D.dbToLin(-3) + 1e-6, 'peak ' + D.peak(out));
  assert.ok(noNaN(out));
});

test('gate silences quiet parts only', () => {
  const x = [new Float32Array(SR)];
  x[0].set(sine(440, 0.5, 0.5), 0);
  for (let i = SR / 2; i < SR; i++) x[0][i] = 0.001 * Math.sin(i);
  const out = D.gate(x, SR, 0, SR, { threshold: -40, attack: 1, release: 20, hold: 10, reduction: 80 });
  assert.ok(D.peak(out, 2000, 20000) > 0.4); assert.ok(D.peak(out, 30000) < 1e-4);
});

test('echo repeats at the right delay; tail extends only at end of file', () => {
  const imp = [new Float32Array(SR)]; imp[0][0] = 1;
  const out = D.echo(imp, SR, 0, SR, { delay: 100, feedback: 0.5, mix: 1, tail: 1 });
  assert.equal(out[0].length, 2 * SR);
  const d = Math.round(0.1 * SR);
  approx(out[0][d], 1, 1e-6); approx(out[0][2 * d], 0.5, 1e-6); approx(out[0][3 * d], 0.25, 1e-6);
  const mid = D.echo(imp, SR, 0, SR / 2, { delay: 100, feedback: 0.5, mix: 1, tail: 1 });
  assert.equal(mid[0].length, SR, 'no tail when range does not reach end');
});

test('reverb produces a decaying tail, finite output', () => {
  const imp = [new Float32Array(SR / 2)]; imp[0][0] = 1;
  const out = D.reverb(imp, SR, 0, SR / 2, { room: 0.7, damping: 0.5, wet: 0.5, dry: 0.5, width: 1, predelay: 0, tail: 2 });
  assert.ok(noNaN(out)); assert.equal(out[0].length, SR / 2 + 2 * SR);
  const e1 = D.rms(out, 2000, 12000), e2 = D.rms(out, SR, SR + 10000);
  assert.ok(e1 > 0 && e2 < e1, `decay ${e1} -> ${e2}`);
});

test('chorus/flanger/distortion stay finite and bounded', () => {
  const x = [sine(440, 0.5, 0.8)];
  for (const out of [
    D.modDelay(x, SR, 0, x[0].length, { rate: 1, depth: 3, delay: 15, feedback: 0, mix: 0.5 }),
    D.modDelay(x, SR, 0, x[0].length, { rate: 0.3, depth: 2, delay: 2, feedback: 0.6, mix: 0.5 }),
    D.distortion(x, 0, x[0].length, { drive: 20, mode: 'soft', mix: 1, output: 0 }),
    D.distortion(x, 0, x[0].length, { drive: 12, mode: 'hard', mix: 1, output: 0 }),
    D.distortion(x, 0, x[0].length, { drive: 12, mode: 'fold', mix: 1, output: 0 }),
  ]) { assert.ok(noNaN(out)); assert.ok(D.peak(out) <= 2.0); }
});

test('resample changes length and preserves pitch', () => {
  const x = [sine(1000, 1, 0.5)];
  const down = D.resample(x, SR, 22050);
  assert.equal(down[0].length, 22050);
  approx(domFreq(down[0], 22050), 1000, 6, 'pitch after downsample');
  const up = D.resample(x, SR, 96000);
  approx(domFreq(up[0], 96000), 1000, 6, 'pitch after upsample');
});

test('speed (varispeed) changes length and pitch', () => {
  const x = [sine(500, 1, 0.5)];
  const out = D.speed(x, 0, x[0].length, 2);
  assert.equal(out[0].length, Math.round(SR / 2));
  approx(domFreq(out[0]), 1000, 8);
});

test('time stretch changes length but preserves pitch', () => {
  const x = [sine(440, 2, 0.5)];
  for (const r of [0.5, 1.5, 2]) {
    const out = D.timeStretch(x, SR, 0, x[0].length, r);
    assert.equal(out[0].length, Math.round(x[0].length * r));
    approx(domFreq(out[0]), 440, 8, 'pitch @ ratio ' + r);
    assert.ok(D.rms(out) > 0.3, 'energy preserved @ ' + r);
  }
});

test('pitch shift moves pitch but preserves duration', () => {
  const x = [sine(440, 2, 0.5)];
  const up = D.pitchShift(x, SR, 0, x[0].length, 12);
  assert.equal(up[0].length, x[0].length);
  approx(domFreq(up[0]), 880, 14, '+12 st');
  const down = D.pitchShift(x, SR, 0, x[0].length, -12);
  approx(domFreq(down[0]), 220, 8, '-12 st');
});

test('noise reduction lowers noise floor and keeps the signal', () => {
  const n = SR * 2, noise = new Float32Array(n), sig = sine(1000, 2, 0.5);
  let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (let i = 0; i < n; i++) noise[i] = rnd() * 0.05;
  const x = [noise.map((v, i) => v + (i > SR ? sig[i] : 0))];
  const profile = D.noiseProfile(x, 0, SR / 2);
  const out = D.denoise(x, 0, n, profile, { reduction: 24, sensitivity: 3 });
  const before = D.rms(x, 0, SR / 2), after = D.rms(out, 0, SR / 2);
  assert.ok(D.linToDb(after / before) < -10, `noise reduced by ${D.linToDb(after / before).toFixed(1)} dB`);
  const sigBefore = D.rms(x, SR + 5000, SR + 30000), sigAfter = D.rms(out, SR + 5000, SR + 30000);
  assert.ok(Math.abs(D.linToDb(sigAfter / sigBefore)) < 1.5, 'signal preserved');
  assert.equal(out[0].length, n);
});

test('silence detection, trim and truncate', () => {
  const sec = (s) => new Float32Array(Math.round(s * SR));
  const tone = sine(440, 0.5, 0.5);
  const parts = [sec(0.5), tone, sec(1), tone, sec(0.5)];
  const total = parts.reduce((a, p) => a + p.length, 0), x = new Float32Array(total);
  let o = 0; for (const p of parts) { x.set(p, o); o += p.length; }
  const ch = [x];
  const regs = D.detectSilence(ch, SR, -60, 100);
  assert.equal(regs.length, 3);
  const trimmed = D.trimSilence(ch, SR, -60, 0);
  // a sine starts/ends at ~0, so a few samples at the edges legitimately fall under -60 dB
  assert.ok(Math.abs(D.length(trimmed) - (tone.length * 2 + SR)) < 80, 'trim len ' + D.length(trimmed));
  const trunc = D.truncateSilence(ch, SR, -60, 200, 100);
  const expected = tone.length * 2 + 3 * Math.round(0.1 * SR) - 0; // leading+gap+trailing each keep 100ms
  assert.ok(Math.abs(D.length(trunc) - expected) < 5, `len ${D.length(trunc)} vs ${expected}`);
});

test('generators', () => {
  const t = D.generateTone(2, SR, 1, { freq: 1000, shape: 'sine', amp: -6 });
  assert.equal(t.length, 2); approx(D.peak(t), D.dbToLin(-6), 0.01);
  approx(domFreq(t[0]), 1000, 6);
  for (const type of ['white', 'pink', 'brown']) { const nz = D.generateNoise(1, SR, 0.5, { type, amp: -12 }); assert.ok(noNaN(nz)); assert.ok(D.peak(nz) > 0.01); }
  assert.equal(D.length(D.generateSilence(2, 100)), 100);
});

test('peaks mip-map agrees with brute force', () => {
  const x = sine(50, 20, 0.7), pk = D.buildPeaks(x, 256); // spp ~2940 => mip path is used
  const a = D.peaksForRange(x, pk, 0, x.length, 300), b = D.peaksForRange(x, null, 0, x.length, 300);
  for (let i = 0; i < 300; i++) { approx(a.max[i], b.max[i], 0.02); approx(a.min[i], b.min[i], 0.02); }
});

test('zero-crossing snap', () => {
  const x = [sine(100, 0.1, 0.5)];
  const k = D.nearestZeroCrossing(x, 100, 400);
  assert.ok(Math.abs(x[0][k]) < 0.1);
});

test('stats report clipping and peak', () => {
  const x = [Float32Array.from([0, 1, -1, 0.5])];
  const s = D.stats(x, SR);
  assert.equal(s.clipped, 2); assert.equal(s.peak, 1);
});
