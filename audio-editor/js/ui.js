/* Small UI toolkit: icons, menus, dialogs, parameter forms, toasts, formatting. No dependencies. */
(function (root) {
  'use strict';
  const UI = {};

  /* ---------- helpers ---------- */
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') n.className = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null) n.append(k.nodeType ? k : document.createTextNode(k));
    return n;
  };
  UI.el = el;

  UI.fmtTime = (sec, precise) => {
    if (!isFinite(sec)) sec = 0;
    const neg = sec < 0; sec = Math.abs(sec);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const ss = precise === false ? String(Math.floor(s)).padStart(2, '0') : s.toFixed(3).padStart(6, '0');
    return (neg ? '-' : '') + (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + ss;
  };
  /** Parse "1:23.4", "83.4", "1:02:03" → seconds (NaN if invalid). */
  UI.parseTime = (str) => {
    const parts = String(str).trim().split(':').map(Number);
    if (!parts.length || parts.some((x) => !isFinite(x))) return NaN;
    return parts.reduce((a, x) => a * 60 + x, 0);
  };
  UI.fmtDb = (lin) => (lin <= 1e-6 ? '−∞' : (20 * Math.log10(lin)).toFixed(1));

  /* ---------- icons ---------- */
  const S = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const ICONS = {
    play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
    pause: '<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/>',
    record: '<circle cx="12" cy="12" r="6.5" fill="currentColor"/>',
    loop: `<g ${S}><path d="M17 3l3 3-3 3"/><path d="M4 11V9a3 3 0 013-3h13"/><path d="M7 21l-3-3 3-3"/><path d="M20 13v2a3 3 0 01-3 3H4"/></g>`,
    skipStart: '<path d="M6 5h2v14H6zM20 5v14L9 12z" fill="currentColor"/>',
    skipEnd: '<path d="M16 5h2v14h-2zM4 5v14l11-7z" fill="currentColor"/>',
    cut: `<g ${S}><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8.5 7.5L20 18M8.5 16.5L20 6"/></g>`,
    copy: `<g ${S}><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 012-2h9"/></g>`,
    paste: `<g ${S}><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 11h6M9 15h6"/></g>`,
    trim: `<g ${S}><path d="M6 2v16h16"/><path d="M2 6h16v16"/></g>`,
    silence: `<g ${S}><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l4 6M21 9l-4 6"/></g>`,
    undo: `<g ${S}><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/></g>`,
    redo: `<g ${S}><path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/></g>`,
    zoomIn: `<g ${S}><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5M11 8v6M8 11h6"/></g>`,
    zoomOut: `<g ${S}><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5M8 11h6"/></g>`,
    zoomFit: `<g ${S}><path d="M3 12h18M3 12l4-4M3 12l4 4M21 12l-4-4M21 12l-4 4"/></g>`,
    zoomSel: `<g ${S}><path d="M4 5v14M20 5v14M8 12h8M8 12l3-3M8 12l3 3M16 12l-3-3M16 12l-3 3"/></g>`,
    ampUp: `<g ${S}><path d="M12 20V4M6 10l6-6 6 6"/></g>`,
    ampDown: `<g ${S}><path d="M12 4v16M6 14l6 6 6-6"/></g>`,
    spectro: `<g ${S}><path d="M4 20V10M9 20V4M14 20v-8M19 20V7"/></g>`,
    marker: `<g ${S}><path d="M6 21V4h11l-2 4 2 4H6"/></g>`,
    folder: `<g ${S}><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></g>`,
    download: `<g ${S}><path d="M12 3v12M7 10l5 5 5-5M4 20h16"/></g>`,
    close: `<g ${S}><path d="M6 6l12 12M18 6L6 18"/></g>`,
  };
  UI.icon = (name) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  UI.hydrateIcons = (rootEl) => rootEl.querySelectorAll('[data-icon]').forEach((b) => { if (!b.dataset.iconDone) { b.insertAdjacentHTML('afterbegin', UI.icon(b.dataset.icon)); b.dataset.iconDone = 1; } });

  /* ---------- toast ---------- */
  let toastTimer;
  UI.toast = (msg, kind) => {
    const t = document.getElementById('toast');
    t.textContent = msg; t.className = 'show ' + (kind || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, kind === 'error' ? 7000 : 2800);
  };

  /* ---------- busy overlay ---------- */
  UI.busy = async (label, fn) => {
    const b = document.getElementById('busy');
    b.querySelector('span').textContent = label || 'Working…';
    b.hidden = false;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try { return await fn(); } finally { b.hidden = true; }
  };

  /* ---------- menus ---------- */
  /** defs: [{label, items:[{label, id, shortcut, disabled(), checked(), sep, submenu:[...]}]}] */
  UI.menubar = (host, defs, run) => {
    let openIdx = -1, panels = []; // panels[0] is the dropdown, deeper entries are submenus (all fixed-position, appended to <body>
    const tops = defs.map((d, i) => {                          // so a parent's overflow can never clip them)
      const b = el('button', { class: 'menu-top', type: 'button' }, d.label);
      b.addEventListener('click', (e) => { e.stopPropagation(); openIdx === i ? close() : open(i); });
      b.addEventListener('mouseenter', () => { if (openIdx >= 0 && openIdx !== i) open(i); });
      host.append(b);
      return b;
    });
    const closeFrom = (depth) => { while (panels.length > depth) panels.pop().remove(); };
    function build(items, depth) {
      const p = el('div', { class: 'menu-panel', role: 'menu' });
      for (const it of items) {
        if (it.sep) { p.append(el('div', { class: 'menu-sep' })); continue; }
        const disabled = it.disabled && it.disabled();
        const row = el('div', { class: 'menu-item' + (disabled ? ' disabled' : ''), role: 'menuitem' },
          el('span', { class: 'menu-check' }, it.checked && it.checked() ? '✓' : ''),
          el('span', { class: 'menu-label' }, typeof it.label === 'function' ? it.label() : it.label),
          el('span', { class: 'menu-short' }, it.submenu ? '▸' : (it.shortcut || '')));
        row.addEventListener('mouseenter', () => {
          closeFrom(depth + 1);
          if (!it.submenu) return;
          const sub = build(it.submenu, depth + 1), r = row.getBoundingClientRect();
          sub.style.left = r.right - 2 + 'px'; sub.style.top = r.top - 5 + 'px';
          document.body.append(sub); panels.push(sub);
          const sr = sub.getBoundingClientRect();
          if (sr.right > innerWidth) sub.style.left = Math.max(0, r.left - sr.width + 2) + 'px';
          if (sr.bottom > innerHeight) sub.style.top = Math.max(4, innerHeight - sr.height - 8) + 'px';
        });
        if (!it.submenu) row.addEventListener('click', (e) => { e.stopPropagation(); if (disabled) return; close(); run(it.id); });
        p.append(row);
      }
      return p;
    }
    function open(i) {
      close(); openIdx = i; tops[i].classList.add('open');
      const panel = build(defs[i].items, 0), r = tops[i].getBoundingClientRect();
      panel.style.left = r.left + 'px'; panel.style.top = r.bottom + 'px';
      document.body.append(panel); panels = [panel];
      const pr = panel.getBoundingClientRect();
      if (pr.right > innerWidth) panel.style.left = Math.max(0, innerWidth - pr.width - 4) + 'px';
    }
    function close() { closeFrom(0); if (openIdx >= 0) tops[openIdx].classList.remove('open'); openIdx = -1; }
    document.addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    window.addEventListener('blur', close);
    return { close };
  };

  /* ---------- dialogs ---------- */
  UI.dialog = ({ title, body, buttons, wide, onClose }) => {
    const back = el('div', { class: 'modal-back' });
    const box = el('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    const head = el('div', { class: 'modal-head' }, el('h2', null, title));
    const foot = el('div', { class: 'modal-foot' });
    const api = { el: box, body, close() { document.removeEventListener('keydown', onKey, true); back.remove(); onClose && onClose(); }, foot };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); api.close(); }
      else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
        const prim = foot.querySelector('.primary'); if (prim) { e.preventDefault(); prim.click(); }
      }
    };
    for (const b of buttons || []) {
      const btn = el('button', { type: 'button', class: 'btn' + (b.primary ? ' primary' : '') }, b.label);
      btn.addEventListener('click', () => b.onClick(api, btn));
      foot.append(btn); b.node = btn;
    }
    box.append(head, body, foot); back.append(box);
    back.addEventListener('mousedown', (e) => { if (e.target === back) api.close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(back);
    const first = box.querySelector('input,select,button.primary'); first && first.focus();
    return api;
  };

  UI.alert = (title, message) => UI.dialog({ title, body: el('div', { class: 'modal-body' }, el('p', null, message)), buttons: [{ label: 'OK', primary: true, onClick: (d) => d.close() }] });

  /** Build form controls for effect params. Returns {el, values(), onChange(fn)} */
  UI.paramForm = (params, initial) => {
    const values = Object.assign({}, initial);
    const listeners = [];
    const fire = () => listeners.forEach((f) => f(values));
    const form = el('div', { class: 'form' });
    for (const p of params) {
      const row = el('label', { class: 'row' }); row.append(el('span', { class: 'lbl' }, p.label));
      if (p.type === 'number') {
        const logMap = p.log && p.min > 0;
        const toT = (v) => (logMap ? Math.log(v / p.min) / Math.log(p.max / p.min) : (v - p.min) / (p.max - p.min));
        const fromT = (t) => (logMap ? p.min * Math.pow(p.max / p.min, t) : p.min + t * (p.max - p.min));
        const step = p.step || 0.01, dec = Math.max(0, Math.min(4, -Math.floor(Math.log10(step))));
        const round = (v) => Math.round(v / step) * step;
        const slider = el('input', { type: 'range', min: 0, max: 1000, step: 1 });
        const input = el('input', { type: 'number', min: p.min, max: p.max, step: step, class: 'num' });
        const setBoth = (v) => { slider.value = Math.round(toT(v) * 1000); input.value = (+v).toFixed(dec); };
        setBoth(values[p.key]);
        slider.addEventListener('input', () => { const v = Math.min(p.max, Math.max(p.min, +round(fromT(slider.value / 1000)).toFixed(6))); values[p.key] = v; input.value = v.toFixed(dec); fire(); });
        input.addEventListener('input', () => { const v = parseFloat(input.value); if (isFinite(v)) { values[p.key] = Math.min(p.max, Math.max(p.min, v)); slider.value = Math.round(toT(values[p.key]) * 1000); fire(); } });
        input.addEventListener('blur', () => setBoth(values[p.key]));
        row.append(el('span', { class: 'ctl' }, slider, input, el('span', { class: 'unit' }, p.unit || '')));
      } else if (p.type === 'select') {
        const s = el('select', null, p.options.map(([v, l]) => el('option', { value: v }, l)));
        s.value = String(values[p.key]);
        s.addEventListener('change', () => { const o = p.options.find(([v]) => String(v) === s.value); values[p.key] = o ? o[0] : s.value; fire(); });
        row.append(el('span', { class: 'ctl' }, s));
      } else if (p.type === 'check') {
        const c = el('input', { type: 'checkbox' }); c.checked = !!values[p.key];
        c.addEventListener('change', () => { values[p.key] = c.checked; fire(); });
        row.classList.add('check'); row.prepend(c); row.querySelector('.lbl').after(document.createElement('span'));
      } else if (p.type === 'text') {
        const t = el('input', { type: 'text', value: values[p.key] ?? '' });
        t.addEventListener('input', () => { values[p.key] = t.value; fire(); });
        row.append(el('span', { class: 'ctl' }, t));
      }
      form.append(row);
    }
    return { el: form, values: () => values, onChange: (f) => listeners.push(f) };
  };

  root.UI = UI;
})(typeof self !== 'undefined' ? self : this);
