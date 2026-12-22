'use strict';

// What the signed-in broadcaster token can do: its permissions, the rooms it
// moderates, and one place to call Helix with it. fetch and the token come in
// from outside so this can be tested without Twitch. The token is never logged.

const { missingFeatures } = require('./twitch-scopes');

function createTwitchAccount({ fetch, token, clientId }) {
  const bearer = () => String(token() || '').replace(/^oauth:/i, '');
  let info = { userId: '', scopes: null, moderates: new Map() };   // moderates: id -> login

  // -> { ok, status, data, error }. `error` is Twitch's own reason.
  async function helix(method, path, { query, body } = {}) {
    const url = new URL(`https://api.twitch.tv/helix/${path}`);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined) url.searchParams.set(k, v);
    try {
      const res = await fetch(url.toString(), {
        method,
        headers: {
          'Authorization': `Bearer ${bearer()}`, 'Client-Id': clientId(),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(10000),
      });
      const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
      return res.ok
        ? { ok: true, status: res.status, data: json.data || [], cursor: json.pagination?.cursor || '' }
        : { ok: false, status: res.status, data: [], error: json.message || `Twitch said ${res.status}` };
    } catch (err) {
      return { ok: false, status: 0, data: [], error: err.message };
    }
  }

  // Reads the token's permissions from Twitch, then the rooms it moderates.
  async function refresh() {
    info = { userId: '', scopes: null, moderates: new Map() };
    try {
      const res = await fetch('https://id.twitch.tv/oauth2/validate', {
        headers: { 'Authorization': `OAuth ${bearer()}` }, signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return;
      const v = await res.json();
      info.userId = v.user_id || '';
      info.scopes = Array.isArray(v.scopes) ? v.scopes : [];
    } catch { return; }   // unknown permissions: say nothing rather than guess
    if (!info.scopes.includes('user:read:moderated_channels')) return;
    let after;
    for (let page = 0; page < 10; page++) {
      const r = await helix('GET', 'moderation/channels', { query: { user_id: info.userId, first: 100, after } });
      if (!r.ok) return;
      for (const c of r.data) info.moderates.set(c.broadcaster_id, c.broadcaster_login);
      after = r.cursor;
      if (!after) return;
    }
  }

  return {
    helix,
    refresh,
    // Our own room, or one we are a moderator in.
    canModerate: id => !!id && (id === info.userId || info.moderates.has(id)),
    // Logins the dashboard may show message buttons in.
    moderatedLogins: () => [...info.moderates.values()],
    missing: () => (info.scopes ? missingFeatures(info.scopes) : []),
  };
}

module.exports = { createTwitchAccount };
