'use strict';

// Pane layout for the Twitch Stream panel. The pure parts live at the top so
// node:test can require this file; everything below them touches the DOM and only
// runs when called from the browser.
//
// A tab is { name, panes: [ {kind, channel, grow} ] }.
//   kind 'chat'   — one Twitch channel, `channel` is its login
//   kind 'events' — the alert/event feed
//   kind 'obs'    — the compact OBS controls
//
// ponytail: horizontal panes only. Chatterino's nested split tree is a lot of
// machinery for a layout nobody has asked for yet; add it if someone does.

const PANE_KINDS = ['chat', 'events', 'obs'];
const PANE_MIN_PX = 180;

// Redistributes flex-grow between two adjacent panes after a drag of `deltaPx`.
// Works in grow units rather than pixels so the layout survives a window resize
// on its own, with no recalculation.
function resizePanes(growA, growB, pxA, pxB, deltaPx, minPx = PANE_MIN_PX) {
  const totalGrow = growA + growB;
  const totalPx = pxA + pxB;
  // Nothing sensible to redistribute, or the pair is already too small to split.
  if (totalGrow <= 0 || totalPx <= 0 || totalPx < minPx * 2) return [growA, growB];
  const newPxA = Math.max(minPx, Math.min(totalPx - minPx, pxA + deltaPx));
  return [
    totalGrow * (newPxA / totalPx),
    totalGrow * ((totalPx - newPxA) / totalPx),
  ];
}

// The layout shown before anyone customises it: today's Chat + Events columns.
function defaultTabs(homeLogin) {
  return [{
    name: 'Stream',
    panes: [
      { kind: 'chat', channel: String(homeLogin || '').toLowerCase(), grow: 1 },
      { kind: 'events', grow: 1 },
    ],
  }];
}

// Stored layout is user-editable JSON that also survives app upgrades, so treat it
// as untrusted: drop unknown kinds, chat panes with no channel, and empty tabs
// rather than rendering a broken layout.
function normalizeTabs(raw, homeLogin) {
  let list;
  try {
    list = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
  } catch {
    return defaultTabs(homeLogin);
  }
  if (!Array.isArray(list)) return defaultTabs(homeLogin);

  const tabs = [];
  for (const tab of list) {
    if (!tab || typeof tab !== 'object') continue;
    const panes = [];
    for (const pane of (Array.isArray(tab.panes) ? tab.panes : [])) {
      if (!pane || !PANE_KINDS.includes(pane.kind)) continue;
      const channel = String(pane.channel || '').toLowerCase();
      if (pane.kind === 'chat' && !channel) continue;
      const grow = Number(pane.grow);
      panes.push({
        kind: pane.kind,
        ...(pane.kind === 'chat' ? { channel } : {}),
        grow: Number.isFinite(grow) && grow > 0 ? grow : 1,
      });
    }
    if (panes.length) tabs.push({ name: String(tab.name || 'Stream').slice(0, 40), panes });
  }
  return tabs.length ? tabs : defaultTabs(homeLogin);
}

// Which panes a chat message belongs in. A channel can legitimately be open in
// more than one pane, so this returns every match rather than the first.
function panesForMessage(panes, channel) {
  const want = String(channel || '').toLowerCase();
  const out = [];
  for (let i = 0; i < panes.length; i++) {
    if (panes[i].kind === 'chat' && panes[i].channel === want) out.push(i);
  }
  return out;
}

// Every distinct channel the layout needs emotes and badges for.
function channelsInTabs(tabs) {
  const seen = [];
  for (const tab of tabs) {
    for (const pane of tab.panes) {
      if (pane.kind === 'chat' && pane.channel && !seen.includes(pane.channel)) seen.push(pane.channel);
    }
  }
  return seen;
}

function spanOfTime(seconds) {
  const n = Number(seconds) || 0;
  if (n >= 86400) return `${Math.round(n / 86400)}d`;
  if (n >= 3600) return `${Math.round(n / 3600)}h`;
  if (n >= 60) return `${Math.round(n / 60)}m`;
  return `${n}s`;
}

const EVENT_LABELS = {
  follow: 'Follow', cheer: 'Cheer', sub: 'Sub', resub: 'Resub', giftsub: 'Gift', raid: 'Raid', redeem: 'Redeem',
  ban: 'Ban', timeout: 'Timeout', unban: 'Unban', untimeout: 'Untimeout', delete: 'Delete', clear: 'Clear',
  removed: 'Removed', warn: 'Warning', mod: 'Mod', unmod: 'Unmod', vip: 'VIP', unvip: 'Unvip',
};

// Plain words for one feed entry: { label, who, detail }. Not escaped.
function describeEvent(e) {
  const by = e.moderator ? ` by ${e.moderator}` : '';
  const said = text => e.message ? `${text}: ${e.message}` : text;
  const why = text => e.reason ? `${text}. ${e.reason}` : text;
  const detail = {
    follow: () => 'Followed',
    cheer: () => said(`${e.bits} bits`),
    sub: () => e.tier,
    resub: () => said(`${e.months} months, ${e.tier}`),
    giftsub: () => `Gifted ${e.count} ${e.count === 1 ? 'sub' : 'subs'}, ${e.tier}`,
    raid: () => `Raided with ${e.viewers}`,
    redeem: () => said(e.title),
    ban: () => why(`Banned${by}`),
    timeout: () => why(`Timed out${e.duration ? ` for ${spanOfTime(e.duration)}` : ''}${by}`),
    unban: () => `Unbanned${by}`,
    untimeout: () => `Timeout removed${by}`,
    delete: () => `Message deleted${by}`,
    clear: () => `Chat cleared${by}`,
    removed: () => 'Banned or timed out, messages removed',
    warn: () => why(`Warned${by}`),
    mod: () => `Made a moderator${by}`,
    unmod: () => `Removed as moderator${by}`,
    vip: () => `Made a VIP${by}`,
    unvip: () => `Removed as VIP${by}`,
  }[e.type];
  return { label: EVENT_LABELS[e.type] || String(e.type || 'Event'), who: e.user || '', detail: detail ? detail() : '' };
}

const clock = ts => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '');

function eventRowHtml(entry) {
  const d = describeEvent(entry);
  return `<div class="event-top"><span class="chip ${esc(entry.type)}">${esc(d.label)}</span>` +
         `<strong>${esc(d.who)}</strong><time>${clock(entry.ts)}</time></div>` +
         `<div class="event-detail">${esc(d.detail)}</div>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    describeEvent, spanOfTime,
    PANE_KINDS, PANE_MIN_PX,
    resizePanes, defaultTabs, normalizeTabs, panesForMessage, channelsInTabs,
  };
}

// ── Browser half ──────────────────────────────────────────────────────────────
// Nothing below runs on require(); it all needs a document.

const AUTOSCROLL_SLOP_PX = 40;  // treat "within 40px of the bottom" as pinned
const PANE_CHAT_MAX = 200;      // messages kept per pane before the top is trimmed

const UI_ICONS = {
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  popout: 'M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z',
  swap: 'M6.99 11L3 15l3.99 4v-3H14v-2H6.99v-3zM21 9l-3.99-4v3H10v2h7.01v3L21 9z',
  send: 'M2.01 21L23 12 2.01 3 2 10l15 2-15 2z',
  down: 'M20 12l-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8 8-8z',
  up: 'M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z',
  plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  chat: 'M21 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1zm-4 6V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z',
  events: 'M7 2v11h3v9l7-12h-4l4-8z',
  obs: 'M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z',
};
const uiIcon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${UI_ICONS[name]}"/></svg>`;

// Per-channel emote and badge maps, keyed by login. A single shared map would
// render one channel's emote in another channel's pane.
const paneEmotes = {};
const paneBadges = {};

let paneTabs = [];
let paneActiveTab = 0;
let paneHome = '';
let paneTracked = '';   // channel currently feeding the OBS overlays
let paneSaveTimer = null;

function paneCurrent() {
  return paneTabs[paneActiveTab] || { name: 'Stream', panes: [] };
}

// Debounced so a drag writes once when it settles, not on every pointermove.
function savePaneLayout() {
  clearTimeout(paneSaveTimer);
  paneSaveTimer = setTimeout(() => {
    fetch('/api/chat/tabs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tabs: paneTabs }),
    }).catch(() => {});
  }, 600);
}

async function loadChannelAssets(login) {
  if (!login || paneEmotes[login]) return;
  paneEmotes[login] = {};   // claim the slot so concurrent panes don't double-fetch
  paneBadges[login] = paneBadges[login] || {};
  const q = encodeURIComponent(login);
  try {
    const [e, b] = await Promise.all([
      fetch(`/api/chat/emotes?channel=${q}`).then(r => r.ok ? r.json() : {}),
      fetch(`/api/chat/badges?channel=${q}`).then(r => r.ok ? r.json() : {}),
    ]);
    paneEmotes[login] = e;
    paneBadges[login] = b;
  } catch { /* keep the empty maps; text still renders */ }
}

function paneHeaderHtml(pane) {
  const label = pane.kind === 'chat' ? pane.channel
              : pane.kind === 'events' ? 'Events' : 'OBS';
  // Exactly one channel feeds the OBS overlays. Without it every joined channel
  // would render on stream, which is the one place other people's chat must not
  // appear. Radio behaviour, not a checkbox: there is only ever one browser source.
  const track = pane.kind === 'chat' ? `<span class="pane-track-slot">${trackHtml(pane.channel)}</span>` : '';
  const detach = window.electronAPI?.detachPane
    ? `<button type="button" class="pane-btn pane-detach" title="Open in its own window" aria-label="Open in its own window">${uiIcon('popout')}</button>` : '';
  return `<span class="pane-title">${esc(label)}</span>${track}` +
         `<span class="pane-actions">${detach}` +
         `<button type="button" class="pane-btn pane-close" title="Close pane" aria-label="Close pane">${uiIcon('close')}</button></span>`;
}

const trackHtml = channel => channel === paneTracked
  ? '<span class="tag"><span class="wide">On </span>overlay</span>'
  : '<button type="button" class="link-btn pane-track" title="Send this channel to the OBS chat overlay" aria-label="Show on overlay"><span class="wide">Show on </span>overlay</button>';

function buildPane(pane, index) {
  const el = document.createElement('div');
  el.className = 'stream-col';
  el.dataset.index = String(index);
  el.dataset.kind = pane.kind;
  if (pane.channel) el.dataset.channel = pane.channel;
  el.style.flexGrow = String(pane.grow || 1);

  const empty = pane.kind === 'events' ? 'No events yet' : 'Waiting for chat…';
  const body = pane.kind === 'obs'
    ? `<div class="pane-obs" data-role="obs"></div>`
    : `<div class="stream-messages" data-role="messages">` +
      `<div class="empty-state">${empty}</div></div>`;

  const input = pane.kind === 'chat' ? `
    <div class="stream-chat-input-wrap">
      <button type="button" class="stream-chat-sender-btn" data-role="sender" title="Switch the sending account"><span data-role="sender-label">Bot</span>${uiIcon('swap')}</button>
      <input class="stream-chat-input" data-role="input" type="text" placeholder="Message ${esc(pane.channel)}" aria-label="Message ${esc(pane.channel)}" maxlength="500" autocomplete="off" />
      <button type="button" class="stream-chat-send" data-role="send" aria-label="Send">${uiIcon('send')}</button>
    </div>` : '';

  el.innerHTML =
    `<div class="stream-col-header">${paneHeaderHtml(pane)}</div>` +
    body +
    (pane.kind === 'obs' ? '' : `<button type="button" class="pane-new-pill" data-role="new-pill" hidden>${uiIcon('down')}New messages</button>`) +
    input;
  return el;
}

// A log follows its newest line until someone scrolls up. Its height changes when
// the page or tab is first shown and when held prompts appear above it.
const paneSizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
  for (const { target } of entries) if (!target.dataset.reading) target.scrollTop = target.scrollHeight;
});

function renderPanes() {
  const wrap = document.getElementById('stream-wrap');
  if (!wrap) return;
  wrap.innerHTML = '';

  // Every tab keeps its DOM. Hiding instead of rebuilding means switching tabs
  // preserves each pane's scrollback, and costs less code than buffering
  // messages for tabs that are not on screen.
  paneTabs.forEach((tab, ti) => {
    const group = document.createElement('div');
    group.className = 'cpane-group' + (ti === paneActiveTab ? ' active' : '');
    group.dataset.tab = String(ti);

    tab.panes.forEach((pane, i) => {
      if (i > 0) {
        const handle = document.createElement('div');
        handle.className = 'pane-resize';
        handle.dataset.left = String(i - 1);
        group.appendChild(handle);
      }
      const el = buildPane(pane, i);
      group.appendChild(el);
      if (pane.kind === 'chat') {
        loadChannelAssets(pane.channel).then(() => backfillPane(el, pane.channel));
      }
    });
    wrap.appendChild(group);
  });

  wrap.querySelectorAll('[data-role="messages"]').forEach(box => paneSizes?.observe(box));
  eventBoxes().forEach(renderEventBox);
  renderTabStrip();
  refreshTrackButtons();
  renderChannelNotes();
  loadObsPanes();
  refreshSenderButtons();
  if (typeof renderHolds === 'function') renderHolds();
}

function renderTabStrip() {
  const strip = document.getElementById('chat-tabs');
  if (!strip) return;   // absent in a detached dock
  // Own classes, never .dtab/.sub-panel: those selectors are unscoped, so the two
  // tab systems would clear each other's active state.
  strip.innerHTML = paneTabs.map((t, i) =>
    `<button type="button" class="ctab${i === paneActiveTab ? ' active' : ''}" data-tab="${i}" aria-pressed="${i === paneActiveTab}" ` +
    `aria-haspopup="menu" title="Right click to rename or close">${esc(t.name)}</button>`
  ).join('') + `<button type="button" class="new-tab" id="ctab-add" title="New tab" aria-label="New tab">${uiIcon('plus')}</button>`;
}

// ── Menus ─────────────────────────────────────────────────────────────────────
// Items are { label, hint?, icon?, danger?, disabled?, run }.
function closeMenu() {
  const menu = document.querySelector('.chat-menu');
  if (!menu) return;
  const back = menu.opener;
  const hadFocus = menu.contains(document.activeElement);
  menu.remove();
  document.removeEventListener('pointerdown', menuOutside, true);
  if (hadFocus) back?.focus?.();
}

function menuOutside(e) {
  if (!e.target.closest('.chat-menu')) closeMenu();
}

function openMenu(anchor, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'chat-menu';
  menu.setAttribute('role', 'menu');
  menu.opener = anchor;
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    if (item.danger) btn.className = 'danger';
    btn.disabled = !!item.disabled;
    btn.innerHTML = `${item.icon ? uiIcon(item.icon) : ''}<span>${esc(item.label)}${item.hint ? `<small>${esc(item.hint)}</small>` : ''}</span>`;
    btn.addEventListener('click', () => { closeMenu(); item.run(); });
    menu.appendChild(btn);
  }
  menu.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); return closeMenu(); }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' || e.target.matches('input')) return;
    const all = [...menu.querySelectorAll('button:not(:disabled)')];
    e.preventDefault();
    all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  });
  document.body.appendChild(menu);
  const at = anchor.getBoundingClientRect();
  // Kept inside the window. The symbol picker is filled after this, so it is
  // given its own size to reserve.
  const width = menu.offsetWidth || 170;
  menu.style.left = `${Math.max(8, Math.min(at.left, innerWidth - Math.max(width, 180) - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(at.bottom + 4, innerHeight - Math.max(menu.offsetHeight, 160) - 8))}px`;
  document.addEventListener('pointerdown', menuOutside, true);
  menu.querySelector('button')?.focus();
  return menu;
}

function openTabMenu(anchor, index) {
  openMenu(anchor, [
    { label: 'Rename', run: () => renameTab(index) },
    { label: 'Close tab', danger: true, disabled: paneTabs.length <= 1, run: () => closeTab(index) },
  ]);
}

function switchTab(index) {
  if (index < 0 || index >= paneTabs.length || index === paneActiveTab) return;
  paneActiveTab = index;
  document.querySelectorAll('#stream-wrap .cpane-group').forEach(g => {
    g.classList.toggle('active', Number(g.dataset.tab) === index);
  });
  renderTabStrip();
  // Panes that were hidden could not track scroll position, so pin them.
  document.querySelectorAll('#stream-wrap .cpane-group.active [data-role="messages"]').forEach(box => {
    box.scrollTop = box.scrollHeight;
  });
}

async function addTab() {
  const name = await askModal({
    title: 'New tab',
    desc: 'Tabs hold their own set of panes.',
    placeholder: 'Tab name',
    value: `Tab ${paneTabs.length + 1}`,
    confirm: 'Create tab',
  });
  if (!name) return;
  paneTabs.push({ name: String(name).slice(0, 40), panes: [{ kind: 'events', grow: 1 }] });
  paneActiveTab = paneTabs.length - 1;
  renderPanes();
  savePaneLayout();
}

function closeTab(index) {
  if (paneTabs.length <= 1) return;   // never leave the panel with no tabs
  paneTabs.splice(index, 1);
  if (paneActiveTab >= paneTabs.length) paneActiveTab = paneTabs.length - 1;
  renderPanes();
  savePaneLayout();
}

async function renameTab(index) {
  const tab = paneTabs[index];
  if (!tab) return;
  const name = await askModal({ title: 'Rename tab', value: tab.name, placeholder: 'Tab name', confirm: 'Rename' });
  if (!name) return;
  tab.name = String(name).slice(0, 40);
  renderTabStrip();
  savePaneLayout();
}

// True when the user is reading the bottom of the log. Anything else means they
// have scrolled back and must not be yanked away from what they are reading.
function paneIsPinned(box) {
  return box.scrollHeight - box.scrollTop - box.clientHeight < AUTOSCROLL_SLOP_PX;
}

function paneAppend(box, el) {
  const pinned = paneIsPinned(box);
  box.appendChild(el);
  while (box.children.length > PANE_CHAT_MAX) box.firstChild.remove();
  rove(box);
  if (pinned) {
    box.scrollTop = box.scrollHeight;
  } else {
    const pill = box.parentElement?.querySelector('[data-role="new-pill"]');
    if (pill) pill.hidden = false;
  }
}

// The newest message is the pane's one tab stop, unless someone is walking them.
function rove(box) {
  if (box.contains(document.activeElement)) return;
  box.querySelector('.chat-msg[tabindex="0"]')?.setAttribute('tabindex', '-1');
  const rows = box.querySelectorAll('.chat-msg');
  if (rows.length) rows[rows.length - 1].tabIndex = 0;
}

function routeChatToPanes(data) {
  const wrap = document.getElementById('stream-wrap');
  if (!wrap) return;
  // Background tabs receive messages too, so switching to one shows history
  // rather than an empty pane that fills from scratch.
  paneTabs.forEach((tab, ti) => {
    const group = wrap.querySelector(`.cpane-group[data-tab="${ti}"]`);
    if (!group) return;
    for (const idx of panesForMessage(tab.panes, data.channel)) {
      const col = group.querySelector(`.stream-col[data-index="${idx}"]`);
      const box = col?.querySelector('[data-role="messages"]');
      if (!box) continue;
      const verdict = applyRules(paneCompiled, data);
      if (verdict.hide) continue;   // never built, so it costs nothing to skip
      box.querySelector('.empty-state')?.remove();
      const login = col.dataset.channel;
      const row = buildChatRow(data, paneEmotes[login] || {}, paneBadges[login] || {});
      if (verdict.highlight) row.classList.add('chat-hl');
      paneAppend(box, row);
    }
  });
}

// ── Events feed ───────────────────────────────────────────────────────────────
// The server keeps the last 100. Panes redraw from this copy, so a rebuilt or
// late pane is never blank and a reconnect cannot double anything.
let paneEvents = [];

function renderEventBox(box) {
  if (!paneEvents.length) return;
  box.innerHTML = '';
  for (const entry of paneEvents) box.appendChild(buildEventRow(entry));
  box.scrollTop = box.scrollHeight;
}

function buildEventRow(entry) {
  const el = document.createElement('div');
  el.className = 'stream-event';
  el.innerHTML = eventRowHtml(entry);
  return el;
}

function eventBoxes() {
  return document.querySelectorAll('#stream-wrap .stream-col[data-kind="events"] [data-role="messages"]');
}

// The one handler for the `stream_event` broadcast, shared by index.html and pane.html.
function addStreamEvent(entry) {
  if (!entry?.id || paneEvents.some(e => e.id === entry.id)) return;
  paneEvents = [...paneEvents, entry].slice(-100);
  eventBoxes().forEach(box => {
    box.querySelector('.empty-state')?.remove();
    paneAppend(box, buildEventRow(entry));
  });
}

async function loadStreamEvents() {
  try {
    const { events } = await (await fetch('/api/stream-events')).json();
    if (!Array.isArray(events)) return;
    // Anything that arrived while the request was out stays.
    const ids = new Set(events.map(e => e.id));
    paneEvents = [...events, ...paneEvents.filter(e => !ids.has(e.id))].sort((a, b) => a.ts - b.ts).slice(-100);
    eventBoxes().forEach(renderEventBox);
  } catch { /* the feed fills from live events */ }
}

// ── Moderated messages ────────────────────────────────────────────────────────
// Removed, not struck through, in every tab. Kept for a while so a backfill that
// was already on its way cannot put them back.
let paneRemovals = [];

function removeModerated(removal) {
  paneRemovals = [...paneRemovals, removal].slice(-100);
  document.querySelectorAll('#stream-wrap .chat-msg').forEach(row => {
    if (rowRemoved(row, removal)) row.remove();
  });
  // A cheer or redemption in the feed must not keep the text either.
  // Only a chat clear reaches everyone's; anything else needs to say whose.
  if (removal.channel === paneHome && (removal.kind === 'clear' || removal.userId)) {
    for (const e of paneEvents) if (!removal.userId || e.userId === removal.userId) delete e.message;
    eventBoxes().forEach(renderEventBox);
  }
}

// ── Channel notes ─────────────────────────────────────────────────────────────
// How each guest channel is connected. Said quietly inside its pane.
let paneChannelState = [];

function channelNote(c) {
  if (!c) return null;
  if (c.error) return { text: c.error, retry: true };
  if (c.pending) return { text: 'Waiting for Twitch to reconnect' };
  if (c.fallback) {
    return { text: `Read-only connection (Twitch said: ${c.reason || 'no'}). AutoMod and moderation notices won't show here, and Twitch may refuse your messages.` };
  }
  return null;
}

function setPaneChannels(channels) {
  paneChannelState = channels || [];
  renderChannelNotes();
}

function renderChannelNotes() {
  document.querySelectorAll('#stream-wrap .stream-col[data-kind="chat"]').forEach(col => {
    col.querySelector('.pane-note')?.remove();
    const note = channelNote(paneChannelState.find(c => c.login === col.dataset.channel));
    if (!note) return;
    const el = document.createElement('div');
    el.className = 'pane-note';
    el.textContent = note.text;
    if (note.retry) {
      const btn = document.createElement('button');
      btn.className = 'pane-retry link-btn';
      btn.textContent = 'Try again';
      el.append(' ', btn);
    }
    col.querySelector('.stream-col-header').after(el);
  });
}

async function loadPaneChannels() {
  try {
    setPaneChannels((await (await fetch('/api/chat/channels')).json()).channels);
  } catch { /* no notes */ }
}

async function retryChannel(channel) {
  const r = await fetch('/api/chat/channels', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel }),
  });
  if (!r.ok) paneHint((await r.json().catch(() => ({}))).error || 'Could not join that channel');
  loadPaneChannels();
}

// ── 7TV badges ────────────────────────────────────────────────────────────────
// Resolved per chatter, so unknown users are collected and asked about in one
// batch rather than one request each. A user whose badge arrives after their
// message is back-filled into the rows already on screen, which is why every row
// carries data-user.
const seventvBadges = {};        // twitch user id -> { url, title }
const seventvAsked = new Set();  // includes users with no badge, so we ask once
let seventvQueue = new Set();
let seventvTimer = null;

function queueSevenTvBadge(userId) {
  if (!userId || seventvAsked.has(userId)) return;
  seventvQueue.add(userId);
  clearTimeout(seventvTimer);
  // Short debounce: a burst of new chatters becomes one request.
  seventvTimer = setTimeout(flushSevenTvBadges, 900);
}

async function flushSevenTvBadges() {
  const ids = [...seventvQueue];
  seventvQueue = new Set();
  if (!ids.length) return;
  ids.forEach(id => seventvAsked.add(id));
  let badges = {};
  try {
    const r = await fetch(`/api/chat/7tv-badges?ids=${ids.join(',')}`);
    badges = (await r.json()).badges || {};
  } catch { return; }

  for (const [id, badge] of Object.entries(badges)) {
    seventvBadges[id] = badge;
    // Back-fill rows already rendered for this user.
    document.querySelectorAll(`#stream-wrap .chat-msg[data-user-id="${CSS.escape(id)}"]`).forEach(row => {
      if (row.querySelector('.chat-badge-7tv')) return;
      const holder = row.querySelector('.chat-badges');
      const html = badgeImg(badge.url, badge.title, 'chat-badge-7tv');
      if (holder) holder.insertAdjacentHTML('beforeend', html);
      else row.querySelector('.chat-line')?.insertAdjacentHTML('afterbegin', `<span class="chat-badges">${html}</span>`);
    });
  }
}

// The one role worth a chip. Every other badge keeps its image.
const ROLE_CHIPS = [['broadcaster', 'host', 'Host'], ['moderator', 'mod', 'Mod'], ['vip', 'vip', 'VIP'], ['subscriber', 'sub', 'Sub'], ['founder', 'sub', 'Sub']];

function roleChip(data, badgeCache) {
  const login = String(data.login || data.user || '').toLowerCase();
  if (login === paneKnownBot.toLowerCase() || KNOWN_BOTS.includes(login)) return { html: '<span class="chip bot">Bot</span>', used: [] };
  const setId = b => (typeof b === 'string' ? b : b.set_id);
  const worn = (data.badges || []).map(setId);
  const role = ROLE_CHIPS.find(([id]) => worn.includes(id));
  if (!role) return { html: '', used: [] };
  const badge = data.badges.find(b => setId(b) === role[0]);
  // The badge's own title (a sub's months) stays on hover.
  const title = badgeCache?.[typeof badge === 'string' ? badge : `${badge.set_id}/${badge.id}`]?.title || role[2];
  return { html: `<span class="chip ${role[1]}" title="${esc(title)}">${role[2]}</span>`, used: [role[0]] };
}

function buildChatRow(data, emotes, badges) {
  const colour = /^#[0-9a-f]{6}$/i.test(data.color || '') ? data.color : nameToColour(data.user || '');
  const source = data.sourceChannel ? `<span class="chat-source-tag">${esc(data.sourceChannel)}</span>` : '';
  const role = roleChip(data, badges);
  const rest = (data.badges || []).filter(b => !role.used.includes(typeof b === 'string' ? b : b.set_id));
  const el = document.createElement('div');
  el.className = 'chat-msg';
  el.tabIndex = -1;
  el.dataset.user = (data.login || data.user || '').toLowerCase();
  stampRow(el, data);
  queueSevenTvBadge(data.userId);
  el.innerHTML =
    `<span class="chat-time">${clock(data.ts)}</span><span class="chat-line">` +
    `${role.html}${renderBadges(rest, badges, seventvBadges[data.userId])}${source}` +
    `<span class="chat-user" style="color:${colour}">${esc(data.user)}</span>${renderBody(data, emotes)}</span>`;
  return el;
}

// Listeners go on window, not on the handle.
//
// The obvious version calls handle.setPointerCapture() and listens on the
// handle. That reads well but is wrong here: the handle physically moves as the
// panes resize, so any pointermove the capture does not deliver lands on a pane
// instead and is lost. Measured with real mouse input, a 100px drag moved the
// pane 42px and never committed, because pointerup missed the handle too.
// window-level listeners cannot miss, and removing them on pointerup/cancel is
// the whole of the cleanup.
function startPaneDrag(handle, ev) {
  const group = handle.parentElement;
  const li = Number(handle.dataset.left);
  const a = group.querySelector(`.stream-col[data-index="${li}"]`);
  const b = group.querySelector(`.stream-col[data-index="${li + 1}"]`);
  if (!a || !b) return;

  const startX = ev.clientX;
  const pxA = a.getBoundingClientRect().width;
  const pxB = b.getBoundingClientRect().width;
  const growA = parseFloat(a.style.flexGrow) || 1;
  const growB = parseFloat(b.style.flexGrow) || 1;

  handle.classList.add('dragging');
  // Stops the drag selecting text across the panes it passes over.
  document.body.classList.add('pane-dragging');

  const move = e => {
    const [ga, gb] = resizePanes(growA, growB, pxA, pxB, e.clientX - startX);
    a.style.flexGrow = String(ga);
    b.style.flexGrow = String(gb);
  };

  const done = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', done);
    window.removeEventListener('pointercancel', done);
    handle.classList.remove('dragging');
    document.body.classList.remove('pane-dragging');
    const panes = paneTabs[Number(group.dataset.tab)]?.panes || [];
    if (panes[li]) panes[li].grow = parseFloat(a.style.flexGrow) || 1;
    if (panes[li + 1]) panes[li + 1].grow = parseFloat(b.style.flexGrow) || 1;
    savePaneLayout();
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', done);
  window.addEventListener('pointercancel', done);
  ev.preventDefault();
}

function closePane(tabIndex, paneIndex) {
  const panes = paneTabs[tabIndex]?.panes;
  if (!panes || panes.length <= 1) return;  // never leave a tab with nothing in it
  panes.splice(paneIndex, 1);
  renderPanes();
  savePaneLayout();
}

async function addPane(pane) {
  if (pane.kind === 'chat') {
    // Joining is what makes messages arrive; the pane is useless without it.
    const r = await fetch('/api/chat/channels', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: pane.channel }),
    });
    if (!r.ok && pane.channel !== paneHome) {
      const { error } = await r.json().catch(() => ({}));
      return { ok: false, error: error || 'Could not join that channel' };
    }
  }
  paneCurrent().panes.push({ grow: 1, ...pane });
  renderPanes();
  savePaneLayout();
  return { ok: true };
}

// ── Per-pane send ─────────────────────────────────────────────────────────────
// One sender choice shared across panes (it is an account, not a per-room thing),
// but each pane has its own input because each targets its own channel.
let paneChatSender = 'bot';
let paneKnownBot = '';

function setPaneBotName(name) {
  paneKnownBot = name || '';
  if (!paneKnownBot) paneChatSender = 'broadcaster';
  refreshSenderButtons();
}

function refreshSenderButtons() {
  document.querySelectorAll('#stream-wrap [data-role="sender"]').forEach(btn => {
    // No bot configured: nothing to toggle between, so hide the affordance.
    btn.hidden = !paneKnownBot;
    const label = btn.querySelector('[data-role="sender-label"]');
    if (label) label.textContent = paneChatSender === 'bot' ? paneKnownBot : 'Me';
  });
}

async function sendFromPane(col) {
  const input = col.querySelector('[data-role="input"]');
  const btn = col.querySelector('[data-role="send"]');
  const channel = col.dataset.channel;
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;

  closeSlash(col);
  input.dataset.last = text;
  input.disabled = true;
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, sender: paneChatSender, channel }),
    });
    if (res.ok) {
      input.value = '';
      const { notice } = await res.json().catch(() => ({}));
      if (notice) showPaneNotice(col, notice);
    } else {
      // Sub-only, follower-only, slow mode and bans all land here, and the reason
      // is the only thing that tells you which. Show it on the pane, not console.
      const { error } = await res.json().catch(() => ({}));
      showPaneError(col, error || `Send failed (${res.status})`);
    }
  } catch (e) {
    showPaneError(col, e.message);
  } finally {
    input.disabled = false;
    if (btn) btn.disabled = false;
    input.focus();
  }
}

function showPaneError(col, message) {
  const box = col.querySelector('[data-role="messages"]');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'pane-error';
  el.setAttribute('role', 'alert');
  el.textContent = message;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
  setTimeout(() => el.remove(), 8000);
}

// One delegated listener for the whole wrap, so panes added later just work.
function wirePaneEvents() {
  const wrap = document.getElementById('stream-wrap');
  if (!wrap || wrap.dataset.wired) return;
  wrap.dataset.wired = '1';

  wrap.addEventListener('pointerdown', e => {
    const handle = e.target.closest('.pane-resize');
    if (handle) startPaneDrag(handle, e);
  });

  wrap.addEventListener('click', e => {
    if (e.target.closest('.pane-error, .pane-notice')) return void e.target.closest('.pane-error, .pane-notice').remove();
    const col = e.target.closest('.stream-col');
    if (!col) return;
    const ti = Number(col.closest('.cpane-group')?.dataset.tab ?? paneActiveTab);
    if (col.dataset.kind === 'obs') obsPaneClick(col, e.target);
    if (e.target.closest('.pane-retry')) return void retryChannel(col.dataset.channel);
    if (e.target.closest('.pane-track')) return void setTracked(col.dataset.channel);
    if (e.target.closest('.pane-close')) return closePane(ti, Number(col.dataset.index));
    if (e.target.closest('.pane-detach')) {
      const pane = paneTabs[ti]?.panes[Number(col.dataset.index)];
      window.electronAPI?.detachPane?.(pane);
      return;
    }
    if (e.target.closest('[data-role="send"]')) return void sendFromPane(col);
    if (e.target.closest('[data-role="sender"]')) {
      paneChatSender = paneChatSender === 'bot' ? 'broadcaster' : 'bot';
      refreshSenderButtons();
      return;
    }
    if (e.target.closest('[data-role="new-pill"]')) {
      const box = col.querySelector('[data-role="messages"]');
      if (box) box.scrollTop = box.scrollHeight;
      col.querySelector('[data-role="new-pill"]').hidden = true;
    }
  });

  wrap.addEventListener('keydown', e => {
    if (!e.target.matches('[data-role="input"]')) return;
    const col = e.target.closest('.stream-col');
    if (!col) return;
    if (slashKey(col, e)) return void e.preventDefault();
    if (e.key === 'Enter') sendFromPane(col);
  });

  // Hide the "new messages" pill as soon as the user scrolls back to the bottom.
  wrap.addEventListener('scroll', e => {
    const box = e.target;
    if (!box.matches?.('[data-role="messages"]')) return;
    box.dataset.reading = paneIsPinned(box) ? '' : '1';
    if (paneIsPinned(box)) {
      const pill = box.parentElement?.querySelector('[data-role="new-pill"]');
      if (pill) pill.hidden = true;
    }
  }, true);
}

function wireTabStrip() {
  const strip = document.getElementById('chat-tabs');
  if (!strip || strip.dataset.wired) return;
  strip.dataset.wired = '1';
  strip.addEventListener('click', e => {
    if (e.target.closest('#ctab-add')) return addTab();
    const tab = e.target.closest('.ctab');
    if (tab) switchTab(Number(tab.dataset.tab));
  });
  // Right click, or the menu key and Shift+F10 from the keyboard.
  strip.addEventListener('contextmenu', e => {
    const tab = e.target.closest('.ctab');
    if (!tab) return;
    e.preventDefault();
    openTabMenu(tab, Number(tab.dataset.tab));
  });
  strip.addEventListener('dblclick', e => {
    const tab = e.target.closest('.ctab');
    if (tab) renameTab(Number(tab.dataset.tab));
  });
}

async function initPanes() {
  wirePaneEvents();
  wireTabStrip();
  wireFilterPanel();
  wireModEvents();
  await Promise.all([loadFilters(), loadTracked()]);
  try {
    const r = await fetch('/api/chat/tabs');
    const { tabs, home } = await r.json();
    paneHome = home || '';
    paneTabs = normalizeTabs(tabs, paneHome);
  } catch {
    paneTabs = defaultTabs(paneHome);
  }
  recompileFilters();   // "mentions of me" needs the home channel
  renderPanes();
  loadStreamEvents();
  loadPaneChannels();
  loadModState();
}

// Drops every cached channel map and refetches for the panes currently open.
// Called when the emote providers change or the server signals new emote data.
async function reloadPaneAssets() {
  const logins = channelsInTabs(paneTabs);
  for (const k of Object.keys(paneEmotes)) delete paneEmotes[k];
  await Promise.all(logins.map(loadChannelAssets));
}

// ── Modal ─────────────────────────────────────────────────────────────────────
// Electron does not implement window.prompt — it throws
// "prompt() is and will not be supported." — so every prompt-based flow died
// silently. This replaces it, and can report a failure without closing.

let modalResolve = null;
let modalHideTimer = null;

function ensureModal() {
  let back = document.getElementById('pane-modal');
  if (back) return back;
  back = document.createElement('div');
  back.id = 'pane-modal';
  back.className = 'pane-modal';
  back.hidden = true;
  back.innerHTML =
    `<div class="pane-modal-box" role="dialog" aria-modal="true" aria-labelledby="pane-modal-title">
       <h3 class="pane-modal-title" id="pane-modal-title"></h3>
       <p class="pane-modal-desc"></p>
       <label class="pane-modal-label" for="pane-modal-input"></label>
       <input class="pane-modal-input" id="pane-modal-input" type="text" autocomplete="off" spellcheck="false" />
       <div class="pane-modal-error" hidden></div>
       <div class="pane-modal-actions">
         <button type="button" class="btn btn-secondary" data-act="cancel">Cancel</button>
         <button type="button" class="btn btn-primary" data-act="ok">Add</button>
       </div>
     </div>`;
  document.body.appendChild(back);

  back.addEventListener('click', e => {
    if (e.target === back || e.target.dataset.act === 'cancel') closeModal(null);
    if (e.target.dataset.act === 'ok') submitModal();
  });
  back.querySelector('.pane-modal-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') submitModal();
    if (e.key === 'Escape') closeModal(null);
  });
  return back;
}

function modalError(message) {
  const el = document.querySelector('#pane-modal .pane-modal-error');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
  document.querySelector('#pane-modal .pane-modal-input').classList.toggle('invalid', !!message);
}

function submitModal() {
  const input = document.querySelector('#pane-modal .pane-modal-input');
  closeModal(input.value.trim());
}

function closeModal(value) {
  const back = document.getElementById('pane-modal');
  if (!back || back.hidden) return;
  back.classList.remove('open');
  // Wait out the fade before hiding, or the next open starts mid-transition.
  // Tracked so a reopen can cancel it: otherwise this fires 160ms later and
  // hides the dialog that was just reopened to show a validation error.
  clearTimeout(modalHideTimer);
  modalHideTimer = setTimeout(() => { back.hidden = true; }, 160);
  const resolve = modalResolve;
  modalResolve = null;
  if (resolve) resolve(value);
}

/**
 * Opens the dialog and resolves with the trimmed input, or null if cancelled.
 * Resolves rather than rejects on cancel: cancelling is a normal outcome, not an
 * error the caller should have to catch.
 */
function askModal({ title, desc = '', label = '', placeholder = '', value = '', confirm = 'Add', error = '' }) {
  const back = ensureModal();
  closeModal(null);                       // never stack two dialogs
  clearTimeout(modalHideTimer);           // we are reopening; cancel the pending hide
  back.querySelector('.pane-modal-title').textContent = title;
  const descEl = back.querySelector('.pane-modal-desc');
  descEl.textContent = desc;
  descEl.hidden = !desc;
  back.querySelector('[data-act="ok"]').textContent = confirm;
  const labelEl = back.querySelector('.pane-modal-label');
  labelEl.textContent = label || title;
  labelEl.hidden = !label;
  back.querySelector('.pane-modal-input').setAttribute('aria-label', label || title);
  const input = back.querySelector('.pane-modal-input');
  input.placeholder = placeholder;
  input.value = value;
  modalError(error);

  back.hidden = false;
  // Reading offsetWidth forces a synchronous layout, which gives the transition a
  // starting state to animate from. Deliberately not requestAnimationFrame:
  // Chromium throttles rAF in a background or occluded window, so the dialog
  // would open invisible if the app lost focus at the wrong moment.
  void back.offsetWidth;
  back.classList.add('open');
  input.focus();
  input.select();

  return new Promise(resolve => { modalResolve = resolve; });
}

async function loadTracked() {
  try {
    const { tracked } = await fetch('/api/chat/tracked').then(r => r.json());
    paneTracked = tracked || '';
  } catch { /* header just shows nothing tracked */ }
}

// Clicking Track on the already-tracked pane is a no-op rather than a toggle
// off: an overlay with no channel renders nothing, which looks like a broken
// browser source rather than a deliberate choice.
async function setTracked(channel) {
  if (!channel || channel === paneTracked) return;
  const prev = paneTracked;
  paneTracked = channel;
  refreshTrackButtons();
  try {
    const r = await fetch('/api/chat/tracked', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel }),
    });
    if (!r.ok) throw new Error('rejected');
    paneHint(`The chat overlay now shows #${channel}`);
  } catch {
    paneTracked = prev;                 // put the highlight back where it was
    refreshTrackButtons();
    paneHint('Could not change which channel is on the overlay');
  }
}

function refreshTrackButtons() {
  document.querySelectorAll('#stream-wrap .stream-col[data-kind="chat"]').forEach(col => {
    const slot = col.querySelector('.pane-track-slot');
    if (slot) slot.innerHTML = trackHtml(col.dataset.channel);
  });
}

function paneHint(msg) {
  const el = document.getElementById('pane-hint');
  if (!el) return;
  el.textContent = msg || '';
  if (msg) setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 6000);
}

async function promptForChannel() {
  // Reopens on failure rather than closing, so a typo does not lose what you
  // typed and the reason is visible right where you fix it.
  let value = '';
  let error = '';
  for (;;) {
    const answer = await askModal({
      title: 'Add a channel',
      desc: 'Opens its chat in a new pane on this tab.',
      label: 'Twitch username',
      confirm: 'Add channel',
      value, error,
    });
    if (answer === null || !answer) return;
    value = answer;
    const r = await addPane({ kind: 'chat', channel: answer.replace(/^#|^@/, '').toLowerCase() });
    if (r.ok) return;
    error = r.error || 'Could not add that channel';
  }
}

// Filters and Buttons share the space above the panes, one at a time.
function togglePanel(id, open) {
  for (const [panelId, toggleId] of [['filter-panel', 'filter-toggle'], ['mod-panel', 'mod-toggle']]) {
    const panel = document.getElementById(panelId);
    const show = panelId === id && (open ?? panel.hidden);
    panel.hidden = !show;
    document.getElementById(toggleId).setAttribute('aria-expanded', String(show));
    if (show) panelId === 'mod-panel' ? openModPanel() : renderFilterPanel();
  }
}

function wirePaneToolbar() {
  const add = document.getElementById('pane-add');
  add?.addEventListener('click', () => openMenu(add, [
    { label: 'Channel', hint: 'Any Twitch channel', icon: 'chat', run: promptForChannel },
    { label: 'Events', hint: 'Follows, subs, cheers and gifts', icon: 'events', run: () => addPane({ kind: 'events' }) },
    { label: 'OBS', hint: 'Scenes, stream and recording', icon: 'obs', run: () => addPane({ kind: 'obs' }) },
  ]));
  document.getElementById('mod-toggle')?.addEventListener('click', () => togglePanel('mod-panel'));
}

// ── OBS pane ──────────────────────────────────────────────────────────────────
// Lives here, not in index.html, so a popped out OBS pane is not blank.
let obsPaneState = { streaming: false, recording: false };
let obsPaneLoading = false;

async function loadObsPanes() {
  const boxes = () => document.querySelectorAll('#stream-wrap [data-role="obs"]');
  if (!boxes().length || obsPaneLoading) return;
  obsPaneLoading = true;
  let scenes = null;
  let status = null;
  try {
    const [a, b] = await Promise.all([fetch('/api/obs/scenes'), fetch('/api/obs/status')]);
    if (a.ok) scenes = await a.json();
    if (b.ok) status = await b.json();
  } catch { /* shown as not connected */ }
  obsPaneLoading = false;
  obsPaneState = status || { streaming: false, recording: false };
  const time = t => (t ? t.split('.')[0].replace(/^0(\d)/, '$1') : '');
  const output = (kind, name, on, text, label) =>
    `<div class="pane-out"><strong>${name}</strong><span class="${on ? 'live' : ''}">${esc(text)}</span>` +
    `<button type="button" class="link-btn${on ? ' danger' : ''}" data-obs="${kind}">${label}</button></div>`;
  const html = !scenes || !status
    ? '<p class="pane-obs-off">OBS is not connected</p>'
    : `<div class="caps">Scenes</div>` + scenes.scenes.map(s =>
        `<button type="button" class="pane-scene" data-scene="${esc(s)}" aria-current="${s === scenes.current}">` +
        `<span>${esc(s)}</span>${s === scenes.current ? uiIcon('check') : ''}</button>`).join('') +
      `<div class="pane-output"><div class="caps">Output</div>` +
      output('stream', 'Stream', status.streaming, status.streaming ? `Live, ${time(status.streamTime)}` : 'Offline', status.streaming ? 'End stream' : 'Start stream') +
      output('record', 'Recording', status.recording, status.recording ? time(status.recordTime) || 'On' : 'Off', status.recording ? 'Stop' : 'Start') +
      `</div>`;
  boxes().forEach(box => {
    if (box.dataset.html === html) return;   // leave focus alone between changes
    box.dataset.html = html;
    box.innerHTML = html;
  });
}

async function obsPaneClick(col, target) {
  const scene = target.closest('[data-scene]')?.dataset.scene;
  const kind = target.closest('[data-obs]')?.dataset.obs;
  if (!scene && !kind) return;
  let url = '/api/obs/scene';
  let body = { scene };
  if (kind) {
    // Start or stop, never toggle: a screen that is behind must not end a live stream.
    const on = kind === 'stream' ? obsPaneState.streaming : obsPaneState.recording;
    if (kind === 'stream' && !on && !confirm('Start stream? This will go live on Twitch.')) return;
    url = `/api/obs/${kind}`;
    body = { action: on ? 'stop' : 'start' };
  }
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) paneHint((await r.json().catch(() => ({}))).error || 'OBS did not do that');
  } catch (e) { paneHint(e.message); }
  loadObsPanes();
}

// A detached dock is the same code with one pane and no chrome. pane.html loads
// this file too, so the query string decides which bootstrap runs.
async function initSinglePane() {
  const q = new URLSearchParams(location.search);
  const kind = q.get('kind') || 'chat';
  const channel = (q.get('channel') || '').toLowerCase();
  wirePaneEvents();
  wireModEvents();
  await loadFilters();
  try {
    paneHome = (await fetch('/api/chat/tabs').then(r => r.json())).home || '';
  } catch { /* home is only used by the highlight-me preset */ }
  recompileFilters();
  paneTabs = [{ name: 'dock', panes: [{ kind, ...(kind === 'chat' ? { channel } : {}), grow: 1 }] }];
  paneActiveTab = 0;
  document.title = kind === 'chat' ? channel : kind;
  renderPanes();
  loadStreamEvents();
  loadPaneChannels();
  loadModState();
}

// Guarded so node:test can require this file for the pure helpers above.
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    if (new URLSearchParams(location.search).has('kind')) return void initSinglePane();
    wirePaneToolbar();
    initPanes();
  });
  // The stream and recording clocks.
  setInterval(() => { if (!document.hidden && document.querySelector('#stream-wrap .cpane-group.active [data-role="obs"]')?.offsetParent) loadObsPanes(); }, 2000);
}

// Fills a freshly opened pane with recent history. Anything already in the pane
// wins: live messages that arrived while history was in flight are not displaced,
// and history is never inserted twice for the same pane.
async function backfillPane(col, login) {
  const box = col.querySelector('[data-role="messages"]');
  if (!box || col.dataset.backfilled) return;
  col.dataset.backfilled = '1';
  let messages = [];
  try {
    const r = await fetch(`/api/chat/history?channel=${encodeURIComponent(login)}&limit=40`);
    messages = (await r.json()).messages || [];
  } catch { return; }
  if (!messages.length) return;

  const frag = document.createDocumentFragment();
  for (const m of withoutRemoved(messages, paneRemovals)) {
    const verdict = applyRules(paneCompiled, m);
    if (verdict.hide) continue;
    const row = buildChatRow(m, paneEmotes[login] || {}, paneBadges[login] || {});
    row.classList.add('chat-historical');
    if (verdict.highlight) row.classList.add('chat-hl');
    frag.appendChild(row);
  }
  if (!frag.childNodes.length) return;
  box.querySelector('.empty-state')?.remove();
  // Prepended, so live messages that already arrived stay below their own history.
  box.insertBefore(frag, box.firstChild);
  rove(box);
  box.scrollTop = box.scrollHeight;
}

// ── Filters ───────────────────────────────────────────────────────────────────
// ponytail: one filter set applied to every pane. Chatterino scopes filters per
// split; that needs a rule editor per pane and a merge rule when a channel is
// open twice. Move `paneFilters` into the tab config if that becomes worth it.

let paneFilters = { presets: {}, rules: [] };
let paneCompiled = [];

function recompileFilters() {
  paneCompiled = compileRules([
    ...presetRules(paneFilters.presets || {}, paneHome),
    ...(paneFilters.rules || []),
  ]);
}

async function loadFilters() {
  try {
    const { filters } = await fetch('/api/chat/filters').then(r => r.json());
    if (filters) paneFilters = JSON.parse(filters);
  } catch { /* defaults are fine */ }
  if (!paneFilters.presets) paneFilters.presets = {};
  if (!Array.isArray(paneFilters.rules)) paneFilters.rules = [];
  recompileFilters();
  renderFilterCount();
}

function saveFilters() {
  recompileFilters();
  fetch('/api/chat/filters', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(paneFilters),
  }).catch(() => {});
  renderFilterPanel();
}

function filterCount() {
  return Object.values(paneFilters.presets || {}).filter(Boolean).length +
    (paneFilters.rules || []).filter(r => compileRule(r).enabled).length;
}

function renderFilterCount() {
  const label = document.getElementById('filter-label');
  const n = filterCount();
  if (label) label.textContent = n ? `Filters: ${n} on` : 'Filters';
}

function renderFilterPanel() {
  renderFilterCount();
  const panel = document.getElementById('filter-panel');
  if (!panel || panel.hidden) return;
  const p = paneFilters.presets || {};
  const cb = (key, label) =>
    `<label class="filter-check"><span class="toggle"><input type="checkbox" data-preset="${key}"${p[key] ? ' checked' : ''}><span class="toggle-track"></span></span>${label}</label>`;
  const names = { message: 'Message', user: 'User', channel: 'Channel' };

  const rows = (paneFilters.rules || []).map((r, i) => {
    const compiled = compileRule(r);
    const error = compiled.pattern ? compiled.error : null;   // a new rule is not wrong yet
    return `<div class="filter-row" data-rule="${i}">
      <span class="seg-control">${['hide', 'highlight'].map(t =>
        `<button type="button" class="seg-btn${compiled.type === t ? ' active' : ''}" data-type="${t}" aria-pressed="${compiled.type === t}">${t === 'hide' ? 'Hide' : 'Highlight'}</button>`).join('')}</span>
      <select class="setting-input" data-f="field" aria-label="Match against">${Object.entries(names).map(([v, n]) => `<option value="${v}"${compiled.field === v ? ' selected' : ''}>${n}</option>`).join('')}</select>
      <input class="setting-input${error ? ' invalid' : ''}" data-f="pattern" value="${esc(r.pattern || '')}" placeholder="text or /regex/i" aria-label="Pattern" />
      ${error ? `<span class="filter-err">${esc(error)}</span>` : ''}
      <button type="button" class="link-btn" data-f="del">Remove</button>
    </div>`;
  }).join('');

  panel.innerHTML =
    `<div class="chat-panel-head"><span class="chat-panel-title">Filters</span>` +
    `<span class="chat-panel-sub">One set for every pane and tab. Changes save as you make them.</span>` +
    `<button type="button" class="pane-btn" data-f="close" aria-label="Close">${uiIcon('close')}</button></div>` +
    `<div class="filter-presets">${cb('hideBots', 'Hide bots')}${cb('hideCommands', 'Hide ! commands')}${cb('highlightMe', 'Highlight mentions of me')}</div>` +
    rows +
    `<div class="chat-panel-foot"><button type="button" class="link-btn" id="filter-add">Add rule</button>` +
    `<span class="chat-panel-sub">Plain text matches anywhere and ignores case. Wrap it in slashes for a regex.</span></div>`;
}

function wireFilterPanel() {
  const panel = document.getElementById('filter-panel');
  const toggle = document.getElementById('filter-toggle');
  if (!panel || !toggle || panel.dataset.wired) return;
  panel.dataset.wired = '1';

  toggle.addEventListener('click', () => togglePanel('filter-panel'));

  panel.addEventListener('change', e => {
    const preset = e.target.dataset.preset;
    if (preset) {
      paneFilters.presets[preset] = e.target.checked;
      return saveFilters();
    }
    const row = e.target.closest('.filter-row');
    if (!row) return;
    const rule = paneFilters.rules[Number(row.dataset.rule)];
    if (rule && e.target.dataset.f) {
      rule[e.target.dataset.f] = e.target.value;
      saveFilters();
    }
  });

  panel.addEventListener('click', e => {
    if (e.target.closest('[data-f="close"]')) return togglePanel('filter-panel', false);
    if (e.target.id === 'filter-add') {
      paneFilters.rules.push({ type: 'hide', field: 'message', pattern: '', enabled: true });
      return saveFilters();
    }
    const type = e.target.closest('[data-type]');
    if (type) {
      paneFilters.rules[Number(type.closest('.filter-row').dataset.rule)].type = type.dataset.type;
      return saveFilters();
    }
    if (e.target.dataset.f === 'del') {
      paneFilters.rules.splice(Number(e.target.closest('.filter-row').dataset.rule), 1);
      saveFilters();
    }
  });
}
