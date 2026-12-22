'use strict';

// Run: npm test. Payloads are the examples from dev.twitch.tv's EventSub reference.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { feedSubscriptions, feedEntry, createFeed } = require('../stream-events');
const { describeEvent } = require('../public/chat-pane.js');

const warn = {
  broadcaster_user_id: '423374343', moderator_user_name: 'quotrok', action: 'warn',
  warn: { user_id: '141981764', user_name: 'TwitchDev', reason: 'cut it out', chat_rules_cited: null },
};

test('channel.moderate names the moderator and the reason', () => {
  const e = feedEntry('channel.moderate', warn, { hasModerate: true });
  assert.deepEqual(e, { type: 'warn', user: 'TwitchDev', userId: '141981764', moderator: 'quotrok', reason: 'cut it out' });
  assert.equal(describeEvent(e).detail, 'Warned by quotrok. cut it out');
});

test('a deleted message is named but its text never reaches the feed', () => {
  const e = feedEntry('channel.moderate', {
    action: 'delete', moderator_user_name: 'm',
    delete: { user_id: '1', user_name: 'u', message_id: 'x', message_body: 'SECRET' },
  });
  assert.equal(e.type, 'delete');
  assert.ok(!JSON.stringify(e).includes('SECRET'));
});

test('settings changes are not feed rows', () => {
  assert.equal(feedEntry('channel.moderate', { action: 'slow', slow: { wait_time_seconds: 30 } }), null);
});

test('without channel.moderate, the chat.* removals still show a ban', () => {
  const ev = { broadcaster_user_id: '1337', target_user_id: '7734', target_user_name: 'Uncool_viewer' };
  assert.equal(feedEntry('channel.chat.clear_user_messages', ev).type, 'removed');
  assert.equal(feedEntry('channel.chat.clear_user_messages', ev, { hasModerate: true }), null);
});

test('raid, gift and resub', () => {
  assert.equal(describeEvent(feedEntry('channel.raid', { from_broadcaster_user_name: 'Cool_User', viewers: 9001 })).detail, 'Raided with 9001');
  assert.equal(feedEntry('channel.subscribe', { is_gift: true }), null);
  assert.equal(feedEntry('channel.subscription.message', { user_name: 'a', cumulative_months: 15, tier: '1000', message: { text: 'hi' } }).months, 15);
});

test('the feed keeps the last 100 and drops text for a moderated user', () => {
  const feed = createFeed();
  for (let i = 0; i < 150; i++) feed.add({ type: 'cheer', userId: String(i % 2), message: `m${i}` });
  assert.equal(feed.list().length, 100);
  assert.equal(new Set(feed.list().map(e => e.id)).size, 100);
  feed.scrub('1');
  assert.ok(feed.list().every(e => (e.userId === '1') === (e.message === undefined)));
});

test('moderation rows are subscribed with v2, which includes warnings', () => {
  const types = feedSubscriptions('1').map(([t, v]) => `${t}@${v}`);
  assert.ok(types.includes('channel.moderate@2'));
  assert.ok(types.includes('channel.raid@1'));
});

test('only the home chat subscription can take the socket down', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'listener.js'), 'utf8');
  const calls = server.match(/await subscribeEventSub\([\s\S]*?\);\n/g);
  const fatal = calls.filter(c => !c.includes('fatal: false'));
  assert.equal(fatal.length, 1, fatal.join(''));
  assert.match(fatal[0], /'channel\.chat\.message'/);
});
