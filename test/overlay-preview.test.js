'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { previewSamples } = require('../public/overlay-preview.js');

function fakeWindow(search) {
  const listeners = [];
  const win = { location: { search, origin: 'http://localhost:3000' }, parent: {},
    addEventListener: (_, fn) => listeners.push(fn) };
  win.send = (data, over = {}) => listeners.forEach(fn => fn({ data, source: win.parent, origin: win.location.origin, ...over }));
  return win;
}

test('samples are accepted only in a preview, from the parent, on our origin', () => {
  const got = [];
  const off = fakeWindow('');
  previewSamples(d => got.push(d), off);
  off.send({ event: 'alert' });

  const on = fakeWindow('?preview=1');
  const sampled = previewSamples(d => got.push(d), on);
  on.send({ event: 'alert' }, { source: {} });
  on.send({ event: 'alert' }, { origin: 'http://evil.example' });
  on.send('alert');
  on.send(null);
  assert.equal(got.length, 0);
  assert.equal(sampled('alert'), false);

  on.send({ event: 'alert', type: 'follow' });
  assert.equal(got.length, 1);
  assert.equal(sampled('alert'), true);
  assert.equal(sampled('chat'), false);
});
