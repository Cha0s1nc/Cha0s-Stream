'use strict';

// Run: npm test
//
// This is what stops a web page in the streamer's browser from driving the
// dashboard socket, which runs commands as the broadcaster.

const test = require('node:test');
const assert = require('node:assert/strict');
const { isLocalRequest } = require('../local-only');

const ok = (headers) => isLocalRequest(headers, 3000);

test('the app itself, OBS and local tools get through', () => {
  assert.equal(ok({ host: 'localhost:3000' }), true);
  assert.equal(ok({ host: '127.0.0.1:3000' }), true);
  assert.equal(ok({ host: 'localhost:3000', origin: 'http://localhost:3000' }), true);
  assert.equal(ok({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }), true);
});

test('another web page is refused', () => {
  assert.equal(ok({ host: 'localhost:3000', origin: 'https://evil.example' }), false);
  assert.equal(ok({ host: 'localhost:3000', origin: 'null' }), false);
  assert.equal(ok({ host: 'localhost:3000', origin: 'http://localhost:5173' }), false);
});

test('a rebinding domain pointed at 127.0.0.1 is refused', () => {
  assert.equal(ok({ host: 'evil.example:3000' }), false);
  assert.equal(ok({ host: 'evil.example:3000', origin: 'http://evil.example:3000' }), false);
  assert.equal(ok({}), false);
});

// Browsers send no Origin on a GET navigation, so the Sec-Fetch headers are what
// stop another site loading a page here in a hidden frame or an <img>.
const { escapeHtml } = require('../local-only');
const req = (headers, method = 'GET', url = '/') =>
  isLocalRequest({ host: 'localhost:3000', ...headers }, 3000, method, url);
const xsite = (mode, dest) => ({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': mode, 'sec-fetch-dest': dest });

test('own pages, OBS and typed URLs get through', () => {
  assert.equal(req({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }, 'POST', '/settings'), true);
  assert.equal(req({ 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'GET', '/overlay'), true);
  assert.equal(req({}, 'POST', '/run'), true); // no browser headers: Macro Deck, curl
});

test('OAuth redirects back from Twitch and Spotify still land', () => {
  assert.equal(req(xsite('navigate', 'document'), 'GET', '/api/spotify/callback?code=x'), true);
  assert.equal(req(xsite('navigate', 'document'), 'GET', '/twitch/auth/callback?code=x&state=y'), true);
});

test('another site cannot frame, embed or fetch the dashboard', () => {
  assert.equal(req(xsite('navigate', 'iframe'), 'GET', '/api/spotify/callback?error=x'), false);
  assert.equal(req(xsite('navigate', 'iframe'), 'GET', '/'), false);
  assert.equal(req(xsite('no-cors', 'image'), 'GET', '/api/state'), false);
  assert.equal(req(xsite('no-cors', 'script'), 'GET', '/settings'), false);
  assert.equal(req(xsite('navigate', 'document'), 'POST', '/run'), false);
  assert.equal(req({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }, 'GET', '/api/state'), false);
});

test('overlay pages can still be previewed in a frame', () => {
  for (const p of ['/overlay', '/alerts', '/chat/', '/nowplaying?theme=card']) {
    assert.equal(req(xsite('navigate', 'iframe'), 'GET', p), true, p);
  }
  assert.equal(req(xsite('navigate', 'iframe'), 'GET', '/chat.html'), false);
});

test('escapeHtml turns markup into text', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(escapeHtml(`"a" & 'b'`), '&quot;a&quot; &amp; &#39;b&#39;');
  assert.equal(escapeHtml(undefined), '');
});
