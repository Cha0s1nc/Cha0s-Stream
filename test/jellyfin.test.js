'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const { authHeaders, searchPath, pickSession, borrowProblem } = require('../jellyfin');

test('requests use the one header Jellyfin 12 still takes', () => {
  assert.deepEqual(authHeaders('abc'), { Authorization: 'MediaBrowser Token="abc"' });
  assert.match(authHeaders().Authorization, /^MediaBrowser Client="Crosscurrent", .*DeviceId="crosscurrent"/);
});

test('a search asks for the typed words as the signed-in user', () => {
  for (const q of ['chinatown!', 'AC/DC', '100% Pure Love', 'You & Me', '\u591c\u306b\u99c6\u3051\u308b']) {
    const u = new URL(searchPath(q, { userId: 'u1', limit: 20 }), 'http://x');
    assert.equal(u.pathname, '/Items');
    assert.equal(u.searchParams.get('searchTerm'), q);
    assert.equal(u.searchParams.get('userId'), 'u1');
    assert.equal(u.searchParams.get('Limit'), '20');
  }
  assert.doesNotMatch(searchPath('x', { userId: null, limit: 1 }), /userId/);
});

test('in Cascade mode a request goes to Cascade, not to whatever else is playing', () => {
  const tv = { Id: 'tv', Client: 'Jellyfin Android TV', NowPlayingItem: {}, SupportsRemoteControl: true };
  const idle = { Id: 'c1', Client: 'Cascade Flutter', SupportsRemoteControl: true };
  const playing = { Id: 'c2', Client: 'Cascade', NowPlayingItem: {}, SupportsRemoteControl: true };
  assert.equal(pickSession([tv, idle], { cascade: true }).Id, 'c1');
  assert.equal(pickSession([tv, idle, playing], { cascade: true }).Id, 'c2');
  assert.equal(pickSession([tv, idle]).Id, 'tv');
  assert.equal(pickSession([tv], { cascade: true }).Id, 'tv');
  assert.equal(pickSession([{ ...idle, SupportsRemoteControl: false }], { cascade: true }), null);
  assert.equal(pickSession([{ ...idle, UserName: 'Jon' }], { username: 'someone' }), null);
  assert.equal(pickSession(null), null);
});

test('each way Cascade can keep its sign-in to itself gets its own words', () => {
  assert.match(borrowProblem(null), /not answering/);
  assert.match(borrowProblem(401), /refused/);
  assert.match(borrowProblem(404), /turn on the switch that lets this app use your Jellyfin sign-in/);
  assert.match(borrowProblem(500), /500/);
});
