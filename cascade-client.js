'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Cascade's control server requires a token on every request (any local webpage
// can otherwise reach a loopback port). Two Cascade apps can be installed side by
// side, and each writes its own token file:
//
//   - The new (Flutter) app: `control-token` in its app data folder, only while
//     "Let Cha0s Stream connect" is on. Deleted when that is turned off.
//   - The classic (Electron) app: ~/.cascade-control-token. Never deleted, so it
//     can still be there while the new app is the one running.
//
// The new app's file goes first, and a 401 means the other app has the port, so
// the next token is tried. Both are re-read on every call since they are tiny
// local files and either can change while Stream runs.
function cascadeTokenFiles() {
  const home = os.homedir();
  // Where Flutter's getApplicationSupportDirectory() points on each platform.
  const appData = {
    darwin: () => path.join(home, 'Library', 'Application Support', 'xyz.chaosinc.cascade'),
    win32: () => path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'xyz.chaosinc', 'cascade'),
  }[process.platform] || (() => path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'xyz.chaosinc.cascade'));
  return [path.join(appData(), 'control-token'), path.join(home, '.cascade-control-token')];
}

function readToken(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

// fetch() for the control server. A 401 is refused before anything runs, so
// sending a control action again with the other token cannot do it twice.
async function cascadeFetch(route, options = {}, base = 'http://127.0.0.1:47847') {
  const tokens = cascadeTokenFiles().map(readToken).filter(Boolean);
  const send = (headers) => fetch(base + route, { ...options, headers: { ...options.headers, ...headers } });
  if (!tokens.length) return send();
  let res;
  for (const token of tokens) {
    res = await send({ 'X-Cascade-Token': token });
    if (res.status !== 401) break;
  }
  return res;
}

module.exports = { cascadeFetch, cascadeTokenFiles };
