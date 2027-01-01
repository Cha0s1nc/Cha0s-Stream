'use strict';

// Run: npm test
//
// The launcher in the tarball: it starts the app without Chromium's sandbox
// only where the sandbox can't work, and passes arguments through untouched.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const afterPack = require('../scripts/after-pack').default;

const script = (file, body) => fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });

// A packed app folder whose executable prints its arguments, one per line.
async function pack(targets) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stream launcher-'));
  const app = path.join(root, 'app');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(app);
  fs.mkdirSync(bin);
  script(path.join(app, 'crosscurrent'), 'echo real; for a in "$@"; do echo "$a"; done');
  await afterPack({ electronPlatformName: 'linux', appOutDir: app, targets: targets.map(name => ({ name })) });
  return { root, app, bin };
}

function launch({ root, app, bin }, { userns, restricted }, args = [], exe = path.join(app, 'crosscurrent')) {
  // Stand-ins for the two things the launcher asks the system about.
  script(path.join(bin, 'unshare'), `exit ${userns ? 0 : 1}`);
  const flag = path.join(root, 'restrict');
  fs.writeFileSync(flag, restricted ? '1\n' : '0\n');
  const launcher = path.join(app, 'crosscurrent');
  fs.writeFileSync(launcher, fs.readFileSync(launcher, 'utf8')
    .replace('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', `"${flag}"`));
  return execFileSync(exe, args, { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}` } }).trim().split('\n');
}

const posix = { skip: process.platform === 'win32' && 'needs a POSIX shell' };

test('the sandbox stays on where it works', posix, async () => {
  assert.deepEqual(launch(await pack(['appImage', 'tar.gz']), { userns: true }, ['a b', '--x']), ['real', 'a b', '--x']);
});

test('the sandbox is off where user namespaces are blocked', posix, async () => {
  const app = await pack(['tar.gz']);
  assert.deepEqual(launch(app, { userns: false }, ['a b']), ['real', '--no-sandbox', 'a b']);
  // unshare is let through but AppArmor still blocks the app
  assert.deepEqual(launch(app, { userns: true, restricted: true }), ['real', '--no-sandbox']);
});

test('it starts through a symlink', posix, async () => {
  const app = await pack(['tar.gz']);
  const link = path.join(app.root, 'stream');
  fs.symlinkSync(path.join(app.app, 'crosscurrent'), link);
  assert.deepEqual(launch(app, { userns: true }, [], link), ['real']);
});

test('the Flatpak keeps the plain executable', posix, async () => {
  const { app } = await pack([]);
  assert.deepEqual(fs.readdirSync(app), ['crosscurrent']);
});
