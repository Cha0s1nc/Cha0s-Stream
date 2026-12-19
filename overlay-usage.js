'use strict';
// Which overlays are actually in use, from two places:
//
//   - OBS, over obs-websocket: every browser source whose URL is one of our
//     overlay pages, and whether it is on program output (GetSourceActive's
//     videoActive, which already accounts for nested scenes and groups). The
//     page itself can't tell us this: OBS only fires obsSourceActiveChanged on
//     a change, never on load, so a source loaded into a live scene would never
//     find out it is live.
//   - The overlay pages' own sockets, each tagged ?overlay=<name>. That is the
//     only signal from Streamlabs or anything else that isn't OBS, and those
//     never get "live": nothing there can tell us what is on air.
//
// Kept out of listener.js so a test can require it without starting servers.

const OVERLAY_PATHS = { '/alerts': 'events', '/chat': 'chat', '/nowplaying': 'nowplaying', '/overlay': 'combined' };
const OVERLAYS = Object.values(OVERLAY_PATHS);

/** The overlay a browser source URL points at, or null if it is not one of ours. */
function overlayForUrl(url, port) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
  if ((u.port || '80') !== String(port)) return null;
  return OVERLAY_PATHS[u.pathname.replace(/\/+$/, '')] || null;
}

/** The overlay a socket says it is (from its upgrade URL), or null. */
function overlayForSocket(reqUrl) {
  const name = new URL(reqUrl || '/', 'http://x').searchParams.get('overlay');
  return OVERLAYS.includes(name) ? name : null;
}

/**
 * Per overlay: state is 'live' (on program in OBS), 'loaded' (in OBS but not on
 * air, or a page is connected from somewhere), or 'absent'. inObs and connected
 * are the counts behind it. sources: [{ overlay, active }] from OBS, ignored
 * while OBS is not connected; connections: { <overlay>: count }.
 */
function deriveStates(obsConnected, sources, connections) {
  const out = {};
  for (const name of OVERLAYS) {
    const mine = obsConnected ? sources.filter(s => s.overlay === name) : [];
    const connected = connections[name] || 0;
    const state = mine.some(s => s.active) ? 'live' : (mine.length || connected) ? 'loaded' : 'absent';
    out[name] = { state, inObs: mine.length, connected };
  }
  return out;
}

module.exports = { OVERLAYS, overlayForUrl, overlayForSocket, deriveStates };
