'use strict';

// Run: npm test
//
// The Mac's in-place update: which IDs it takes, where the new app goes, and the
// script that swaps the two. Mounting and signing need a Mac.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { acceptsId, targetFor, SWAP_SCRIPT } = require('../electron/mac-update');

test('an update has the app’s own ID or its next one, and nothing else', () => {
  const [was, next] = ['xyz.chaosinc.stream', 'dev.fallwater.crosscurrent'];
  assert.equal(acceptsId(was, was), true);
  assert.equal(acceptsId(was, next), true);
  for (const other of ['xyz.chaosinc.cascade', 'dev.fallwater.cascade', 'dev.fallwater', 'com.example.app', '', undefined]) assert.equal(acceptsId(was, other), false, String(other));
  assert.equal(acceptsId(next, next), true);
  assert.equal(acceptsId(next, was), false, 'never back');
  assert.equal(acceptsId('com.example.app', undefined), false);
});

test('only the release with the new ID brings its own file name', () => {
  const none = () => false;
  assert.equal(targetFor('/Applications/Cha0s Stream.app', 'Crosscurrent.app', true, none), '/Applications/Crosscurrent.app');
  assert.equal(targetFor('/Applications/Mine.app', 'Cha0s Stream.app', false, none), '/Applications/Mine.app');
  assert.equal(targetFor('/Applications/Cha0s Stream.app', 'Crosscurrent.app', true, () => true), '/Applications/Cha0s Stream.app');
});

test('the swap script', { skip: process.platform === 'win32' && 'needs sh' }, async (t) => {
  const swap = (staged, renamed) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-mac-swap-'));
    const at = name => path.join(dir, name);
    const put = (name, text) => { fs.mkdirSync(at(name)); fs.writeFileSync(path.join(at(name), 'which'), text); };
    // A stand-in for open(1), so nothing starts.
    fs.mkdirSync(at('bin'));
    fs.writeFileSync(at('bin/open'), `#!/bin/sh\necho "$1" > "${at('opened')}"\n`, { mode: 0o755 });
    fs.writeFileSync(at('swap.sh'), SWAP_SCRIPT);
    put('Cha0s Stream.app', 'old');
    if (staged) put('.staged.app', 'new');
    const gone = spawnSync('true').pid;
    const args = [at('swap.sh'), String(gone), at('Cha0s Stream.app'), at('.staged.app'), at('.previous.app'), at('log'), '', ...(renamed ? [at('Crosscurrent.app')] : [])];
    const { status } = spawnSync('/bin/sh', args, { env: { ...process.env, PATH: `${at('bin')}:${process.env.PATH}` } });
    assert.equal(status, 0);
    const apps = fs.readdirSync(dir).filter(f => f.endsWith('.app')).map(f => [f, fs.readFileSync(path.join(at(f), 'which'), 'utf8')]);
    return { apps, opened: path.basename(fs.readFileSync(at('opened'), 'utf8').trim()) };
  };
  await t.test('puts the new app where the old one was', () =>
    assert.deepEqual(swap(true, false), { apps: [['Cha0s Stream.app', 'new']], opened: 'Cha0s Stream.app' }));
  await t.test('or under its new name, with the old one gone', () =>
    assert.deepEqual(swap(true, true), { apps: [['Crosscurrent.app', 'new']], opened: 'Crosscurrent.app' }));
  await t.test('and brings the old one back when that fails', () =>
    assert.deepEqual(swap(false, true), { apps: [['Cha0s Stream.app', 'old']], opened: 'Cha0s Stream.app' }));
});

// electron-builder makes this from the app's ID, so a new ID would have Windows
// install a second copy beside the first. It stays the one everyone has.
test('the Windows installer keeps its install ID', () => {
  assert.equal(require('../package.json').build.nsis.guid, '2fbf68a7-7c44-5d0b-b26b-be083504a720');
});
