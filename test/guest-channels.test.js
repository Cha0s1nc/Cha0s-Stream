'use strict';

// Run: npm test. Nothing here connects anywhere: Twitch is faked.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createGuestChannels } = require('../guest-channels');
const { createIrcReader } = require('../irc-guest');
const { parseIrcModeration, parseIrcMessage } = require('../irc-parse');

function setup() {
  const t = { map: {}, session: 's1', reconnecting: true, joined: new Set(), subscribed: [], saved: null };
  t.answer = { subIds: ['sub1'] };
  t.guests = createGuestChannels({
    channels: () => t.map,
    session: () => t.session,
    homeId: () => '1',
    homeLogin: () => 'myself',
    reconnecting: () => t.reconnecting,
    lookupId: async login => (login === 'nobody_here' ? null : '42'),
    subscribe: async id => { t.subscribed.push(id); return t.answer; },
    unsubscribe: async () => {},
    irc: { join: l => t.joined.add(l), leave: l => t.joined.delete(l) },
    persist: () => { t.saved = Object.keys(t.map); },
    changed: () => {},
    log: () => {},
  });
  return t;
}

test('a refused but real channel falls back to IRC and keeps Twitch\'s reason', async () => {
  const t = setup();
  t.answer = { status: 403, message: 'subscription missing proper authorization' };
  const r = await t.guests.join('friend_chan');
  assert.equal(r.fallback, true);
  assert.equal(r.reason, '403 subscription missing proper authorization');
  assert.ok(t.joined.has('friend_chan'));
  await t.guests.leave('friend_chan');
  assert.equal(t.joined.size, 0);
});

test('a channel that does not exist is an error, not a fallback', async () => {
  const t = setup();
  const r = await t.guests.join('nobody_here');
  assert.equal(r.ok, false);
  assert.equal(t.joined.size, 0);
});

test('a join while reconnecting waits for the next welcome', async () => {
  const t = setup();
  t.session = null;
  const r = await t.guests.join('friend_chan');
  assert.equal(r.pending, true);
  assert.deepEqual(t.subscribed, []);
  assert.deepEqual(t.saved, ['friend_chan']);
  t.session = 's2';
  await t.guests.resubscribe({ fresh: false });
  assert.deepEqual(t.subscribed, ['42']);
  assert.equal(t.map.friend_chan.pending, undefined);
});

test('a join with no reconnect coming fails', async () => {
  const t = setup();
  t.session = null;
  t.reconnecting = false;
  assert.equal((await t.guests.join('friend_chan')).ok, false);
});

test('a join before the first welcome keeps the saved channels', async () => {
  const t = setup();
  t.session = null;
  t.guests.seed('["older_one"]');
  await t.guests.join('friend_chan');
  assert.deepEqual(t.saved, ['older_one', 'friend_chan']);
});

test('a failed channel can be retried', async () => {
  const t = setup();
  t.map.friend_chan = { id: null, subIds: [], error: 'Lookup failed: 500' };
  const r = await t.guests.join('friend_chan');
  assert.equal(r.already, undefined);
  assert.deepEqual(t.subscribed, ['42']);
  assert.equal((await t.guests.join('friend_chan')).already, true);
});

test('our own channel is never a guest, so never IRC', async () => {
  const t = setup();
  t.guests.seed('["myself"]');
  assert.deepEqual(Object.keys(t.map), []);
  assert.equal((await t.guests.join('myself')).ok, false);
});

test('the IRC reader joins, answers PING, shows chat and reports removals', () => {
  let socket;
  class FakeSocket extends EventEmitter {
    constructor() { super(); socket = this; this.readyState = 1; this.sent = []; }
    send(line) { this.sent.push(line); }
    close() { this.emit('close'); }
  }
  const chats = [], removals = [];
  const irc = createIrcReader({ WebSocket: FakeSocket, onChat: c => chats.push(c), onRemove: r => removals.push(r) });
  irc.join('friend_chan');
  socket.emit('open');
  assert.equal(socket.sent[0], 'CAP REQ :twitch.tv/tags twitch.tv/commands');
  assert.match(socket.sent[1], /^NICK justinfan\d+$/);
  assert.equal(socket.sent[2], 'JOIN #friend_chan');
  socket.emit('message', 'PING :tmi.twitch.tv\r\n@id=m1;user-id=7;room-id=42 :a!a@a PRIVMSG #friend_chan :!skip\r\n');
  assert.equal(socket.sent[3], 'PONG :tmi.twitch.tv');
  assert.equal(chats[0].message, '!skip');
  assert.equal(chats[0].historical, undefined);
  socket.emit('message', '@target-user-id=7;tmi-sent-ts=5 :tmi.twitch.tv CLEARCHAT #friend_chan :a\r\n');
  assert.deepEqual(removals, [{ channel: 'friend_chan', kind: 'user', userId: '7', ts: 5 }]);
  irc.leave('friend_chan');
  assert.ok(socket.sent.includes('PART #friend_chan'));
});

test('CLEARCHAT, CLEARMSG and /me lines', () => {
  assert.deepEqual(parseIrcModeration('@tmi-sent-ts=1 :tmi.twitch.tv CLEARCHAT #abcd'), { channel: 'abcd', kind: 'clear', ts: 1 });
  assert.deepEqual(parseIrcModeration('@target-msg-id=x;tmi-sent-ts=2 :tmi.twitch.tv CLEARMSG #abcd :words'),
    { channel: 'abcd', kind: 'message', id: 'x', ts: 2 });
  assert.equal(parseIrcModeration('@id=1 :a!a@a PRIVMSG #abcd :CLEARCHAT'), null);
  assert.equal(parseIrcMessage('@id=1 :a!a@a PRIVMSG #abcd :\x01ACTION waves\x01').message, 'waves');
});
