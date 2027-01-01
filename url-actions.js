// URL actions: fallwater-crosscurrent://music/next and the like, so
// BetterTouchTool, Shortcuts, Raycast, a Stream Deck or a desktop shortcut can
// drive Crosscurrent by opening a link. This file only reads a link; electron/main.js
// receives links from the system and listener.js runs them, and only while
// "URL actions" is on in Settings (off by default).
//
// Any web page can open a link too, so nothing here starts or stops the stream
// or a recording, stops everything (killswitch), runs a script, sends chat or
// runs a chat command. Those stay on the local HTTP API and the Macro Deck
// socket, which a web page cannot reach.

/** The scheme the app registers (package.json build.protocols has it too). */
const URL_SCHEME = 'fallwater-crosscurrent';

// The longest name a scene, source or sound may have in a link.
const MAX_NAME = 100;

/** A sound by its file name in the sounds folder: never a path or an address. */
function soundName(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > MAX_NAME || /[\/\\:]/.test(s) || s.includes('..') || s.startsWith('.')) return null;
  return s;
}

function plainName(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  // Control characters would only ever be a mistake or a trick.
  if (!s || s.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

/**
 * The action a link asks for, or null for anything that is not one of ours.
 * Takes `fallwater-crosscurrent://music/next` and `fallwater-crosscurrent:music/next`,
 * any letter case for the scheme and action, with or without a trailing slash.
 *
 * @returns {null | {action: 'play'|'pause'|'next'|'prev'} & {kind: 'music'}
 *   | {kind: 'scene', name: string}
 *   | {kind: 'source', name: string, visible: boolean}
 *   | {kind: 'sound', name: string}
 *   | {kind: 'queue', action: 'approve-next'|'skip-next'}
 *   | {kind: 'show'} | {kind: 'chat'}}
 */
function parseAppUrl(text) {
  if (typeof text !== 'string' || text.length > 512) return null;
  let url;
  try { url = new URL(text.trim()); } catch { return null; }
  if (url.protocol.toLowerCase() !== `${URL_SCHEME}:`) return null;
  // fallwater-crosscurrent://music/next has "music" as its host; the colon-only
  // form puts everything in the path.
  const parts = `${url.host}${url.pathname}`.toLowerCase().split('/').filter(Boolean);
  const q = url.searchParams;
  const [first, second, ...rest] = parts;
  if (rest.length) return null;
  switch (first) {
    case 'music': {
      const action = { play: 'play', pause: 'pause', next: 'next', previous: 'prev', prev: 'prev' }[second];
      return action ? { kind: 'music', action } : null;
    }
    case 'scene': {
      const name = !second && plainName(q.get('name'));
      return name ? { kind: 'scene', name } : null;
    }
    case 'source': {
      const name = !second && plainName(q.get('name'));
      const visible = { on: true, show: true, off: false, hide: false }[(q.get('visible') || '').toLowerCase()];
      return name && visible !== undefined ? { kind: 'source', name, visible } : null;
    }
    case 'sound': {
      const name = !second && soundName(q.get('name'));
      return name ? { kind: 'sound', name } : null;
    }
    case 'queue':
      return second === 'approve-next' || second === 'skip-next' ? { kind: 'queue', action: second } : null;
    case 'show':
    case 'chat':
      return second ? null : { kind: first };
    default:
      return null;
  }
}

/** The links among a launch's arguments: Windows and Linux pass them that way. */
function urlsInArgv(argv) {
  return (argv || []).filter(a => typeof a === 'string' && a.toLowerCase().startsWith(`${URL_SCHEME}:`));
}

/** The song request that has waited longest, or null. */
function oldestPending(queue) {
  return (queue || []).filter(e => e && e.status === 'pending')
    .sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)))[0] || null;
}

module.exports = { URL_SCHEME, parseAppUrl, urlsInArgv, oldestPending };
