'use strict';

// Run: npm test. Payloads follow dev.twitch.tv's EventSub reference examples.

const test = require('node:test');
const assert = require('node:assert/strict');
const { holdFor, createHolds, HOLD_TTL_MS } = require('../holds');
const { createTwitchAccount } = require('../twitch-account');

const who = { broadcaster_user_id: '1337', broadcaster_user_login: 'blah', user_id: '4242', user_login: 'baduser', user_name: 'badbaduser' };

test('an AutoMod hold says why, and its update clears it', () => {
  const h = holdFor('automod.message.hold', { ...who, message_id: 'm1', message: { text: 'bad words' }, reason: 'automod', automod: { category: 'aggression', level: 1 } });
  assert.equal(h.add.why, 'Held: aggression, level 1');
  assert.equal(h.add.channel, 'blah');
  assert.equal(holdFor('automod.message.update', { message_id: 'm1', status: 'approved' }).remove, h.add.id);
});

test('a blocked term is cut out of the message by its boundary', () => {
  const h = holdFor('automod.message.hold', { ...who, message_id: 'm2', message: { text: 'buy cheap followers' }, reason: 'blocked_term', blocked_term: { terms_found: [{ boundary: { start_pos: 4, end_pos: 8 } }] } });
  assert.equal(h.add.why, 'Held: blocked term "cheap"');
});

test('suspicious users: restricted and monitored prompt, others do not', () => {
  const ev = { ...who, low_trust_status: 'restricted', ban_evasion_evaluation: 'likely', types: [], message: { text: 'hey' } };
  assert.equal(holdFor('channel.suspicious_user.message', ev).add.why, 'Likely ban evader. Only you and your mods see this.');
  assert.equal(holdFor('channel.suspicious_user.message', { ...ev, low_trust_status: 'none' }), null);
});

test('holds expire, unban requests do not, and a ban clears suspicion', () => {
  let now = 1000;
  const seen = [];
  const holds = createHolds({ onChange: l => seen.push(l.length), now: () => now });
  holds.add(holdFor('channel.chat.user_message_hold', { ...who, message_id: 'o', message: { text: 'x' } }).add);
  holds.add(holdFor('channel.unban_request.create', { ...who, id: 'u1', text: 'pls' }).add);
  holds.add(holdFor('channel.suspicious_user.message', { ...who, low_trust_status: 'active_monitoring', message: { text: 'y' } }).add);
  holds.removeUser('blah', '4242');
  assert.equal(holds.list().length, 2);
  now += HOLD_TTL_MS + 1;
  holds.expire();
  assert.deepEqual(holds.list().map(h => h.kind), ['unban']);
  assert.equal(seen.at(-1), 1);
});

test('the account reads permissions and moderated rooms, and keeps the token out of errors', async () => {
  const calls = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const account = createTwitchAccount({
    token: () => 'oauth:SECRET', clientId: () => 'cid',
    fetch: async url => {
      calls.push(url);
      if (url.includes('validate')) return reply(200, { user_id: '1', scopes: ['user:read:moderated_channels'] });
      if (url.includes('moderation/channels')) return reply(200, { data: [{ broadcaster_id: '2', broadcaster_login: 'friend' }] });
      return reply(403, { message: 'nope' });
    },
  });
  await account.refresh();
  assert.ok(account.canModerate('1') && account.canModerate('2') && !account.canModerate('3'));
  assert.deepEqual(account.moderatedLogins(), ['friend']);
  const r = await account.helix('POST', 'moderation/bans', { query: { a: 1 }, body: {} });
  assert.equal(r.error, 'nope');
  assert.ok(!JSON.stringify([r, calls]).includes('SECRET'));
});
