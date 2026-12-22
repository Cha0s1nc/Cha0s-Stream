'use strict';

// Message buttons: the defaults and the icon set, shared by the server (which
// validates and runs them) and the pages (which draw them).
// A button is { symbol, label, command }. A symbol is "icon:<name>" or the
// user's own character or emoji.

const DEFAULT_MOD_BUTTONS = [
  { symbol: 'icon:delete', label: 'Delete', command: '/delete {messageId}' },
  { symbol: 'icon:timeout', label: 'Timeout 10m', command: '/timeout {user} 600' },
  { symbol: 'icon:ban', label: 'Ban', command: '/ban {user}' },
];
const MOD_BUTTONS_MAX = 8;

// 24x24 filled paths.
const MOD_ICONS = {
  delete: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  timeout: 'M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
  ban: 'M1 21h12v2H1zM5.24 8.07l2.83-2.83 14.14 14.14-2.83 2.83zM12.32 1l5.66 5.66-2.83 2.83-5.66-5.66zM3.83 9.48l5.66 5.66-2.83 2.83L1 12.31z',
  warn: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  eye: 'M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z',
  shield: 'M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z',
  flag: 'M14.4 6L14 4H5v17h2v-7h5.6l.4 2h7V6z',
  star: 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
};

// Stored config is user-editable JSON that survives upgrades: keep what is well
// formed, and fall back to Twitch's three only when nothing was ever saved.
function modButtonConfig(raw) {
  let saved = null;
  try { saved = typeof raw === 'string' ? JSON.parse(raw || 'null') : raw; } catch { /* defaults */ }
  if (!saved || !Array.isArray(saved.buttons)) {
    return { enabled: saved?.enabled !== false, buttons: DEFAULT_MOD_BUTTONS.map(b => ({ ...b })) };
  }
  const buttons = saved.buttons
    .filter(b => b && typeof b.command === 'string' && typeof b.symbol === 'string')
    .slice(0, MOD_BUTTONS_MAX)
    .map(b => ({ symbol: b.symbol, label: String(b.label || ''), command: b.command }));
  return { enabled: saved.enabled !== false, buttons };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { DEFAULT_MOD_BUTTONS, MOD_BUTTONS_MAX, MOD_ICONS, modButtonConfig };
}
