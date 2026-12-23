const test = require('node:test');
const assert = require('node:assert');
const { planRelease, markerLines } = require('../scripts/release-plan');

const plan = o => planRelease({ event: 'push', branch: 'stable', lastVersion: '2.4.0', files: ['listener.js'], ...o });

test('a marker on stable drafts a release, biggest bump wins', () => {
  assert.deepEqual(plan({ subjects: ['Release (x.x.X)'] }), { mode: 'release', version: '2.4.1', tag: 'v2.4.1', prerelease: false, publish: false });
  assert.equal(plan({ subjects: ['Release (x.x.X)', 'Release (x.X.0)'] }).version, '2.5.0');
  assert.equal(plan({ subjects: ['Release (X.0.0)'], files: [] }).version, '3.0.0');
});

test('stable without a marker only builds, and only for app files', () => {
  assert.equal(plan({ subjects: ['Fix chat (x.x.x)'] }).mode, 'build');
  assert.equal(plan({ subjects: ['An old [BETA]'] }).mode, 'build');
  assert.equal(plan({ files: ['README.md', '.github/workflows/build.yml', 'test/a.test.js'] }).mode, 'none');
});

test('[BETA] on dev publishes the next free beta number', () => {
  const beta = plan({ branch: 'dev', subjects: ['[BETA] try this'], tags: ['v2.4.1-b1', 'v2.4.1-b10', 'v2.4.0-b20'] });
  assert.deepEqual(beta, { mode: 'beta', version: '2.4.1-b11', tag: 'v2.4.1-b11', prerelease: true, publish: true });
  assert.equal(plan({ branch: 'dev', subjects: ['[beta] (x.X.0)'] }).version, '2.5.0-b1');
  assert.equal(plan({ branch: 'dev', subjects: ['Release (x.X.0)'] }).mode, 'none');
  assert.equal(plan({ branch: 'other', subjects: ['[BETA]'] }).mode, 'none');
});

test('manual runs never publish', () => {
  const manual = o => plan({ event: 'workflow_dispatch', branch: 'dev', ...o });
  assert.equal(manual({}).mode, 'build');
  assert.deepEqual(manual({ inputBeta: true }), { mode: 'beta', version: '2.4.1-b1', tag: 'v2.4.1-b1', prerelease: true, publish: false });
  assert.deepEqual(manual({ inputBump: 'minor' }), { mode: 'release', version: '2.5.0', tag: 'v2.5.0', prerelease: false, publish: false });
});

test('a pull request may not carry a marker', () => {
  assert.deepEqual(markerLines(['Fix chat', '[Beta] x', 'Release (x.x.X)']), ['[Beta] x', 'Release (x.x.X)']);
});
