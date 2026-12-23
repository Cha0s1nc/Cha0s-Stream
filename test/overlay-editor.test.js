'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { oeClamp, oeMerge, OE_RANGES, OE_ALERT_TYPES } = require('../public/overlay-editor.js');

test('number fields are clamped, and half a value is not a value', () => {
  assert.equal(oeClamp('maxMessages', '1'), 2);
  assert.equal(oeClamp('maxMessages', '999'), 20);
  assert.equal(oeClamp('radius', '0'), 0);
  assert.equal(oeClamp('size', '15.6'), 16);
  for (const bad of ['', '  ', '-', 'abc', 'Infinity']) assert.equal(oeClamp('width', bad), null);
  for (const [min, max] of Object.values(OE_RANGES)) assert.ok(min < max);
});

test('a patch changes only what it names and keeps unknown keys', () => {
  const stored = { position: 'top-left', later: 1, types: { follow: { color: '#000000', icon: 'x' } } };
  oeMerge(stored, { types: { follow: { color: '#ffffff' }, cheer: { enabled: false } } });
  assert.deepEqual(stored, { position: 'top-left', later: 1,
    types: { follow: { color: '#ffffff', icon: 'x' }, cheer: { enabled: false } } });
});

test('every alert type has a sample with each variable it offers', () => {
  for (const { vars, sample } of Object.values(OE_ALERT_TYPES)) {
    for (const v of vars) assert.ok(sample[v.slice(1, -1)] !== undefined, v);
  }
});

