'use strict';

// Moderation in the chat panes: held prompts, message buttons and their editor,
// slash command suggestions and the sign-in line. Loaded by index.html and
// pane.html after chat-pane.js. Everything from Twitch or the user goes through
// esc() or textContent.

const HOLD_SHOWN = 3;
const HOLD_TAGS = { automod: 'AutoMod', restricted: 'Restricted', monitored: 'Monitored', unban: 'Unban', own: 'Held' };
const HOLD_ACTIONS = {
  automod: [['allow', 'Allow'], ['deny', 'Deny']],
  unban: [['approve', 'Approve'], ['deny', 'Deny']],
  restricted: [['dismiss', 'Dismiss'], ['ban', 'Ban']],
  monitored: [['dismiss', 'Dismiss'], ['ban', 'Ban']],
};

let modHolds = [];
let modInfo = { moderates: [], missing: [] };
let modConfig = { enabled: true, buttons: [] };
let slashCommands = [];

const modIcon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${MOD_ICONS[name]}"/></svg>`;
const symbolHtml = symbol => String(symbol).startsWith('icon:') && MOD_ICONS[symbol.slice(5)] ? modIcon(symbol.slice(5)) : esc(symbol);

async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, ...data, error: r.ok ? null : data.error || `Failed (${r.status})` };
}

const colFor = channel => [...document.querySelectorAll('#stream-wrap .stream-col[data-kind="chat"]')]
  .filter(col => col.dataset.channel === channel);

// ── Held prompts ──────────────────────────────────────────────────────────────
function renderHolds() {
  document.querySelectorAll('#stream-wrap .stream-col[data-kind="chat"]').forEach(col => {
    const mine = modHolds.filter(h => h.channel === col.dataset.channel);
    let strip = col.querySelector('.hold-strip');
    if (!mine.length) { strip?.remove(); delete col.dataset.allHolds; return; }
    if (!strip) {
      strip = document.createElement('section');
      strip.className = 'hold-strip';
      strip.setAttribute('aria-label', 'Waiting for you');
      col.querySelector('[data-role="messages"]').before(strip);
    }
    const shown = col.dataset.allHolds ? mine : mine.slice(0, HOLD_SHOWN);
    strip.innerHTML = shown.map(h =>
      `<div class="hold" data-hold="${esc(h.id)}"><div class="hold-body">` +
      `<span class="chip">${HOLD_TAGS[h.kind] || 'Held'}</span><strong>${esc(h.user)}</strong>${esc(h.text)}` +
      (h.why ? `<div class="hold-why">${esc(h.why)}</div>` : '') +
      `</div><div class="hold-actions">${(HOLD_ACTIONS[h.kind] || []).map(([act, label]) =>
        `<button type="button" data-act="${act}">${label}</button>`).join('')}</div></div>`).join('') +
      (mine.length > shown.length ? `<button type="button" class="hold-more">${mine.length - shown.length} more waiting</button>` : '');
  });
}

async function answerPrompt(col, row, action) {
  row.querySelectorAll('button').forEach(b => { b.disabled = true; });
  const r = await postJson('/api/chat/hold', { id: row.dataset.hold, action }).catch(e => ({ error: e.message }));
  if (r.error) {
    showPaneError(col, r.error);
    row.querySelectorAll('button').forEach(b => { b.disabled = false; });
  }
}

// ── Message buttons ───────────────────────────────────────────────────────────
// One strip of buttons, moved onto whichever row is pointed at or focused.
function rowActionsFor(row) {
  const col = row.closest('.stream-col');
  const channel = col?.dataset.channel;
  if (!modConfig.enabled || !modInfo.moderates.includes(channel) || row.dataset.user === channel) return [];
  return modConfig.buttons
    .map((button, index) => ({ button, index }))
    .filter(({ button }) => !(button.command.includes('{messageId}') && !row.dataset.msgId)
      && !(/\{user(Id)?\}/.test(button.command) && !row.dataset.userId));
}

function showRowActions(row) {
  if (row.querySelector('.row-actions')) return;
  const buttons = rowActionsFor(row);
  if (!buttons.length) return;
  // Only the dashboard has the styled tooltip.
  const tip = document.getElementById('chat-tabs') ? 'data-tip' : 'title';
  const el = document.createElement('span');
  el.className = 'row-actions';
  el.innerHTML = buttons.map(({ button, index }) =>
    `<button type="button" data-mod="${index}" class="${button.symbol === 'icon:ban' ? 'danger' : ''}" ` +
    `${tip}="${esc(`${button.label}: ${button.command}`)}" aria-label="${esc(button.label)}">${symbolHtml(button.symbol)}</button>`).join('');
  row.appendChild(el);
}

const hideRowActions = row => { if (!row.matches(':hover, :focus-within')) row.querySelector('.row-actions')?.remove(); };

async function pressModButton(col, row, index) {
  const name = row.querySelector('.chat-user')?.textContent || row.dataset.user;
  const button = modConfig.buttons[index];
  const r = await postJson('/api/chat/mod-button', {
    channel: col.dataset.channel, index, command: button.command,
    userId: row.dataset.userId || '', user: row.dataset.user || '', messageId: row.dataset.msgId || '',
  }).catch(e => ({ error: e.message }));
  if (r.error) showPaneError(col, `${button.label} on ${name}: ${r.error}`);
  else showPaneNotice(col, r.notice || `${button.label}: done`);
}

function showPaneNotice(col, message) {
  const box = col.querySelector('[data-role="messages"]');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'pane-notice';
  el.setAttribute('role', 'status');
  el.textContent = message;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
  // Long answers (the command list, a list of mods) stay until clicked.
  if (message.length < 120) setTimeout(() => el.remove(), 8000);
}

// ── Slash command suggestions ─────────────────────────────────────────────────
function slashMatches(value) {
  const m = /^\/(\w*)(\s|$)/.exec(value);
  if (!m) return [];
  const name = m[1].toLowerCase();
  return slashCommands.filter(c => (m[2] ? c.name === name : c.name.startsWith(name)));
}

function closeSlash(col) {
  col.querySelector('.slash-list')?.remove();
  col.querySelector('[data-role="input"]')?.removeAttribute('aria-activedescendant');
}

function renderSlash(col) {
  const input = col.querySelector('[data-role="input"]');
  const found = slashMatches(input.value);
  closeSlash(col);
  if (!found.length) return;
  const list = document.createElement('div');
  list.className = 'slash-list';
  list.setAttribute('role', 'listbox');
  const id = `slash-${col.closest('.cpane-group')?.dataset.tab}-${col.dataset.index}`;
  list.innerHTML = found.map((c, i) =>
    `<button type="button" class="slash-item" role="option" tabindex="-1" id="${id}-${i}" aria-selected="${i === 0}" data-name="${esc(c.name)}">` +
    `<b>/${esc(c.name)}</b><span class="slash-usage">${esc(c.usage)}</span><span class="slash-desc">${esc(c.desc)}</span></button>`).join('') +
    `<div class="slash-hint">Commands run as your broadcaster account.</div>`;
  input.closest('.stream-chat-input-wrap').appendChild(list);
  input.setAttribute('aria-activedescendant', `${id}-0`);
}

function completeSlash(col, name) {
  const input = col.querySelector('[data-role="input"]');
  input.value = `/${name} `;
  input.focus();
  renderSlash(col);
}

// Returns true when the key was used up here.
function slashKey(col, e) {
  const input = e.target;
  const items = [...col.querySelectorAll('.slash-item')];
  if (!items.length) {
    if (e.key === 'ArrowUp' && !input.value && input.dataset.last) { input.value = input.dataset.last; return true; }
    return false;
  }
  if (e.key === 'Escape') { closeSlash(col); return true; }
  const at = items.findIndex(i => i.getAttribute('aria-selected') === 'true');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const next = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((item, i) => item.setAttribute('aria-selected', String(i === next)));
    items[next].scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', items[next].id);
    return true;
  }
  // Enter completes a half-typed name; a fully typed one is sent as it is.
  const half = !/\s/.test(input.value) && input.value.slice(1).toLowerCase() !== items[at].dataset.name;
  if ((e.key === 'Tab' && !e.shiftKey && !/\s/.test(input.value)) || (e.key === 'Enter' && half)) {
    completeSlash(col, items[at].dataset.name);
    return true;
  }
  return false;
}

// ── Sign-in line ──────────────────────────────────────────────────────────────
function renderPerms() {
  const el = document.getElementById('chat-perms');
  if (!el) return;
  el.hidden = !modInfo.missing.length;
  if (el.hidden) return;
  el.textContent = `Sign in to Twitch again to use ${modInfo.missing.join(', ')}. `;
  if (typeof startOAuth !== 'function') { el.textContent += 'Do that from the dashboard.'; return; }
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'link-btn';
  btn.textContent = 'Sign in';
  btn.addEventListener('click', () => startOAuth());
  el.appendChild(btn);
}

// ── Buttons editor (dashboard only) ───────────────────────────────────────────
let modDraft = null;    // what is on screen, which may not be valid enough to save yet
let modError = null;    // { index, error }

function renderModPanel() {
  const panel = document.getElementById('mod-panel');
  if (!panel || panel.hidden) return;
  const d = modDraft;
  const icon = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  panel.innerHTML =
    `<div class="chat-panel-head"><span class="chat-panel-title">Message buttons</span>` +
    `<span class="chat-panel-sub">Shown when you point at a message, in channels you moderate.</span>` +
    `<label class="toggle"><input type="checkbox" data-m="enabled" aria-label="Show message buttons"${d.enabled ? ' checked' : ''}><span class="toggle-track"></span></label>` +
    `<button type="button" class="pane-btn" data-m="close" aria-label="Close">${icon(UI_ICONS.close)}</button></div>` +
    d.buttons.map((b, i) =>
      `<div class="mod-row" data-i="${i}">` +
      `<button type="button" class="mod-symbol" data-m="symbol" aria-label="Symbol for ${esc(b.label || 'this button')}">${symbolHtml(b.symbol)}</button>` +
      `<input class="setting-input mod-label" data-m="label" value="${esc(b.label)}" maxlength="40" placeholder="Label" aria-label="Label">` +
      `<input class="setting-input mod-command${modError?.index === i ? ' invalid' : ''}" data-m="command" value="${esc(b.command)}" placeholder="/ban {user}" aria-label="Command" spellcheck="false">` +
      `<span class="mod-move">` +
      `<button type="button" class="pane-btn" data-m="up" aria-label="Move up"${i ? '' : ' disabled'}>${icon(UI_ICONS.up)}</button>` +
      `<button type="button" class="pane-btn" data-m="down" aria-label="Move down"${i < d.buttons.length - 1 ? '' : ' disabled'}>${icon(UI_ICONS.down)}</button></span>` +
      `<button type="button" class="link-btn" data-m="remove">Remove</button>` +
      (modError?.index === i ? `<span class="mod-error" role="alert">${esc(modError.error.replace(/\.$/, ''))}. Not saved yet.</span>` : '') +
      `</div>`).join('') +
    `<div class="chat-panel-foot">` +
    (d.buttons.length < MOD_BUTTONS_MAX ? `<button type="button" class="link-btn" data-m="add">Add button</button>` : '') +
    `<button type="button" class="link-btn" data-m="reset">Reset to Twitch defaults</button>` +
    (modError && modError.index == null ? `<span class="mod-error" role="alert">${esc(modError.error)}</span>` : '') +
    `<span class="chat-panel-sub">Use {user}, {messageId} or {channel} in a command. The symbol can be an icon, a character or an emoji. Buttons act as your broadcaster account.</span></div>`;
}

// Saved as you go. A half-written row is refused by the server, shown under the
// row, and the last good set keeps working.
async function saveModButtons() {
  const r = await postJson('/api/chat/mod-buttons', modDraft).catch(e => ({ error: e.message }));
  modError = r.error ? { index: r.index, error: r.error } : null;
  if (!r.error) modConfig = { enabled: r.enabled, buttons: r.buttons };
  // Redrawing while someone tabs to the next field would drop their focus.
  const panel = document.getElementById('mod-panel');
  const focused = panel.contains(document.activeElement) ? document.activeElement : null;
  const where = focused && [focused.closest('.mod-row')?.dataset.i, focused.dataset.m];
  renderModPanel();
  if (where?.[1]) panel.querySelector(`${where[0] != null ? `.mod-row[data-i="${where[0]}"] ` : ''}[data-m="${where[1]}"]`)?.focus();
}

function pickSymbol(anchor, index) {
  const menu = openMenu(anchor, []);
  menu.innerHTML =
    `<div class="icon-pick">${Object.keys(MOD_ICONS).map(n =>
      `<button type="button" role="menuitem" data-icon="${n}" aria-label="${n}">${modIcon(n)}</button>`).join('')}</div>` +
    `<label class="icon-own">Or a character or emoji<input class="setting-input" maxlength="8"></label>`;
  const set = symbol => { modDraft.buttons[index].symbol = symbol; closeMenu(); saveModButtons(); };
  menu.addEventListener('click', e => {
    const icon = e.target.closest('[data-icon]')?.dataset.icon;
    if (icon) set(`icon:${icon}`);
  });
  menu.querySelector('input').addEventListener('change', e => { if (e.target.value.trim()) set(e.target.value.trim()); });
  menu.querySelector('button').focus();
}

function wireModPanel() {
  const panel = document.getElementById('mod-panel');
  if (!panel) return;
  panel.addEventListener('change', e => {
    const key = e.target.dataset.m;
    if (key === 'enabled') modDraft.enabled = e.target.checked;
    else if (key === 'label' || key === 'command') modDraft.buttons[Number(e.target.closest('.mod-row').dataset.i)][key] = e.target.value.trim();
    else return;
    saveModButtons();
  });
  panel.addEventListener('click', e => {
    const el = e.target.closest('button[data-m]');
    if (!el) return;
    const key = el.dataset.m;
    const i = Number(el.closest('.mod-row')?.dataset.i);
    const list = modDraft.buttons;
    if (key === 'close') return togglePanel('mod-panel', false);
    if (key === 'symbol') return pickSymbol(el, i);
    if (key === 'remove') list.splice(i, 1);
    if (key === 'up' || key === 'down') {
      const j = i + (key === 'up' ? -1 : 1);
      [list[i], list[j]] = [list[j], list[i]];
    }
    if (key === 'add') list.push({ symbol: 'icon:flag', label: 'New button', command: '/warn {user} Please follow the chat rules' });
    if (key === 'reset') modDraft.buttons = DEFAULT_MOD_BUTTONS.map(b => ({ ...b }));
    saveModButtons();
  });
}

function openModPanel() {
  modDraft = { enabled: modConfig.enabled, buttons: modConfig.buttons.map(b => ({ ...b })) };
  modError = null;
  renderModPanel();
}

// ── Wiring ────────────────────────────────────────────────────────────────────
function setModInfo(info) {
  modInfo = { moderates: info.moderates || [], missing: info.missing || [] };
  renderPerms();
}

function setHolds(holds) {
  modHolds = holds || [];
  renderHolds();
}

// The one handler for moderation broadcasts, shared by index.html and pane.html.
// -> true when the event was one of them.
function handleModEvent(data) {
  if (data.event === 'chat_holds') setHolds(data.holds);
  else if (data.event === 'chat_mod') setModInfo(data);
  else if (data.event === 'chat_notice') colFor(data.channel).forEach(col => showPaneNotice(col, data.text));
  else if (data.event === 'chat_mod_buttons') modConfig = { enabled: data.enabled, buttons: data.buttons };
  else return false;
  return true;
}

async function loadModState() {
  const get = async url => (await fetch(url)).json();
  try {
    const [state, config, commands] = await Promise.all([get('/api/chat/mod'), get('/api/chat/mod-buttons'), get('/api/chat/commands')]);
    modConfig = config;
    slashCommands = commands.commands || [];
    setModInfo(state);
    setHolds(state.holds);
  } catch { /* chat works without it */ }
}

function wireModEvents() {
  const wrap = document.getElementById('stream-wrap');
  if (!wrap || wrap.dataset.modWired) return;
  wrap.dataset.modWired = '1';
  wireModPanel();

  const row = e => e.target.closest?.('.chat-msg');
  wrap.addEventListener('mouseover', e => { const r = row(e); if (r) showRowActions(r); });
  wrap.addEventListener('mouseout', e => { const r = row(e); if (r && !r.contains(e.relatedTarget)) hideRowActions(r); });
  wrap.addEventListener('focusin', e => {
    const r = row(e);
    if (r) showRowActions(r);
    else if (e.target.matches('[data-role="input"]')) renderSlash(e.target.closest('.stream-col'));
  });
  wrap.addEventListener('focusout', e => {
    const r = row(e);
    if (r) setTimeout(() => hideRowActions(r), 0);
    else if (e.target.matches('[data-role="input"]')) closeSlash(e.target.closest('.stream-col'));
  });
  wrap.addEventListener('input', e => { if (e.target.matches('[data-role="input"]')) renderSlash(e.target.closest('.stream-col')); });
  // Keeps the input focused while a suggestion is clicked.
  wrap.addEventListener('mousedown', e => { if (e.target.closest('.slash-list')) e.preventDefault(); });

  wrap.addEventListener('click', e => {
    const col = e.target.closest('.stream-col');
    if (!col) return;
    const item = e.target.closest('.slash-item');
    if (item) return completeSlash(col, item.dataset.name);
    const press = e.target.closest('[data-mod]');
    if (press) return void pressModButton(col, row(e), Number(press.dataset.mod));
    const act = e.target.closest('.hold-actions button');
    if (act) return void answerPrompt(col, act.closest('.hold'), act.dataset.act);
    if (e.target.closest('.hold-more')) { col.dataset.allHolds = '1'; renderHolds(); }
  });

  // Up and down walk the messages, so the buttons are reachable without a mouse
  // and two hundred rows are not two hundred tab stops.
  wrap.addEventListener('keydown', e => {
    if (!e.target.matches('.chat-msg') || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    let next = e.target;
    do next = e.key === 'ArrowUp' ? next.previousElementSibling : next.nextElementSibling;
    while (next && !next.matches('.chat-msg'));
    e.preventDefault();
    if (!next) return;
    e.target.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  });
}
