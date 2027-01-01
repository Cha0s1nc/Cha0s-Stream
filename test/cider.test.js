'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { webLink, catalogId, searchTerms, findSongs, queueBehindWaiting, watchCider, seeked, connectError } = require('../cider');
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

test('requests play behind the ones before them', async () => {
  const c = fakeQueue(); const waiting = [];
  c.q.splice(2, 0, '10'); waiting.push('10'); // the first has nothing to wait behind
  for (const id of ['10', '11', '10', '12']) {
    assert.equal(await c.request(id, [...waiting]), undefined);
    waiting.push(id);
  }
  assert.deepEqual(c.q, ['1', '2', '10', '10', '11', '10', '12', '3', '4']);
});

test('a request lands behind the ones before it and ahead of the ones after, whatever is in between', async () => {
  const c = fakeQueue();
  c.q.splice(2, 0, '10', '77', '11', '13'); // 77: a song picked in Cider, or a request removed in Crosscurrent
  await c.request('12', ['10', '11']);       // 13 was asked for after 12, and approved before it
  assert.deepEqual(c.q, ['1', '2', '10', '77', '11', '12', '13', '3', '4']);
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

test('a search has a second form without punctuation, if anything is left', () => {
  const second = q => searchTerms(q)[1];
  for (const [typed, plain] of [
    ['chinatown!', 'chinatown'], ['P!nk So What', 'Pink So What'], ['Ke$ha', 'Kesha'], ['$ave Dat Money', 'save Dat Money'],
    ['AC/DC', 'AC DC'], ["Don't Stop Me Now", 'Dont Stop Me Now'], ['Don\u2019t Stop Me Now', 'Dont Stop Me Now'],
    ['100% Pure Love', '100 Pure Love'], ['C.R.E.A.M.', 'CREAM'], ['Mr. Brightside', 'Mr Brightside'],
    ['What\u2019s Up?', 'Whats Up'], ['\u591c\u306b\u99c6\u3051\u308b\uff01', '\u591c\u306b\u99c6\u3051\u308b'], ['Bj\u00f6rk: J\u00f3ga', 'Bj\u00f6rk J\u00f3ga'],
  ]) {
    assert.deepEqual(searchTerms(typed), [typed, plain]);
  }
  // Nothing to take out, or nothing left without it: one search, exactly as typed.
  for (const q of ['chinatown', '+', '?', '!!!', '\u00f7', '\u591c\u306b\u99c6\u3051\u308b', '\u0928\u092e\u0938\u094d\u0924\u0947', '24K Magic']) {
    assert.equal(second(q), undefined, q);
  }
});

// A stand-in for Cider: `answer(term)` gives the songs, or a whole reply, or throws.
async function search(query, answer) {
  const paths = [], retries = [];
  const run = async path => {
    paths.push(path);
    const r = answer(new URL(path, 'http://x').searchParams.get('term'));
    return Array.isArray(r) ? { data: { results: r.length ? { songs: { data: r } } : {} } } : r;
  };
  const out = await findSongs({ run, query, onRetry: (term, why) => retries.push([term, why]) })
    .then(songs => ({ song: songs[0] ?? null }), err => ({ err: err.message }));
  return { ...out, paths, retries };
}

test('punctuation reaches Cider encoded and comes out the other end as typed', async () => {
  for (const q of ['chinatown!', '+', '?', 'P!nk', 'AC/DC', "Don't Stop Me Now", '100% Pure Love', 'You & Me #1 (Live) *', '\u591c\u306b\u99c6\u3051\u308b']) {
    const { song, paths, retries } = await search(q, term => (term === q ? [{ id: '1' }] : []));
    assert.equal(song?.id, '1', q);
    assert.equal(retries.length, 0, q);
    assert.match(paths[0], /^\/v1\/catalog\/us\/search\?term=[\w.~%-]+&types=songs&limit=1$/, q);
  }
});

test('a search that punctuation breaks is tried again without it, however it breaks', async () => {
  const song = [{ id: '7' }];
  const breaks = {
    'no match': () => [],
    'Cider returned 500': () => { throw new Error('Cider returned 500'); },
    'Apple Music did not answer the search, error 400': () => ({ data: { errors: [{ status: '400' }] } }),
    'Apple Music did not answer the search': () => null,
  };
  for (const [why, broken] of Object.entries(breaks)) {
    const r = await search('chinatown!', term => (term === 'chinatown' ? song : broken()));
    assert.equal(r.song?.id, '7', why);
    assert.deepEqual(r.retries, [['chinatown', why]]);
  }
});

test('not found and could not search stay two different answers', async () => {
  const none = await search('qwxz!', () => []);
  assert.equal(none.song, null);
  assert.equal(none.paths.length, 2);
  assert.equal((await search('qwxz', () => [])).paths.length, 1);
  const down = () => { throw new Error('fetch failed'); };
  assert.equal((await search('chinatown!', down)).err, 'fetch failed');
  assert.equal((await search('+', down)).err, 'fetch failed');
  assert.match((await search('chinatown', () => ({ data: { errors: [{ status: '401' }] } }))).err, /did not answer the search, error 401/);
});
