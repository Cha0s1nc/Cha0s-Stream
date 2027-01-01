// Installs a downloaded tarball update in place on Linux: the new version's
// folder replaces the running one and relaunches, the way mac-update.js does
// for the .app on macOS.
//
//   1. Unpack the tarball into a staging folder beside the installed one. Same
//      parent, so the final swap is a rename on one filesystem, not a copy
//      that a quit could interrupt halfway.
//   2. Check the staged copy before touching anything: it has the app's own
//      executable, and its version is the one being installed.
//   3. Hand off to a small shell script and quit. The script waits for this
//      process to exit, moves the old folder aside, moves the new one into
//      place, deletes the old one and relaunches. If moving the new one in
//      fails, it puts the old folder back, so a failed update never leaves no
//      app at all.
//
// Only for a copy unpacked from the tarball into a folder this account can
// write (and whose parent it can write, for the staging folder and the swap).
// selfUpdateBlocker() says why anything else can't, and main.js sends those to
// the release page instead, except the AppImage, which installAppImage() below
// swaps as a file. The Flatpak updates from its remote, and an old deb or rpm
// under /opt belongs to the package manager.
//
// Trust rests on the HTTPS download and the release digest main.js verifies
// before this runs, as on macOS.

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { encoding: 'utf8' }, (err, stdout, stderr) => {
    if (err) reject(new Error(`${path.basename(cmd)} failed: ${(stderr || err.message).trim()}`));
    else resolve(stdout.trim());
  });
});

// POSIX sh and coreutils only. Gives up after a minute if the app never exits,
// leaving the installed copy untouched.
const SWAP_SCRIPT = `#!/bin/sh
PID="$1"; TARGET="$2"; STAGED="$3"; BACKUP="$4"; LOG="$5"; EXE="$6"
exec >>"$LOG" 2>&1
echo "$(date) waiting for pid $PID to quit"
tries=0
while kill -0 "$PID" 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -gt 300 ]; then
    echo "gave up waiting; update not applied"
    rm -rf "$STAGED"
    exit 1
  fi
  sleep 0.2
done
rm -rf "$BACKUP"
if mv "$TARGET" "$BACKUP"; then
  if mv "$STAGED" "$TARGET"; then
    rm -rf "$BACKUP"
    echo "installed $TARGET"
  else
    echo "could not move the new version into place; restoring the old one"
    mv "$BACKUP" "$TARGET"
    rm -rf "$STAGED"
  fi
else
  echo "could not move the old version aside; update not applied"
  rm -rf "$STAGED"
fi
cd "$TARGET" && nohup "$TARGET/$EXE" >/dev/null 2>&1 &
`;

/**
 * Why this install can't update itself in place, or null if it can.
 * @param {string} installDir the folder holding the running executable
 * @param {NodeJS.ProcessEnv} [env]
 */
function selfUpdateBlocker(installDir, env = process.env, platform = process.platform) {
  if (platform !== 'linux') return 'not Linux';
  if (env.APPIMAGE) return 'running as an AppImage';
  if (env.FLATPAK_ID) return 'running as a Flatpak';
  if (installDir === '/opt' || installDir.startsWith('/opt/')) return 'installed by a package manager';
  for (const dir of [installDir, path.dirname(installDir)]) {
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      return `this account cannot write to ${dir}`;
    }
  }
  return null;
}

// What the program is called once the app is Crosscurrent. This release has to
// take that one too, or a tarball install could never move on.
const NEXT_EXE = { 'cha0s-stream': 'crosscurrent' };
const isProgram = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** Which of the two a copy has, its own name first. */
const exeIn = (dir, exeName) => [exeName, NEXT_EXE[exeName]].find(name => name && isProgram(path.join(dir, name)));

/** The folder inside an unpacked tarball that holds `exeName`: the top level
 *  itself, or its single subfolder (electron-builder wraps the app in one). */
function findAppRoot(dir, exeName) {
  if (exeIn(dir, exeName)) return dir;
  const subdirs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory());
  if (subdirs.length === 1 && exeIn(path.join(dir, subdirs[0].name), exeName)) {
    return path.join(dir, subdirs[0].name);
  }
  throw new Error(`the update has no ${exeName} in it`);
}

/** The version the packaged app inside `appRoot` carries. Electron reads
 *  inside app.asar as if it were a folder; plain Node (tests) cannot. */
function readPackagedVersion(appRoot) {
  const pkg = path.join(appRoot, 'resources', 'app.asar', 'package.json');
  return JSON.parse(fs.readFileSync(pkg, 'utf8')).version;
}

/**
 * Unpacks and checks the update beside the installed copy.
 * @returns {Promise<string>} the staged folder, ready to swap in
 */
async function stageTarball({ tarPath, installDir, exeName, expectedVersion, readVersion = readPackagedVersion, log = () => {} }) {
  const parent = path.dirname(installDir);
  const name = path.basename(installDir);
  const unpack = path.join(parent, `.${name}-update-${expectedVersion}.unpack`);
  const staged = path.join(parent, `.${name}-update-${expectedVersion}`);
  fs.rmSync(unpack, { recursive: true, force: true });
  fs.rmSync(staged, { recursive: true, force: true });
  fs.mkdirSync(unpack);
  try {
    log('Unpacking the new version…');
    await run('tar', ['-xzf', tarPath, '-C', unpack]);
    fs.renameSync(findAppRoot(unpack, exeName), staged);

    log('Checking the new version…');
    const got = readVersion(staged);
    if (got !== expectedVersion) throw new Error(`update contains version ${got}, expected ${expectedVersion}`);
  } catch (err) {
    fs.rmSync(staged, { recursive: true, force: true });
    throw err;
  } finally {
    fs.rmSync(unpack, { recursive: true, force: true });
  }
  return staged;
}

/**
 * @param {object} o
 * @param {string} o.tarPath         the downloaded, digest-verified tarball
 * @param {string} o.execPath        the running executable
 * @param {string} o.expectedVersion version the tarball must contain
 * @param {number} o.pid             the process the swap waits on
 * @param {(line: string) => void} [o.log]
 * @returns {Promise<{ logPath: string }>} once the swap script is running;
 *   the caller then quits the app.
 */
async function installTarball({ tarPath, execPath, expectedVersion, pid, log = () => {}, readVersion }) {
  const installDir = path.dirname(execPath);
  const blocker = selfUpdateBlocker(installDir);
  if (blocker) throw new Error(blocker);
  // The launcher starts cha0s-stream-bin (scripts/linux-launcher.sh). Relaunch
  // through it: it decides whether the sandbox can be used.
  const exeName = path.basename(execPath).replace(/-bin$/, '');
  const staged = await stageTarball({ tarPath, installDir, exeName, expectedVersion, log, ...(readVersion && { readVersion }) });

  const backup = path.join(path.dirname(installDir), `.${path.basename(installDir)}-previous`);
  const scriptPath = path.join(os.tmpdir(), `${exeName}-update-${process.pid}.sh`);
  const logPath = path.join(os.tmpdir(), `${exeName}-update.log`);
  fs.writeFileSync(scriptPath, SWAP_SCRIPT, { mode: 0o755 });
  const child = spawn('/bin/sh', [scriptPath, String(pid), installDir, staged, backup, logPath, exeIn(staged, exeName)], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  log(`Installing v${expectedVersion} and restarting…`);
  return { logPath };
}

// Waits for the app to quit, so its ports are free, then starts the new one.
const RELAUNCH_SCRIPT = `
tries=0
while kill -0 "$1" 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -gt 300 ] && exit 1
  sleep 0.2
done
cd /
exec "$2"
`;

/**
 * Puts a downloaded AppImage where the running one is and relaunches it. The
 * running copy keeps its open file, so replacing it right away is safe, and a
 * failure is known before the app quits. The path stays the same, version in
 * the name included, so shortcuts to it keep working.
 * @param {object} o
 * @param {string} o.newPath  the downloaded, digest-verified AppImage
 * @param {string} o.appImage the running AppImage ($APPIMAGE)
 * @param {number} o.pid      the process the relaunch waits on
 */
function installAppImage({ newPath, appImage, pid }) {
  // Copied beside it first: /tmp is often another filesystem, and the final
  // rename has to be all or nothing.
  const staged = path.join(path.dirname(appImage), `.${path.basename(appImage)}.update`);
  try {
    fs.copyFileSync(newPath, staged);
    fs.chmodSync(staged, fs.statSync(appImage).mode | 0o755);
    fs.renameSync(staged, appImage);
  } catch (err) {
    fs.rmSync(staged, { force: true });
    throw err;
  }
  fs.rmSync(newPath, { force: true });
  spawn('/bin/sh', ['-c', RELAUNCH_SCRIPT, 'sh', String(pid), appImage], { detached: true, stdio: 'ignore' }).unref();
}

module.exports = { selfUpdateBlocker, findAppRoot, stageTarball, installTarball, installAppImage };
