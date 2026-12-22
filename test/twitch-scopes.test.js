'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { BROADCASTER_SCOPES } = require('../twitch-scopes');

test('the Dev page scope list matches the shared one', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const copy = page.match(/const DEV_OAUTH_SCOPES = '([^']*)'/)[1];
  assert.equal(copy, BROADCASTER_SCOPES.join(' '));
});
