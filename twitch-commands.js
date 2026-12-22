'use strict';

// Twitch's chat commands. The Helix send endpoint does not run them, so each one
// becomes its own API call. Only the dashboard's composer and message buttons
// come through here: sendChatMessage() also carries text built from viewers'
// input, and must never be able to run one.
//
// Scopes and limits follow dev.twitch.tv/docs/api/reference.
// /me is missing on purpose: no endpoint sends an action message.

const { MOD_ICONS } = require('./public/chat-mod');

const COLORS = ['blue', 'blue_violet', 'cadet_blue', 'chocolate', 'coral', 'dodger_blue', 'firebrick', 'golden_rod',
  'green', 'hot_pink', 'orange_red', 'red', 'sea_green', 'spring_green', 'yellow_green'];
const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86400, w: 604800, mo: 2592000 };
const MAX_TIMEOUT = 1209600;    // 2 weeks
const TEXT_MAX = 500;
const PLACEHOLDERS = ['{user}', '{userId}', '{messageId}', '{channel}'];

// "600", "10m", "1h" -> seconds, or null.
function seconds(token, defaultUnit = 's') {
  const m = String(token || '').toLowerCase().match(/^(\d+)(mo|[smhdw])?$/);
  return m ? Number(m[1]) * UNIT_SECONDS[m[2] || defaultUnit] : null;
}

// --- Argument readers. Each takes the words and returns values or { error }. ---
const bad = error => ({ error });

function userArg(word, template) {
  if (!word) return bad('Name a user');
  if (template && (word === '{user}' || word === '{userId}' || word === '{channel}')) return { user: { token: word } };
  const login = word.replace(/^@/, '');
  return /^\w{1,25}$/.test(login) ? { user: { login: login.toLowerCase() } } : bad(`"${word}" is not a Twitch name`);
}

const text = (words, { required, max = TEXT_MAX, name = 'message' } = {}) => {
  const value = words.join(' ');
  if (!value) return required ? bad(`Add a ${name}`) : {};
  return value.length > max ? bad(`The ${name} is over ${max} characters`) : { [name]: value };
};

const none = words => (words.length ? bad('That command takes no arguments') : {});
const oneUser = (words, template) => (words.length > 1 ? bad('Name just one user') : userArg(words[0], template));
const userThen = opts => (words, template) => {
  const u = userArg(words[0], template);
  if (u.error) return u;
  const t = text(words.slice(1), opts);
  return t.error ? t : { ...u, ...t };
};
const banArgs = userThen({ name: 'reason' });

function timeoutArgs(words, template) {
  const u = userArg(words[0], template);
  if (u.error) return u;
  let rest = words.slice(1);
  let duration = 600;
  if (/^\d/.test(rest[0] || '')) {
    duration = seconds(rest[0]);
    if (!duration || duration > MAX_TIMEOUT) return bad(`"${rest[0]}" is not a timeout length (1 second to 2 weeks, like 600, 10m, 1h, 1d)`);
    rest = rest.slice(1);
  }
  const t = text(rest, { name: 'reason' });
  return t.error ? t : { ...u, duration, ...t };
}

// --- The API calls ---
const room = c => ({ broadcaster_id: c.channelId, moderator_id: c.me });
const settings = body => c => c.helix('PATCH', 'chat/settings', { query: room(c), body });
const ban = (c, a) => c.helix('POST', 'moderation/bans', {
  query: room(c),
  body: { data: { user_id: a.user.id, ...(a.duration ? { duration: a.duration } : {}), ...(a.reason ? { reason: a.reason } : {}) } },
});
const unban = (c, a) => c.helix('DELETE', 'moderation/bans', { query: { ...room(c), user_id: a.user.id } });
const role = (method, path) => (c, a) => c.helix(method, path, { query: { broadcaster_id: c.channelId, user_id: a.user.id } });
const suspicious = status => (c, a) => c.helix('POST', 'moderation/suspicious_users', { query: room(c), body: { user_id: a.user.id, status } });
const unsuspicious = (c, a) => c.helix('DELETE', 'moderation/suspicious_users', { query: { ...room(c), user_id: a.user.id } });
const shield = is_active => c => c.helix('PUT', 'moderation/shield_mode', { query: room(c), body: { is_active } });
const announce = color => (c, a) => c.helix('POST', 'chat/announcements', { query: room(c), body: { message: a.message, color } });

const nameList = (path, label) => async c => {
  const r = await c.helix('GET', path, { query: { broadcaster_id: c.channelId, first: 100 } });
  if (!r.ok) return r;
  const names = r.data.map(u => u.user_name).join(', ');
  return { ok: true, message: names ? `${label}: ${names}${r.cursor ? ' and more' : ''}` : `No ${label}` };
};

const def = (name, usage, desc, read, run, done) => ({ name, usage, desc, read, run, done });
const announceDef = (name, color, desc) =>
  def(name, '[message]', desc, w => text(w, { required: true }), announce(color), () => 'Announcement sent');

const COMMANDS = [
  def('ban', '[user] [reason]', 'Ban a user', banArgs, ban, a => `Banned ${a.user.login}`),
  def('unban', '[user]', 'Lift a ban or timeout', oneUser, unban, a => `Unbanned ${a.user.login}`),
  def('timeout', '[user] [time] [reason]', 'Time a user out, 10m unless you say', timeoutArgs, ban, a => `Timed out ${a.user.login}`),
  def('untimeout', '[user]', 'End a timeout early', oneUser, unban, a => `Removed the timeout on ${a.user.login}`),
  def('warn', '[user] [reason]', 'Warn a user', userThen({ required: true, name: 'reason' }),
    (c, a) => c.helix('POST', 'moderation/warnings', { query: room(c), body: { data: { user_id: a.user.id, reason: a.reason } } }),
    a => `Warned ${a.user.login}`),
  def('delete', '[message id]', 'Delete one message', (w, template) => (
    w.length === 1 && (/^[\w-]{1,64}$/.test(w[0]) || (template && w[0] === '{messageId}'))
      ? { messageId: w[0] } : bad('Give one message id')),
    (c, a) => c.helix('DELETE', 'moderation/chat', { query: { ...room(c), message_id: a.messageId } }), () => 'Message deleted'),
  def('clear', '', 'Clear the chat', none, c => c.helix('DELETE', 'moderation/chat', { query: room(c) }), () => 'Chat cleared'),
  def('slow', '[seconds]', 'Slow mode, 30 seconds unless you say', w => {
    const n = w.length ? seconds(w[0]) : 30;
    return w.length <= 1 && n >= 3 && n <= 120 ? { wait: n } : bad('Slow mode takes 3 to 120 seconds');
  }, (c, a) => settings({ slow_mode: true, slow_mode_wait_time: a.wait })(c), a => `Slow mode on, ${a.wait}s`),
  def('slowoff', '', 'Turn slow mode off', none, settings({ slow_mode: false }), () => 'Slow mode off'),
  def('followers', '[time]', 'Followers only', w => {
    // Twitch reads a bare number here as minutes.
    const n = w.length ? seconds(w[0], 'm') : 0;
    return w.length <= 1 && n !== null && n / 60 <= 129600 ? { minutes: Math.floor(n / 60) } : bad('Followers only takes up to 3 months, like 10m, 1h or 7d');
  }, (c, a) => settings({ follower_mode: true, follower_mode_duration: a.minutes })(c), () => 'Followers only on'),
  def('followersoff', '', 'Turn followers only off', none, settings({ follower_mode: false }), () => 'Followers only off'),
  def('subscribers', '', 'Subscribers only', none, settings({ subscriber_mode: true }), () => 'Subscribers only on'),
  def('subscribersoff', '', 'Turn subscribers only off', none, settings({ subscriber_mode: false }), () => 'Subscribers only off'),
  def('emoteonly', '', 'Emotes only', none, settings({ emote_mode: true }), () => 'Emotes only on'),
  def('emoteonlyoff', '', 'Turn emotes only off', none, settings({ emote_mode: false }), () => 'Emotes only off'),
  def('uniquechat', '', 'No repeated messages', none, settings({ unique_chat_mode: true }), () => 'Unique chat on'),
  def('uniquechatoff', '', 'Turn unique chat off', none, settings({ unique_chat_mode: false }), () => 'Unique chat off'),
  announceDef('announce', 'primary', 'Send an announcement'),
  announceDef('announceblue', 'blue', 'Announcement in blue'),
  announceDef('announcegreen', 'green', 'Announcement in green'),
  announceDef('announceorange', 'orange', 'Announcement in orange'),
  announceDef('announcepurple', 'purple', 'Announcement in purple'),
  def('shoutout', '[user]', 'Shout a channel out', oneUser,
    (c, a) => c.helix('POST', 'chat/shoutouts', { query: { from_broadcaster_id: c.channelId, to_broadcaster_id: a.user.id, moderator_id: c.me } }),
    a => `Shout out sent for ${a.user.login}`),
  def('raid', '[channel]', 'Raid a channel', oneUser,
    (c, a) => c.helix('POST', 'raids', { query: { from_broadcaster_id: c.channelId, to_broadcaster_id: a.user.id } }),
    a => `Raid on ${a.user.login} is ready, press Raid Now on Twitch or wait for the countdown`),
  def('unraid', '', 'Cancel a raid', none, c => c.helix('DELETE', 'raids', { query: { broadcaster_id: c.channelId } }), () => 'Raid canceled'),
  def('mod', '[user]', 'Make a moderator', oneUser, role('POST', 'moderation/moderators'), a => `${a.user.login} is now a moderator`),
  def('unmod', '[user]', 'Remove a moderator', oneUser, role('DELETE', 'moderation/moderators'), a => `${a.user.login} is no longer a moderator`),
  def('mods', '', 'List moderators', none, nameList('moderation/moderators', 'moderators')),
  def('vip', '[user]', 'Make a VIP', oneUser, role('POST', 'channels/vips'), a => `${a.user.login} is now a VIP`),
  def('unvip', '[user]', 'Remove a VIP', oneUser, role('DELETE', 'channels/vips'), a => `${a.user.login} is no longer a VIP`),
  def('vips', '', 'List VIPs', none, nameList('channels/vips', 'VIPs')),
  def('monitor', '[user]', 'Watch a user\'s messages', oneUser, suspicious('ACTIVE_MONITORING'), a => `Monitoring ${a.user.login}`),
  def('unmonitor', '[user]', 'Stop monitoring', oneUser, unsuspicious, a => `Stopped monitoring ${a.user.login}`),
  def('restrict', '[user]', 'Hide a user\'s messages from chat', oneUser, suspicious('RESTRICTED'), a => `Restricted ${a.user.login}`),
  def('unrestrict', '[user]', 'Lift a restriction', oneUser, unsuspicious, a => `Lifted the restriction on ${a.user.login}`),
  def('shield', '', 'Turn Shield Mode on', none, shield(true), () => 'Shield Mode on'),
  def('shieldoff', '', 'Turn Shield Mode off', none, shield(false), () => 'Shield Mode off'),
  def('commercial', '[seconds]', 'Run an ad, 30 seconds unless you say', w => {
    const n = w.length ? seconds(w[0]) : 30;
    return w.length <= 1 && n >= 1 && n <= 180 ? { length: n } : bad('A commercial is up to 180 seconds');
  }, (c, a) => c.helix('POST', 'channels/commercial', { body: { broadcaster_id: c.channelId, length: a.length } }), () => 'Commercial started'),
  def('marker', '[description]', 'Mark this moment in the stream', w => text(w, { max: 140, name: 'description' }),
    (c, a) => c.helix('POST', 'streams/markers', { body: { user_id: c.channelId, ...(a.description ? { description: a.description } : {}) } }),
    () => 'Marker added'),
  def('color', '[color]', 'Change your name color', w => {
    const color = (w[0] || '').toLowerCase();
    return w.length === 1 && (COLORS.includes(color) || /^#[0-9a-f]{6}$/.test(color)) ? { color } : bad(`Pick one of: ${COLORS.join(', ')}`);
  }, (c, a) => c.helix('PUT', 'chat/color', { query: { user_id: c.me, color: a.color } }), a => `Name color set to ${a.color}`),
  def('w', '[user] [message]', 'Whisper a user', userThen({ required: true }),
    (c, a) => c.helix('POST', 'whispers', { query: { from_user_id: c.me, to_user_id: a.user.id }, body: { message: a.message } }),
    a => `Whisper sent to ${a.user.login}`),
  def('help', '', 'List the commands', none, async () => ({
    ok: true,
    message: COMMANDS.map(d => `/${d.name} ${d.usage}`.trim()).join('\n') + '\nCommands act as your broadcaster account, whichever sender is picked.',
  })),
];
const BY_NAME = new Map(COMMANDS.map(d => [d.name, d]));

// Spaces and invisible characters in front do not turn a command into chat.
const lead = s => String(s ?? '').replace(/^[\s\u200B-\u200F\u2060\uFEFF]+/, '');

// True for anything that must not be posted as chat: every "/" line, and a "."
// in front of a command name, which Twitch's own chat box also treats as one.
function isCommandText(input) {
  const s = lead(input);
  if (s.startsWith('/')) return true;
  return s.startsWith('.') && BY_NAME.has(s.slice(1).split(/\s/)[0].toLowerCase());
}

// -> { cmd, args } or { error }. `template` allows button placeholders.
function parseCommand(input, { template = false } = {}) {
  const [head, ...words] = lead(input).trim().split(/\s+/);
  if (!/^[/.]/.test(head)) return { error: 'A command starts with /' };
  const name = head.slice(1).toLowerCase();
  const d = BY_NAME.get(name);
  if (!d) return { error: name === 'me' ? '/me is not possible through Twitch\'s API' : `Unknown command /${name}. Nothing was sent.` };
  if (template) {
    const unknown = (words.join(' ').match(/\{\w+\}/g) || []).find(p => !PLACEHOLDERS.includes(p));
    if (unknown) return { error: `Unknown placeholder ${unknown}` };
  }
  const args = d.read(words, template);
  return args.error ? { error: `/${name}: ${args.error}. Usage: /${name} ${d.usage}`.trim() } : { cmd: name, args };
}

// Puts a row's values into a parsed template. Values are dropped into fields
// that are already separated, so nothing in them is ever parsed again.
function fillCommand(parsed, vars) {
  const fill = s => s.replace(/\{(user|userId|messageId|channel)\}/g, (_, key) => String(vars[key] ?? ''));
  const args = {};
  for (const [key, value] of Object.entries(parsed.args)) {
    if (key === 'user') {
      args.user = !value.token ? value
        : value.token === '{channel}' ? { login: String(vars.channel || '').toLowerCase() }
        : { id: String(vars.userId || ''), login: String(vars.user || '') };
    } else {
      args[key] = typeof value === 'string' ? fill(value) : value;
    }
  }
  return { cmd: parsed.cmd, args };
}

// ctx: { helix, channelId, me, lookup(login) -> id|null }.
// -> { ok: true, message } or { ok: false, error }.
async function runCommand(parsed, ctx) {
  const d = BY_NAME.get(parsed.cmd);
  if (!d) return { ok: false, error: 'Unknown command' };
  const args = { ...parsed.args };
  try {
    if (args.user) {
      const id = args.user.id || await ctx.lookup(args.user.login);
      if (!id) return { ok: false, error: `No Twitch user called "${args.user.login}"` };
      args.user = { ...args.user, id };
    }
    const r = await d.run(ctx, args);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, message: r.message || d.done(args) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// The composer's one decision: a command is run or refused, never posted.
async function handleCompose(message, { send, run }) {
  if (!isCommandText(message)) return send(message);
  const parsed = parseCommand(message);
  return parsed.error ? { ok: false, error: parsed.error } : run(parsed);
}

// Why a button cannot be saved, or null.
function buttonProblem(b) {
  if (!b || typeof b !== 'object') return 'Not a button';
  const symbol = String(b.symbol || '');
  if (symbol.startsWith('icon:') ? !MOD_ICONS[symbol.slice(5)] : !symbol.trim() || Array.from(symbol).length > 8) return 'Pick an icon or type a short symbol';
  if (!String(b.label || '').trim() || String(b.label).length > 40) return 'Give it a label of up to 40 characters';
  if (String(b.command || '').length > 600) return 'That command is too long';
  return parseCommand(b.command, { template: true }).error || null;
}

// A pressed button -> { parsed } or { error }. `body` names the button by its
// position and command, so a stale page cannot press a different one. The room
// and the target are checked here, not just hidden in the page.
function prepareButton(config, body, { channel, channelId, canModerate }) {
  if (!config.enabled) return { error: 'Message buttons are turned off' };
  const button = config.buttons[body?.index];
  if (!button || button.command !== body.command) return { error: 'The buttons changed. Try again.' };
  if (!channelId || !canModerate) return { error: `You are not a moderator in #${channel}` };
  const userId = String(body.userId || '');
  if (userId === channelId) return { error: 'Buttons do not act on the broadcaster' };
  const parsed = parseCommand(button.command, { template: true });
  if (parsed.error) return parsed;
  const needs = button.command.match(/\{(user|userId|messageId)\}/g) || [];
  if ((needs.some(p => p !== '{messageId}') && !(userId && body.user)) || (needs.includes('{messageId}') && !body.messageId)) {
    return { error: 'That message is missing what this button needs' };
  }
  return { parsed: fillCommand(parsed, { user: body.user, userId, messageId: body.messageId, channel }) };
}

const commandList = () => COMMANDS.map(({ name, usage, desc }) => ({ name, usage, desc }));

module.exports = { buttonProblem, prepareButton, isCommandText, parseCommand, fillCommand, runCommand, handleCompose, commandList, seconds };
