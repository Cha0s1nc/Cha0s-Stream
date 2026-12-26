'use strict';

// Run: npm test
//
// Every app window has electronAPI, which can read and save every setting, so
// no other site may load inside one.

const test = require('node:test');
const assert = require('node:assert/strict');
const { navigationDecision, windowOpenDecision } = require('../electron/nav-guard');

const DASH = 'http://localhost:3000/';

test('the dashboard and docks move around their own origin', () => {
  assert.equal(navigationDecision(DASH, 'http://localhost:3000/pane.html?kind=chat'), 'allow');
  assert.equal(navigationDecision('file:///app/electron/updater.html', 'file:///app/electron/updater.html#x'), 'allow');
});

test('anything else on the web goes to the default browser', () => {
  assert.equal(navigationDecision(DASH, 'https://chaosinc.xyz/github/projects/cha0s-stream/overlay-editor'), 'external');
  assert.equal(navigationDecision(DASH, 'http://localhost:5173/'), 'external');
  assert.equal(navigationDecision(DASH, 'http://127.0.0.1:3000/'), 'external');
  assert.equal(navigationDecision('file:///app/electron/updater.html', 'https://github.com/Cha0s1nc/cha0s-stream/releases'), 'external');
});

test('other schemes go nowhere', () => {
  assert.equal(navigationDecision(DASH, 'javascript:alert(1)'), 'block');
  assert.equal(navigationDecision(DASH, 'file:///etc/passwd'), 'block');
  assert.equal(navigationDecision(DASH, 'not a url'), 'block');
});

test('window.open never makes an app window', () => {
  assert.equal(windowOpenDecision('http://localhost:3000/api/spotify/auth'), 'external');
  assert.equal(windowOpenDecision('https://id.twitch.tv/oauth2/authorize?x=1'), 'external');
  assert.equal(windowOpenDecision('javascript:alert(1)'), 'block');
  assert.equal(windowOpenDecision('about:blank'), 'block');
});
