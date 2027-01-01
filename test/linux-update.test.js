'use strict';

// Run: npm test
//
// The tarball self-update on Linux: what may update itself, unpacking and
// checking the new version, and the swap that replaces the folder and
// relaunches it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { selfUpdateBlocker, findAppRoot, stageTarball, installTarball, installAppImage } = require('../electron/linux-update');

const linuxOnly = { skip: process.platform !== 'linux' && 'needs Linux' };

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stream-linux-update-'));
}

// A fake app folder: an executable that records it ran, and a version file.
function fakeApp(dir, version, marker) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cha0s-stream'), `#!/bin/sh\necho ${version} > "${marker}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'VERSION'), version);
}
const readVersion = (dir) => fs.readFileSync(path.join(dir, 'VERSION'), 'utf8');

// A tarball laid out the way electron-builder makes them: one folder inside.
function fakeTarball(root, version, marker) {
  const src = path.join(root, 'src');
  fakeApp(path.join(src, `cha0s-stream-${version}`), version, marker);
  const tarPath = path.join(root, `cha0s-stream-${version}.tar.gz`);
  execFileSync('tar', ['-czf', tarPath, '-C', src, `cha0s-stream-${version}`]);
  return tarPath;
}

test('only a writable tarball install on Linux updates itself', linuxOnly, () => {
  const root = tmp();
  const dir = path.join(root, 'app');
  fs.mkdirSync(dir);
  assert.equal(selfUpdateBlocker(dir, {}), null);
  assert.match(selfUpdateBlocker(dir, { APPIMAGE: '/x.AppImage' }), /AppImage/);
  assert.match(selfUpdateBlocker(dir, { FLATPAK_ID: 'xyz.chaosinc.stream' }), /Flatpak/);
  assert.match(selfUpdateBlocker('/opt/Cha0s Stream', {}), /package manager/);
  assert.match(selfUpdateBlocker(dir, {}, 'darwin'), /not Linux/);
});

test('a folder this account cannot write is refused', { skip: (process.platform !== 'linux' || process.getuid?.() === 0) && 'needs Linux, not root' }, () => {
  const root = tmp();
  const dir = path.join(root, 'app');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o555);
  try {
    assert.match(selfUpdateBlocker(dir, {}), /cannot write/);
  } finally {
    fs.chmodSync(dir, 0o755);
  }
});

test('the app is found at the top of the tarball or in its one folder', () => {
  const root = tmp();
  fakeApp(path.join(root, 'flat'), '1.0.0', '/dev/null');
  assert.equal(findAppRoot(path.join(root, 'flat'), 'cha0s-stream'), path.join(root, 'flat'));
  fakeApp(path.join(root, 'wrapped', 'cha0s-stream-1.0.0'), '1.0.0', '/dev/null');
  assert.equal(findAppRoot(path.join(root, 'wrapped'), 'cha0s-stream'), path.join(root, 'wrapped', 'cha0s-stream-1.0.0'));
  fs.mkdirSync(path.join(root, 'empty'));
  assert.throws(() => findAppRoot(path.join(root, 'empty'), 'cha0s-stream'), /no cha0s-stream/);
});

test('a tarball of the wrong version is refused and leaves nothing behind', linuxOnly, async () => {
  const root = tmp();
  const installDir = path.join(root, 'install', 'Cha0s Stream');
  fakeApp(installDir, '2.4.0', '/dev/null');
  const tarPath = fakeTarball(root, '2.5.0', '/dev/null');
  await assert.rejects(
    stageTarball({ tarPath, installDir, exeName: 'cha0s-stream', expectedVersion: '2.6.0', readVersion }),
    /contains version 2.5.0, expected 2.6.0/);
  assert.deepEqual(fs.readdirSync(path.dirname(installDir)), ['Cha0s Stream']);
});

test('the new version replaces the folder once the app quits, and relaunches', linuxOnly, async () => {
  const root = tmp();
  const marker = path.join(root, 'launched');
  const installDir = path.join(root, 'install', 'Cha0s Stream');
  fakeApp(installDir, '2.4.0', marker);
  const tarPath = fakeTarball(root, '2.5.0', marker);

  // Stands in for the running app: the swap waits for it to exit.
  const app = spawn('sleep', ['0.5']);
  const { logPath } = await installTarball({
    tarPath, execPath: path.join(installDir, 'cha0s-stream-bin'), // what the launcher runs
    expectedVersion: '2.5.0',
    pid: app.pid, readVersion,
  });

  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(fs.readFileSync(path.join(installDir, 'VERSION'), 'utf8'), '2.5.0');
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), '2.5.0', fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : 'no log');
  assert.deepEqual(fs.readdirSync(path.dirname(installDir)), ['Cha0s Stream']);
});

test('a version whose program has the next name goes in too, and that one is started', linuxOnly, async () => {
  const root = tmp();
  const marker = path.join(root, 'launched');
  const installDir = path.join(root, 'install', 'Cha0s Stream');
  fakeApp(installDir, '2.6.0', marker);
  const src = path.join(root, 'src', 'crosscurrent-3.0.0');
  fakeApp(src, '3.0.0', marker);
  fs.renameSync(path.join(src, 'cha0s-stream'), path.join(src, 'crosscurrent'));
  const tarPath = path.join(root, 'new.tar.gz');
  execFileSync('tar', ['-czf', tarPath, '-C', path.join(root, 'src'), 'crosscurrent-3.0.0']);

  const app = spawn('sleep', ['0.5']);
  await installTarball({ tarPath, execPath: path.join(installDir, 'cha0s-stream-bin'), expectedVersion: '3.0.0', pid: app.pid, readVersion });
  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), '3.0.0');
  assert.deepEqual(fs.readdirSync(installDir).sort(), ['VERSION', 'crosscurrent']);
});

test('the new AppImage takes the old one\'s place, can run, and starts once the app quits', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, async () => {
  const root = tmp();
  const marker = path.join(root, 'launched');
  const appImage = path.join(root, 'My Apps', 'Cha0s.Stream-2.5.0.AppImage');
  fs.mkdirSync(path.dirname(appImage));
  fs.writeFileSync(appImage, 'old', { mode: 0o755 });
  const newPath = path.join(root, 'Cha0s.Stream-2.6.0.AppImage');
  fs.writeFileSync(newPath, `#!/bin/sh\necho "$0" > "${marker}"\n`, { mode: 0o644 });

  const app = spawn('sleep', ['1']);
  installAppImage({ newPath, appImage, pid: app.pid });
  assert.deepEqual(fs.readdirSync(path.dirname(appImage)), [path.basename(appImage)]);
  assert.equal(fs.existsSync(newPath), false);
  assert.equal(fs.existsSync(marker), false, 'started before the old copy quit');

  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise(r => setTimeout(r, 100));
  assert.notEqual(app.exitCode, null);
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), appImage);
});

test('an AppImage that cannot be replaced is left alone', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs a POSIX system, not root' }, () => {
  const root = tmp();
  const dir = path.join(root, 'locked');
  const appImage = path.join(dir, 'app.AppImage');
  fs.mkdirSync(dir);
  fs.writeFileSync(appImage, 'old', { mode: 0o755 });
  const newPath = path.join(root, 'new.AppImage');
  fs.writeFileSync(newPath, 'new');
  fs.chmodSync(dir, 0o555);
  try {
    assert.throws(() => installAppImage({ newPath, appImage, pid: 1 }), /EACCES/);
    assert.equal(fs.readFileSync(appImage, 'utf8'), 'old');
    assert.equal(fs.existsSync(newPath), true);
  } finally {
    fs.chmodSync(dir, 0o755);
  }
});
