'use strict';

// Run: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const { trackMatchesEntry, reconcile, addInOrder, nextToSend, notePassed } = require('../queue-lifecycle');

const entry = (id, item, status = 'approved') => ({ id, status, sent: status === 'approved', resolvedItem: item });
const ITEM = { id: 'jf-123', name: 'Ghost Town', artist: 'Kanye West' };

test('matches on id when both sides carry one', () => {
  assert.ok(trackMatchesEntry({ id: 'jf-123', title: 'wrong', artist: 'wrong' }, entry('r1', ITEM)));
  assert.ok(!trackMatchesEntry({ id: 'jf-999', title: 'Ghost Town', artist: 'Kanye West' }, entry('r1', ITEM)));
});

test('falls back to name and artist for backends with no id', () => {
  const noId = { name: 'Ghost Town', artist: 'Kanye West' };
  assert.ok(trackMatchesEntry({ title: ' ghost town ', artist: 'KANYE WEST' }, entry('r1', noId)));
  assert.ok(!trackMatchesEntry({ title: 'Ghost Town', artist: 'Someone Else' }, entry('r1', noId)));
});

test('never matches an unresolved request or an empty track', () => {
  assert.ok(!trackMatchesEntry({ title: 'x', artist: 'y' }, entry('r1', null)));
  assert.ok(!trackMatchesEntry(null, entry('r1', ITEM)));
  assert.ok(!trackMatchesEntry({ title: '', artist: '' }, entry('r1', { name: '', artist: '' })));
});

test('a pending request is not considered playing even if it matches', () => {
  const q = [entry('r1', ITEM, 'pending')];
  assert.deepEqual(reconcile(q, { id: 'jf-123' }, null), { playingId: null, retiredId: null });
});

test('retires only once the player moves off the track', () => {
  const q = [entry('r1', ITEM)];
  const on = reconcile(q, { id: 'jf-123' }, null);
  assert.deepEqual(on, { playingId: 'r1', retiredId: null });
  // Still playing on the next tick: nothing retires yet.
  assert.deepEqual(reconcile(q, { id: 'jf-123' }, on.playingId), { playingId: 'r1', retiredId: null });
  // Player moved to something nobody requested.
  assert.deepEqual(reconcile(q, { id: 'jf-777' }, on.playingId), { playingId: null, retiredId: 'r1' });
});

test('one request playing straight into the next retires the first', () => {
  const q = [entry('r1', ITEM), entry('r2', { id: 'jf-456', name: 'Awake', artist: 'Tycho' })];
  assert.deepEqual(reconcile(q, { id: 'jf-456' }, 'r1'), { playingId: 'r2', retiredId: 'r1' });
});

test('stopping the player retires the track that was playing', () => {
  assert.deepEqual(reconcile([entry('r1', ITEM)], null, 'r1'), { playingId: null, retiredId: 'r1' });
});

test('idle stays idle, so nothing is retired twice', () => {
  assert.deepEqual(reconcile([], null, null), { playingId: null, retiredId: null });
});

// --- First come, first served ---

let clock = 0;
const ask = (id, more) => ({ id, addedAt: new Date(++clock * 1000).toISOString(), status: 'approved', resolvedItem: { id: `song-${id}`, type: 'jellyfin', name: id, artist: 'x' }, ...more });
const next = (queue, mode, playing = null) => nextToSend(queue, playing, { type: 'jellyfin', mode })?.id ?? null;

test('a request goes where it was asked for, not where its search ended', () => {
  const [a, b, c] = [ask('a'), ask('b'), ask('c')];
  const queue = [];
  for (const e of [b, c, a]) addInOrder(queue, e);
  assert.deepEqual(queue.map(e => e.id), ['a', 'b', 'c']);
});

test('one at a time for players that cannot place a song, all at once for the rest', () => {
  const queue = [ask('a', { sent: 1 }), ask('b'), ask('c')];
  assert.equal(next(queue, 'any'), 'b');
  for (const mode of ['next', 'last']) {
    assert.equal(next(queue, mode), null);
    assert.equal(next(queue, mode, 'a'), 'b'); // a has started
  }
});

test('an earlier request approved late still goes first, except where nothing can overtake', () => {
  const queue = [ask('a'), ask('b', { sent: 1 })];
  assert.equal(next(queue, 'next'), 'a');
  assert.equal(next(queue, 'last'), null);
});

test('a request nobody approved, or found in another player, holds nobody up', () => {
  const queue = [ask('a', { status: 'pending' }), ask('b', { resolvedItem: { type: 'track' } }), ask('c')];
  assert.equal(next(queue, 'next'), 'c');
  assert.equal(next([ask('a', { status: 'pending' })], 'next'), null);
});

const T = id => ({ id: `song-${id}`, title: id, artist: 'x' });

test('a request that is skipped past, or never starts, stops holding up the next', () => {
  const queue = [ask('a', { sent: Date.now() }), ask('b')];
  notePassed(queue, T('own'), null);
  assert.equal(next(queue, 'next'), null);
  notePassed(queue, null, null, Date.now());           // a hiccup, not a new song
  notePassed(queue, T('own'), null);
  assert.equal(next(queue, 'next'), null);
  notePassed(queue, T('another'), null);
  assert.equal(next(queue, 'next'), 'b');

  // Quiet for ages, but the song was only just sent: it gets its 30 seconds.
  const idle = [ask('a', { sent: Date.now() }), ask('b')];
  notePassed(idle, null, null, 1);
  assert.equal(next(idle, 'next'), null);
  idle[0].sent = 1;
  notePassed(idle, null, null, 1);
  assert.equal(next(idle, 'next'), 'b');
});

test('another request going first does not count as skipped past', () => {
  const queue = [ask('a', { sent: 1 }), ask('b', { sent: 1 }), ask('c')];
  notePassed(queue, T('own'), null);
  notePassed(queue, T('a'), 'a');
  assert.equal(queue[1].passed, undefined);
  assert.equal(next(queue, 'next', 'a'), null);
});

test('the same song asked for twice in a row retires both', () => {
  const queue = [ask('a', { sent: 1 }), ask('b', { sent: 1, resolvedItem: { id: 'song-a', type: 'jellyfin' } })];
  assert.deepEqual(notePassed(queue, T('a'), 'a'), []);
  assert.deepEqual(notePassed(queue, T('own'), null).map(e => e.id), ['b']);
});
