'use strict';

// Run: npm test
//
// A save reaches the running listener: it keeps its process and its pages, and
// only reconnects what the save touched.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const { WebSocket } = require('ws');
const { applyToListener, needsRestart } = require('../electron/flush-listener');

const until = async (what, ready) => {
  for (let i = 0; i < 200; i++) {
    const got = await ready();
    if (got) return got;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`waited too long for ${what}`);
};

test('a save is taken by the running listener', { timeout: 30000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-live-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = fork(path.join(__dirname, '..', 'listener.js'), [], {
    silent: true,
    env: {
      PATH: process.env.PATH, HOME: dir, ELECTRON_MODE: 'true', LISTENER_PORT: String(port), OBS_HOST: '127.0.0.1', OBS_PORT: '1',
      MEDIA_CONTROL_MODE: 'jellyfin',
      DOTENV_CONFIG_PATH: path.join(dir, '.env'), SOUNDS_DIR: path.join(dir, 'sounds'), PLUGINS_DIR: path.join(dir, 'plugins'),
      PLUGIN_STORE_PATH: path.join(dir, 'plugin-store.json'), REQUESTS_PATH: path.join(dir, 'requests.json'), SEVENTV_CACHE_FILE: path.join(dir, 'emotes.json'),
    },
  });
  // Stands in for OBS: all that matters is who dials it.
  let dialled = 0;
  const obs = net.createServer(s => { dialled++; s.on('error', () => {}); s.destroy(); });
  await new Promise(r => obs.listen(0, '127.0.0.1', r));
  let page;
  t.after(() => { page?.terminate(); obs.close(); child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

  const read = () => fetch(`http://localhost:${port}/settings`).then(r => r.json(), () => null);
  await until('the listener', read);
  const inits = [];
  let closed = false;
  page = new WebSocket(`ws://127.0.0.1:${port}`);
  page.on('message', (raw) => { const m = JSON.parse(raw); if (m.event === 'init') inits.push(m); });
  page.on('close', () => { closed = true; });
  await until('the page', () => inits.length === 1);

  assert.equal(await applyToListener(child, { TTS_RATE: '180', OVERLAYS_ENABLED: '{"chat":true}' }), true);
  assert.equal((await read()).TTS_RATE, '180');
  assert.equal(inits.length, 1, 'nothing the page was given at the start has changed');

  assert.equal(await applyToListener(child, { MEDIA_CONTROL_MODE: 'os' }), true);
  await until('the page to hear of the new player', () => inits.at(-1).mediaMode === 'os');

  assert.equal(await applyToListener(child, { OBS_PORT: String(obs.address().port) }), true);
  await until('OBS to be dialled on its new port', () => dialled > 0);

  assert.equal(closed, false);
  assert.equal(child.exitCode, null);
  child.kill();
  assert.equal(await applyToListener(child, { TTS_RATE: '200' }, 2000), false, 'a listener that is gone is reported');
});

test('only a new port or Twitch channel needs a new listener', () => {
  const now = { LISTENER_PORT: '3000', TWITCH_CHANNEL: 'jon', OBS_HOST: 'localhost', TWITCH_OAUTH: 'a' };
  assert.equal(needsRestart(now, { ...now, OBS_HOST: '10.0.0.2', TWITCH_OAUTH: 'b' }), false);
  assert.equal(needsRestart(now, { ...now, LISTENER_PORT: '', TWITCH_CHANNEL: '#Jon' }), false, 'the same port and channel, written another way');
  assert.equal(needsRestart(now, { ...now, LISTENER_PORT: '3001' }), true);
  assert.equal(needsRestart(now, { ...now, TWITCH_CHANNEL: 'someone' }), true);
});
