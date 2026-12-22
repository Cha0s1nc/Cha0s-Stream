'use strict';

// Which messages a delete, timeout, ban or chat clear takes away. Shared by the
// server's history, the dashboard panes, popped out panes and both chat overlays.
//
// A removal is { channel, kind: 'message'|'user'|'clear', id?, userId?, ts? }.

function matchesRemoval(removal, msg) {
  // Same room only: a ban in one channel says nothing about another.
  if (!removal?.channel || String(msg.channel || '').toLowerCase() !== removal.channel) return false;
  if (removal.kind === 'message') return !!removal.id && msg.id === removal.id;
  // Someone timed out can talk again, so only what was there at the time goes.
  if (msg.ts && removal.ts && msg.ts > removal.ts) return false;
  if (removal.kind === 'user') return !!removal.userId && msg.userId === removal.userId;
  return removal.kind === 'clear';
}

const withoutRemoved = (messages, removals) => messages.filter(m => !removals.some(r => matchesRemoval(r, m)));

// Stamps a row so it can be found again, and tests a stamped row.
function stampRow(el, data) {
  el.dataset.channel = data.channel || '';
  if (data.id) el.dataset.msgId = data.id;
  if (data.userId) el.dataset.userId = data.userId;
}
const rowRemoved = (el, removal) =>
  matchesRemoval({ ...removal, ts: 0 }, { channel: el.dataset.channel, id: el.dataset.msgId, userId: el.dataset.userId });

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { matchesRemoval, withoutRemoved, stampRow, rowRemoved };
}
