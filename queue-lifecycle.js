'use strict';

// Song requests retire when the player moves off them, not when they are
// approved. Approving only queues the track, so clearing there emptied the
// Requests panel while the song was still several tracks from being heard.
//
// Kept out of listener.js purely so it can be required by a test; listener.js
// is the entry point and starts listening the moment it is loaded.

/** Exact on id where both sides have one, otherwise the printed name. */
function trackMatchesEntry(track, entry) {
  const item = entry && entry.resolvedItem;
  if (!track || !item) return false;
  if (track.id && item.id) return String(track.id) === String(item.id);
  const norm = s => (s || '').trim().toLowerCase();
  if (!track.title || !item.name) return false;
  return norm(track.title) === norm(item.name) && norm(track.artist) === norm(item.artist);
}

/**
 * Given what is playing now and what was playing last tick, decide which
 * request the player has (if any) is on screen and which one just finished.
 *
 * Pure: the caller does the splice and the broadcast. Returns
 * { playingId, retiredId } where either may be null.
 */
function reconcile(queue, track, prevPlayingId) {
  const playing = track && queue.find(e => e.sent && trackMatchesEntry(track, e));
  const playingId = playing ? playing.id : null;
  // Straight from one request into the next still finishes the first.
  return { playingId, retiredId: prevPlayingId && prevPlayingId !== playingId ? prevPlayingId : null };
}

// --- Order: first come, first served, by when it was asked for ---
// The queue is kept in that order. Cider can be told where a song goes, so it gets
// every approved request at once. The others only know "play this next" (Cascade and
// Jellyfin, where the newest would play first) or "add this" (Spotify, where nothing
// can overtake later), so they get one request at a time and Crosscurrent keeps the rest.

/** Put a request in its place. Usually the end, but a slow search can finish late. */
function addInOrder(queue, entry) {
  let at = queue.length;
  while (at && queue[at - 1].addedAt > entry.addedAt) at--;
  queue.splice(at, 0, entry);
}

/**
 * The approved request to give the player now, or null while it has to wait.
 *
 * `type` is the kind of song this player takes: a request found in another player
 * stays put. `mode` is how the player takes a song:
 *   'any'  every request goes straight in (Cider, or nobody is watching the player)
 *   'next' goes right after the current song, so only an earlier request may still
 *          go in on top of one that is waiting there
 *   'last' goes behind what is already queued, so one at a time
 */
function nextToSend(queue, playingId, { type, mode }) {
  const mine = queue.filter(e => e.status === 'approved' && e.resolvedItem?.type === type);
  const at = mine.findIndex(e => !e.sent);
  if (at === -1) return null;
  const inPlayer = (mode === 'next' ? mine.slice(0, at) : mine).some(e => e.sent && !e.passed && e.id !== playingId);
  return mode === 'any' || !inPlayer ? mine[at] : null;
}

/**
 * Notice when a request the player has is not coming up next after all: somebody
 * picked another song, or skipped past it too fast to be seen. It is marked passed,
 * so the ones behind it stop waiting for it. `quietSince` is when the player went
 * quiet, if nothing is playing. Returns the requests that turn out to have played:
 * the same song twice in a row looks like one song.
 */
function notePassed(queue, track, playingId, quietSince = 0) {
  const now = track && `${track.id || ''}|${track.title}|${track.artist}`;
  const played = [];
  for (const e of queue) {
    if (!e.sent || e.passed || e.id === playingId) continue;
    if (!now) { if (Date.now() - Math.max(quietSince, e.sent) > 30000) e.passed = true; }
    // Another request going first only means a longer wait.
    else if (!e.during || playingId) { e.during = now; e.again = trackMatchesEntry(track, e); }
    else if (e.during !== now) { e.passed = true; if (e.again) played.push(e); }
  }
  return played;
}

module.exports = { trackMatchesEntry, reconcile, addInOrder, nextToSend, notePassed };
