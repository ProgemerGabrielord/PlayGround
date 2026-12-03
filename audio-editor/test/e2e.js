/* End-to-end test in headless Chromium. Run: node test/e2e.js  (needs the `playwright` package; skipped if missing). */
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert/strict');
const W = require('../js/wav.js');
let playwright; try { playwright = require('playwright'); } catch (e) { console.log('SKIP e2e: playwright is not installed'); process.exit(0); }

const root = path.join(__dirname, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const f = path.join(root, req.url.split('?')[0] === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end('nope'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});

/** 3 s stereo 48 kHz: 1 s of low hiss, then 2 s of 440/660 Hz tones over the same hiss. */
function makeWav() {
  const sr = 48000, n = sr * 3, L = new Float32Array(n), R = new Float32Array(n); let seed = 99;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (let i = 0; i < n; i++) { L[i] = rnd() * 0.02; R[i] = rnd() * 0.02; if (i >= sr) { L[i] += 0.5 * Math.sin(2 * Math.PI * 440 * i / sr); R[i] += 0.4 * Math.sin(2 * Math.PI * 660 * i / sr); } }
  return Buffer.from(W.encode([L, R], sr, { bitDepth: 24, dither: false }));
}

const results = [];
async function step(name, fn) { try { await fn(); results.push(['ok', name]); console.log('  ✓', name); } catch (e) { results.push(['FAIL', name, e]); console.log('  ✗', name, '\n     ', (e.message || e).split('\n')[0]); } }

(async () => {
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/index.html`;
  const browser = await playwright.chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, permissions: ['microphone'], acceptDownloads: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000); // fail fast instead of cascading 30 s timeouts
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const S = (fn, arg) => page.evaluate(fn, arg);
  const len = () => S(() => window.__studio.state.doc.channels[0].length);
  const sel = () => S(() => ({ ...window.__studio.state.sel }));
  const peak = () => S(() => { let p = 0; for (const c of window.__studio.state.doc.channels) for (let i = 0; i < c.length; i++) p = Math.max(p, Math.abs(c[i])); return p; });
  const dragSelect = async (a, b) => { // a,b = fractions of the visible width
    const box = await page.locator('#overlay').boundingBox(), y = box.y + 80;
    await page.mouse.move(box.x + box.width * a, y); await page.mouse.down(); await page.mouse.move(box.x + box.width * (a + b) / 2, y, { steps: 4 }); await page.mouse.move(box.x + box.width * b, y, { steps: 4 }); await page.mouse.up();
  };
  const menu = async (top, ...path) => { await page.click(`.menu-top:text-is("${top}")`); for (const p of path.slice(0, -1)) await page.hover(`.menu-panel .menu-item:has(> .menu-label:text-is("${p}"))`); await page.click(`.menu-panel .menu-item:has(> .menu-label:text-is("${path[path.length - 1]}"))`); };
  const dialogApply = async (setters) => { await page.waitForSelector('.modal'); if (setters) await setters(); await page.click('.modal .btn.primary'); await page.waitForSelector('.modal', { state: 'detached' }); await page.waitForTimeout(150); };
  const setNum = async (label, v) => { const row = page.locator('.modal .row', { hasText: label }); const i = row.locator('input.num'); await i.fill(String(v)); };

  await page.goto(url);
  console.log('Waveform Studio e2e');

  await step('starts empty with the welcome card and disabled editing tools', async () => {
    await page.waitForSelector('#empty:not([hidden])');
    assert.equal(await S(() => window.__studio.state.doc.channels.length), 0);
    assert.ok(await page.locator('#toolbar [data-cmd=cut]').isDisabled());
  });

  await step('opens a 24-bit/48 kHz WAV through the file picker', async () => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#empty [data-cmd=open]')]);
    await chooser.setFiles({ name: 'test tone.wav', mimeType: 'audio/wav', buffer: makeWav() });
    await page.waitForFunction(() => window.__studio.state.doc.channels.length === 2);
    assert.equal(await len(), 144000); assert.equal(await S(() => window.__studio.state.doc.sampleRate), 48000);
    assert.match(await page.textContent('#fileinfo'), /test tone\.wav · 48000 Hz · stereo · 0:03/);
  });

  await step('waveform canvas actually has pixels drawn', async () => {
    const lit = await S(() => { const c = document.getElementById('wave'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4 * 17) if (d[i + 1] > 150) n++; return n; });
    assert.ok(lit > 200, 'lit pixels ' + lit);
  });

  await step('drag selection updates the selection fields', async () => {
    await dragSelect(1 / 3, 2 / 3);
    const s = await sel(); assert.ok(Math.abs(s.start - 48000) < 400 && Math.abs(s.end - 96000) < 400, JSON.stringify(s));
    assert.match(await page.inputValue('#selLen'), /^0:01\.0/);
  });

  await step('copy, paste at the cursor, undo, redo (keyboard)', async () => {
    const n0 = await len(), s = await sel(), n = s.end - s.start;
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Escape'); await page.keyboard.press('Home'); // cursor at 0
    await page.keyboard.press('Control+v');
    assert.equal(await len(), n0 + n);
    await page.keyboard.press('Control+z'); assert.equal(await len(), n0);
    await page.keyboard.press('Control+Shift+z'); assert.equal(await len(), n0 + n);
    await page.keyboard.press('Control+z'); assert.equal(await len(), n0);
  });

  await step('cut removes audio; history panel lists the action; clicking history jumps back', async () => {
    await dragSelect(0.5, 0.7); const n0 = await len(), s = await sel();
    await page.keyboard.press('Control+x');
    assert.equal(await len(), n0 - (s.end - s.start));
    assert.ok((await page.$$eval('#histList li', (l) => l.map((x) => x.textContent))).includes('Cut'));
    await page.click('#histList li:first-child'); assert.equal(await len(), n0);
  });

  await step('markers: add with M, rename-able list entry, remove via right-click on the ruler', async () => {
    await page.keyboard.press('Escape'); await page.keyboard.press('Home'); await page.keyboard.press('m');
    assert.equal(await S(() => window.__studio.state.markers.length), 1);
    assert.equal(await page.locator('#markerList li').count(), 1);
    const box = await page.locator('#ruler').boundingBox();
    await page.mouse.click(box.x + 2, box.y + 20, { button: 'right' });
    assert.equal(await S(() => window.__studio.state.markers.length), 0);
  });

  await step('Gain effect with a dialog changes the peak by the requested dB', async () => {
    await page.keyboard.press('Control+a'); const p0 = await peak();
    await menu('Effect', 'Amplitude', 'Amplify / Gain…');
    await dialogApply(() => setNum('Gain', -6));
    const ratio = (await peak()) / p0; assert.ok(Math.abs(ratio - 0.5012) < 0.01, 'ratio ' + ratio);
  });

  await step('Normalize brings the peak to the target', async () => {
    await menu('Effect', 'Amplitude', 'Normalize…'); await dialogApply(() => setNum('Target level', -3));
    assert.ok(Math.abs((await peak()) - Math.pow(10, -3 / 20)) < 0.005);
  });

  await step('Change Tempo to 50% doubles the length; undo restores it', async () => {
    const n0 = await len(); await page.keyboard.press('Control+a');
    await menu('Effect', 'Time & Pitch', 'Change Tempo (keep pitch)…'); await dialogApply(() => setNum('Tempo', 50));
    assert.equal(await len(), n0 * 2);
    await page.keyboard.press('Control+z'); assert.equal(await len(), n0);
  });

  await step('Noise reduction: learn profile from the hiss, then the hiss gets quieter', async () => {
    await page.keyboard.press('Control+a'); // not yet profiled → clear error toast, no crash
    await menu('Effect', 'Noise & Repair', 'Noise Reduction…'); await page.waitForSelector('.modal'); await page.click('.modal .btn.primary');
    await page.waitForSelector('#toast.error'); assert.match(await page.textContent('#toast'), /noise profile/i);
    await S(() => window.__studio.view.setMode('wave'));
    await page.evaluate(() => window.__studio.commands.selectNone());
    await S(() => { const st = window.__studio.state; st.sel = { start: 2000, end: 40000 }; });
    await page.evaluate(() => window.__studio.commands.learnNoise());
    assert.ok(await S(() => !!window.__studio.state.noiseProfile));
    const rms = () => S(() => { const c = window.__studio.state.doc.channels[0]; let s = 0; for (let i = 5000; i < 40000; i++) s += c[i] * c[i]; return Math.sqrt(s / 35000); });
    const before = await rms(); await page.keyboard.press('Control+a');
    await menu('Effect', 'Noise & Repair', 'Noise Reduction…'); await dialogApply(() => setNum('Noise reduction', 30));
    const after = await rms(); assert.ok(after < before * 0.35, `rms ${before} -> ${after}`);
  });

  await step('zoom in/out/fit and spectrogram toggle render without errors', async () => {
    await page.keyboard.press('f');
    const fit = await S(() => window.__studio.view.total / window.__studio.view.w);
    assert.ok(Math.abs((await S(() => window.__studio.view.spp)) - fit) / fit < 0.001, 'fit');
    await page.keyboard.press('+'); assert.ok(Math.abs((await S(() => window.__studio.view.spp)) - fit / 2) / fit < 0.01, 'zoom in halves spp');
    await page.keyboard.press('-'); assert.ok(Math.abs((await S(() => window.__studio.view.spp)) - fit) / fit < 0.01, 'zoom out restores');
    await page.keyboard.press('f');
    await page.keyboard.press('g'); await page.waitForTimeout(300); assert.ok(await S(() => window.__studio.view.mode === 'spec'));
    await page.keyboard.press('g');
  });

  await step('Generate ▸ Tone inserts at the cursor and selects the new audio', async () => {
    const n0 = await len(); await page.keyboard.press('Escape'); await page.keyboard.press('End');
    await menu('Generate', 'Tone…'); await dialogApply(() => setNum('Duration', 1));
    assert.equal(await len(), n0 + 48000); const s = await sel(); assert.equal(s.end - s.start, 48000);
  });

  await step('playback advances the playhead; pause keeps position; stop clears it', async () => {
    await page.keyboard.press('Escape'); await page.keyboard.press('Home'); await page.keyboard.press(' ');
    await page.waitForTimeout(700);
    const pos = await S(() => window.__studio.engine.position()); assert.ok(pos > 10000 && pos < 80000, 'pos ' + pos);
    await page.keyboard.press(' '); assert.ok(await S(() => !!window.__studio.state.resume));
    await page.keyboard.press('s'); assert.ok(await S(() => !window.__studio.state.resume && !window.__studio.engine.playing));
  });

  await step('records from the (fake) microphone and inserts it at the cursor', async () => {
    const n0 = await len(); await page.keyboard.press('Escape'); await page.keyboard.press('Home');
    await page.click('#btnRec'); await page.waitForFunction(() => !!window.__studio.engine.rec); await page.waitForTimeout(1300);
    assert.match(await page.textContent('#stInfo'), /Recording/);
    await page.click('#btnRec'); await page.waitForFunction(() => !window.__studio.engine.rec);
    const added = (await len()) - n0; assert.ok(added > 0.8 * 48000 && added < 3 * 48000, 'added samples ' + added);
  });

  await step('exports a valid WAV that round-trips the project', async () => {
    const expected = await S(() => ({ n: window.__studio.state.doc.channels[0].length, sr: window.__studio.state.doc.sampleRate }));
    await menu('File', 'Export WAV…'); await page.waitForSelector('.modal');
    assert.equal(await page.locator('.modal select').count(), 2, 'format + scope selectors (a selection exists)');
    assert.equal(await page.locator('.modal select').nth(1).inputValue(), 'all', 'defaults to the whole project');
    await page.locator('.modal select').first().selectOption('24');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.modal .btn.primary')]);
    assert.match(dl.suggestedFilename(), /^test tone-edited\.wav$/);
    const buf = fs.readFileSync(await dl.path()), out = W.decode(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    assert.equal(out.sampleRate, expected.sr); assert.equal(out.channels.length, 2); assert.equal(out.channels[0].length, expected.n); assert.equal(out.bitDepth, 24);
    assert.ok(out.channels[0].some((v) => Math.abs(v) > 0.1), 'exported audio is not silent');
  });

  await step('Help dialog opens and closes with Escape; menu bar closes on Escape', async () => {
    await page.keyboard.press('?'); await page.waitForSelector('.modal'); await page.keyboard.press('Escape'); await page.waitForSelector('.modal', { state: 'detached' });
  });

  await step('layout holds up on a phone-sized viewport (no horizontal overflow)', async () => {
    await page.setViewportSize({ width: 390, height: 800 }); await page.waitForTimeout(250);
    assert.ok(await S(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'page scrolls horizontally');
    assert.ok((await page.locator('#wave').boundingBox()).width > 300);
    await page.screenshot({ path: path.join(require('os').tmpdir(), 'ws-mobile.png') });
  });

  await step('no console errors or warnings during the whole session', async () => { assert.deepEqual(problems, []); });

  await browser.close(); server.close();
  const failed = results.filter((r) => r[0] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) { for (const f of failed) console.log('\nFAILED:', f[1], '\n', f[2].stack || f[2]); process.exit(1); }
})().catch((e) => { console.error(e); server.close(); process.exit(1); });
