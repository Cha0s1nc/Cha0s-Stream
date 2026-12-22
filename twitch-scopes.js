'use strict';

// The one list of Twitch permissions the broadcaster signs in with, used by
// listener.js and electron/main.js. index.html's Dev page has a copy, and
// test/twitch-scopes.test.js fails if it drifts.

const BROADCASTER_SCOPES = [
  'user:read:chat', 'user:write:chat', 'channel:bot',
  'channel:read:redemptions', 'user:read:whispers', 'whispers:read',
  'moderator:read:followers', 'bits:read', 'channel:read:subscriptions',
  // channel.moderate (the events feed's ban, timeout, warning rows) wants all of these
  'moderator:read:blocked_terms', 'moderator:read:chat_settings', 'moderator:read:unban_requests',
  'moderator:read:banned_users', 'moderator:read:chat_messages', 'moderator:read:warnings',
  'moderator:read:moderators', 'moderator:read:vips',
];

module.exports = { BROADCASTER_SCOPES };
