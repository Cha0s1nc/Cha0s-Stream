'use strict';

// The parts of talking to Jellyfin that can be tested without Jellyfin.

/**
 * How Jellyfin wants to be asked. X-Emby-Token and X-Emby-Authorization stopped
 * working by default in Jellyfin 12; this header works on 10.x and 12.
 *
 * With a token, only the token: a borrowed one belongs to Cascade, and naming
 * another app or device beside it would rename Cascade in Jellyfin's list.
 */
function authHeaders(token) {
  const fields = token ? `Token="${token}"` : 'Client="Crosscurrent", Device="Crosscurrent", DeviceId="crosscurrent", Version="1.0"';
  return { Authorization: `MediaBrowser ${fields}` };
}

/** The address for a song search. /Users/{id}/Items is the old spelling of this. */
function searchPath(term, { userId, limit }) {
  const query = new URLSearchParams({ searchTerm: term, IncludeItemTypes: 'Audio', Recursive: 'true', Limit: limit, Fields: 'Id,Name,Artists,Album,AlbumArtist,RunTimeTicks' });
  if (userId) query.set('userId', userId);
  return `/Items?${query}`;
}

/**
 * The session to hand a song to, or null.
 *
 * Something need not be playing: a request is most wanted when the music has
 * stopped. The capability flag is checked permissively. Jellyfin exposes it as
 * SupportsRemoteControl on the session and SupportsMediaControl inside
 * Capabilities depending on version, so an absent flag counts as controllable:
 * trying and letting the server refuse beats looking for the wrong field name.
 *
 * `cascade` is for Cascade mode: a Cascade goes ahead of a TV or browser on the
 * same account, whatever that is playing.
 */
function pickSession(sessions, { deviceId, username, cascade } = {}) {
  const matches = (sessions || []).filter(s => {
    if (!(s.SupportsRemoteControl ?? s.Capabilities?.SupportsMediaControl ?? true)) return false;
    if (username && s.UserName?.toLowerCase() !== username.toLowerCase()) return false;
    if (deviceId && s.DeviceId !== deviceId) return false;
    return true;
  });
  const ours = cascade ? matches.filter(s => /^cascade/i.test(s.Client || '')) : [];
  const pool = ours.length ? ours : matches;
  // Whatever is actually playing wins when more than one client qualifies.
  return pool.find(s => s.NowPlayingItem) || pool[0] || null;
}

/** Why Cascade's Jellyfin sign-in could not be borrowed. `status` is null when nothing answered. */
function borrowProblem(status) {
  if (status === null) return 'Cascade is not answering. Open it, and check Settings > Integrations there';
  if (status === 401) return 'Cascade refused Crosscurrent. Turn "Let other apps see and control playback" off and on in Cascade';
  // Signed out and Local mode answer the same way as the switch being off.
  if (status === 404) return 'Cascade is not sharing its Jellyfin sign-in. In Cascade, under Settings > Integrations, turn on the switch that lets this app use your Jellyfin sign-in';
  return `Cascade returned ${status}`;
}

module.exports = { authHeaders, searchPath, pickSession, borrowProblem };
