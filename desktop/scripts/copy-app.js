// Copies the web editor (../audio-editor) into desktop/app so electron-builder can package it.
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', '..', 'audio-editor');
const dst = path.join(__dirname, '..', 'app');
fs.rmSync(dst, { recursive: true, force: true });
const skip = new Set(['test', 'README.md']);
fs.cpSync(src, dst, { recursive: true, filter: (p) => !skip.has(path.basename(p)) });
console.log('copied editor ->', dst);
