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

module.exports = { webLink, catalogId };
