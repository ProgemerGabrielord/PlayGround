const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../js/dsp.js');
const E = require('../js/effects.js');

const SR = 22050;
const mkDoc = (nch = 2) => {
  const ch = Array.from({ length: nch }, (_, c) => { const x = new Float32Array(SR); for (let i = 0; i < x.length; i++) x[i] = 0.4 * Math.sin(2 * Math.PI * (300 + 100 * c) * i / SR) + (i % 5000 < 200 ? 0.2 : 0); return x; });
  return { channels: ch, sampleRate: SR };
};

test('every effect runs with default params on stereo & mono, gives finite output, never mutates input', () => {
  for (const nch of [1, 2]) {
    for (const eff of E.list) {
      if (eff.id === 'pan' && nch === 1) continue; // balance is stereo-only by design
      const doc = mkDoc(nch), before = doc.channels.map((c) => c.slice());
      const state = { noiseProfile: D.noiseProfile(doc.channels, 0, 4096) };
      const sel = eff.gen ? { start: 100, end: 100 } : { start: 2000, end: 12000 };
      let res;
      try { res = E.run(eff, doc, sel, E.defaults(eff), state); }
      catch (err) { assert.fail(`${eff.id} (${nch}ch) threw: ${err.message}`); }
      assert.ok(res.channels.length >= 1, eff.id);
      assert.ok(res.channels.every((c) => c.every(Number.isFinite)), `${eff.id} produced NaN/Inf`);
      doc.channels.forEach((c, i) => assert.deepEqual(c, before[i], `${eff.id} mutated its input`));
    }
  }
});

test('whole-document fallback when there is no selection', () => {
  const doc = mkDoc(1), g = E.byId('gain');
  const r = E.run(g, doc, { start: 500, end: 500 }, { db: -6.0206 }, {});
  assert.ok(Math.abs(D.peak(r.channels) - D.peak(doc.channels) / 2) < 1e-3);
});

test('length-changing effects change length as documented', () => {
  const doc = mkDoc(1);
  const n = doc.channels[0].length, sel = { start: 0, end: n };
  assert.equal(D.length(E.run(E.byId('speed'), doc, sel, { factor: 2 }, {}).channels), Math.round(n / 2));
  assert.equal(D.length(E.run(E.byId('stretch'), doc, sel, { tempo: 50 }, {}).channels), n * 2);
  assert.equal(D.length(E.run(E.byId('pitch'), doc, sel, { semitones: 5 }, {}).channels), n);
  const gs = E.run(E.byId('genSilence'), doc, { start: 100, end: 100 }, { seconds: 0.5 }, {});
  assert.equal(D.length(gs.channels), n + Math.round(0.5 * SR)); assert.deepEqual(gs.sel, [100, 100 + Math.round(0.5 * SR)]);
});

test('generate into an empty document works', () => {
  const r = E.run(E.byId('genTone'), { channels: [], sampleRate: 44100 }, { start: 0, end: 0 }, E.defaults(E.byId('genTone')), {});
  assert.equal(r.channels.length, 2); assert.equal(D.length(r.channels), 44100 * 3);
});

test('resample returns the new sample rate', () => {
  const r = E.run(E.byId('resample'), mkDoc(1), { start: 0, end: 0 }, { rate: 11025 }, {});
  assert.equal(r.sampleRate, 11025); assert.equal(D.length(r.channels), SR / 2);
});

test('denoise without a profile explains what to do; balance on mono explains too', () => {
  assert.throws(() => E.run(E.byId('denoise'), mkDoc(1), { start: 0, end: 0 }, E.defaults(E.byId('denoise')), {}), /noise profile/i);
  assert.throws(() => E.run(E.byId('pan'), mkDoc(1), { start: 0, end: 0 }, { pan: 50 }, {}), /stereo/i);
});

test('processing an empty document is a clear error', () => {
  assert.throws(() => E.run(E.byId('gain'), { channels: [], sampleRate: 44100 }, { start: 0, end: 0 }, { db: 3 }, {}), /Nothing to process/);
});
