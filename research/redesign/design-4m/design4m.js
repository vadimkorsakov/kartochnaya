// DESIGN-4M Isolated Mobile UI Enhancement Layer
// Preserves all core editor, rich-text, WYSIWYG, IME, Undo/Redo, and IndexedDB contracts.
(() => {
  'use strict';
  const root = document.documentElement;
  const skin = document.getElementById('skin');

  const STORE_THEME = 'design4m:theme';
  const STORE_ACCENT = 'design4m:accent';

  const ACCENTS = [
    { id: 'indigo',   label: 'Индиго',     swatch: '#5552d6' },
    { id: 'blue',     label: 'Синий',      swatch: '#1d5fd6' },
    { id: 'violet',   label: 'Фиолетовый', swatch: '#7339d6' },
    { id: 'teal',     label: 'Бирюзовый',  swatch: '#0c7a72' },
    { id: 'green',    label: 'Зелёный',    swatch: '#187a3d' },
    { id: 'amber',    label: 'Янтарный',   swatch: '#a65c00' },
    { id: 'rose',     label: 'Малиновый',  swatch: '#c21d48' },
    { id: 'graphite', label: 'Графит',     swatch: '#343949' },
  ];

  function safeGet(key, fallback) {
    try {
      const store = window.lab_localStorage || window.localStorage;
      const val = store.getItem(key.replace(/^design4m:/, ''));
      return val || fallback;
    } catch {
      return fallback;
    }
  }

  function safeSet(key, val) {
    try {
      const store = window.lab_localStorage || window.localStorage;
      store.setItem(key.replace(/^design4m:/, ''), val);
    } catch {}
  }

  function applyTheme(theme) {
    const valid = ['auto', 'light', 'dark'].includes(theme) ? theme : 'auto';
    if (valid === 'auto') delete root.dataset.d4Theme;
    else root.dataset.d4Theme = valid;
    safeSet(STORE_THEME, valid);
    return valid;
  }

  function applyAccent(accent) {
    const valid = ACCENTS.some(a => a.id === accent) ? accent : 'indigo';
    root.dataset.d4Accent = valid;
    safeSet(STORE_ACCENT, valid);
    return valid;
  }

  // Apply persisted preferences immediately
  applyTheme(safeGet(STORE_THEME, 'auto'));
  applyAccent(safeGet(STORE_ACCENT, 'indigo'));

  window.__D4M__ = {
    ACCENTS,
    getTheme: () => root.dataset.d4Theme || 'auto',
    setTheme: applyTheme,
    getAccent: () => root.dataset.d4Accent || 'indigo',
    setAccent: applyAccent,
    isSkinEnabled: () => skin ? !skin.disabled : false,
    setSkinEnabled: enabled => {
      if (skin) skin.disabled = !enabled;
      root.classList.toggle('d4m-base-preview', !enabled);
    },
    toggleSkin: () => {
      if (!skin) return false;
      const next = skin.disabled;
      skin.disabled = !next;
      root.classList.toggle('d4m-base-preview', !next);
      return next;
    },
  };
})();
