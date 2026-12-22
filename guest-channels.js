'use strict';

// Guest chat channels: joining, leaving and getting them back after a reconnect.
// Everything that touches Twitch comes in as `deps`, so the retry, stale-session
// and fallback decisions can be tested without connecting.
//
// An entry is { id, subIds, error } plus `pending` while it waits for Twitch, or
// `irc` and `reason` while it is read over IRC because EventSub refused it.

const { normalizeLogin, parseChannelList } = require('./chat-channels');

function createGuestChannels(deps) {
  const { channels, session, homeId, homeLogin, reconnecting, lookupId, subscribe, unsubscribe, irc, persist, changed, left = () => {}, log } = deps;
  const blank = extra => ({ id: null, subIds: [], error: null, ...extra });

  const list = () => Object.entries(channels()).map(([login, v]) => ({
    login, id: v.id, error: v.error || null,
    pending: !!v.pending, fallback: !!v.irc, reason: v.reason || null,
  }));
  const announce = () => changed(list());

  // Puts one channel on whatever transport will take it.
  async function connect(login) {
    // No session (or no home id yet): wait for the next welcome, don't fail.
    if (!session() || !homeId()) {
      if (!reconnecting()) return { ok: false, error: 'Twitch not connected' };
      channels()[login] = blank({ pending: true });
      return { ok: true, login, pending: true };
    }
    let id;
    try {
      id = await lookupId(login);
    } catch (err) {
      return { ok: false, error: `Lookup failed: ${err.message}` };
    }
    if (!id) return { ok: false, error: `No Twitch channel called "${login}"` };

    const { subIds, status, message } = await subscribe(id);
    if (subIds) {
      irc.leave(login);
      channels()[login] = blank({ id, subIds });
      return { ok: true, login, id };
    }
    // The channel exists but EventSub will not take it (banned from it, or the
    // chat join limit). Reading it anonymously still works.
    const reason = [status, message].filter(Boolean).join(' ') || 'no reason given';
    irc.join(login);
    channels()[login] = blank({ id, irc: true, reason });
    log(`#${login}: Twitch refused the chat subscription (${reason}), reading it over IRC instead`, false);
    return { ok: true, login, id, fallback: true, reason };
  }

  async function join(input) {
    const login = normalizeLogin(input);
    if (!login) return { ok: false, error: 'That is not a valid Twitch channel name' };
    if (login === normalizeLogin(homeLogin())) return { ok: false, error: 'Your own channel is always shown' };
    const entry = channels()[login];
    // A failed entry is retried: it used to report "already joined" forever.
    if (entry && (entry.subIds.length || entry.irc || entry.pending)) return { ok: true, login, already: true };

    const result = await connect(login);
    if (!result.ok) return result;
    persist();
    announce();
    return result;
  }

  async function leave(input) {
    const login = normalizeLogin(input);
    const entry = channels()[login];
    if (!entry) return { ok: false, error: 'Not joined' };
    delete channels()[login];
    persist();
    irc.leave(login);
    left(login);
    for (const subId of entry.subIds) await unsubscribe(subId);
    announce();
    return { ok: true, login };
  }

  // Makes the map match the saved list without touching Twitch, so a join that
  // arrives before the first welcome cannot overwrite the saved channels.
  function seed(saved) {
    const logins = parseChannelList(saved, homeLogin());
    const map = channels();
    for (const login of Object.keys(map)) if (!logins.includes(login)) { irc.leave(login); delete map[login]; }
    for (const login of logins) if (!map[login]) map[login] = blank({ pending: true });
  }

  // On a fresh session every old subscription is gone, so all of them go again.
  // After a session_reconnect Twitch migrates them itself: only the waiting ones.
  async function resubscribe({ fresh }) {
    const map = channels();
    if (fresh) for (const login of Object.keys(map)) map[login] = blank({ pending: true, irc: map[login].irc });
    let did = false;
    for (const login of Object.keys(map)) {
      if (!map[login]?.pending) continue;
      did = true;
      const result = await connect(login);
      // Keep the tab and mark it broken rather than lose it from the saved layout.
      if (!result.ok && map[login]) {
        map[login] = blank({ error: result.error });
        log(`Could not rejoin #${login}: ${result.error}`, false);
      }
    }
    if (did) announce();
  }

  return { join, leave, list, seed, resubscribe };
}

module.exports = { createGuestChannels };
