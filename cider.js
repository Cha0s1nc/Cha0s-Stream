'use strict';

// The parts of talking to Cider that can be tested without Cider.

/** An http(s) link, or null. Anything Cider or Spotify hands over goes through this. */
function webLink(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}

/**
 * The Apple Music catalog id, or null. Requests store catalog ids and
 * queue-lifecycle.js trusts an id mismatch outright, so a library id (i.abc123)
 * must never be passed off as one.
 */
function catalogId(playParams) {
  const id = String(playParams?.catalogId || playParams?.id || '');
  return /^\d+$/.test(id) ? id : null;
}

/**
 * What to search for, best first: the request as typed, then the same words with
 * the punctuation taken out. A title that is only symbols ("+") has no second form.
 */
function searchTerms(query) {
  const typed = String(query).trim();
  const plain = typed
    // Letters written as symbols: P!nk, Ke$ha, $ave Dat Money.
    .replace(/(?<=\p{L})!(?=\p{L})/gu, 'i')
    .replace(/(?<=\p{L})\$|\$(?=\p{L})/gu, 's')
    // Don't is one word, and so is C.R.E.A.M.
    .replace(/(?<=\p{L})['\u2019\u02BC](?=\p{L})/gu, '')
    .replace(/(?<=(?<![\p{L}\p{N}])\p{L})\.(?=\p{L}(?![\p{L}\p{N}]))/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  return plain && plain !== typed ? [typed, plain] : [typed];
}

/** encodeURIComponent, plus the punctuation it leaves alone: ! ' ( ) * */
function encodeTerm(term) {
  return encodeURIComponent(term).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Runs `search(term)`, which resolves to a list, and gives a miss or an error on
 * the request as typed one more go without its punctuation. `onRetry(term, why)`
 * hears about the second go. Whatever the last go says stands: an empty list means
 * a search really ran and found nothing, anything else that went wrong throws.
 */
async function searchTwice(query, search, onRetry = () => {}) {
  const [typed, plain] = searchTerms(query);
  if (!plain) return search(typed);
  let why = 'no match';
  try {
    const found = await search(typed);
    if (found.length) return found;
  } catch (err) { why = err.message; }
  onRetry(plain, why);
  return search(plain);
}

/**
 * Apple Music songs for a search, best first. Punctuation can make one fail through
 * Cider (chinatown! did, chinatown did not), hence searchTwice.
 * `run(path)` resolves to Cider's parsed reply.
 */
function findSongs({ run, query, storefront = 'us', limit = 1, onRetry }) {
  return searchTwice(query, async term => {
    const reply = await run(`/v1/catalog/${storefront}/search?term=${encodeTerm(term)}&types=songs&limit=${limit}`);
    // Apple's answer to a search always has `results`, empty when nothing matched.
    // Without it this is an error that arrived with a 200.
    const results = reply?.data?.results;
    if (!results) {
      const status = Number((reply?.data?.errors || reply?.errors)?.[0]?.status);
      throw new Error(`Apple Music did not answer the search${status ? `, error ${status}` : ''}`);
    }
    return results.songs?.data || [];
  }, onRetry);
}

/**
 * play-next always lands a request right after the current song, so requests in a
 * row would play in reverse. This adds the song with `add()`, then moves it behind
 * the requests that were made before it. `waiting` is their catalog ids, and
 * `api(path, method, body)` resolves to Cider's parsed reply.
 *
 * Only `add()` can throw. Once the song is queued the worst case is play-next
 * order, so later trouble comes back as a returned Error for the log.
 */
async function queueBehindWaiting({ api, add, id, waiting, pause = 50 }) {
  if (!waiting.length) return void await add();
  let size, failed;
  try { size = (await api('/api/v2/queue?limit=1')).meta.total; } catch (err) { failed = err; }
  await add();
  if (failed) return failed;
  try {
    const idAt = item => catalogId(item?.track?.attributes?.playParams);
    // Cider answers the add before its queue shows it (about 60 ms measured), so
    // wait for the queue to grow. Position is read fresh: the song may change.
    for (let tries = 0; tries < 40; tries++) {
      const at = (await api('/api/v2/queue/position')).data.position + 1;
      const { data: { items }, meta } = await api(`/api/v2/queue?offset=${at}&limit=${waiting.length + 11}`);
      if (meta.total > size && idAt(items[0]) === String(id)) {
        const left = waiting.map(String); // one entry each, so a song asked for twice counts twice
        // Behind the last of them, past anything in between: a later request, one
        // removed in Crosscurrent, or a song picked in Cider.
        let n = 0;
        items.slice(1).forEach((item, i) => {
          const k = left.indexOf(idAt(item));
          if (k === -1) return;
          left.splice(k, 1);
          n = i + 1;
        });
        if (n) await api('/api/v2/queue/move', 'POST', { from: at, to: at + n });
        return;
      }
      await new Promise(r => setTimeout(r, pause));
    }
    return new Error('it never showed up right after the current song');
  } catch (err) { return err; }
}

/**
 * Cider's live events, over its Socket.IO port with the plain `ws` package.
 * `onChange` for a new song or play/pause, `onTime` with the once-a-second time
 * event, `onUp(bool)` as the connection comes and goes. Reconnects with backoff
 * and says nothing: Cider being closed is normal. Returns stop().
 */
function watchCider({ WebSocket, url, onChange, onTime, onUp }) {
  let ws, retry, settle, delay = 1000, up = false, stopped = false;
  const setUp = v => { if (v !== up) onUp(up = v); };
  const open = () => {
    ws = new WebSocket(url);
    ws.on('message', raw => {
      const s = String(raw);
      if (stopped) return;
      if (s.startsWith('0')) ws.send('40');        // engine.io open, so join socket.io
      else if (s === '2') ws.send('3');            // ping, pong
      else if (s.startsWith('40')) { delay = 1000; setUp(true); }
      else if (s.startsWith('42')) {
        let event;
        try { event = JSON.parse(s.slice(2))[1]; } catch { return; }
        if (/nowPlayingItemDidChange|playbackStateDidChange/.test(event?.type)) {
          // Cider sends a song change twice.
          clearTimeout(settle);
          settle = setTimeout(onChange, 100);
        } else if (/playbackTimeDidChange/.test(event?.type)) onTime(event.data);
      }
    });
    ws.on('error', () => {}); // 'close' follows
    ws.on('close', () => {
      if (stopped) return;
      setUp(false);
      retry = setTimeout(open, delay);
      delay = Math.min(delay * 2, 30000);
    });
  };
  open();
  return () => { stopped = true; clearTimeout(retry); clearTimeout(settle); ws.close(); };
}

/**
 * True when `seconds` from Cider is news: not where the last sample says playback
 * should be (a seek), or the sample had no position at all, which is how Cider
 * answers just after a song change.
 */
function seeked(track, sampledAt, seconds, now = Date.now()) {
  if (!track || !Number.isFinite(seconds)) return false;
  if (track.positionMs == null) return track.durationMs > 0;
  const expected = track.positionMs + (track.isPlaying ? now - sampledAt : 0);
  return Math.abs(seconds * 1000 - expected) > 3000;
}

/** Plain words for a refused POST /api/v2/auth/request. */
function connectError(status, code, retryAfter) {
  const secs = Number(retryAfter);
  const wait = secs > 90 ? `in ${Math.ceil(secs / 60)} minutes` : secs > 0 ? `in ${secs} seconds` : 'in a moment';
  // A Cider without this endpoint can answer 403 too, so denied needs its code.
  if (status === 403 && code === 'AUTH_REQUEST_DENIED') return 'Cider said no. Press Connect to ask again.';
  if (status === 408) return 'Nobody answered in Cider in time. Press Connect to ask again.';
  if (status === 409) return 'Cider already has a request open. Answer that one first.';
  if (status === 429) return `Cider is not taking new requests yet. Try again ${wait}.`;
  if ([401, 403, 404, 405].includes(status)) return 'This version of Cider is too old for Connect. Paste a token below instead.';
  return `Cider returned ${status}.`;
}

module.exports = { webLink, catalogId, searchTerms, searchTwice, findSongs, queueBehindWaiting, watchCider, seeked, connectError };
