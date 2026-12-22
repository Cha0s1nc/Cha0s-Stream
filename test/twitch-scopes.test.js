'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { BROADCASTER_SCOPES, missingFeatures } = require('../twitch-scopes');

test('the Dev page scope list matches the shared one', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const copy = page.match(/const DEV_OAUTH_SCOPES = '([^']*)'/)[1];
  assert.equal(copy, BROADCASTER_SCOPES.join(' '));
});

test('a token from before moderation is told what it is missing, a new one nothing', () => {
  const old = ['user:read:chat', 'user:write:chat', 'channel:bot', 'moderator:read:chat_messages', 'moderator:read:followers'];
  assert.deepEqual(missingFeatures(old), ['moderation events', 'AutoMod and unban prompts', '/ commands and message buttons']);
  assert.deepEqual(missingFeatures(BROADCASTER_SCOPES), []);
});
