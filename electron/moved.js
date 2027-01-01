// Brings settings along from Cha0s Stream, this app's name until it became
// Crosscurrent. Electron names the settings folder after the app, so the new
// name alone would start empty: no sign-ins, sounds, plugins or song requests.
//
// The old folder is copied, never changed, and stays as a backup.

const fs = require('fs');
const os = require('os');
const path = require('path');

const OLD_NAME = 'cha0s-stream';

// Chromium makes these again by itself, and the lock files belong to a running copy.
const LEAVE = /^(Singleton.*|lockfile|Cache|Code Cache|GPUCache|ShaderCache|GrShaderCache|Dawn.*Cache|Crashpad|blob_storage|logs)$/;

/** The old app's settings folder, or null when there is none to take from. */
function oldFolder(app, env = process.env, home = os.homedir()) {
  // Started with --user-data-dir: that folder is meant, as it is.
  if (app.commandLine.hasSwitch('user-data-dir')) return null;
  const old = env.FLATPAK_ID
    // Each Flatpak keeps its own folders; the manifest lets this one read the old one's.
    ? path.join(home, '.var', 'app', 'xyz.chaosinc.stream', 'config', OLD_NAME)
    : path.join(app.getPath('appData'), OLD_NAME);
  return fs.existsSync(path.join(old, 'config.json')) ? old : null;
}

/**
 * Copies `from` into `to` unless `to` already has settings. config.json goes
 * last, by rename, so a copy that was cut short counts as not done.
 * @returns {boolean} whether it copied. Throws when it could not.
 */
function bringAlong(from, to) {
  const config = path.join(to, 'config.json');
  if (fs.existsSync(config)) return false;
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    if (name === 'config.json' || LEAVE.test(name)) continue;
    fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true, force: true, verbatimSymlinks: true });
  }
  fs.copyFileSync(path.join(from, 'config.json'), `${config}.part`);
  fs.renameSync(`${config}.part`, config);
  return true;
}

module.exports = { oldFolder, bringAlong };
