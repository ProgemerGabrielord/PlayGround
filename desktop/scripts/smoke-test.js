// Starts the desktop app in smoke-test mode: it loads the editor, checks it booted, and exits with 0 or 1.
const { spawnSync } = require('child_process');
const path = require('path');
const electron = require('electron');
// Test runs only (CI runners and root containers): Chromium's sandbox needs setup that a CI runner lacks.
// The shipped app always keeps the sandbox on.
const asRoot = (typeof process.getuid === 'function' && process.getuid() === 0) || !!process.env.CI;
const r = spawnSync(electron, [...(asRoot ? ['--no-sandbox'] : []), '.'], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, WS_SMOKE_TEST: '1' },
  encoding: 'utf8', timeout: 90000,
});
const out = (r.stdout || '') + (r.stderr || '');
console.log(out.split('\n').filter((l) => !/dbus|gpu|Fontconfig|libva|ATK/i.test(l)).join('\n'));
if (r.status !== 0 || !/editor loaded, no errors/.test(out)) {
  console.error('smoke test FAILED, exit status', r.status, r.signal || '');
  console.error('--- last output (unfiltered) ---\n' + out.split('\n').slice(-60).join('\n'));
  process.exit(1);
}
console.log('smoke test passed');
