'use strict';

// The dashboard on LISTENER_PORT can do anything the broadcaster can: its socket
// accepts `command` and dispatches it with broadcaster badges. Binding it to
// 127.0.0.1 keeps other machines out, but not other web pages: any site open in
// the streamer's browser can still reach localhost, and a WebSocket is not
// covered by CORS. So a request must also:
//
//   - name this machine in its Host header, which defeats DNS rebinding (an
//     attacker's domain re-pointed at 127.0.0.1 still sends its own name),
//   - if a browser attached an Origin, come from one of this app's own pages, and
//   - if the browser says (Sec-Fetch-Site) another site started it, be a plain
//     page load: a top-level navigation, or an overlay page in a frame.
//
// No Origin is not proof of a safe caller on its own. OBS and non-browser
// clients such as the Macro Deck plugin send none, but neither does a browser on
// a GET navigation, so another site could load any page here in a hidden iframe
// or an <img>. With a page that echoed its URL back (the OAuth callbacks used
// to), that ran the other site's script as this origin, with the whole dashboard
// API behind it. The Sec-Fetch rule closes that door for every current browser.
// Cross-site navigations still have to work: Twitch and Spotify redirect back
// here after sign-in.

const LOCAL_NAMES = new Set(['localhost', '127.0.0.1']);

// The pages OBS loads as browser sources. Read-only displays, so another site
// framing one (an overlay editor's preview, say) gains nothing.
const FRAMEABLE_PATHS = new Set(['/alerts', '/chat', '/overlay', '/nowplaying']);

function pathOnly(url) {
  const p = String(url || '/').split(/[?#]/)[0];
  return p.replace(/\/+$/, '') || '/';
}

/**
 * Sec-Fetch-Site / -Mode / -Dest are sent by every current browser, to
 * localhost too (it counts as a secure context). Absent means an older browser
 * or not a browser, which the Origin rule already covers for anything but GET.
 */
function fetchContextAllowed(headers, method = 'GET', url = '/') {
  const site = headers['sec-fetch-site'];
  if (site === undefined || site === 'same-origin' || site === 'none') return true;
  // 'cross-site', or 'same-site': an app on another localhost port is same-site
  // (ports don't count towards a site), and no more trusted for it.
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (headers['sec-fetch-mode'] !== 'navigate') return false;
  const dest = headers['sec-fetch-dest'];
  if (dest === 'document') return true;
  if (dest === 'iframe' || dest === 'frame') return FRAMEABLE_PATHS.has(pathOnly(url));
  return false;
}

function isLocalRequest(headers, port, method, url) {
  const host = String(headers.host || '');
  const i = host.lastIndexOf(':');
  const name = (i === -1 ? host : host.slice(0, i)).toLowerCase();
  if (!LOCAL_NAMES.has(name)) return false;

  const origin = headers.origin;
  if (origin !== undefined &&
      origin !== `http://localhost:${port}` && origin !== `http://127.0.0.1:${port}`) return false;

  return fetchContextAllowed(headers, method, url);
}

/**
 * For anything a page here writes back from a request or a third party (an
 * OAuth error, a token endpoint's message): text, never markup.
 */
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

module.exports = { isLocalRequest, fetchContextAllowed, escapeHtml };
