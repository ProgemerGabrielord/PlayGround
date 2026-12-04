// Starts the desktop app in smoke-test mode: it loads the editor, checks it booted, and exits with 0 or 1.
const { spawnSync } = require('child_process');
const path = require('path');
const electron = require('electron');
// Chromium refuses to start as root unless the sandbox is off. Only CI containers do this; users never run as root.
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const r = spawnSync(electron, [...(asRoot ? ['--no-sandbox'] : []), '.'], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, WS_SMOKE_TEST: '1' },
  encoding: 'utf8', timeout: 90000,
});
const out = (r.stdout || '') + (r.stderr || '');
console.log(out.split('\n').filter((l) => !/dbus|gpu|Fontconfig|libva|ATK/i.test(l)).join('\n'));
if (r.status !== 0 || !/editor loaded, no errors/.test(out)) { console.error('smoke test FAILED'); process.exit(1); }
console.log('smoke test passed');
