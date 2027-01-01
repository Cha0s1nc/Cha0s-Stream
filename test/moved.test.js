'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { oldFolder, bringAlong } = require('../electron/moved');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'moved-'));
const put = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
};
const list = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => !e.isDirectory())
  .map(e => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
const app = (appData, switches = []) => ({ getPath: () => appData, commandLine: { hasSwitch: s => switches.includes(s) } });

const OLD = {
  'config.json': '{"TWITCH_OAUTH":"kept"}', 'requests.json': '[]', '.env': 'A=1', 'plugin-store.json': '{}',
  'sounds/horn.mp3': 'horn', 'plugins/mine.js': 'x', 'Local Storage/leveldb/000003.log': 'theme',
  'Cache/big': 'x', 'GPUCache/big': 'x', 'DawnWebGPUCache/big': 'x', 'lockfile': '', 'SingletonCookie': '',
};

test('everything but caches and locks comes along, once, and the old folder stays as it was', () => {
  const root = tmp();
  const [from, to] = [path.join(root, 'cha0s-stream'), path.join(root, 'crosscurrent')];
  put(from, OLD);
  put(to, { 'SingletonCookie': 'mine' }); // Chromium may have made the folder already
  assert.equal(oldFolder(app(root), {}), from);
  assert.equal(bringAlong(from, to), true);
  assert.deepEqual(list(to), ['.env', 'Local Storage/leveldb/000003.log', 'SingletonCookie', 'config.json', 'plugin-store.json', 'plugins/mine.js', 'requests.json', 'sounds/horn.mp3']);
  assert.equal(fs.readFileSync(path.join(to, 'config.json'), 'utf8'), OLD['config.json']);
  assert.equal(fs.readFileSync(path.join(to, 'SingletonCookie'), 'utf8'), 'mine');
  assert.deepEqual(list(from), Object.keys(OLD).sort());

  fs.writeFileSync(path.join(to, 'config.json'), '{"changed":"since"}');
  assert.equal(bringAlong(from, to), false);
  assert.equal(fs.readFileSync(path.join(to, 'config.json'), 'utf8'), '{"changed":"since"}');
});

test('a copy that fails halfway is not taken for done, and the next start finishes it', () => {
  const root = tmp();
  const [from, to] = [path.join(root, 'cha0s-stream'), path.join(root, 'crosscurrent')];
  put(from, { 'config.json': '{}', 'sounds/horn.mp3': 'horn' });
  put(to, { 'sounds': 'a file where the folder should go' });
  assert.throws(() => bringAlong(from, to));
  assert.equal(fs.existsSync(path.join(to, 'config.json')), false);
  fs.rmSync(path.join(to, 'sounds'));
  assert.equal(bringAlong(from, to), true);
  assert.deepEqual(list(to), ['config.json', 'sounds/horn.mp3']);
});

test('nothing to bring: a new install, or a folder picked by hand', () => {
  const root = tmp();
  assert.equal(oldFolder(app(root), {}), null);
  put(root, { 'cha0s-stream/config.json': '{}' });
  assert.equal(oldFolder(app(root, ['user-data-dir']), {}), null);
});

test('the Flatpak looks where the old Flatpak kept its settings', () => {
  const home = tmp();
  put(home, { '.var/app/xyz.chaosinc.stream/config/cha0s-stream/config.json': '{}' });
  assert.equal(oldFolder(app('/nowhere'), { FLATPAK_ID: 'dev.fallwater.crosscurrent' }, home), path.join(home, '.var/app/xyz.chaosinc.stream/config/cha0s-stream'));
  const manifest = fs.readFileSync(path.join(__dirname, '../packaging/flatpak/flatpak-template.yml'), 'utf8');
  assert.match(manifest, /--filesystem=~\/\.var\/app\/xyz\.chaosinc\.stream:ro/);
});
