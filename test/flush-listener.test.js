'use strict';

// Run: npm test
//
// Saving settings restarts the listener. Everything the old one reported before
// that has to be in before the save is written, or it puts old values back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const { flushListener } = require('../electron/flush-listener');

test('the listener answers a flush after everything it was told to save', { timeout: 30000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-flush-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = fork(path.join(__dirname, '..', 'listener.js'), [], {
    silent: true,
    // Nothing real: no .env, no OBS, scratch folders.
    env: {
      PATH: process.env.PATH, HOME: dir, ELECTRON_MODE: 'true', LISTENER_PORT: String(port), OBS_PORT: '1',
      DOTENV_CONFIG_PATH: path.join(dir, '.env'), SOUNDS_DIR: path.join(dir, 'sounds'), PLUGINS_DIR: path.join(dir, 'plugins'),
      PLUGIN_STORE_PATH: path.join(dir, 'plugin-store.json'), REQUESTS_PATH: path.join(dir, 'requests.json'), SEVENTV_CACHE_FILE: path.join(dir, 'emotes.json'),
    },
  });
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const saved = [];
  child.on('message', (m) => { if (m.type === 'persist') saved.push(m.patch.REDEEM_ACTIONS); });

  const post = (name) => fetch(`http://localhost:${port}/api/redeems`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redeems: { [name]: { type: 'sound', sound: 'a.mp3' } } }),
  });
  for (let i = 0; ; i++) {
    try { await post('first'); break; } catch (err) { if (i > 100) throw err; await new Promise(r => setTimeout(r, 100)); }
  }
  for (let i = 0; i < 20; i++) {
    assert.equal((await post(`edit${i}`)).status, 200);
    await flushListener(child);
    assert.match(saved.at(-1), new RegExp(`"edit${i}"`));
  }
});

test('a listener that is gone or never answers does not hold up a save', { timeout: 10000 }, async (t) => {
  await flushListener(undefined);
  const deaf = fork('-e', [], { execArgv: ['-e', 'process.on("message", () => {})'], silent: true });
  t.after(() => deaf.kill());
  await flushListener(deaf);
  const gone = flushListener(deaf);
  deaf.kill();
  await gone;
  await flushListener(deaf);
});
