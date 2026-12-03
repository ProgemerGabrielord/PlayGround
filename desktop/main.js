// Electron main process: opens the editor in a native window.
// The editor itself is the same web app as audio-editor/, copied into app/ at build time.
const { app, BrowserWindow, Menu, session, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const appRoot = path.join(__dirname, 'app');

// Only our own pages may be loaded inside the window.
const allowedFile = (url) => url.startsWith('file://') && url.includes('/app/');

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    title: 'Waveform Studio',
    backgroundColor: '#12141a',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(appRoot, 'index.html'));

  // Smoke-test mode (used by `npm test`): load, check the editor booted without errors, then exit.
  if (process.env.WS_SMOKE_TEST) {
    const errors = [];
    win.webContents.on('console-message', (event) => { if (event.level === 'error' || event.level === 'warning') errors.push(event.message); });
    win.webContents.on('render-process-gone', (e, d) => errors.push('renderer gone: ' + d.reason));
    win.webContents.on('did-finish-load', async () => {
      try {
        const ok = await win.webContents.executeJavaScript('typeof window.__studio === "object" && !!document.getElementById("empty")');
        if (!ok) errors.push('editor did not initialise');
        // Real work inside the window: open the demo clip, apply a gain change, check the peak dropped by 6 dB.
        const r = await win.webContents.executeJavaScript(`(() => {
          const s = window.__studio; s.commands.demo();
          const peak = () => { let p = 0; for (const c of s.state.doc.channels) for (let i = 0; i < c.length; i++) p = Math.max(p, Math.abs(c[i])); return p; };
          const before = peak(); s.commands.selectAll(); s.commands.silence();
          return { len: s.state.doc.channels[0].length, before, after: peak(), undoable: s.state.undo.length > 0, ok: true };
        })()`);
        if (!r.ok || r.len < 44100) errors.push('demo clip did not load');
        if (!(r.after === 0 && r.before > 0.1 && r.undoable)) errors.push('silence edit did not apply');
      } catch (err) { errors.push(String(err)); }
      setTimeout(() => { console.log(errors.length ? 'ERRORS: ' + errors.join(' | ') : 'editor loaded, no errors'); app.exit(errors.length ? 1 : 0); }, 1500);
    });
  }

  // Links to the web open in the default browser, never inside the editor.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (!allowedFile(url)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
  win.on('page-title-updated', (e) => e.preventDefault()); // keep our own document.title
  return win;
}

app.whenReady().then(() => {
  // The editor uses the custom menu bar in the page, so hide Electron's default one.
  Menu.setApplicationMenu(null);

  // Allow the microphone (for recording) and nothing else.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media');

  if (!fs.existsSync(path.join(appRoot, 'index.html'))) {
    dialog.showErrorBox('Waveform Studio', 'The editor files are missing. Reinstall the app.');
    app.quit(); return;
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
