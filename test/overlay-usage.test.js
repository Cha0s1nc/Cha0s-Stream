'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const { overlayForUrl, overlayForSocket, deriveStates } = require('../overlay-usage');

test('browser source URLs map to our overlays, query strings and all', () => {
  assert.equal(overlayForUrl('http://localhost:3000/alerts', 3000), 'events');
  assert.equal(overlayForUrl('http://127.0.0.1:3000/chat/', 3000), 'chat');
  assert.equal(overlayForUrl('http://localhost:3000/nowplaying?theme=vinyl&align=center', 3000), 'nowplaying');
  assert.equal(overlayForUrl('http://localhost:3000/overlay', 3000), 'combined');
});

test('anything else is not ours', () => {
  assert.equal(overlayForUrl('http://localhost:3001/alerts', 3000), null);         // another port
  assert.equal(overlayForUrl('https://example.com/alerts', 3000), null);           // another host
  assert.equal(overlayForUrl('http://localhost:3000/', 3000), null);               // the dashboard
  assert.equal(overlayForUrl('http://localhost:3000/alertsx', 3000), null);
  assert.equal(overlayForUrl(undefined, 3000), null);                              // local file source
});

test('sockets only count when they name a real overlay', () => {
  assert.equal(overlayForSocket('/?overlay=chat'), 'chat');
  assert.equal(overlayForSocket('/'), null);
  assert.equal(overlayForSocket('/?overlay=__proto__'), null);
  assert.equal(overlayForSocket(undefined), null);
});

test('live needs OBS; in OBS but off air, or connected anywhere, is loaded', () => {
  const s = deriveStates(true,
    [{ overlay: 'events', active: true }, { overlay: 'events', active: false }, { overlay: 'chat', active: false }],
    { nowplaying: 1 });
  assert.deepEqual(s.events, { state: 'live', inObs: 2, connected: 0 });
  assert.deepEqual(s.chat, { state: 'loaded', inObs: 1, connected: 0 });
  assert.deepEqual(s.nowplaying, { state: 'loaded', inObs: 0, connected: 1 });
  assert.deepEqual(s.combined, { state: 'absent', inObs: 0, connected: 0 });
});

test('with OBS gone, stale sources never claim live', () => {
  const s = deriveStates(false, [{ overlay: 'events', active: true }], { events: 1 });
  assert.deepEqual(s.events, { state: 'loaded', inObs: 0, connected: 1 });
});
