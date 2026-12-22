'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isCommandText, parseCommand, fillCommand, runCommand, handleCompose, commandList } = require('../twitch-commands');
const { answerHold } = require('../holds');

const user = login => ({ login });

test('users, durations and reasons', () => {
  assert.deepEqual(parseCommand('/ban @Some_One being rude'), { cmd: 'ban', args: { user: user('some_one'), reason: 'being rude' } });
  assert.equal(parseCommand('/timeout bob').args.duration, 600);
  assert.equal(parseCommand('/timeout bob 10m spam').args.duration, 600);
  assert.equal(parseCommand('/timeout bob 1d').args.duration, 86400);
  assert.equal(parseCommand('/timeout bob spam links').args.reason, 'spam links');
  assert.equal(parseCommand('/followers 1h').args.minutes, 60);
  assert.equal(parseCommand('/followers 30').args.minutes, 30);
  assert.equal(parseCommand('/slow').args.wait, 30);
});

test('unknown or malformed commands are errors', () => {
  for (const line of ['/bna someone', '/ban', '/ban not-a-name!', '/timeout bob 3w', '/slow 1000', '/clear now',
    '/color mauve', '/w bob', '//ban bob', '/', '/me waves', '/commercial 999']) {
    assert.ok(parseCommand(line).error, `${line} should be refused`);
  }
});

test('a command is never posted, however it is dressed up', async () => {
  const posted = [];
  const deps = { send: m => { posted.push(m); return { ok: true }; }, run: () => ({ ok: true, message: 'ran' }) };
  for (const line of ['/bna someone', '//ban x', '  /ban x', '\u200B/ban x', '.ban x', '/me hi']) {
    assert.ok(isCommandText(line), line);
    await handleCompose(line, deps);
  }
  assert.deepEqual(posted, []);
  await handleCompose('... anyway', deps);
  await handleCompose('.hello', deps);
  assert.deepEqual(posted, ['... anyway', '.hello']);
});

test('sendChatMessage cannot run a command', () => {
  // It also carries command replies, triggers, plugins and Guard's relay, all
  // built from viewers' input.
  const server = fs.readFileSync(path.join(__dirname, '..', 'listener.js'), 'utf8');
  const body = server.slice(server.indexOf('async function sendChatMessage('), server.indexOf('function fillTemplate('));
  assert.ok(body.includes('helix/chat/messages'));
  assert.doesNotMatch(body, /runCommand|parseCommand|handleCompose|runInChannel/);
  // Exactly one caller of each way in.
  assert.equal(server.match(/handleCompose\(/g).length, 1);
  assert.equal(server.match(/runCommand\(/g).length, 1);
});

test('placeholders are values, never parsed again', () => {
  const t = parseCommand('/ban {user} {user} spammed in {channel}', { template: true });
  const filled = fillCommand(t, { user: 'x', userId: '9', channel: 'room' });
  assert.deepEqual(filled.args, { user: { id: '9', login: 'x' }, reason: 'x spammed in room' });
  // A hostile value stays one value: no second command, no second argument.
  const hostile = fillCommand(parseCommand('/announce hi {user}', { template: true }), { user: '/ban me {userId}', userId: '1' });
  assert.equal(hostile.args.message, 'hi /ban me {userId}');
  assert.equal(fillCommand(parseCommand('/delete {messageId}', { template: true }), { messageId: 'abc' }).args.messageId, 'abc');
  assert.ok(parseCommand('/ban {usr}', { template: true }).error);
  assert.ok(parseCommand('/ban {user}').error, 'typed commands have no placeholders');
});

function fakeHelix(reply = { ok: true, data: [] }) {
  const calls = [];
  return { calls, helix: async (method, p, opts = {}) => { calls.push([method, p, opts]); return reply; } };
}
const ctx = f => ({ helix: f.helix, me: '1', channelId: '2', lookup: async l => (l === 'ghost' ? null : '3') });

test('the calls go to the documented endpoints', async () => {
  const f = fakeHelix();
  await runCommand(parseCommand('/timeout bob 10m be nice'), ctx(f));
  assert.deepEqual(f.calls[0], ['POST', 'moderation/bans',
    { query: { broadcaster_id: '2', moderator_id: '1' }, body: { data: { user_id: '3', duration: 600, reason: 'be nice' } } }]);
  await runCommand(parseCommand('/shoutout bob'), ctx(f));
  assert.deepEqual(f.calls[1][2].query, { from_broadcaster_id: '2', to_broadcaster_id: '3', moderator_id: '1' });
});

test('every listed command parses and runs', async () => {
  const sample = { '[user]': 'bob', '[channel]': 'bob', '[user] [reason]': 'bob why', '[user] [time] [reason]': 'bob', '[user] [message]': 'bob hi',
    '[message id]': 'abc', '[message]': 'hi', '[color]': 'red' };
  for (const { name, usage } of commandList()) {
    const parsed = parseCommand(`/${name} ${sample[usage] || ''}`);
    assert.ok(!parsed.error, parsed.error);
    const r = await runCommand(parsed, ctx(fakeHelix()));
    assert.ok(r.ok && r.message, name);
  }
});

test('Twitch\'s refusal and an unknown user come back as errors', async () => {
  const f = fakeHelix({ ok: false, status: 403, error: 'not a moderator', data: [] });
  assert.equal((await runCommand(parseCommand('/clear'), ctx(f))).error, 'not a moderator');
  assert.equal((await runCommand(parseCommand('/ban ghost'), ctx(f))).ok, false);
  assert.equal(f.calls.length, 1);
});

test('Allow sends the moderator\'s id, and each prompt only takes its own answers', async () => {
  const f = fakeHelix();
  const hold = { kind: 'automod', channelId: '2', msgId: 'm', userId: '9' };
  await answerHold(hold, 'allow', { helix: f.helix, me: '1' });
  assert.deepEqual(f.calls[0][2].body, { user_id: '1', msg_id: 'm', action: 'ALLOW' });
  assert.equal((await answerHold(hold, 'dismiss', { helix: f.helix, me: '1' })).ok, false);
  assert.equal((await answerHold({ kind: 'restricted' }, 'allow', { helix: f.helix, me: '1' })).ok, false);
  assert.equal(f.calls.length, 1);
  const stale = await answerHold(hold, 'deny', { helix: fakeHelix({ ok: false, status: 400, error: 'message already handled' }).helix, me: '1' });
  assert.deepEqual([stale.ok, stale.done], [false, true]);
});

const { buttonProblem, prepareButton } = require('../twitch-commands');
const { modButtonConfig, DEFAULT_MOD_BUTTONS } = require('../public/chat-mod');

test('the default buttons are valid, and a saved button must be a known command', () => {
  for (const b of DEFAULT_MOD_BUTTONS) assert.equal(buttonProblem(b), null);
  assert.equal(buttonProblem({ symbol: '\u{1F528}', label: 'Spam', command: '/ban {user} Spam. Banned by cha0s' }), null);
  assert.ok(buttonProblem({ symbol: 'x', label: 'a', command: '/bna {user}' }));
  assert.ok(buttonProblem({ symbol: 'x', label: 'a', command: 'hello chat' }));
  assert.ok(buttonProblem({ symbol: 'icon:nope', label: 'a', command: '/ban {user}' }));
});

test('nothing saved means Twitch\'s three; an emptied list stays empty', () => {
  assert.equal(modButtonConfig('').buttons.length, 3);
  assert.equal(modButtonConfig('{"buttons":[]}').buttons.length, 0);
  assert.equal(modButtonConfig('{"enabled":false,"buttons":[]}').enabled, false);
});

test('the server refuses a button outside moderated rooms and on the broadcaster', () => {
  const config = modButtonConfig('');
  const body = { index: 2, command: '/ban {user}', user: 'bob', userId: '9', messageId: 'm' };
  const room = { channel: 'r', channelId: '2', canModerate: true };
  assert.deepEqual(prepareButton(config, body, room).parsed.args.user, { id: '9', login: 'bob' });
  assert.ok(prepareButton(config, body, { ...room, canModerate: false }).error);
  assert.ok(prepareButton(config, { ...body, userId: '2' }, room).error);
  assert.ok(prepareButton(config, { ...body, userId: '' }, room).error);
  assert.ok(prepareButton(config, { ...body, command: '/clear' }, room).error);
  assert.ok(prepareButton({ ...config, enabled: false }, body, room).error);
});
