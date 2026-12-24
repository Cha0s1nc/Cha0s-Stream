'use strict';

// Where an app window may go. Every window here runs preload.js, whose
// electronAPI can read and save every setting (Twitch, Spotify and OBS
// credentials, the script allowlist), and Electron hands a window.open child the
// opener's preload too. So a link that opened or navigated inside the app, the
// Overlay Editor link or the Spotify developer page say, gave that site the same
// API the dashboard has. Pages stay on the origin they were loaded from, and the
// rest of the web opens in the user's own browser.
//
// No electron import, so node:test can cover it.

function parse(url) {
  try { return new URL(url); } catch { return null; }
}

function isWeb(u) {
  return !!u && (u.protocol === 'http:' || u.protocol === 'https:');
}

function sameOrigin(a, b) {
  if (!a || !b) return false;
  if (a.protocol === 'file:' || b.protocol === 'file:') return a.protocol === b.protocol;
  return a.origin === b.origin;
}

/** In-window navigation: 'allow', 'external' (default browser) or 'block'. */
function navigationDecision(currentUrl, targetUrl) {
  const target = parse(targetUrl);
  if (sameOrigin(parse(currentUrl), target)) return 'allow';
  return isWeb(target) ? 'external' : 'block';
}

/**
 * window.open and target=_blank: never a new app window. Our own pages that do
 * this (Spotify sign-in) work the same in the user's browser, since the result
 * comes back to the dashboard over its socket.
 */
function windowOpenDecision(targetUrl) {
  return isWeb(parse(targetUrl)) ? 'external' : 'block';
}

module.exports = { navigationDecision, windowOpenDecision };
