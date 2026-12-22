'use strict';

// The dashboard's events feed. It is fed straight from EventSub notifications, so
// it does not depend on any overlay setting. Pure apart from the list it holds,
// so node:test can require it.

const EVENT_FEED_MAX = 100;
const TIERS = { 1000: 'Tier 1', 2000: 'Tier 2', 3000: 'Tier 3' };

// Everything the feed listens to on our own channel, besides chat itself.
// [type, version, condition]. All of them are non-fatal: an older token lacks
// the newer permissions and must keep everything else.
function feedSubscriptions(id) {
  const own = { broadcaster_user_id: id };
  const mod = { broadcaster_user_id: id, moderator_user_id: id };
  return [
    ['channel.follow', '2', mod],
    ['channel.cheer', '1', own],
    ['channel.subscribe', '1', own],
    ['channel.subscription.message', '1', own],
    ['channel.subscription.gift', '1', own],
    ['channel.raid', '1', { to_broadcaster_user_id: id }],
    // v2 is the one that includes warnings. It names the moderator for bans,
    // timeouts, unbans, deletes, clears, warnings and mod or VIP changes.
    ['channel.moderate', '2', mod],
  ];
}

const who = (name, id) => ({ user: name || 'someone', userId: id || '' });

// channel.moderate: the details sit under a key named after the action.
function moderationEntry(e) {
  const action = e.action;
  const moderator = e.moderator_user_name || '';
  if (action === 'clear') return { type: 'clear', moderator };
  const types = ['ban', 'timeout', 'unban', 'untimeout', 'delete', 'warn', 'mod', 'unmod', 'vip', 'unvip'];
  if (!types.includes(action)) return null;
  const d = e[action] || {};
  const entry = { type: action, ...who(d.user_name, d.user_id), moderator };
  // d.message_body exists for deletes and is deliberately never copied.
  if (d.reason) entry.reason = d.reason;
  if (d.expires_at) entry.duration = Math.max(1, Math.round((Date.parse(d.expires_at) - Date.now()) / 1000));
  return entry;
}

// One notification -> a feed entry, or null. `hasModerate` says the
// channel.moderate subscription took, in which case the chat.* removal events
// would only repeat it without the moderator's name.
function feedEntry(type, e = {}, { hasModerate = false } = {}) {
  switch (type) {
    case 'channel.follow': return { type: 'follow', ...who(e.user_name, e.user_id) };
    case 'channel.cheer':
      return { type: 'cheer', ...who(e.is_anonymous ? 'anonymous' : e.user_name, e.user_id), bits: e.bits || 0, message: e.message || '' };
    case 'channel.subscribe':
      return e.is_gift ? null : { type: 'sub', ...who(e.user_name, e.user_id), tier: TIERS[e.tier] || 'Tier 1' };
    case 'channel.subscription.message':
      return { type: 'resub', ...who(e.user_name, e.user_id), tier: TIERS[e.tier] || 'Tier 1', months: e.cumulative_months || 1, message: e.message?.text || '' };
    case 'channel.subscription.gift':
      return { type: 'giftsub', ...who(e.is_anonymous ? 'anonymous' : e.user_name, e.user_id), count: e.total || 1, tier: TIERS[e.tier] || 'Tier 1' };
    case 'channel.raid':
      return { type: 'raid', ...who(e.from_broadcaster_user_name, e.from_broadcaster_user_id), viewers: e.viewers || 0 };
    case 'channel.channel_points_custom_reward_redemption.add':
      return { type: 'redeem', ...who(e.user_name, e.user_id), title: e.reward?.title || 'a reward', message: e.user_input || '' };
    case 'channel.moderate': return moderationEntry(e);
    case 'channel.chat.clear_user_messages':
      return hasModerate ? null : { type: 'removed', ...who(e.target_user_name, e.target_user_id) };
    case 'channel.chat.message_delete':
      return hasModerate ? null : { type: 'delete', ...who(e.target_user_name, e.target_user_id) };
    case 'channel.chat.clear':
      return hasModerate ? null : { type: 'clear' };
    default: return null;
  }
}

// The chat notices that take messages away. user:read:chat covers all three, so
// they work for home and guest channels with any token.
const REMOVAL_TYPES = ['channel.chat.message_delete', 'channel.chat.clear_user_messages', 'channel.chat.clear'];

// `ts` is Twitch's own clock, the same one message timestamps come from.
function removalFor(type, e = {}, ts = Date.now()) {
  if (!REMOVAL_TYPES.includes(type)) return null;
  const channel = String(e.broadcaster_user_login || '').toLowerCase();
  if (!channel) return null;
  if (type === 'channel.chat.message_delete') return { channel, kind: 'message', id: e.message_id || '', userId: e.target_user_id || '', ts };
  if (type === 'channel.chat.clear_user_messages') return { channel, kind: 'user', userId: e.target_user_id || '', ts };
  return { channel, kind: 'clear', ts };
}

function createFeed(max = EVENT_FEED_MAX) {
  const list = [];   // oldest first
  let seq = 0;
  // Ids must not repeat across a restart: the page merges by id.
  const boot = Date.now().toString(36);
  return {
    add(entry) {
      const full = { ...entry, id: `${boot}-${++seq}`, ts: Date.now() };
      list.push(full);
      if (list.length > max) list.shift();
      return full;
    },
    list: () => list.slice(),
    // A removed message must not live on as a cheer or redemption line.
    scrub(userId) {
      for (const e of list) if (!userId || e.userId === userId) delete e.message;
    },
  };
}

module.exports = { EVENT_FEED_MAX, REMOVAL_TYPES, removalFor, feedSubscriptions, feedEntry, createFeed };
