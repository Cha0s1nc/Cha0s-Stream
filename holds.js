'use strict';

// Everything "Waiting for you": messages AutoMod holds, suspicious users, unban
// requests and our own held messages. Pure apart from the list it keeps.

const HOLD_TTL_MS = 10 * 60 * 1000;   // a backstop; Twitch's update event normally clears them first

// What a moderator subscribes to for a room, [type, version]. All take
// { broadcaster_user_id, moderator_user_id }.
const MOD_TYPES = [
  ['automod.message.hold', '2'],
  ['automod.message.update', '2'],
  ['channel.suspicious_user.message', '1'],
  ['channel.unban_request.create', '1'],
  ['channel.unban_request.resolve', '1'],
];
// About our own messages, in any room. These take { broadcaster_user_id, user_id }.
const OWN_TYPES = [
  ['channel.chat.user_message_hold', '1'],
  ['channel.chat.user_message_update', '1'],
];

const room = e => String(e.broadcaster_user_login || e.broadcaster_login || '').toLowerCase();

function base(kind, id, e) {
  return {
    id, kind, channel: room(e), channelId: e.broadcaster_user_id || e.broadcaster_id || '',
    userId: e.user_id || '', login: e.user_login || '', user: e.user_name || e.user_login || 'someone',
  };
}

function heldBecause(e) {
  if (e.reason === 'blocked_term') {
    const chars = Array.from(e.message?.text || '');
    const terms = (e.blocked_term?.terms_found || [])
      .map(t => chars.slice(t.boundary?.start_pos, t.boundary?.end_pos + 1).join(''))
      .filter(Boolean);
    return terms.length ? `Held: blocked term "${[...new Set(terms)].join('", "')}"` : 'Held: blocked term';
  }
  const a = e.automod;
  return a?.category ? `Held: ${String(a.category).replace(/_/g, ' ')}, level ${a.level}` : 'Held by AutoMod';
}

function suspicion(e) {
  const types = e.types || [];
  const parts = [];
  if (e.ban_evasion_evaluation === 'likely') parts.push('Likely ban evader.');
  else if (e.ban_evasion_evaluation === 'possible') parts.push('Possible ban evader.');
  if (types.includes('banned_in_shared_channel')) parts.push('Banned in a channel you share bans with.');
  if (!parts.length && types.includes('manually_added')) parts.push('Flagged by a moderator.');
  parts.push(e.low_trust_status === 'restricted' ? 'Only you and your mods see this.' : 'Their messages still show in chat.');
  return parts.join(' ');
}

// One notification -> { add: hold }, { remove: id, notice? } or null.
function holdFor(type, e = {}) {
  switch (type) {
    case 'automod.message.hold':
      return { add: { ...base('automod', `automod:${e.message_id}`, e), msgId: e.message_id, text: e.message?.text || '', why: heldBecause(e) } };
    case 'automod.message.update':
      return { remove: `automod:${e.message_id}` };
    case 'channel.suspicious_user.message': {
      const kind = e.low_trust_status === 'restricted' ? 'restricted'
                 : e.low_trust_status === 'active_monitoring' ? 'monitored' : null;
      if (!kind) return null;
      // One prompt per person: the latest message replaces the last.
      return { add: { ...base(kind, `sus:${room(e)}:${e.user_id}`, e), text: e.message?.text || '', why: suspicion(e) } };
    }
    case 'channel.unban_request.create':
      return { add: { ...base('unban', `unban:${e.id}`, e), requestId: e.id, text: e.text || '', why: 'Asks to be unbanned' } };
    case 'channel.unban_request.resolve':
      return { remove: `unban:${e.id}` };
    case 'channel.chat.user_message_hold':
      return { add: { ...base('own', `own:${e.message_id}`, e), text: e.message?.text || '', why: 'Your message is waiting for a moderator' } };
    case 'channel.chat.user_message_update':
      return { remove: `own:${e.message_id}`, notice: { channel: room(e), text: `Your held message was ${e.status || 'reviewed'}` } };
    default: return null;
  }
}

function createHolds({ onChange, now = Date.now }) {
  const map = new Map();
  const list = () => [...map.values()].sort((a, b) => a.ts - b.ts);
  const changed = () => onChange(list());
  function dropWhere(test) {
    let n = 0;
    for (const [id, h] of map) if (test(h)) { map.delete(id); n++; }
    if (n) changed();
  }
  return {
    list,
    get: id => map.get(id),
    add(hold) {
      const expires = hold.kind === 'unban' ? null : now() + HOLD_TTL_MS;
      map.set(hold.id, { ...hold, ts: map.get(hold.id)?.ts ?? now(), expires });
      changed();
    },
    remove: id => dropWhere(h => h.id === id),
    // Banned or timed out: nothing left to decide about them in that room.
    removeUser: (channel, userId) => dropWhere(h => h.channel === channel && h.userId === userId && (h.kind === 'restricted' || h.kind === 'monitored')),
    removeChannel: channel => dropWhere(h => h.channel === channel),
    expire: () => dropWhere(h => h.expires && h.expires <= now()),
  };
}

// Answers one prompt. -> { ok, done, error }; `done` means take it off the list.
// ctx: { helix, me }.
async function answerHold(hold, action, { helix, me }) {
  const room = { broadcaster_id: hold.channelId, moderator_id: me };
  let r;
  if (hold.kind === 'automod' && (action === 'allow' || action === 'deny')) {
    // The API reference says user_id is the MODERATOR's id, matching the token.
    // The moderation guide says otherwise; the reference is followed here.
    r = await helix('POST', 'moderation/automod/message', { body: { user_id: me, msg_id: hold.msgId, action: action.toUpperCase() } });
  } else if (hold.kind === 'unban' && (action === 'approve' || action === 'deny')) {
    r = await helix('PATCH', 'moderation/unban_requests',
      { query: { ...room, unban_request_id: hold.requestId, status: action === 'approve' ? 'approved' : 'denied' } });
  } else if ((hold.kind === 'restricted' || hold.kind === 'monitored') && action === 'ban') {
    r = await helix('POST', 'moderation/bans', { query: room, body: { data: { user_id: hold.userId } } });
  } else if (action === 'dismiss' && hold.kind !== 'automod' && hold.kind !== 'unban') {
    return { ok: true, done: true };   // hides it here only
  } else {
    return { ok: false, done: false, error: 'That prompt cannot be answered that way' };
  }
  if (r.ok) return { ok: true, done: true };
  // Expired or already answered elsewhere: there is nothing left to press.
  const gone = r.status === 404 || /already|expired/i.test(r.error);
  return { ok: false, done: gone, error: r.error };
}

module.exports = { answerHold, HOLD_TTL_MS, MOD_TYPES, OWN_TYPES, holdFor, createHolds };
