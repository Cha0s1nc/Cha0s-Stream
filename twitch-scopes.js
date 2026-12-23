'use strict';

// The one list of Twitch permissions the broadcaster signs in with, used by
// listener.js and electron/main.js. index.html's Dev page has a copy, and
// test/twitch-scopes.test.js fails if it drifts.

// Chat, alerts and events, as before.
const CORE = [
  'user:read:chat', 'user:write:chat', 'channel:bot',
  'channel:read:redemptions', 'user:read:whispers', 'whispers:read',
  'moderator:read:followers', 'bits:read', 'channel:read:subscriptions',
];

// Newer features, by the name the dashboard uses when a token lacks them.
const FEATURES = {
  // channel.moderate v2 wants every one of these (manage also counts as read).
  'moderation events': [
    'moderator:read:blocked_terms', 'moderator:manage:chat_settings', 'moderator:manage:unban_requests',
    'moderator:manage:banned_users', 'moderator:manage:chat_messages', 'moderator:manage:warnings',
    'moderator:read:moderators', 'moderator:read:vips',
  ],
  'AutoMod and unban prompts': [
    'moderator:manage:automod', 'moderator:read:suspicious_users', 'moderator:manage:unban_requests',
  ],
  '/ commands and message buttons': [
    'moderator:manage:banned_users', 'moderator:manage:chat_messages', 'moderator:manage:chat_settings',
    'moderator:manage:warnings', 'moderator:manage:announcements', 'moderator:manage:shoutouts',
    'moderator:manage:shield_mode', 'moderator:manage:suspicious_users',
    'channel:manage:raids', 'channel:manage:moderators', 'channel:manage:vips',
    'channel:edit:commercial', 'channel:manage:broadcast',
    'user:manage:chat_color', 'user:manage:whispers', 'user:read:moderated_channels',
  ],
};

const BROADCASTER_SCOPES = [...new Set([...CORE, ...Object.values(FEATURES).flat()])];

const missingFeatures = granted => Object.entries(FEATURES)
  .filter(([, scopes]) => scopes.some(s => !granted.includes(s)))
  .map(([name]) => name);

module.exports = { BROADCASTER_SCOPES, FEATURES, missingFeatures };
