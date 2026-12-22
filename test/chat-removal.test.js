'use strict';

// Run: npm test. Payloads are the examples from dev.twitch.tv's EventSub reference.

const test = require('node:test');
const assert = require('node:assert/strict');
const { removalFor } = require('../stream-events');
const { matchesRemoval, withoutRemoved, rowRemoved } = require('../public/chat-removal');

const msgs = [
  { channel: 'cool_user', id: 'a', userId: '7734', ts: 10 },
  { channel: 'cool_user', id: 'b', userId: '1', ts: 10 },
  { channel: 'other', id: 'c', userId: '7734', ts: 10 },
  { channel: 'cool_user', id: 'd', userId: '7734', ts: 30 },
];
const left = r => withoutRemoved(msgs, [r]).map(m => m.id).join('');
const base = { broadcaster_user_login: 'Cool_User' };

test('a deleted message goes, and only that one', () => {
  const r = removalFor('channel.chat.message_delete', { ...base, target_user_id: '7734', message_id: 'a' }, 20);
  assert.equal(left(r), 'bcd');
});

test('a ban takes that person in that room only, and not what they say afterwards', () => {
  const r = removalFor('channel.chat.clear_user_messages', { ...base, target_user_id: '7734' }, 20);
  assert.equal(left(r), 'bcd');
});

test('a chat clear empties one room', () => {
  assert.equal(left(removalFor('channel.chat.clear', base, 20)), 'cd');
});

test('rows are matched by their data attributes, whatever their age', () => {
  const r = { channel: 'cool_user', kind: 'user', userId: '7734', ts: 1 };
  assert.ok(rowRemoved({ dataset: { channel: 'cool_user', userId: '7734' } }, r));
  assert.ok(!rowRemoved({ dataset: { channel: 'other', userId: '7734' } }, r));
  // A removal missing its target must not take the whole room.
  assert.ok(!matchesRemoval({ channel: 'cool_user', kind: 'user' }, msgs[0]));
  assert.ok(!matchesRemoval({ channel: 'cool_user', kind: 'message' }, { channel: 'cool_user' }));
});
