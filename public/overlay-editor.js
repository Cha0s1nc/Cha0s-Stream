'use strict';

// The Overlay editor page (#tab-editor). It edits the same config as the panels
// under Settings > Overlays:
//  - Events and Chat save as you go. A save re-reads the stored object and lays
//    only the changed keys over it, so it cannot put back anything stale or drop
//    keys it does not know. Each change is also copied into the Settings form,
//    so saving there afterwards keeps it.
//  - Now Playing lives in its URL, and the Settings form is the one copy of it.
//
// Uses the dashboard's own globals (pick, escHtml, nowPlayingCfg and friends),
// only ever from inside functions, so load order does not matter.

// Ranges for number fields. Chat's and Now Playing's match the overlay docs;
// the two for Events have none documented, so these are ours.
const OE_RANGES = {
  duration: [1, 60], maxVisible: [1, 10],
  maxMessages: [2, 20], lifetime: [5, 300], fontSize: [10, 28], bgOpacity: [0, 100],
  width: [180, 1200], size: [9, 48], radius: [0, 60],
};

/** A whole number within range, or null for anything that is not a number. */
function oeClamp(key, value) {
  if (String(value).trim() === '' || !Number.isFinite(Number(value))) return null;
  const [min, max] = OE_RANGES[key];
  return Math.min(max, Math.max(min, Math.round(Number(value))));
}

/** Lay patch over target, merging plain objects key by key. Changes target. */
function oeMerge(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!target[k] || typeof target[k] !== 'object') target[k] = {};
      oeMerge(target[k], v);
    } else target[k] = v;
  }
  return target;
}

const OE_ALERT_TYPES = {
  follow:  { name: 'Follow',   vars: ['{user}'], sample: { user: 'rainy' } },
  cheer:   { name: 'Cheer',    vars: ['{user}', '{bits}', '{message}'], sample: { user: 'nightowl', bits: 100, message: 'PogChamp!' } },
  sub:     { name: 'Sub',      vars: ['{user}', '{tier}'], sample: { user: 'emberfox', tier: 'Tier 1' } },
  resub:   { name: 'Resub',    vars: ['{user}', '{tier}', '{months}', '{message}'], sample: { user: 'tidepool', tier: 'Tier 1', months: 6, message: 'Love the stream!' } },
  giftsub: { name: 'Gift sub', vars: ['{user}', '{count}', '{tier}'], sample: { user: 'nightowl', count: 5, tier: 'Tier 1' } },
};

const OE_CHAT_SAMPLES = {
  plain:  { user: 'rainy', color: '#8ab4d8', message: 'this song is so good' },
  emotes: { user: 'emberfox', color: '#ff8a5b', message: 'hype!! Kappa', fragments: [{ type: 'text', text: 'hype!! ' }, { type: 'emote', text: 'Kappa', emoteId: '25' }] },
  mod:    { user: 'tidepool', color: '#57c99a', message: 'reminder, be nice in here', badges: [{ set_id: 'moderator', id: '1' }] },
  long:   { user: 'nightowl', color: '#c79bf2', message: 'okay so I have been listening to this whole set from the start and every single transition has been smooth, no notes, please never stop doing these late night streams' },
};

const OE_NP_SAMPLES = {
  song: { track: 'Tycho — Awake', title: 'Awake', artist: 'Tycho', album: 'Awake', requestedBy: 'nightowl', isPlaying: true, positionMs: 134000, durationMs: 291000 },
  none: { track: null },
};

const oeState = { tab: 'events', alerts: null, chat: null, open: '', sample: 'follow', width: 960, npBase: null, npSample: 'live' };
const oePending = {};   // scope -> changed keys not yet stored
const oeErrors = {};    // scope -> why the last store failed
let oeTimer = null;
let oeChain = Promise.resolve();
let oeBusy = 0;

const oeEl = id => document.getElementById(id);

async function oeFetchJson(url, body) {
  const r = await fetch(url, body === undefined ? undefined
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `The app answered ${r.status}`), { status: r.status });
  return data;
}

// What the stored object is right now, without the fields the server adds.
async function oeReadStored(scope) {
  if (scope === 'alerts') return (await oeFetchJson('/api/alerts/config')).custom || {};
  const { trackedChannel, browserSourceUrl, ...chat } = await oeFetchJson('/api/chat/config');
  return chat;
}

async function oeStore(scope, patch) {
  if (scope === 'np') return oeFetchJson('/settings', { NOWPLAYING_CONFIG: JSON.stringify(nowPlayingCfg) });
  if (scope === 'channel') return oeFetchJson('/api/chat/tracked', patch);
  const merged = oeMerge(await oeReadStored(scope), patch);
  return oeFetchJson(`/api/${scope}/config`, scope === 'alerts' ? { custom: merged } : merged);
}

/** Store everything pending, one request at a time. Resolves when it has. */
function flushOverlayEditor() {
  clearTimeout(oeTimer);
  oeChain = oeChain.then(async () => {
    for (const scope of Object.keys(oePending)) {
      const patch = oePending[scope];
      delete oePending[scope];
      oeBusy++;
      try {
        await oeStore(scope, patch);
        delete oeErrors[scope];
      } catch (e) {
        oeErrors[scope] = e.message;
        // Kept for another try, under anything typed since. A rejected value
        // (400) would only be rejected again, so that one is not.
        if (e.status !== 400) oePending[scope] = oeMerge(patch, oePending[scope] || {});
      }
      oeBusy--;
    }
    oeStatus();
  });
  return oeChain;
}

/** The Settings panel just saved the whole of this config, ours included. */
function dropOverlayPending(scope) { delete oePending[scope]; delete oeErrors[scope]; oeStatus(); }

function oeQueue(scope, patch) {
  oePending[scope] = oeMerge(oePending[scope] || {}, patch);
  delete oeErrors[scope];
  clearTimeout(oeTimer);
  oeTimer = setTimeout(flushOverlayEditor, 500);
  oeStatus();
}

/** One changed Events or Chat setting: here, in the Settings form, and to the server. */
function oeChange(scope, patch) {
  if (!oeState[scope]) return;   // never loaded, so there is nothing to change
  oeMerge(oeState[scope], structuredClone(patch));
  if (scope === 'alerts') {
    readAlertForm();
    oeMerge(alertAppearance, structuredClone(patch));
    populateAlertAppearanceUI();
  } else writeChatForm(oeMerge(readChatForm(), patch));
  oeQueue(scope, patch);
  oeRender();
}

function oeChangeNp(key, value) {
  nowPlayingCfg[key] = value;
  writeNowPlayingForm(nowPlayingCfg);
  refreshNowPlayingUrl();
  oeQueue('np', {});
  oeRender();
}

function oeStatus() {
  const el = oeEl('oe-status');
  if (!el) return;
  const failed = Object.values(oeErrors)[0];
  const np = oeState.tab === 'nowplaying';
  let kind = 'ok', text = np ? 'Saved.' : 'Saved. Changes reach OBS as you make them.';
  if (failed) { kind = 'bad'; text = `Could not save: ${failed}. Your change is still here.`; }
  else if (oeBusy || Object.keys(oePending).length) { kind = 'busy'; text = 'Saving…'; }
  else if (np && oeState.npBase !== null && oeState.npBase !== refreshNowPlayingUrl()) {
    kind = 'warn'; text = 'URL changed. OBS keeps the old look until you paste it.';
  }
  el.dataset.kind = kind;
  if (el.lastElementChild.textContent !== text) el.lastElementChild.textContent = text;
  oeEl('oe-retry').hidden = !failed || !Object.keys(oePending).length;
}

// --- Preview ---

function oePost(message) {
  oeEl('oe-frame').contentWindow?.postMessage(message, location.origin);
}

function oePostNp() {
  const sample = OE_NP_SAMPLES[oeState.npSample];
  if (oeState.tab === 'nowplaying' && sample) oePost({ event: 'now_playing', ...sample });
}

function oeFrameSrc() {
  const src = oeState.tab === 'events' ? '/alerts?preview=1' : oeState.tab === 'chat' ? '/chat?preview=1' : (() => {
    const url = new URL(refreshNowPlayingUrl());
    url.searchParams.set('preview', '1');
    return url.pathname + url.search;
  })();
  const frame = oeEl('oe-frame');
  if (frame.getAttribute('src') !== src) frame.src = src;
}

// Close up lays the overlay out in half of a 1080p source: at full size the text
// is only a few pixels tall here, too small to style by.
function oeScale() {
  const { style } = oeEl('oe-frame');
  style.width = `${oeState.width}px`;
  style.height = `${oeState.width * 9 / 16}px`;
  style.transform = `scale(${oeEl('oe-scene').clientWidth / oeState.width})`;
  pick('#tab-editor [data-oewidth]', b => +b.dataset.oewidth === oeState.width);
}

// --- Rendering ---

// Leaves alone whatever is being typed in.
function oeSet(id, value) {
  const el = oeEl(id);
  if (el && el !== document.activeElement) el.value = value;
}

function oeRender() {
  const { tab, alerts, chat } = oeState;
  pick('#tab-editor [data-oetab]', b => b.dataset.oetab === tab);
  document.querySelectorAll('#tab-editor [data-oefor]').forEach(n => { n.hidden = !n.dataset.oefor.split(' ').includes(tab); });
  oeEl('oe-hint').textContent = {
    events: 'Click a corner to move the alerts there, within the OBS source.',
    chat: 'Click a side to move the chat there, within the OBS source.',
    nowplaying: 'Click a spot to move it: a corner or the center, placed within the OBS source.',
  }[tab];

  if (tab === 'events' && alerts) {
    pick('#tab-editor [data-oeanchor]', b => b.dataset.oeanchor === alerts.position);
    pick('#tab-editor [data-oeanim]', b => b.dataset.oeanim === alerts.animation);
    oeSet('oe-duration', alerts.duration / 1000);
    oeSet('oe-maxVisible', alerts.maxVisible);
    oeSet('oe-alert-css', alerts.customCSS || '');
    for (const type of Object.keys(OE_ALERT_TYPES)) {
      const cfg = alerts.types[type];
      oeEl(`oe-on-${type}`).checked = cfg.enabled !== false;
      oeSet(`oe-color-${type}`, cfg.color);
      oeSet(`oe-msg-${type}`, cfg.message);
      oeSet(`oe-sound-${type}`, cfg.sound || '');
      const open = oeState.open === type;
      oeEl(`oe-edit-${type}`).hidden = !open;
      oeEl(`oe-name-${type}`).setAttribute('aria-expanded', open);
    }
    pick('#tab-editor [data-oetest]', b => b.dataset.oetest === oeState.sample);
  }
  if (tab === 'chat' && chat) {
    pick('#tab-editor [data-oeanchor]', b => b.dataset.oeanchor === chat.position);
    oeSet('oe-maxMessages', chat.maxMessages);
    oeSet('oe-lifetime', chat.lifetime / 1000);
    oeSet('oe-fontSize', chat.fontSize);
    oeSet('oe-bgColor', chat.bgColor);
    oeSet('oe-bgHex', chat.bgColor);
    oeSet('oe-bgOpacity', chat.bgOpacity);
    oeEl('oe-showBadges').checked = chat.showBadges !== false;
    oeEl('oe-showTimestamps').checked = !!chat.showTimestamps;
    oeSet('oe-chat-css', chat.customCSS || '');
  }
  if (tab === 'nowplaying') {
    const np = nowPlayingCfg;
    pick('#tab-editor [data-oeanchor]', b => b.dataset.oeanchor === np.align);
    pick('#tab-editor [data-oetheme]', b => b.dataset.oetheme === np.theme);
    pick('#tab-editor [data-oenp]', b => b.dataset.oenp === oeState.npSample);
    const auto = np.accent === 'auto';
    oeEl('oe-auto').checked = auto;
    oeEl('oe-accent').disabled = auto;
    if (!auto) oeSet('oe-accent', np.accent);
    for (const k of ['width', 'size', 'radius']) oeSet(`oe-${k}`, np[k]);
    for (const k of ['art', 'album', 'req', 'bar', 'times']) oeEl(`oe-${k}`).checked = np[k] !== false;
    oeEl('oe-stay').checked = np.hide === false;
    oeSet('oe-url', refreshNowPlayingUrl());
    oeFrameSrc();
  }
  // Anchors: only the spots this overlay has.
  document.querySelectorAll('#tab-editor [data-oeanchor]').forEach(b => { b.hidden = !b.dataset.oetabs.split(' ').includes(tab); });
  oeStatus();
}

function oeShowTab(tab) {
  oeState.tab = tab;
  oeState.npSample = 'live';
  oeEl('oe-note').textContent = '';
  if (tab === 'nowplaying') {
    if (oeState.npBase === null) oeState.npBase = refreshNowPlayingUrl();
  }
  oeRender();
  oeFrameSrc();
}

async function oeLoad() {
  await flushOverlayEditor();
  try {
    const [alerts, chat, tracked] = await Promise.all([oeReadStored('alerts'), oeReadStored('chat'), oeFetchJson('/api/chat/tracked')]);
    oeState.alerts = oeMerge(oeMerge(structuredClone(ALERT_APPEARANCE_DEFAULTS), alerts), oePending.alerts || {});
    oeState.chat = oeMerge({ maxMessages: 8, lifetime: 30000, fontSize: 15, bgOpacity: 75, bgColor: '#000000',
      showBadges: true, showTimestamps: false, position: 'left', customCSS: '', ...chat }, oePending.chat || {});
    oeSet('oe-channel', tracked.tracked === tracked.home ? '' : tracked.tracked);
  } catch (e) {
    oeEl('oe-note').textContent = `Could not load the overlay settings: ${e.message}.`;
  }
  oeRender();
}

/** Show the editor over Settings, which stays lit in the sidebar. */
function openOverlayEditor(tab) {
  document.querySelectorAll('.panel-view').forEach(v => v.classList.toggle('active', v.id === 'tab-editor'));
  oeShowTab(tab);
  oeScale();
  oeLoad();
  document.querySelector(`#tab-editor [data-oetab="${tab}"]`).focus({ preventScroll: true });
}

function closeOverlayEditor() {
  flushOverlayEditor();
  document.querySelectorAll('.panel-view').forEach(v => v.classList.toggle('active', v.id === 'tab-settings'));
  showSettingsCat('overlays', oeState.tab === 'nowplaying' ? 'nowplaying' : oeState.tab === 'chat' ? 'chat' : 'events');
  document.querySelector(`[data-openedit="${oeState.tab}"]`)?.focus({ preventScroll: true });
}

// --- Wiring ---

function initOverlayEditor() {
  oeEl('oe-types').innerHTML = Object.entries(OE_ALERT_TYPES).map(([type, t]) => `
    <div class="oe-type">
      <div class="oe-type-top">
        <input type="color" class="oe-dot" id="oe-color-${type}" aria-label="${t.name} color">
        <button type="button" class="oe-name" id="oe-name-${type}" data-oeopen="${type}" aria-expanded="false" aria-controls="oe-edit-${type}">${t.name}</button>
        <label class="toggle"><input type="checkbox" id="oe-on-${type}" aria-label="${t.name} alerts"><span class="toggle-track"></span></label>
      </div>
      <div class="oe-edit" id="oe-edit-${type}" hidden>
        <input class="setting-input" id="oe-msg-${type}" type="text" aria-label="${t.name} message">
        <div class="chips" role="group" aria-label="Add a variable">${t.vars.map(v => `<button type="button" class="seg-btn" data-oevar="${v}" data-for="${type}">${v}</button>`).join('')}</div>
        <div class="oe-sound"><input class="setting-input" id="oe-sound-${type}" type="text" placeholder="Sound (optional)" aria-label="${t.name} sound"><button type="button" class="link-btn" data-oeupload="${type}">Upload</button></div>
      </div>
    </div>`).join('');

  const panel = oeEl('tab-editor');

  panel.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.oetab) oeShowTab(d.oetab);
    else if (d.oewidth) { oeState.width = +d.oewidth; oeScale(); }
    else if (d.oeanchor) {
      if (oeState.tab === 'events') oeChange('alerts', { position: d.oeanchor });
      else if (oeState.tab === 'chat') oeChange('chat', { position: d.oeanchor });
      else oeChangeNp('align', d.oeanchor);
    } else if (d.oeanim) oeChange('alerts', { animation: d.oeanim });
    else if (d.oetheme) oeChangeNp('theme', d.oetheme);
    else if (d.oeopen) { oeState.open = oeState.open === d.oeopen ? '' : d.oeopen; oeRender(); }
    else if (d.oevar) {
      const input = oeEl(`oe-msg-${d.for}`);
      input.setRangeText(d.oevar, input.selectionStart, input.selectionEnd, 'end');
      input.focus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (d.oetest) {
      oeState.sample = d.oetest;
      oePost({ event: 'alert', type: d.oetest, ...OE_ALERT_TYPES[d.oetest].sample });
      const off = oeState.alerts?.types[d.oetest]?.enabled === false;
      oeEl('oe-note').textContent = off ? `${OE_ALERT_TYPES[d.oetest].name} alerts are off, so nothing shows.` : '';
      oeRender();
    } else if (d.oechat) {
      pick('#tab-editor [data-oechat]', x => x === b);
      oePost({ event: 'chat', ...OE_CHAT_SAMPLES[d.oechat] });
    } else if (d.oenp) {
      oeState.npSample = d.oenp;
      // Live again means a fresh page, which forgets it was ever given a sample.
      if (d.oenp === 'live') { const f = oeEl('oe-frame'); f.src = f.getAttribute('src'); }
      else oePostNp();
      oeRender();
    } else if (d.oeupload) {
      const file = oeEl('sound-upload-trigger-input');
      file.onchange = async () => {
        if (!file.files[0]) return;
        const data = await uploadSoundFile(file.files[0], null);
        file.value = '';
        if (data) oeChange('alerts', { types: { [d.oeupload]: { sound: data.name } } });
        else oeEl('oe-note').textContent = 'The sound did not upload.';
      };
      file.click();
    } else if (d.oeimport) {
      const file = oeEl('oe-css-file');
      file.onchange = async () => {
        if (!file.files[0]) return;
        const css = await file.files[0].text();
        file.value = '';
        oeEl(d.oeimport === 'alerts' ? 'oe-alert-css' : 'oe-chat-css').value = css;
        oeChange(d.oeimport, { customCSS: css });
      };
      file.click();
    }
  });

  // Free text saves as you type, after a pause.
  panel.addEventListener('input', e => {
    const { id, value } = e.target;
    if (id === 'oe-alert-css') return oeChange('alerts', { customCSS: value });
    if (id === 'oe-chat-css') return oeChange('chat', { customCSS: value });
    const msg = id.match(/^oe-msg-(\w+)$/);
    if (msg && value.trim()) return oeChange('alerts', { types: { [msg[1]]: { message: value } } });
    const sound = id.match(/^oe-sound-(\w+)$/);
    if (sound) return oeChange('alerts', { types: { [sound[1]]: { sound: value.trim() } } });
  });

  // Everything else waits until it is finished with, so half a number is never saved.
  panel.addEventListener('change', e => {
    const { id, value, checked } = e.target;
    const key = id.slice(3);
    const type = id.match(/^oe-(on|color|msg)-(\w+)$/);
    if (type) {
      const [, what, t] = type;
      if (what === 'on') oeChange('alerts', { types: { [t]: { enabled: checked } } });
      else if (what === 'color') oeChange('alerts', { types: { [t]: { color: value } } });
      else if (!value.trim()) e.target.value = oeState.alerts?.types[t].message || '';   // an empty message is not one
      return;
    }
    if (key in OE_RANGES) {
      const n = oeClamp(key, value);
      const scope = ['duration', 'maxVisible'].includes(key) ? 'alerts'
        : ['width', 'size', 'radius'].includes(key) ? 'np' : 'chat';
      const scale = key === 'duration' || key === 'lifetime' ? 1000 : 1;
      if (n === null) { e.target.blur(); oeRender(); return; }
      e.target.value = n;
      if (scope === 'np') oeChangeNp(key, n);
      else oeChange(scope, { [key]: n * scale });
    } else if (key === 'bgColor' || key === 'bgHex') {
      const hex = value.trim().toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(hex)) { e.target.value = oeState.chat?.bgColor || '#000000'; return; }
      oeEl('oe-bgColor').value = oeEl('oe-bgHex').value = hex;
      oeChange('chat', { bgColor: hex });
    } else if (key === 'showBadges' || key === 'showTimestamps') oeChange('chat', { [key]: checked });
    else if (key === 'channel') oeQueue('channel', { channel: value.trim() });
    else if (key === 'auto') oeChangeNp('accent', checked ? 'auto' : oeEl('oe-accent').value);
    else if (key === 'accent') oeChangeNp('accent', value);
    else if (['art', 'album', 'req', 'bar', 'times'].includes(key)) oeChangeNp(key, checked);
    else if (key === 'stay') oeChangeNp('hide', !checked);
  });

  oeEl('oe-back').addEventListener('click', closeOverlayEditor);
  oeEl('oe-retry').addEventListener('click', flushOverlayEditor);
  oeEl('oe-send').addEventListener('click', async () => {
    const name = OE_ALERT_TYPES[oeState.sample].name;
    await flushOverlayEditor();   // so OBS plays it with what is on screen here
    try {
      await oeFetchJson('/api/alerts/test', { type: oeState.sample });
      oeEl('oe-note').textContent = alertMode === 'disabled'
        ? 'Alert delivery is off in Settings, so nothing reached the stream.'
        : `Sent a ${name.toLowerCase()} test to OBS.`;
    } catch (e) {
      oeEl('oe-note').textContent = `The test did not send: ${e.message}.`;
    }
  });
  oeEl('oe-copy').addEventListener('click', async e => {
    const button = e.currentTarget;
    try { await navigator.clipboard.writeText(oeEl('oe-url').value); }
    catch { oeEl('oe-url').select(); oeEl('oe-note').textContent = 'Could not copy. The URL is selected, so copy it by hand.'; return; }
    oeState.npBase = oeEl('oe-url').value;
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = 'Copy URL'; }, 2000);
    oeStatus();
  });
  document.querySelectorAll('[data-openedit]').forEach(b => b.addEventListener('click', () => openOverlayEditor(b.dataset.openedit)));
  oeEl('oe-frame').addEventListener('load', oePostNp);   // a changed setting reloads the page, sample and all
  new ResizeObserver(oeScale).observe(oeEl('oe-scene'));
}

if (typeof document !== 'undefined') initOverlayEditor();
if (typeof module !== 'undefined' && module.exports) module.exports = { oeClamp, oeMerge, OE_RANGES, OE_ALERT_TYPES };
