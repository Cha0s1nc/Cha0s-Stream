'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { webLink, catalogId, queueBehindWaiting, watchCider, seeked, connectError } = require('../cider');
const { trackMatchesEntry } = require('../queue-lifecycle');

test('only http(s) links are kept', () => {
  assert.equal(webLink('https://music.apple.com/us/album/x/1?i=2'), 'https://music.apple.com/us/album/x/1?i=2');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'music.apple.com/x', '', undefined]) assert.equal(webLink(bad), null);
});

test('a library id is never passed off as a catalog id', () => {
  assert.equal(catalogId({ id: 'i.abc', catalogId: '123' }), '123');
  assert.equal(catalogId({ id: '456' }), '456');
  assert.equal(catalogId({ id: 'i.abc' }), null);
  assert.equal(catalogId(undefined), null);
  // so an uploaded library track still matches its request by name
  const entry = { resolvedItem: { id: '123', name: 'Kerala', artist: 'Bonobo' } };
  assert.ok(trackMatchesEntry({ id: catalogId({ id: 'i.abc' }), title: 'Kerala', artist: 'Bonobo' }, entry));
});

test('{link} leaves no stray space or separator when there is no link', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'listener.js'), 'utf8');
  const fill = new Function(`${src.match(/function fillTemplate[\s\S]*?\n}\n/)[0]} return fillTemplate;`)();
  const song = 'Bonobo \u2014 Kerala';
  for (const t of ['Now playing: {song} {link}', 'Now playing: {song} | {link}', 'Now playing: {song} - {link}', 'Now playing: {song}']) {
    assert.equal(fill(t, { song }), `Now playing: ${song}`);
  }
  assert.equal(fill('Now playing: {song} {link}', { song, link: 'https://x.test/?a=$&' }), `Now playing: ${song} https://x.test/?a=$&`);
  assert.equal(fill('{song}', { song: 'the {link} song' }), 'the {link} song');
});

// A queue that behaves like Cider's: play-next goes right after the current song,
// and shows up only after a couple more reads.
function fakeQueue() {
  const q = ['1', '2', '3', '4']; const moves = []; let late = null;
  const item = id => ({ track: { attributes: { playParams: { id: `i.${id}`, catalogId: id } } } });
  const api = async (path, method, body) => {
    if (late && --late.reads < 0) { q.splice(2, 0, late.id); late = null; }
    if (path === '/api/v2/queue/position') return { data: { position: 1 } };
    if (method === 'POST') { moves.push(body); q.splice(body.to, 0, ...q.splice(body.from, 1)); return null; }
    const params = new URL(path, 'http://x').searchParams;
    const offset = Number(params.get('offset')), limit = Number(params.get('limit'));
    return { data: { items: q.slice(offset, offset + limit).map(item) }, meta: { total: q.length } };
  };
  const request = (id, waiting) => queueBehindWaiting({ api, id, waiting, pause: 0, add: async () => { late = { id, reads: 3 }; } });
  return { q, moves, request };
}

test('requests play in the order they were approved', async () => {
  const c = fakeQueue(); const waiting = [];
  c.q.splice(2, 0, '10'); waiting.push('10'); // the first has nothing to wait behind
  for (const id of ['10', '11', '10', '12']) {
    assert.equal(await c.request(id, [...waiting]), undefined);
    waiting.push(id);
  }
  assert.deepEqual(c.q, ['1', '2', '10', '10', '11', '10', '12', '3', '4']);
});

test('requests no longer right after the current song are not counted', async () => {
  const c = fakeQueue();
  await c.request('10', ['99']);
  assert.equal(c.moves.length, 0);
});

test('a failed move is returned, not thrown, and an old Cider still gets the song', async () => {
  let added = 0;
  const gone = async () => { throw Object.assign(new Error('Cider returned 404'), { status: 404 }); };
  const err = await queueBehindWaiting({ api: gone, id: '10', waiting: ['1'], add: async () => { added++; } });
  assert.equal(err.status, 404);
  assert.equal(added, 1);
});

test('a failed add is still a failed approval', async () => {
  await assert.rejects(queueBehindWaiting({ api: async () => ({ meta: { total: 1 } }), id: '10', waiting: ['1'], add: async () => { throw new Error('nope'); } }), /nope/);
});

test('events: join, pong, one refresh per double event, time passed through, reconnect, clean stop', async () => {
  const socks = [];
  class WS extends require('events') { constructor() { super(); this.sent = []; socks.push(this); } send(x) { this.sent.push(x); } close() { this.emit('close'); } }
  const seen = { change: 0, time: [], up: [] };
  const stop = watchCider({ WebSocket: WS, url: 'ws://x', onChange: () => seen.change++, onTime: d => seen.time.push(d.currentPlaybackTime), onUp: v => seen.up.push(v) });
  const say = m => socks.at(-1).emit('message', Buffer.from(m));
  const event = (type, data) => say(`42["API:Playback",${JSON.stringify({ type, data })}]`);
  say('0{"sid":"a"}'); say('40{"sid":"b"}'); say('2');
  assert.deepEqual(socks[0].sent, ['40', '3']);
  event('playbackStatus.nowPlayingItemDidChange', {}); event('playbackStatus.nowPlayingItemDidChange', {});
  event('playbackStatus.playbackTimeDidChange', { currentPlaybackTime: 9 });
  event('playerStatus.volumeDidChange', 1); say('42not json');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(seen.change, 1);
  assert.deepEqual(seen.time, [9]);
  socks[0].emit('error', new Error('refused')); socks[0].emit('close');
  await new Promise(r => setTimeout(r, 1100));
  assert.equal(socks.length, 2);
  assert.deepEqual(seen.up, [true, false]);
  stop();
  await new Promise(r => setTimeout(r, 2100));
  assert.equal(socks.length, 2);
});

test('a seek is noticed, ordinary playback is not', () => {
  const t = { positionMs: 10000, isPlaying: true };
  assert.equal(seeked(t, 0, 14, 4000), false);
  assert.equal(seeked(t, 0, 60, 4000), true);
  assert.equal(seeked({ ...t, isPlaying: false }, 0, 10, 60000), false);
  assert.equal(seeked(null, 0, 5, 0), false);
  assert.equal(seeked(t, 0, undefined, 0), false);
  assert.equal(seeked({ positionMs: null, durationMs: 1000 }, 0, 1, 0), true);
  assert.equal(seeked({ positionMs: null, durationMs: 1000 }, 0, NaN, 0), false);
});

test('every way Connect can be refused gets a plain message', () => {
  assert.match(connectError(403, 'AUTH_REQUEST_DENIED'), /said no/);
  assert.match(connectError(403, 'UNAUTHORIZED_APP_TOKEN'), /too old/);
  assert.match(connectError(404), /too old/);
  assert.match(connectError(408), /in time/);
  assert.match(connectError(409), /already/);
  assert.match(connectError(429, 'AUTH_REQUEST_COOLDOWN', '5'), /in 5 seconds/);
  assert.match(connectError(429, 'AUTH_REQUEST_BANNED', '900'), /in 15 minutes/);
});
