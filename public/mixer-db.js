'use strict';

// Level math for the Mixer page. Dual-use like chat-filter.js: the page loads it
// with <script src>, obs-mixer.js and node:test require it.

/** What OBS is allowed to be set to from here. Null for anything that is not a number. */
function clampDb(db) {
  return typeof db === 'number' && Number.isFinite(db) ? Math.min(0, Math.max(-100, db)) : null;
}

/** A level in words. -100 is where OBS stops making sound. */
function dbText(db) {
  return db <= -100 ? 'Silent' : `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

// The slider runs -60 to 0, and its very bottom means silent.
const sliderDb = (pos) => (pos <= -60 ? -100 : pos);

if (typeof module !== 'undefined' && module.exports) module.exports = { clampDb, dbText, sliderDb };
