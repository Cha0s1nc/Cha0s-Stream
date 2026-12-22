'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeBitrateMeter, sourceKind } = require('../obs-stats');

const live = (outputBytes, outputDuration) => ({ outputActive: true, outputBytes, outputDuration });

test('bitrate is the change between two reads', () => {
  const meter = makeBitrateMeter();
  assert.equal(meter(live(1_000_000, 10_000), 0), null);           // first read
  assert.equal(meter(live(2_500_000, 12_000), 2000), 6000);        // 1.5 MB in 2 s
  assert.equal(meter(live(2_600_000, 12_100), 2100), 6000);        // too soon, last answer stands
});

test('a stopped or restarted stream starts over', () => {
  const meter = makeBitrateMeter();
  meter(live(1_000_000, 10_000), 0);
  meter(live(2_500_000, 12_000), 2000);
  assert.equal(meter({ outputActive: false, outputBytes: 0 }, 4000), null);
  assert.equal(meter(live(9_000_000, 90_000), 6000), null);        // nothing to compare with
  assert.equal(meter(live(100, 500), 8000), null);                 // counter reset
  assert.equal(meter(live(1_500_100, 2500), 10000), 6000);
  assert.equal(meter(live(9_000_000, 90_000), 60000), null);       // long gap
});

test('source kinds read as plain words', () => {
  assert.equal(sourceKind({ inputKind: 'browser_source' }), 'Browser');
  assert.equal(sourceKind({ inputKind: 'color_source_v3' }), 'Color');
  assert.equal(sourceKind({ inputKind: null, sourceType: 'OBS_SOURCE_TYPE_SCENE' }), 'Scene');
  assert.equal(sourceKind({ inputKind: null, sourceType: 'OBS_SOURCE_TYPE_SCENE', isGroup: true }), 'Group');
  assert.equal(sourceKind({ inputKind: '__proto__' }), 'Other');
});
