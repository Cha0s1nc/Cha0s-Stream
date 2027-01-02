const dotenvPath = process.env.DOTENV_CONFIG_PATH || require('path').join(__dirname, '.env');
require('dotenv').config({ path: dotenvPath });

// Keys that should be written back to .env whenever they change so settings
// survive process restarts.
const PERSIST_KEYS = [
  'JELLYFIN_URL','JELLYFIN_API_KEY','JELLYFIN_USERNAME','JELLYFIN_PASSWORD','JELLYFIN_DEVICE_ID',
  'OBS_HOST','OBS_PORT','OBS_PASSWORD',
  'LISTENER_PORT',
  'TWITCH_OAUTH','TWITCH_CHANNEL','TWITCH_CLIENT_ID','TWITCH_CLIENT_SECRET',
  'TWITCH_BOT_USERNAME','TWITCH_BOT_OAUTH',
  'SCRIPT_ALLOWLIST','MEDIA_CONTROL_MODE','CIDER_TOKEN','SPOTIFY_CLIENT_ID',
  'SONG_REQUEST_MODE','SONG_REQUEST_REDEEM_NAME','SONG_REQUEST_ENABLED',
  'SONG_REQUEST_APPROVAL','SONG_REQUEST_FILTERS','CIDER_STOREFRONT',
  'COMMANDS_CONFIG','CUSTOM_COMMANDS','REDEEM_ACTIONS',
  'ALERT_MODE','ALERT_OBS_SOURCE','ALERT_OBS_DURATION','ALERT_CUSTOM_CONFIG',
  'CHAT_OVERLAY_CONFIG','CHAT_OVERLAY_CHANNEL','CHAT_CHANNELS','CHAT_TABS','CHAT_FILTERS','CHAT_MOD_BUTTONS','MIXER_MIC','CHAT_HISTORY_ENABLED','OVERLAY_MODE','OVERLAYS_ENABLED','NOWPLAYING_CONFIG',
  'SEVENTV_ENABLED','BTTV_ENABLED','FFZ_ENABLED','SEVENTV_BADGES_ENABLED',
  'EVENT_TRIGGERS',
  'TTS_ENABLED','TTS_VOICE','TTS_RATE',
  'TTS_CHAT_ENABLED','TTS_CHAT_PERMISSION','TTS_CHAT_SAY_NAME','TTS_CHAT_MAX_LENGTH',
  'TTS_IGNORE_USERS','TTS_NAME_ALIASES',
  'COMMANDS_ENABLED','MEDIA_ENABLED','AUDIO_ENABLED','OVERLAYS_MASTER_ENABLED',
  'TTS_BITS_THRESHOLD',
  'TTS_REDEMPTIONS_ENABLED','TTS_REDEMPTION_NAMES',
  'TTS_ALERTS_ENABLED','TTS_ALERT_TYPES',
  'RELAY_ENABLED','RELAY_URL','RELAY_DEFER_COMMANDS',
  'URL_ACTIONS_ENABLED',
];

function persistEnv() {
  const fs = require('fs');
  try {
    let lines = [];
    try { lines = fs.readFileSync(dotenvPath, 'utf8').split('\n'); } catch {}

    const written = new Set();
    // Update existing lines in place (preserves ordering and comments)
    lines = lines.map(line => {
      const match = line.match(/^([A-Z_][A-Z0-9_]*)=/);
      if (match && PERSIST_KEYS.includes(match[1])) {
        written.add(match[1]);
        const val = process.env[match[1]] ?? '';
        return `${match[1]}="${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      }
      return line;
    });

    // Append any keys not yet in the file
    for (const key of PERSIST_KEYS) {
      if (!written.has(key) && process.env[key] != null) {
        const val = process.env[key];
        lines.push(`${key}="${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
      }
    }

    fs.writeFileSync(dotenvPath, lines.join('\n'), 'utf8');
  } catch (err) {
    console.error('Failed to persist .env:', err.message);
  }
}

/**
 * Persist the settings this process owns.
 *
 * Under Electron the .env file is the wrong place and, in a packaged build, an
 * impossible one: listener.js runs from inside app.asar, so __dirname/.env is
 * read-only and every write threw into a console nobody sees. Worse, the app
 * restarts this process from electron-store, so anything only ever written to
 * .env was overwritten on the next save. That is why alert, chat and overlay
 * settings did not stick.
 *
 * So hand them to the main process, which owns the store. Standalone
 * (`npm run listener`) still writes .env, which is the right place there.
 */
function persistSettings() {
  if (typeof process.send === 'function') {
    const patch = {};
    for (const key of PERSIST_KEYS) if (process.env[key] != null) patch[key] = process.env[key];
    try { process.send({ type: 'persist', patch }); return; } catch {}
  }
  persistEnv();
}

// The main process asks for this before it saves settings: the answer goes out
// after every persist sent so far (changeSettings in main.js). Then it sends what
// was saved, which is taken here without a restart.
process.on('message', (msg) => {
  if (msg?.type === 'flush') process.send({ type: 'flushed' });
  if (msg?.type === 'settings') {
    let ok = true;
    try { applySettings(msg.patch); } catch (err) { ok = false; console.error('Could not apply the settings:', err); }
    process.send({ type: 'settings-applied', id: msg.id, ok });
  }
});
const express = require('express');
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const OBSWebSocket = require('obs-websocket-js').default;
const { EventSubscription } = require('obs-websocket-js');
const crypto = require('crypto');

// Built-in Twitch app Client ID (PKCE public client — no secret needed).
// Users can override this with their own by setting TWITCH_CLIENT_ID in Advanced settings.
const BUILTIN_CLIENT_ID = '3u4lr8zav4saitil8q3fhrydcstta6';
function getEffectiveClientId() {
  return process.env.TWITCH_CLIENT_ID || BUILTIN_CLIENT_ID;
}

// Dev mode: set by Electron when a .debug file exists next to the exe,
// or detected here directly for standalone `node listener.js` usage.
const DEV_MODE = process.env.DEV_MODE === 'true' ||
  (() => { try { return fs.existsSync(require('path').join(__dirname, '.debug')); } catch { return false; } })();

const { isLocalRequest, escapeHtml } = require('./local-only');
const { cascadeFetch } = require('./cascade-client');
const { authHeaders, searchPath, pickSession, borrowProblem } = require('./jellyfin');
const { overlayForUrl, overlayForSocket, deriveStates: deriveOverlayStates } = require('./overlay-usage');
const { makeBitrateMeter, sourceKind } = require('./obs-stats');
const obsBitrate = makeBitrateMeter();
const mixer = require('./obs-mixer');

const app = express();
// Loopback-only, and not reachable from other web pages either: see local-only.js.
app.use((req, res, next) => (isLocalRequest(req.headers, PORT, req.method, req.url) ? next() : res.status(403).end()));
app.use(express.json());
app.use(express.static(require('path').join(__dirname, 'public')));

const SOUNDS_DIR = process.env.SOUNDS_DIR ||
  (require('path').join(process.pkg ? require('path').dirname(process.execPath) : __dirname, 'sounds'));
require('fs').mkdirSync(SOUNDS_DIR, { recursive: true });
app.use('/sounds', express.static(SOUNDS_DIR));

const server = http.createServer(app);
// The upgrade request skips express middleware, so the same check runs here.
const wss = new WebSocketServer({ server, verifyClient: (info) => isLocalRequest(info.req.headers, PORT, info.req.method, info.req.url) });
// ws re-emits the underlying http server's 'error' on the WebSocketServer too,
// so handling it on `server` alone still left an unhandled 'error' event here -
// which is what actually crashed the process on a port collision.
wss.on('error', (err) => console.error(`WebSocket server error: ${err.message}`));

const PORT = process.env.LISTENER_PORT || 3000;
// Guard <-> Stream relay client. init() is called near the mod server block once
// its dependencies exist; every method is a no-op until then / until connected.
const relayClient = require('./relay-client');
const { feedSubscriptions, feedEntry, createFeed, REMOVAL_TYPES, removalFor } = require('./stream-events');
const { withoutRemoved } = require('./public/chat-removal');
const { MOD_TYPES, OWN_TYPES, holdFor, createHolds, answerHold } = require('./holds');
const { handleCompose, isCommandText, runCommand, commandList, buttonProblem, prepareButton } = require('./twitch-commands');
const { modButtonConfig, MOD_BUTTONS_MAX } = require('./public/chat-mod');
const { createTwitchAccount } = require('./twitch-account');
const { BROADCASTER_SCOPES } = require('./twitch-scopes');

// --- Default command config ---
// permission: one of PERMISSION_LEVELS, lowest to highest
const PERMISSION_LEVELS = ['everyone', 'subscriber', 'vip', 'moderator', 'lead_moderator', 'broadcaster'];
// sources: any combination of 'chat' | 'whisper' | 'redemption_input'
// response: chat reply template, supports {user}, {song}, {link}, {result}, {query}. Empty = no reply.
const DEFAULT_COMMANDS = {
  song:      { enabled: true,  permission: 'everyone',    sources: ['chat','whisper'],                    response: 'Now playing: {song} {link}',                   description: "Show what's currently playing" },
  sr:        { enabled: true,  permission: 'everyone',    sources: ['chat','whisper','redemption_input'], response: '@{user} — {result}',                           description: 'Request a song (!sr <query>)' },
  play:      { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '{result}',                                     description: 'Resume playback' },
  pause:     { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '{result}',                                     description: 'Pause playback' },
  skip:      { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '⏭ Skipped to next track',                      description: 'Skip to next track' },
  prev:      { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '⏮ Back to previous track',                     description: 'Go to previous track' },
  scene:     { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '',                                             description: 'Switch OBS scene (!scene <name>)' },
  source:    { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '',                                             description: 'Toggle OBS source (!source <name> on|off)' },
  sound:     { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '',                                             description: 'Play a sound (!sound <name>)' },
  record:    { enabled: true,  permission: 'moderator',   sources: ['chat','whisper'],                    response: '',                                             description: 'Start/stop recording (!record start|stop)' },
  run:       { enabled: false, permission: 'broadcaster', sources: ['chat','whisper'],                    response: '',                                             description: 'Run a script URL (!run <url>)' },
  killswitch:{ enabled: false, permission: 'broadcaster', sources: ['chat','whisper'],                    response: '',                                             description: 'Stop stream and recording immediately' },
  tts:       { enabled: true,  permission: 'everyone',    sources: ['chat','whisper'],                    response: '',                                             description: 'Speak a message via TTS (!tts <message>)' },
};

// --- State ---
const state = {
  obs: { connected: false, reconnecting: false, failCount: 0, paused: false },
  media: { connected: false, lastChecked: null },
  // channels: guest rooms we also read, keyed by lowercase login ->
  // { id, subId, error }. The home channel is never in here; it is implicit.
  twitch: { connected: false, failCount: 0, paused: false, channels: {} },
  log: [],
  queue: [],
  history: [],
  wishlist: [],
  redeemActions: {},
  commands: { ...DEFAULT_COMMANDS },
  customCommands: {},
  pluginCommands: {}
};

// !run executes a fetched script and !killswitch ends the stream. Neither opens
// below moderator, whatever the settings file or dashboard asks for. Applied on
// both write paths into state.commands, so the dashboard shows what is enforced.
const MOD_FLOOR_COMMANDS = new Set(['run', 'killswitch']);
function floorPermission(name, permission) {
  if (!MOD_FLOOR_COMMANDS.has(name)) return permission;
  return PERMISSION_LEVELS.indexOf(permission) < PERMISSION_LEVELS.indexOf('moderator') ? 'moderator' : permission;
}

// Load persisted configs from env
try {
  if (process.env.REDEEM_ACTIONS) state.redeemActions = JSON.parse(process.env.REDEEM_ACTIONS);
} catch { console.log('Could not parse REDEEM_ACTIONS'); }

try {
  if (process.env.COMMANDS_CONFIG) {
    const saved = JSON.parse(process.env.COMMANDS_CONFIG);
    // ponytail: one-shot rename carry-over, delete once no install predates the
    // !next -> !skip change. The loop below drops any key not in DEFAULT_COMMANDS,
    // so without this an existing user's customised skip command silently reverts.
    if (saved.next && !saved.skip) { saved.skip = saved.next; delete saved.next; }
    for (const [key, val] of Object.entries(saved)) {
      if (state.commands[key]) {
        if (typeof val.enabled === 'boolean') state.commands[key].enabled = val.enabled;
        if (val.permission) state.commands[key].permission = floorPermission(key, val.permission);
        if (Array.isArray(val.sources)) state.commands[key].sources = val.sources;
        if (typeof val.response === 'string') state.commands[key].response = val.response;
      }
    }
  }
} catch { console.log('Could not parse COMMANDS_CONFIG'); }

try {
  if (process.env.CUSTOM_COMMANDS) state.customCommands = JSON.parse(process.env.CUSTOM_COMMANDS);
} catch { console.log('Could not parse CUSTOM_COMMANDS'); }

// --- Plugin System ---
const EventEmitter = require('events');
const pluginEvents = new EventEmitter();
pluginEvents.setMaxListeners(50);

const PLUGINS_DIR = process.env.PLUGINS_DIR || require('path').join(__dirname, 'plugins');
const PLUGIN_STORE_PATH = process.env.PLUGIN_STORE_PATH || require('path').join(__dirname, 'plugin-store.json');
const fs = require('fs');

// Persistent key-value store for plugins, namespaced by plugin id
let pluginStore = {};
try { pluginStore = JSON.parse(fs.readFileSync(PLUGIN_STORE_PATH, 'utf8')); } catch {}
function savePluginStore() {
  try { fs.writeFileSync(PLUGIN_STORE_PATH, JSON.stringify(pluginStore, null, 2)); } catch {}
}

// Registry of loaded plugins: id -> { manifest, filePath, enabled }
const loadedPlugins = new Map();

// Who registered what, so reloading one plugin leaves the others listening.
let pluginListeners = [];
function unhookPlugin(id) {
  for (const [cmd, cfg] of Object.entries(state.pluginCommands)) {
    if (cfg.pluginId === id) delete state.pluginCommands[cmd];
  }
  for (const l of pluginListeners) if (l.pluginId === id) pluginEvents.off(l.event, l.handler);
  pluginListeners = pluginListeners.filter(l => l.pluginId !== id);
}

function createPluginApi(pluginId) {
  return {
    addCommand(name, config) {
      state.pluginCommands[name.toLowerCase()] = { ...config, pluginId };
    },
    removeCommand(name) {
      delete state.pluginCommands[name.toLowerCase()];
    },
    on(event, handler) {
      pluginEvents.on(event, handler);
      pluginListeners.push({ pluginId, event, handler });
    },
    off(event, handler) { pluginEvents.off(event, handler); },
    sendChat: (text) => sendChatMessage(text),
    get obs() { return obs; },
    jellyfin: (path, method = 'GET', body = null) => jellyfinRequest(path, method, body),
    log(detail, ok = true) { addLog('plugin', pluginId, detail, ok); },
    broadcast(data) { broadcast({ event: 'plugin_data', pluginId, data }); },
    store: {
      get(key)          { return pluginStore[pluginId]?.[key]; },
      set(key, value)   { if (!pluginStore[pluginId]) pluginStore[pluginId] = {}; pluginStore[pluginId][key] = value; savePluginStore(); },
      delete(key)       { if (pluginStore[pluginId]) { delete pluginStore[pluginId][key]; savePluginStore(); } },
      getAll()          { return { ...(pluginStore[pluginId] || {}) }; }
    },
    getSetting: (key)        => process.env[key],
    setSetting: (key, value) => { process.env[key] = value; persistSettings(); }
  };
}

function loadPlugin(filePath) {
  try {
    delete require.cache[require.resolve(filePath)];
    const manifest = require(filePath);
    if (!manifest.id || !manifest.name || typeof manifest.register !== 'function') {
      console.log(`Plugin ${filePath}: missing required fields (id, name, register)`);
      return null;
    }
    unhookPlugin(manifest.id);
    const enabled = pluginStore[`__enabled_${manifest.id}`] !== false;
    if (enabled) {
      const api = createPluginApi(manifest.id);
      manifest.register(api);
    }
    loadedPlugins.set(manifest.id, { manifest, filePath, enabled });
    addLog('plugin', 'load', `Loaded: ${manifest.name} v${manifest.version || '?'}${enabled ? '' : ' (disabled)'}`);
    return manifest;
  } catch (err) {
    console.log(`Plugin load error (${require('path').basename(filePath)}):`, err.message);
    addLog('plugin', 'load', `Failed to load ${require('path').basename(filePath)}: ${err.message}`, false);
    return null;
  }
}

function loadAllPlugins() {
  try {
    if (!fs.existsSync(PLUGINS_DIR)) fs.mkdirSync(PLUGINS_DIR, { recursive: true });
    const files = fs.readdirSync(PLUGINS_DIR).filter(f => f.endsWith('.js'));
    for (const file of files) loadPlugin(require('path').join(PLUGINS_DIR, file));
  } catch (err) { console.log('Plugin directory error:', err.message); }
}

// Load plugins after server is ready (so addLog etc. are available)
process.nextTick(loadAllPlugins);

// --- Song requests on disk ---
// A restart (a crash, a new port) used to empty the queue in the middle of a stream,
// names and all. Old ones are dropped: yesterday's requests are not
// waiting for anything.
const REQUESTS_PATH = process.env.REQUESTS_PATH || require('path').join(__dirname, 'requests.json');
const REQUESTS_KEEP_MS = 6 * 60 * 60 * 1000;
function saveRequests() {
  try {
    // Written beside it first, so being stopped halfway leaves the old file whole.
    fs.writeFileSync(`${REQUESTS_PATH}.tmp`, JSON.stringify({ queue: state.queue, history: state.history, wishlist: state.wishlist }));
    fs.renameSync(`${REQUESTS_PATH}.tmp`, REQUESTS_PATH);
  } catch (err) { console.error('Could not save the song requests:', err.message); }
}
try {
  const saved = JSON.parse(fs.readFileSync(REQUESTS_PATH, 'utf8'));
  for (const list of ['queue', 'history', 'wishlist']) {
    state[list] = (saved[list] || []).filter(e => e?.id && Date.now() - Date.parse(e.addedAt) < REQUESTS_KEEP_MS);
  }
  for (const e of state.queue) delete e.during; // songs may have changed meanwhile
} catch { /* none saved yet */ }

// --- Broadcast / log ---
function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(msg);
  });
  // ponytail: fire on every queue/wishlist mutation, no coalescing - these are
  // user-paced. Add a debounce if a bulk import ever spams it.
  if (data && typeof data.event === 'string' && /^(queue|wishlist)_/.test(data.event)) {
    saveRequests();
    relayClient.pushSnapshot();
  }
}

function addLog(type, command, detail, ok = true) {
  const entry = { id: Date.now(), time: new Date().toISOString(), type, command, detail, ok };
  state.log.unshift(entry);
  if (state.log.length > 100) state.log.pop();
  broadcast({ event: 'log', entry });
}

// --- Permission check ---
// Badge set_id -> the level it grants. Twitch's Lead Moderator badge replaces
// 'moderator' in the event rather than joining it, so it has to rank as a mod too.
// Broadcaster is never granted by badge, only by chatter id == broadcaster id.
const BADGE_LEVEL = Object.assign(Object.create(null), {
  founder: 'subscriber', subscriber: 'subscriber', vip: 'vip',
  moderator: 'moderator', lead_moderator: 'lead_moderator',
});

function checkPermission(chatEvent, required) {
  if (required === 'everyone') return true;
  const isBroadcaster = chatEvent.broadcaster_user_id === chatEvent.chatter_user_id;
  if (isBroadcaster) return true;
  const need = PERMISSION_LEVELS.indexOf(required);
  if (need < 0 || required === 'broadcaster') return false;
  return chatEvent.badges?.some(b => PERMISSION_LEVELS.indexOf(BADGE_LEVEL[b.set_id]) >= need) || false;
}

// --- OBS ---
const obs = new OBSWebSocket();
let obsRetryTimer = null;
let obsAttempt = 0;   // bumped when the settings change, so an older try is ignored

function retryOBS(ms) {
  clearTimeout(obsRetryTimer);
  obsRetryTimer = setTimeout(connectOBS, ms);
}

/** Drops whatever is there and connects with the current settings. */
async function reconnectOBS() {
  const attempt = ++obsAttempt;
  clearTimeout(obsRetryTimer);
  Object.assign(state.obs, { connected: false, reconnecting: false, paused: false, failCount: 0 });
  metersOn = false;
  broadcast({ event: 'status', service: 'obs', connected: false, paused: false });
  await obs.disconnect().catch(() => {});
  if (attempt === obsAttempt) connectOBS();
}

async function connectOBS() {
  if (state.obs.connected || state.obs.reconnecting || state.obs.paused) return;
  state.obs.reconnecting = true;
  const attempt = obsAttempt;
  try {
    await obs.connect(`ws://${process.env.OBS_HOST || 'localhost'}:${process.env.OBS_PORT || 4455}`, process.env.OBS_PASSWORD);
    if (attempt !== obsAttempt) return;
    state.obs.connected = true;
    state.obs.reconnecting = false;
    state.obs.failCount = 0;
    state.obs.paused = false;
    broadcast({ event: 'status', service: 'obs', connected: true, paused: false });
    addLog('obs', 'connect', 'OBS WebSocket connected');
    syncMeters();
    refreshOverlaySources();
  } catch (err) {
    if (attempt !== obsAttempt) return;
    state.obs.reconnecting = false;
    state.obs.connected = false;
    state.obs.failCount++;
    if (state.obs.failCount >= 2) {
      state.obs.paused = true;
      broadcast({ event: 'status', service: 'obs', connected: false, paused: true });
      addLog('obs', 'disconnect', 'OBS unavailable — click OBS in the status bar to retry', false);
      return;
    }
    broadcast({ event: 'status', service: 'obs', connected: false, paused: false });
    retryOBS(10000);
  }
}

obs.on('ConnectionClosed', () => {
  // obs-websocket-js fires ConnectionClosed on both genuine disconnects AND failed
  // connection attempts. Only treat it as a real disconnect if we were actually connected.
  if (!state.obs.connected) return;
  state.obs.connected = false;
  state.obs.failCount = 0; // genuine disconnect — reset the failure counter
  state.obs.paused = false;
  metersOn = false; // the next connection starts without them
  broadcast({ event: 'status', service: 'obs', connected: false, paused: false });
  addLog('obs', 'disconnect', 'OBS connection lost — reconnecting...', false);
  refreshOverlaySources(); // OBS gone: nothing is live, only connected pages remain
  retryOBS(10000);
});

connectOBS();

// Broadcast OBS state changes to the dashboard in real time
obs.on('CurrentProgramSceneChanged', ({ sceneName }) => {
  broadcast({ event: 'obs_scene', scene: sceneName });
});
obs.on('StreamStateChanged', ({ outputActive }) => {
  broadcast({ event: 'obs_stream_state', streaming: outputActive });
});
obs.on('RecordStateChanged', ({ outputActive }) => {
  broadcast({ event: 'obs_record_state', recording: outputActive });
});
obs.on('SceneItemEnableStateChanged', ({ sceneName, sceneItemId, sceneItemEnabled }) => {
  broadcast({ event: 'obs_source', scene: sceneName, id: sceneItemId, enabled: sceneItemEnabled });
});

// --- Mixer page ---
// Dashboards with the page open. Only they are sent levels and changes, and OBS
// only sends meters (20 a second) while there is one.
const mixerSockets = new Set();
let metersOn = false;
let metersSentAt = 0;

function mixerSend(data) {
  const msg = JSON.stringify(data);
  for (const ws of mixerSockets) if (ws.readyState === WebSocket.OPEN) ws.send(msg);
}
const mixerChanged = () => mixerSend({ event: 'mixer_changed' });

function syncMeters() {
  const want = mixerSockets.size > 0;
  if (!state.obs.connected || want === metersOn) return;
  metersOn = want;
  obs.reidentify({ eventSubscriptions: want ? EventSubscription.All | EventSubscription.InputVolumeMeters : EventSubscription.All })
    .catch((err) => { metersOn = !want; console.error(`OBS meters: ${err.message}`); }); // the next page to open or close tries again
}

obs.on('InputVolumeMeters', ({ inputs }) => {
  if (Date.now() - metersSentAt < 90) return; // every other one, about 10 a second
  metersSentAt = Date.now();
  mixerSend({ event: 'mixer_meters', levels: mixer.meterLevels(inputs) });
});
obs.on('InputVolumeChanged', ({ inputName, inputVolumeDb }) => {
  mixerSend({ event: 'mixer_level', name: inputName, db: inputVolumeDb ?? -100 });
});
// The chosen mic keeps being the mic under its new name. Otherwise "Mute mic" would move to another one.
obs.on('InputNameChanged', ({ oldInputName, inputName }) => {
  if (process.env.MIXER_MIC !== oldInputName) return;
  process.env.MIXER_MIC = inputName;
  persistSettings();
});
for (const ev of ['InputMuteStateChanged', 'InputAudioTracksChanged', 'InputAudioMonitorTypeChanged', 'InputAudioMonitorEnabledChanged',
  'InputCreated', 'InputRemoved', 'InputNameChanged', 'CurrentProgramSceneChanged', 'SceneTransitionEnded', 'SceneCreated',
  'SceneRemoved', 'SceneNameChanged', 'SceneItemCreated', 'SceneItemRemoved', 'SceneItemEnableStateChanged',
  'CurrentSceneCollectionChanged', 'CurrentProfileChanged']) {
  obs.on(ev, mixerChanged);
}

// --- Overlay usage: which overlays are in OBS, loaded, or live (overlay-usage.js) ---
const overlaySockets = new Map(); // ws -> overlay name, from the page's ?overlay= tag
let overlayObsSources = [];       // [{ overlay, active }], last read from OBS
let overlayStatesSent = '';

function overlayStates() {
  const counts = {};
  for (const name of overlaySockets.values()) counts[name] = (counts[name] || 0) + 1;
  // obs lets the dashboard say "not loaded" rather than "not added" while it
  // cannot see OBS.
  const overlays = deriveOverlayStates(state.obs.connected, overlayObsSources, counts);
  // served: whether the page renders anything, the same test overlayRoute makes.
  // Live with served false is on air but blank.
  const e = getOverlaysEnabled();
  const on = { events: e.events, chat: e.chat, nowplaying: e.nowplaying, combined: e.events || e.chat };
  const master = featureOn('OVERLAYS_MASTER_ENABLED');
  for (const [name, o] of Object.entries(overlays)) o.served = master && !!on[name];
  return { obs: state.obs.connected, overlays };
}

function broadcastOverlayStates() {
  const usage = overlayStates();
  const json = JSON.stringify(usage);
  if (json === overlayStatesSent) return;
  overlayStatesSent = json;
  broadcast({ event: 'overlay_states', ...usage });
}

async function refreshOverlaySources() {
  if (!state.obs.connected) { overlayObsSources = []; return broadcastOverlayStates(); }
  try {
    const { inputs } = await obs.call('GetInputList', { inputKind: 'browser_source' });
    const found = [];
    for (const { inputName } of inputs) {
      const { inputSettings } = await obs.call('GetInputSettings', { inputName });
      const overlay = overlayForUrl(inputSettings.url, PORT);
      if (!overlay) continue;
      const { videoActive } = await obs.call('GetSourceActive', { sourceName: inputName });
      found.push({ name: inputName, overlay, active: videoActive });
    }
    overlayObsSources = found;
  } catch {} // keep the last answer; the next event or poll tries again
  broadcastOverlayStates();
}

let overlayRefreshTimer = null;
function scheduleOverlayRefresh() {
  clearTimeout(overlayRefreshTimer);
  overlayRefreshTimer = setTimeout(refreshOverlaySources, 250);
}
for (const ev of ['CurrentProgramSceneChanged', 'SceneTransitionEnded', 'SceneItemEnableStateChanged',
  'SceneItemCreated', 'SceneItemRemoved', 'InputCreated', 'InputRemoved', 'InputNameChanged', 'InputSettingsChanged']) {
  obs.on(ev, scheduleOverlayRefresh);
}
// ponytail: a 15s poll as the safety net for anything the events above miss
// (groups, odd transitions). It is 1 + 2 calls per browser source on loopback.
setInterval(() => { if (state.obs.connected) refreshOverlaySources(); }, 15000);

// Tracks active OBS source-flash timers so rapid alerts don't conflict
const obsAlertTimers = new Map();

// --- Jellyfin ---
let jellyfinToken = null;
let jellyfinUserId = null;
let jellyfinBaseUrl = null;
let jellyfinBorrowed = false; // the token above is Cascade's, not Crosscurrent's own
let jellyfinProblem = '';     // why there is no token, in words for the dashboard and chat

// Cascade is already signed in to Jellyfin. Rather than make the user configure
// the same server twice - which they simply don't, and then every !sr silently
// lands in the wishlist - borrow Cascade's session. Only reached when Crosscurrent has
// no working credentials of its own, so a valid explicit config always wins.
async function jellyfinCredsFromCascade() {
  let status = null;
  try {
    const r = await cascadeFetch('/cascade/jellyfin', { signal: AbortSignal.timeout(2000) });
    status = r.status;
    const d = r.ok ? await r.json() : null;
    if (d?.url && d?.token) return d;
  } catch {}
  jellyfinProblem = borrowProblem(status);
  return null;
}

async function authenticateJellyfin() {
  const JELLYFIN_URL = process.env.JELLYFIN_URL;
  const username = process.env.JELLYFIN_USERNAME;
  const password = process.env.JELLYFIN_PASSWORD;
  const apiKey = process.env.JELLYFIN_API_KEY;
  jellyfinBaseUrl = JELLYFIN_URL || null;
  jellyfinBorrowed = false;
  let ownProblem = '';

  if (username && password) {
    try {
      const res = await fetch(`${JELLYFIN_URL}/Users/AuthenticateByName`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ Username: username, Pw: password })
      });
      if (res.ok) {
        const data = await res.json();
        jellyfinToken = data.AccessToken;
        jellyfinUserId = data.User?.Id || null;
        return;
      }
      ownProblem = `Jellyfin refused the username and password in Crosscurrent's settings (${res.status})`;
    } catch (err) {
      ownProblem = 'the Jellyfin server in Crosscurrent\'s settings is not answering';
      console.log(`Jellyfin auth error: ${err.message}`);
    }
  }
  if (apiKey) {
    jellyfinToken = apiKey;
    try {
      const res = await fetch(`${JELLYFIN_URL}/Users/Me`, { headers: authHeaders(apiKey) });
      if (res.ok) { const data = await res.json(); jellyfinUserId = data.Id || null; }
    } catch {}
    return;
  }

  const borrowed = await jellyfinCredsFromCascade();
  if (borrowed) {
    jellyfinBaseUrl = borrowed.url.replace(/\/$/, '');
    jellyfinToken   = borrowed.token;
    jellyfinUserId  = borrowed.userId || null;
    jellyfinBorrowed = true;
  } else if (ownProblem) jellyfinProblem = ownProblem;
}

/** Signs in if needed, and throws the reason when there is no way to. */
async function requireJellyfin() {
  if (!jellyfinToken) await authenticateJellyfin();
  if (!jellyfinToken) throw new Error(jellyfinProblem);
}

async function jellyfinRequest(path, method = 'GET', body = null) {
  await requireJellyfin();
  const send = () => {
    const base = jellyfinBaseUrl || process.env.JELLYFIN_URL;
    if (!base) throw new Error('No Jellyfin server configured');
    return fetch(base + path, {
      method, headers: { ...authHeaders(jellyfinToken), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  };
  let res = await send();
  if (res.status === 401) {
    // An expired session, or Cascade signed in to another account or server.
    jellyfinToken = null;
    await requireJellyfin();
    res = await send();
  }
  if (!res.ok) throw new Error(`Jellyfin HTTP ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/**
 * Stream's own Jellyfin username picks its user's session. It says nothing about
 * a session borrowed from Cascade, which can be another user's.
 */
function sessionFilter() {
  return { deviceId: process.env.JELLYFIN_DEVICE_ID, username: jellyfinBorrowed ? '' : process.env.JELLYFIN_USERNAME };
}

/** A session that can accept a queue/playback command, playing or not. */
async function getControllableSession() {
  const sessions = await jellyfinRequest('/Sessions');
  return pickSession(sessions, { ...sessionFilter(), cascade: mediaMode() === 'cascade' });
}

/**
 * A new request, stamped with when it was asked for, which is what the order goes
 * by. Never the same moment twice, since the ids are made from it too.
 */
let lastStamp = 0;
function requestStamp() {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return { id: `req_${lastStamp}`, addedAt: new Date(lastStamp).toISOString() };
}

/** What the player can take next: see nextToSend in queue-lifecycle.js. */
function requestToSend() {
  const { songType, takes } = mediaAdapter();
  if (!songType) return null;
  // Not following the player (Media is off): nothing would say when the next is due.
  return nextToSend(state.queue, queuePlayingId, { type: songType, mode: nowPlayingTimer ? takes() : 'any' });
}

/** Give the player what it can take. Returns { entry, err } for the one it refused, or null. */
async function sendRequests() {
  for (let entry; (entry = requestToSend());) {
    try {
      await mediaAdapter().queueNext(entry.resolvedItem, state.queue.slice(0, state.queue.indexOf(entry)));
      entry.sent = Date.now();
      saveRequests();
    } catch (err) { return { entry, err }; }
  }
  return null;
}

// One at a time: each song has to see where the one before it landed.
let sending = Promise.resolve();
function inTurn(job) {
  const run = sending.then(job);
  sending = run.catch(() => {});
  return run;
}

let sendProblem = null;
function noteSendProblem(failed) {
  const problem = failed && `${failed.entry.id} ${failed.err.message}`;
  // Tried again on every look at the player, so say it once.
  if (failed && problem !== sendProblem) addLog('jellyfin', 'queue', `Could not send ${failed.entry.user}'s request yet: ${failed.err.message}`, false);
  sendProblem = problem;
}

/** Approve a request that is in the queue. Throws, and leaves it pending, if the player refuses it. */
async function placeRequest(entry) {
  const { label, queueNext, songType } = mediaAdapter();
  if (!queueNext) throw Object.assign(new Error(`${label} cannot queue song requests`), { status: 400 });
  if (entry.resolvedItem.type !== songType) throw Object.assign(new Error(`That song was found in another player, not ${label}`), { status: 400 });
  entry.status = 'approved';
  const failed = await sendRequests();
  if (failed?.entry === entry) { entry.status = 'pending'; throw failed.err; }
  noteSendProblem(failed);
}

/** After every look at the player: a request may have started, so the next one is due. */
let sendDue = false;
function sendNextRequests() {
  if (sendDue || !requestToSend()) return;
  sendDue = true;
  inTurn(async () => { sendDue = false; noteSendProblem(await sendRequests()); });
}

/**
 * Approve a pending request. Shared by the dashboard route and the relay client, so
 * the two cannot drift.
 */
function approveQueueEntry(id, via) {
  return inTurn(() => approveNow(id, via));
}

async function approveNow(id, via) {
  const entry = state.queue.find(e => e.id === id);
  if (!entry) return { status: 404, body: { error: 'Not found' } };
  if (entry.status === 'approved') return { status: 200, body: { ok: true } }; // a double click must not queue it twice
  if (!entry.resolvedItem) return { status: 400, body: { error: 'No resolved item' } };
  try {
    await placeRequest(entry);
    broadcast({ event: 'queue_update', entry });
    addLog('jellyfin', 'queue', `Approved${via ? ` (${via})` : ''}: ${entry.resolvedItem.artist} — ${entry.resolvedItem.name}`);
    return { status: 200, body: { ok: true } };
  } catch (err) {
    addLog('jellyfin', 'queue', `Approve failed: ${err.message}`, false);
    return { status: err.status === 400 ? 400 : 500, body: { error: err.message } };
  }
}

/**
 * Remove a pending request from the queue. Shared by the dashboard route and the
 * relay client, which had drifted once (different log lines).
 */
function skipQueueEntry(id, via) {
  const idx = state.queue.findIndex(e => e.id === id);
  if (idx === -1) return { status: 404, body: { error: 'Not found' } };
  const [entry] = state.queue.splice(idx, 1);
  broadcast({ event: 'queue_remove', id: entry.id });
  addLog('jellyfin', 'queue', `Skipped${via ? ` (${via})` : ''}: ${entry.query}`);
  return { status: 200, body: { ok: true } };
}

async function getActiveSession() {
  const sessions = await jellyfinRequest('/Sessions');
  const { deviceId, username } = sessionFilter();
  return sessions?.find(s => {
    if (!s.NowPlayingItem) return false;
    if (username && s.UserName?.toLowerCase() !== username.toLowerCase()) return false;
    if (deviceId && s.DeviceId !== deviceId) return false;
    return true;
  }) || null;
}


// --- OS Media Keys ---
function getOSNowPlaying() {
  const { exec } = require('child_process');
  const platform = require('os').platform();

  const cmds = {
    // Windows lives in win-now-playing.js: it returns JSON with the album art.
    linux: `playerctl metadata --format "{{artist}} — {{title}}" 2>/dev/null`
  };

  const cmd = cmds[platform];
  if (!cmd) return Promise.resolve(null);
  return new Promise(resolve => {
    exec(cmd, (err, stdout) => {
      const result = stdout?.trim();
      resolve(result && result.length > 0 ? result : null);
    });
  });
}

function sendOSMediaKey(action) {
  const { exec } = require('child_process');
  const platform = require('os').platform();

  // macOS: talk directly to the running music app — no Accessibility permission needed.
  // Tries Spotify first, then Apple Music.
  const darwinCmds = {
    play:  `osascript -e 'try\nif application "Spotify" is running then\ntell application "Spotify" to play\nelse if application "Music" is running then\ntell application "Music" to play\nend if\nend try'`,
    pause: `osascript -e 'try\nif application "Spotify" is running then\ntell application "Spotify" to pause\nelse if application "Music" is running then\ntell application "Music" to pause\nend if\nend try'`,
    next:  `osascript -e 'try\nif application "Spotify" is running then\ntell application "Spotify" to next track\nelse if application "Music" is running then\ntell application "Music" to next track\nend if\nend try'`,
    prev:  `osascript -e 'try\nif application "Spotify" is running then\ntell application "Spotify" to previous track\nelse if application "Music" is running then\ntell application "Music" to previous track\nend if\nend try'`,
  };

  const commands = {
    play:  { win32: `powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]179)"`, linux: `xdotool key XF86AudioPlay` },
    pause: { win32: `powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]179)"`, linux: `xdotool key XF86AudioPlay` },
    next:  { win32: `powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]176)"`, linux: `xdotool key XF86AudioNext` },
    prev:  { win32: `powershell -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]177)"`, linux: `xdotool key XF86AudioPrev` },
  };

  // The Flatpak has no xdotool (and Wayland takes no injected keys anyway), so
  // it drives the player over MPRIS with the playerctl it bundles.
  const flatpakCmds = { play: 'playerctl play-pause', pause: 'playerctl play-pause', next: 'playerctl next', prev: 'playerctl previous' };

  const cmd = platform === 'darwin' ? darwinCmds[action]
    : (platform === 'linux' && process.env.FLATPAK_ID) ? flatpakCmds[action]
    : commands[action]?.[platform];
  if (!cmd) throw new Error(`OS media key not supported for ${action} on ${platform}`);
  return new Promise((resolve, reject) => exec(cmd, err => err ? reject(err) : resolve()));
}

// --- Spotify ---
const SPOTIFY_SCOPES = 'user-read-currently-playing user-read-playback-state user-modify-playback-state';

function spotifyIsConfigured() {
  return !!(process.env.SPOTIFY_ACCESS_TOKEN);
}

async function spotifyRefreshToken() {
  const refreshToken = process.env.SPOTIFY_REFRESH_TOKEN;
  const clientId     = process.env.SPOTIFY_CLIENT_ID;
  if (!refreshToken || !clientId) return false;
  try {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:    'refresh_token',
        refresh_token: refreshToken,
        client_id:     clientId,
      }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    process.env.SPOTIFY_ACCESS_TOKEN  = data.access_token;
    process.env.SPOTIFY_TOKEN_EXPIRY  = String(Date.now() + (data.expires_in - 60) * 1000);
    if (data.refresh_token) process.env.SPOTIFY_REFRESH_TOKEN = data.refresh_token;
    persistSettings();
    return true;
  } catch { return false; }
}

async function spotifyApiCall(path, method = 'GET', body = null) {
  // Refresh token if expiring within 60s
  const expiry = parseInt(process.env.SPOTIFY_TOKEN_EXPIRY || '0');
  if (Date.now() > expiry) await spotifyRefreshToken();

  const opts = {
    method,
    headers: { 'Authorization': `Bearer ${process.env.SPOTIFY_ACCESS_TOKEN}` },
  };
  if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(`https://api.spotify.com/v1${path}`, opts);
  if (res.status === 401) {
    // Token expired mid-request — try one refresh and retry
    if (await spotifyRefreshToken()) {
      opts.headers['Authorization'] = `Bearer ${process.env.SPOTIFY_ACCESS_TOKEN}`;
      return fetch(`https://api.spotify.com/v1${path}`, opts);
    }
  }
  return res;
}

async function spotifyGetCurrentTrack() {
  if (!spotifyIsConfigured()) return null;
  try {
    const res = await spotifyApiCall('/me/player/currently-playing');
    if (res.status === 204 || !res.ok) return null;
    const data = await res.json();
    if (!data?.item) return null;
    return {
      title:     data.item.name,
      artist:    data.item.artists?.map(a => a.name).join(', ') || 'Unknown',
      album:     data.item.album?.name || '',
      id:        data.item.uri,   // not .id: requests are queued by uri, and the two are compared
      url:       data.item.external_urls?.spotify,
      // images[0] is the largest Spotify offers; the overlay scales it down.
      art:        data.item.album?.images?.[0]?.url || null,
      durationMs: data.item.duration_ms ?? null,
      positionMs: data.progress_ms ?? null,
      isPlaying: data.is_playing,
    };
  } catch { return null; }
}

// --- Cascade now-playing polling ---

async function cascadeProbe() {
  const r = await cascadeFetch('/cascade/status', { signal: AbortSignal.timeout(800) });
  if (!r.ok) throw new Error(`Cascade returned ${r.status}`);
}

// Cascade mode builds art URLs from Crosscurrent's Jellyfin address, and with no
// Jellyfin configured in Crosscurrent that address is borrowed from Cascade. The borrow
// only ever happened inside a Jellyfin request (a !sr search, say), which the
// now-playing poll never makes, so on a machine relying on Cascade's Jellyfin the
// overlay showed no art until the first song request happened to wake it up.
// ponytail: one borrow attempt per 30s, not per poll, since a Cascade without a
// Jellyfin session would otherwise be asked every 4 seconds forever.
let jellyfinBorrowTriedAt = 0;
async function ensureJellyfinBaseForArt() {
  if (jellyfinBaseUrl || process.env.JELLYFIN_URL) return;
  if (Date.now() - jellyfinBorrowTriedAt < 30_000) return;
  jellyfinBorrowTriedAt = Date.now();
  await authenticateJellyfin();
}

async function cascadeGetNowPlaying() {
  try {
    const r = await cascadeFetch('/cascade/now-playing', { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return null;
    const data = await r.json();
    if (!data.title) return null;
    if (data.artItemId) await ensureJellyfinBaseForArt();
    // Cascade sends Jellyfin ids rather than a URL, because its own artUrl()
    // embeds Cascade's token. We build ours from the session we already have -
    // which, on a machine where only Cascade is configured, was borrowed from
    // Cascade in the first place (see jellyfinCredsFromCascade).
    const base = jellyfinBaseUrl || process.env.JELLYFIN_URL;
    const art = base && data.artItemId
      ? `${base}/Items/${data.artItemId}/Images/Primary?maxHeight=600${data.artImageTag ? `&tag=${data.artImageTag}` : ''}`
      : null;
    return {
      // Cascade 2.0.2 and later. Absent on older builds, and an exact id is the
      // only honest way to say "this playing track is that request": artist and
      // title strings differ per backend and collide across releases.
      id: data.trackId || null,
      title: data.title,
      artist: data.artist || '',
      album: data.album || '',
      art,
      durationMs: data.durationMs ?? null,
      positionMs: data.positionMs ?? null,
      isPlaying: data.isPlaying ?? true,
    };
  } catch { return null; }
}

// One poller for every mode. There used to be two near-identical ones for
// Spotify and Cascade only, which is why the dashboard's now-playing line and
// anything else listening for `now_playing` stayed blank in Jellyfin and OS
// modes - nothing ever broadcast there.
let nowPlayingTimer = null;
let nowPlayingCurrent = null;
let nowPlayingRun = 0;          // bumped on stop, so a poll still in flight is dropped
let stopCiderEvents = null;

// Spotify and Jellyfin are network round trips; Cascade is a loopback read and
// can afford to be snappier.
const NOW_PLAYING_POLL_MS = { cascade: 4000, cider: 4000, spotify: 8000, jellyfin: 8000, os: 8000 };

function nowPlayingStartPolling() {
  nowPlayingStopPolling();
  if (!featureOn('MEDIA_ENABLED')) return;
  const mode = mediaMode();
  const adapter = MEDIA_MODES[mode];
  // Spotify without credentials would poll forever and always answer null.
  if (adapter.available && !adapter.available()) return;

  const run = nowPlayingRun;
  let busy = false, again = false, sampledAt = 0;
  // One at a time: with events and the timer both asking, a slow answer must not
  // land on top of a newer one. A request during a poll earns one more after it.
  const poll = async () => {
    if (busy) { again = true; return; }
    busy = true;
    do {
      again = false;
      let track = null;
      try { track = await adapter.nowPlaying(); } catch { track = null; }
      // Stopped or restarted while waiting, or the mode changed under us.
      if (run !== nowPlayingRun || mediaMode() !== mode) return;
      const now = formatTrack(track);
      const playing = track?.isPlaying ?? false;
      const changed = now !== formatTrack(nowPlayingCurrent) || track?.url !== nowPlayingCurrent?.url || playing !== (nowPlayingCurrent?.isPlaying ?? false)
        || (mode === 'cider' && seeked(nowPlayingCurrent, sampledAt, track?.positionMs / 1000));
      nowPlayingCurrent = track;
      sampledAt = Date.now();
      // Before the broadcast, so the payload below carries this track's requester
      // rather than the previous one's.
      reconcileQueueWithTrack(track);
      if (changed) broadcast(nowPlayingPayload(track));
      sendNextRequests();
    } while (again);
    busy = false;
  };
  const every = ms => { clearInterval(nowPlayingTimer); nowPlayingTimer = setInterval(poll, ms); };
  // Once straight away, then on the interval. Waiting a full period first left
  // nowPlayingCurrent null, so anything connecting in those first seconds - an
  // OBS source starting with the app - was told nothing was playing.
  poll();
  every(NOW_PLAYING_POLL_MS[mode] || 8000);
  // Cider says when something changes, so the timer is only the safety net while
  // that socket is up.
  if (mode === 'cider') {
    stopCiderEvents = watchCider({
      WebSocket, url: `${CIDER_HOST.replace('http', 'ws')}/socket.io/?EIO=4&transport=websocket`,
      onChange: poll,
      onTime: data => { if (seeked(nowPlayingCurrent, sampledAt, data?.currentPlaybackTime)) poll(); },
      onUp: up => { every(up ? 15000 : NOW_PLAYING_POLL_MS.cider); poll(); },
    });
  }
}

// --- Request lifecycle ---------------------------------------------------
// The matching rules live in queue-lifecycle.js so they can be tested; this
// half is the bit with the side effects.
const { reconcile: reconcileQueue, addInOrder, nextToSend, notePassed } = require('./queue-lifecycle');
const { parseAllowlist, hostAllowed, pathAllowed } = require('./script-allowlist');
const { isHomeChannel, normalizeLogin } = require('./chat-channels');
const { createGuestChannels } = require('./guest-channels');
const { createIrcReader } = require('./irc-guest');
const { parseIrcMessage, parseIrcModeration } = require('./irc-parse');
const { webLink, catalogId, searchTwice, findSongs, queueBehindWaiting, watchCider, seeked, connectError } = require('./cider');

let queuePlayingId = null;
const HISTORY_MAX = 50;

let quietSince = 0;               // when the player last went quiet, 0 while it plays

function reconcileQueueWithTrack(track) {
  const justWentQuiet = !track && !quietSince;
  if (track) quietSince = 0; else quietSince ||= Date.now();
  // One look that came back empty is as likely a hiccup as the end of the song, and
  // taking it at its word dropped the requester's name in the middle of it.
  if (justWentQuiet && queuePlayingId) return;
  const { playingId, retiredId } = reconcileQueue(state.queue, track, queuePlayingId);
  queuePlayingId = playingId;
  retireRequest(retiredId);
  for (const e of notePassed(state.queue, track, playingId, quietSince)) retireRequest(e.id);
}

/** Move a request that has played to the history. */
function retireRequest(id) {
  const idx = state.queue.findIndex(e => e.id === id);
  if (idx === -1) return;
  const [entry] = state.queue.splice(idx, 1);
  entry.playedAt = new Date().toISOString();
  state.history.unshift(entry);
  state.history.length = Math.min(state.history.length, HISTORY_MAX);
  broadcast({ event: 'queue_remove', id: entry.id }); // saves the history too
  broadcast({ event: 'history_add', entry });
  addLog('jellyfin', 'queue', `Played: ${entry.resolvedItem.artist} \u2014 ${entry.resolvedItem.name}`);
}

/** Who asked for the track on screen right now, for the overlay's credit line. */
function nowPlayingRequester() {
  return state.queue.find(e => e.id === queuePlayingId)?.user || null;
}

function proxyArt(url) {
  return url ? (url.startsWith('/') ? url : `/api/art?u=${encodeURIComponent(url)}`) : null;
}

/**
 * The now_playing message, built in one place because it is sent from two: the
 * poller on a change, and every newly connected client.
 *
 * That second one is not cosmetic. The poller only broadcasts on change, so an
 * OBS browser source added or refreshed mid-song used to connect and receive
 * nothing at all until the track changed - a blank overlay for however long the
 * song had left. Same for the dashboard's now-playing line.
 */
function nowPlayingPayload(track) {
  return {
    event: 'now_playing',
    track: formatTrack(track),      // kept: the dashboard reads only this
    isPlaying: track?.isPlaying ?? false,
    title:  track?.title  || null,
    artist: track?.artist || null,
    album:  track?.album  || null,
    // Null unless this exact track came in through song requests, which is what
    // lets the overlay hide its credit line instead of printing an empty one.
    requestedBy: nowPlayingRequester(),
    // Proxied so the overlay's canvas can read it - see /api/art. Art that is
    // already ours (Windows' thumbnail, /api/art/os) is a local path, not a URL.
    art: proxyArt(track?.art),
    durationMs: track?.durationMs ?? null,
    link: webLink(track?.url),
    // Sampled at poll time, so an overlay wanting a smooth bar should tick
    // forward locally from here rather than waiting for the next poll.
    positionMs: track?.positionMs ?? null,
  };
}

function nowPlayingStopPolling() {
  if (nowPlayingTimer) { clearInterval(nowPlayingTimer); nowPlayingTimer = null; }
  if (stopCiderEvents) { stopCiderEvents(); stopCiderEvents = null; }
  nowPlayingRun++;
  nowPlayingCurrent = null;
}

// --- Twitch EventSub ---
let twitchWs = null;
let twitchReconnectTimer = null;
let twitchSessionId = null;
let twitchKeepaliveTimer = null;
let twitchKeepaliveTimeout = 15000;
let twitchIsReconnect = false;   // true when connecting via session_reconnect URL
let twitchReconnectAttempts = 0; // for exponential backoff
let twitchAuthFailed = false;   // set true on 401/403; cleared when Twitch settings update

// Twitch user ids are immutable, so a plain Map with no TTL is enough. Without
// it every outbound chat message costs one or two extra Helix lookups, and
// joining channels by name would make that worse.
const twitchUserIdCache = new Map();

async function getTwitchUserId(channelName, token) {
  const login = String(channelName || '').toLowerCase();
  if (!login) return null;
  const cached = twitchUserIdCache.get(login);
  if (cached) return cached;
  const bearerToken = token.replace(/^oauth:/i, '');
  const res = await fetch(`https://api.twitch.tv/helix/users?login=${login}`, {
    headers: { 'Authorization': `Bearer ${bearerToken}`, 'Client-Id': getEffectiveClientId() }
  });
  if (!res.ok) throw new Error(`Twitch user lookup failed: ${res.status}`);
  const data = await res.json();
  const id = data.data?.[0]?.id || null;
  if (id) twitchUserIdCache.set(login, id);
  return id;
}

// `fatal` is for the home channel: a rejected token there means nothing works, so
// we latch and stop reconnecting. Guest channels pass fatal:false — one banned or
// suspended channel must not take down ingest for every other one.
// Returns { sub } (we need its id to unsubscribe) or { sub: null, status, message }.
async function subscribeEventSub(sessionId, type, condition, version = '1', { fatal = true } = {}) {
  const token = (process.env.TWITCH_OAUTH || '').replace(/^oauth:/i, '');
  const clientId = getEffectiveClientId();
  const res = await fetch('https://api.twitch.tv/helix/eventsub/subscriptions', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Client-Id': clientId, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, version, condition, transport: { method: 'websocket', session_id: sessionId } })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    if ((res.status === 401 || res.status === 403) && fatal) {
      twitchAuthFailed = true;
      addLog('system', 'twitch',
        `Token rejected (${res.status}) — check Twitch settings. Auto-reconnect paused.`, false);
      // The listeners come off before the close, so say it is paused here.
      state.twitch.paused = true;
      dropTwitchSocket();
    } else {
      addLog('system', 'twitch', `Subscription failed (${type}): ${err.message || res.status}`, false);
    }
    return { sub: null, status: res.status, message: err.message || '' };
  }
  const data = await res.json().catch(() => ({}));
  return { sub: data.data?.[0] || null };
}

async function unsubscribeEventSub(subId) {
  if (!subId) return;
  const token = (process.env.TWITCH_OAUTH || '').replace(/^oauth:/i, '');
  try {
    await fetch(`https://api.twitch.tv/helix/eventsub/subscriptions?id=${encodeURIComponent(subId)}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}`, 'Client-Id': getEffectiveClientId() }
    });
  } catch (err) {
    // Not worth failing a leave over: the subscription dies with the session anyway.
    addLog('system', 'twitch', `Could not remove subscription ${subId}: ${err.message}`, false);
  }
}

// Guest channels: guest-channels.js decides, these are its ways to reach Twitch.
const ircReader = createIrcReader({
  WebSocket,
  // Straight to the dashboard and nowhere else: display only, like any guest.
  onChat: msg => broadcast(msg),
  onRemove: removal => removeFromChat(removal),
  log: (detail, ok) => addLog('system', 'twitch', detail, ok),
});

// The chat subscription for one guest room. user_id is us: that is what makes it
// free and what user:read:chat authorizes. Never fatal, so one refused channel
// cannot tear down ingest for our own chat.
async function subscribeGuest(id) {
  const condition = { broadcaster_user_id: id, user_id: state.twitch.broadcasterId };
  const { sub, status, message } = await subscribeEventSub(twitchSessionId, 'channel.chat.message',
    condition, '1', { fatal: false });
  if (!sub) return { status, message };
  const subIds = [sub.id, ...await subscribeRemovals(condition), ...await subscribeHolds(id)];
  await loadUnbanRequests(id);
  return { subIds };
}

// Prompts: our own held messages everywhere, the rest where we moderate.
async function subscribeHolds(id) {
  const me = state.twitch.broadcasterId;
  const wanted = [
    ...OWN_TYPES.map(([type, version]) => [type, version, { broadcaster_user_id: id, user_id: me }]),
    ...(id === me || account.canModerate(id) ? MOD_TYPES.map(([type, version]) => [type, version, { broadcaster_user_id: id, moderator_user_id: me }]) : []),
  ];
  const ids = [];
  for (const [type, version, condition] of wanted) {
    const { sub } = await subscribeEventSub(twitchSessionId, type, condition, version, { fatal: false });
    if (sub) ids.push(sub.id);
  }
  return ids;
}

// Unban requests that were already waiting before we connected.
async function loadUnbanRequests(id) {
  if (id !== state.twitch.broadcasterId && !account.canModerate(id)) return;
  const r = await account.helix('GET', 'moderation/unban_requests',
    { query: { broadcaster_id: id, moderator_id: state.twitch.broadcasterId, status: 'pending', first: 100 } });
  for (const req of r.data) {
    holds.add(holdFor('channel.unban_request.create', { ...req, broadcaster_user_id: id, broadcaster_user_login: req.broadcaster_login }).add);
  }
}

// Deletes, timeouts, bans and clears, so those messages leave the screen.
async function subscribeRemovals(condition) {
  const ids = [];
  for (const type of REMOVAL_TYPES) {
    const { sub } = await subscribeEventSub(twitchSessionId, type, condition, '1', { fatal: false });
    if (sub) ids.push(sub.id);
  }
  return ids;
}

const guests = createGuestChannels({
  channels: () => state.twitch.channels,
  session: () => twitchSessionId,
  homeId: () => state.twitch.broadcasterId,
  homeLogin: () => process.env.TWITCH_CHANNEL,
  reconnecting: () => !!process.env.TWITCH_OAUTH && !state.twitch.paused && !twitchAuthFailed,
  lookupId: login => getTwitchUserId(login, process.env.TWITCH_OAUTH || ''),
  subscribe: subscribeGuest,
  unsubscribe: unsubscribeEventSub,
  irc: ircReader,
  persist: () => { process.env.CHAT_CHANNELS = JSON.stringify(Object.keys(state.twitch.channels)); persistSettings(); },
  changed: channels => broadcast({ event: 'chat_channels', channels }),
  left: login => holds.removeChannel(login),
  log: (detail, ok) => addLog('system', 'twitch', detail, ok),
});

// --- Moderation: what the token may do, and what is waiting ---
const account = createTwitchAccount({
  fetch: (...args) => fetch(...args),
  token: () => process.env.TWITCH_OAUTH,
  clientId: getEffectiveClientId,
});
const holds = createHolds({ onChange: list => broadcast({ event: 'chat_holds', holds: list }) });
setInterval(() => holds.expire(), 15000).unref();

// Which rooms get message buttons, and which features need a new sign-in.
function chatModInfo() {
  const home = normalizeLogin(process.env.TWITCH_CHANNEL);
  return { moderates: [home, ...account.moderatedLogins()].filter(Boolean), missing: account.missing() };
}
app.get('/api/chat/mod', (req, res) => res.json({ ...chatModInfo(), holds: holds.list() }));

// Gone everywhere a copy is kept or shown: panes and overlays by broadcast,
// cached and later history, and the text on any of the feed's lines.
const recentRemovals = [];
function removeFromChat(removal) {
  recentRemovals.push(removal);
  if (recentRemovals.length > 200) recentRemovals.shift();
  const cached = historyCache.get(removal.channel);
  if (cached) cached.messages = withoutRemoved(cached.messages, [removal]);
  if (removal.channel === normalizeLogin(process.env.TWITCH_CHANNEL)
      && (removal.kind === 'clear' || removal.userId)) feed.scrub(removal.userId);
  broadcast({ event: 'chat_remove', ...removal });
  if (removal.kind === 'user') holds.removeUser(removal.channel, removal.userId);
}

// Every way of giving up on a socket goes through here, so a dead session id can
// never be used and the status never claims a connection that is gone.
function dropTwitchSocket() {
  if (twitchKeepaliveTimer) { clearTimeout(twitchKeepaliveTimer); twitchKeepaliveTimer = null; }
  if (twitchWs) {
    twitchWs.removeAllListeners();
    twitchWs.on('error', () => {});   // terminating mid-handshake emits one
    twitchWs.terminate();
    twitchWs = null;
  }
  twitchSessionId = null;
  if (state.twitch.connected) {
    state.twitch.connected = false;
    broadcast({ event: 'status', service: 'twitch', connected: false, paused: !!state.twitch.paused });
  }
}

function resetKeepaliveWatchdog() {
  if (twitchKeepaliveTimer) clearTimeout(twitchKeepaliveTimer);
  twitchKeepaliveTimer = setTimeout(() => {
    addLog('system', 'twitch', 'Keepalive timeout — reconnecting', false);
    connectTwitchEventSub();
  }, twitchKeepaliveTimeout + 5000);
}

// --- Events feed ---
const feed = createFeed();
let feedHasModerate = false;

function addFeedEvent(subType, event) {
  // Guest channels also send chat.* notices. The feed is about our own channel.
  if (event?.broadcaster_user_id &&
      !isHomeChannel(event.broadcaster_user_id, state.twitch.broadcasterId)) return;
  const entry = feedEntry(subType, event, { hasModerate: feedHasModerate });
  if (entry) broadcast({ event: 'stream_event', entry: feed.add(entry) });
}

app.get('/api/stream-events', (req, res) => res.json({ events: feed.list() }));

function attachTwitchHandlers(socket) {
  socket.on('open', () => { resetKeepaliveWatchdog(); });

  socket.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    resetKeepaliveWatchdog();
    const type = msg.metadata?.message_type;

    if (type === 'session_welcome') {
      twitchSessionId = msg.payload?.session?.id;
      const twKeepalive = msg.payload?.session?.keepalive_timeout_seconds;
      if (twKeepalive) twitchKeepaliveTimeout = (twKeepalive + 5) * 1000;
      twitchReconnectAttempts = 0;
      state.twitch.connected = true;
      state.twitch.paused = false;
      broadcast({ event: 'status', service: 'twitch', connected: true, paused: false });
      const wasReconnect = twitchIsReconnect;
      twitchIsReconnect = false;
      addLog('system', 'twitch', wasReconnect ? 'EventSub reconnected (subscriptions migrated)' : 'EventSub connected');

      // Channels asked for while the socket was down. Twitch migrates the rest.
      if (wasReconnect) await guests.resubscribe({ fresh: false });

      // Only subscribe on the initial connection — Twitch migrates subscriptions
      // automatically during session_reconnect, so re-subscribing creates duplicates.
      const channel = process.env.TWITCH_CHANNEL;
      const token = process.env.TWITCH_OAUTH;
      if (!wasReconnect && channel && token) {
        try {
          const broadcasterId = await getTwitchUserId(channel, token);
          if (broadcasterId) {
            state.twitch.broadcasterId = broadcasterId;
            // Invalidate the 7TV cache — broadcasterId just became available, so any
            // cache built from the earlier connected broadcast was global-only.
            invalidateEmoteCache();
            // Tell all connected clients to re-fetch emotes now that we have the broadcaster ID
            broadcast({ event: 'seventv_ready' });
            // First: Twitch hangs up on a session with no subscription after 10 seconds.
            await subscribeEventSub(twitchSessionId, 'channel.chat.message', {
              broadcaster_user_id: broadcasterId, user_id: broadcasterId
            });
            await account.refresh();
            broadcast({ event: 'chat_mod', ...chatModInfo() });
            await subscribeRemovals({ broadcaster_user_id: broadcasterId, user_id: broadcasterId });
            await subscribeHolds(broadcasterId);
            await loadUnbanRequests(broadcasterId);
            // Guest channels we also read. Inside the !wasReconnect guard on
            // purpose — Twitch migrates these itself on session_reconnect.
            guests.seed(process.env.CHAT_CHANNELS);
            await guests.resubscribe({ fresh: true });
            // Only the home chat subscription above is fatal. Everything below is
            // optional: an older token is missing permissions and keeps the rest.
            await subscribeEventSub(twitchSessionId, 'user.whisper.message', {
              user_id: broadcasterId
            }, '1', { fatal: false });
            await subscribeEventSub(twitchSessionId, 'channel.channel_points_custom_reward_redemption.add', {
              broadcaster_user_id: broadcasterId
            }, '1', { fatal: false });
            feedHasModerate = false;
            for (const [subType, version, condition] of feedSubscriptions(broadcasterId)) {
              const { sub } = await subscribeEventSub(twitchSessionId, subType, condition, version, { fatal: false });
              if (subType === 'channel.moderate') feedHasModerate = !!sub;
            }
          }
        } catch (err) {
          addLog('system', 'twitch', `Subscription setup error: ${err.message}`, false);
        }
      }
    }

    if (type === 'session_keepalive') return;

    if (type === 'session_reconnect') {
      const url = msg.payload?.session?.reconnect_url;
      if (url) {
        addLog('system', 'twitch', 'Twitch requested reconnect — switching socket');
        const oldSocket = twitchWs;
        const newSocket = new WebSocket(url);
        twitchIsReconnect = true;
        twitchWs = newSocket;
        attachTwitchHandlers(newSocket);
        newSocket.once('open', () => oldSocket.close());
      }
      return;
    }

    if (type === 'notification') {
      const subType = msg.metadata?.subscription_type;
      const event = msg.payload?.event;
      // Before anything below: alerts wait on their sound, the feed must not.
      const removal = removalFor(subType, event, Date.parse(msg.metadata?.message_timestamp) || Date.now());
      if (removal) removeFromChat(removal);
      addFeedEvent(subType, event);
      const held = holdFor(subType, event);
      if (held?.add) holds.add(held.add);
      if (held?.remove) holds.remove(held.remove);
      if (held?.notice) broadcast({ event: 'chat_notice', ...held.notice });
      if (subType === 'channel.channel_points_custom_reward_redemption.add') {
        const redeemTitle = event?.reward?.title;
        const user = event?.user_name || 'unknown';
        const input = event?.user_input || '';
        addLog('system', 'redeem', `${user} redeemed: ${redeemTitle}${input ? ` — "${input}"` : ''}`);
        await handleRedeem(redeemTitle, user, input);
        // Redemption TTS
        if (process.env.TTS_ENABLED === 'true' && process.env.TTS_REDEMPTIONS_ENABLED === 'true' && input) {
          const names = (process.env.TTS_REDEMPTION_NAMES || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
          if (!names.length || names.includes(redeemTitle.toLowerCase())) {
            speakTTS(`${user} redeemed ${redeemTitle}: ${input}`);
          }
        }
      }
      if (subType === 'channel.chat.message') {
        await handleChatMessage(event);
      }
      if (subType === 'user.whisper.message') {
        await handleWhisperMessage(event);
      }
      if (subType === 'channel.follow') {
        const user = event?.user_name || 'someone';
        addLog('system', 'alert', `New follow: ${user}`);
        await triggerAlert({ type: 'follow', user });
        await fireTrigger('follow', { user });
      }
      if (subType === 'channel.cheer') {
        const user = event?.is_anonymous ? 'anonymous' : (event?.user_name || 'anonymous');
        const bits = event?.bits || 0;
        const message = event?.message || '';
        addLog('system', 'alert', `${user} cheered ${bits} bits`);
        await triggerAlert({ type: 'cheer', user, bits, message });
        await fireTrigger('cheer', { user, bits, message });
        // Bits TTS
        const bitsThreshold = parseInt(process.env.TTS_BITS_THRESHOLD) || 0;
        if (process.env.TTS_ENABLED === 'true' && bitsThreshold > 0 && bits >= bitsThreshold) {
          const cheerMsg = message ? `${user} cheered ${bits} bits: ${message}` : `${user} cheered ${bits} bits`;
          speakTTS(cheerMsg);
        }
      }
      if (subType === 'channel.subscribe') {
        const user = event?.user_name || 'someone';
        const tier = ({ '1000': 'Tier 1', '2000': 'Tier 2', '3000': 'Tier 3' })[event?.tier] || 'Tier 1';
        if (!event?.is_gift) {
          addLog('system', 'alert', `New sub: ${user} (${tier})`);
          await triggerAlert({ type: 'sub', user, tier });
          await fireTrigger('sub', { user, tier });
        }
      }
      if (subType === 'channel.subscription.message') {
        const user = event?.user_name || 'someone';
        const tier = ({ '1000': 'Tier 1', '2000': 'Tier 2', '3000': 'Tier 3' })[event?.tier] || 'Tier 1';
        const months = event?.cumulative_months || 1;
        const message = event?.message?.text || '';
        addLog('system', 'alert', `Resub: ${user} (${months} months, ${tier})`);
        await triggerAlert({ type: 'resub', user, tier, months, message });
        await fireTrigger('resub', { user, tier, months, message });
      }
      if (subType === 'channel.subscription.gift') {
        const gifter = event?.is_anonymous ? 'anonymous' : (event?.user_name || 'anonymous');
        const count = event?.total || 1;
        const tier = ({ '1000': 'Tier 1', '2000': 'Tier 2', '3000': 'Tier 3' })[event?.tier] || 'Tier 1';
        addLog('system', 'alert', `Gift subs: ${gifter} gifted ${count} (${tier})`);
        await triggerAlert({ type: 'giftsub', user: gifter, count, tier });
        await fireTrigger('giftsub', { user: gifter, count, tier });
      }
    }
  });

  socket.on('close', () => {
    if (socket !== twitchWs) return;
    twitchSessionId = null;
    if (twitchKeepaliveTimer) { clearTimeout(twitchKeepaliveTimer); twitchKeepaliveTimer = null; }
    state.twitch.connected = false;
    broadcast({ event: 'status', service: 'twitch', connected: false });
    // Don't reconnect if the token was rejected — wait for the user to fix their credentials
    if (twitchAuthFailed) {
      state.twitch.paused = true;
      broadcast({ event: 'status', service: 'twitch', connected: false, paused: true });
      addLog('system', 'twitch', 'Auto-reconnect paused — update your Twitch token in settings to reconnect.', false);
      return;
    }
    // Pause after 2 failed retry attempts — require manual reconnect
    if (twitchReconnectAttempts >= 2) {
      state.twitch.paused = true;
      twitchReconnectAttempts = 0;
      broadcast({ event: 'status', service: 'twitch', connected: false, paused: true });
      addLog('system', 'twitch', 'Twitch unavailable — click Twitch in the status bar to retry', false);
      return;
    }
    // Exponential backoff: 5s, 10s
    const delay = Math.min(5000 * Math.pow(2, twitchReconnectAttempts), 120000);
    twitchReconnectAttempts++;
    addLog('system', 'twitch', `EventSub disconnected — reconnecting in ${delay / 1000}s (attempt ${twitchReconnectAttempts})`, false);
    twitchReconnectTimer = setTimeout(connectTwitchEventSub, delay);
  });

  socket.on('error', (err) => {
    addLog('system', 'twitch', `WebSocket error: ${err.message}`, false);
  });
}

function connectTwitchEventSub() {
  if (twitchReconnectTimer) { clearTimeout(twitchReconnectTimer); twitchReconnectTimer = null; }
  if (!process.env.TWITCH_OAUTH) return;
  dropTwitchSocket();   // Twitch allows 3 per user; a leaked one ends in a 429
  twitchWs = new WebSocket('wss://eventsub.wss.twitch.tv/ws');
  attachTwitchHandlers(twitchWs);
}

guests.seed(process.env.CHAT_CHANNELS);
if (process.env.TWITCH_OAUTH) {
  connectTwitchEventSub();
}

// --- Chat command dispatcher ---
// --- TTS engine ---
const { spawn } = require('child_process');
let ttsQueue = [];
let ttsBusy  = false;

function sanitizeTTS(text, maxLen) {
  const max = parseInt(maxLen) || 200;
  return text
    .replace(/https?:\/\/\S+/g, 'link')          // replace URLs with "link"
    .replace(/[\p{Extended_Pictographic}]/gu, '') // strip emoji
    .replace(/[^\w\s',.!?:;-]/g, ' ')            // strip other special chars
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// --- TTS speaker filtering and name pronunciation ---

// Bots announce timers, command output and now Guard's own relayed replies. Reading
// those aloud is noise at best and an echo of ourselves at worst, since Guard posts
// the result of a command this app just ran.
// Shared with the chat filter's "hide bots" preset so the list lives in one place.
const { KNOWN_BOTS: DEFAULT_TTS_IGNORED } = require('./public/chat-filter.js');

function ttsIgnoredSpeakers() {
  const extra = (process.env.TTS_IGNORE_USERS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  // This app's own bot identity, so a reply it posts is never read back.
  const own = (process.env.TWITCH_BOT_USERNAME || '').trim().toLowerCase();
  return new Set([...DEFAULT_TTS_IGNORED, ...extra, ...(own ? [own] : [])]);
}

function ttsShouldSpeak(login) {
  return !ttsIgnoredSpeakers().has(String(login || '').toLowerCase());
}

// Digits that stand in for letters in a display name. Deliberately partial: 2, 6, 8
// and 9 are far more often literal ("user2") than leet, so they are left alone.
const TTS_LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };

/**
 * A display name as a person would say it. "Cha0s_1nc" -> "Chaos Inc".
 *
 * An explicit alias always wins. Failing that, separators become spaces and a
 * lone digit sitting in a word of letters is read as the letter it imitates. Only
 * a run of exactly one digit, so "Player123" keeps its number instead of turning
 * into nonsense.
 *
 * ponytail: substitution table, not a pronunciation model. It will not fix
 * "xXsn1p3rXx" into anything dignified; TTS_NAME_ALIASES is the escape hatch for
 * names worth getting right.
 */
function ttsSpeakableName(login) {
  const raw = String(login || '');
  const aliases = Object.create(null);
  for (const pair of (process.env.TTS_NAME_ALIASES || '').split(',')) {
    const i = pair.indexOf('=');
    if (i <= 0) continue;
    aliases[pair.slice(0, i).trim().toLowerCase()] = pair.slice(i + 1).trim();
  }
  const alias = aliases[raw.toLowerCase()];
  if (alias) return alias;

  return raw
    .replace(/[_.-]+/g, ' ')
    .split(' ')
    .map(word => (/[a-z]/i.test(word)
      ? word.replace(/(?<!\d)\d(?!\d)/g, d => TTS_LEET[d] ?? d)
      : word))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim() || raw;
}

function enqueueTTS(text) {
  // Directly enqueue — no enabled check. Use speakTTS for normal guarded calls.
  const cleaned = sanitizeTTS(text, process.env.TTS_CHAT_MAX_LENGTH);
  if (!cleaned) return;
  ttsQueue.push(cleaned);
  if (!ttsBusy) drainTTSQueue();
}

function speakTTS(text) {
  if (!featureOn('AUDIO_ENABLED')) return;
  if (process.env.TTS_ENABLED !== 'true') return;
  enqueueTTS(text);
}

function drainTTSQueue() {
  if (!ttsQueue.length) { ttsBusy = false; return; }
  ttsBusy = true;
  const text    = ttsQueue.shift();
  const voice   = process.env.TTS_VOICE || '';
  const rate    = process.env.TTS_RATE  || '';
  let cmd, args;

  if (process.platform === 'darwin') {
    args = [];
    if (voice) args.push('-v', voice);
    if (rate)  args.push('-r', rate);
    args.push(text);
    cmd = 'say';
  } else if (process.platform === 'win32') {
    const rateNum = rate ? Math.max(-10, Math.min(10, Math.round((parseInt(rate) - 150) / 25))) : 0;
    const safe    = text.replace(/'/g, "''");
    const voiceCmd = voice ? `$s.SelectVoice('${voice}');` : '';
    cmd  = 'powershell';
    args = ['-NoProfile', '-NonInteractive', '-Command',
      `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ${voiceCmd} $s.Rate = ${rateNum}; $s.Speak('${safe}')`];
  } else {
    args = [];
    if (voice) args.push('-v', voice);
    if (rate)  args.push('-s', rate);
    args.push(text);
    cmd = 'espeak';
  }

  const proc = spawn(cmd, args, { stdio: 'ignore' });
  proc.on('close', () => drainTTSQueue());
  proc.on('error', err => {
    addLog('system', 'tts', `TTS error: ${err.message}`, false);
    drainTTSQueue();
  });
}

async function handleChatMessage(event) {
  const user = event?.chatter_user_name || 'unknown';
  const text = event?.message?.text || '';
  // Shared chat — source channel when message comes from a different broadcaster
  const sourceChannel = (event?.source_broadcaster_user_login &&
    event.source_broadcaster_user_login !== event.broadcaster_user_login)
    ? event.source_broadcaster_user_login : null;

  // Guest channels are display-only: see isHomeChannel() for why everything that
  // acts on chat is gated on this.
  const isHome = isHomeChannel(event?.broadcaster_user_id, state.twitch.broadcasterId);

  if (isHome) pluginEvents.emit('chat', { user, text, event });
  broadcast({
    event:     'chat',
    user,
    color:     event?.color || '',
    // Send full {set_id, id} pairs so overlays can look up real badge images
    badges:    (event?.badges || []).map(b => ({ set_id: b.set_id, id: b.id })),
    message:   text,
    fragments: (event?.message?.fragments || []).map(f => ({
      type:    f.type,
      text:    f.text,
      emoteId: f.emote?.id || null,
    })),
    // Which room this came from, so the dashboard can route it to a pane.
    channel:   event?.broadcaster_user_login || '',
    channelId: event?.broadcaster_user_id || '',
    // id/userId/login cost nothing now and are painful to retrofit: message
    // deletion, dedupe and user cards all need them.
    id:        event?.message_id || '',
    userId:    event?.chatter_user_id || '',
    login:     event?.chatter_user_login || '',
    sourceChannel, // null if same channel, login name if shared chat
    ts:        Date.now(),
  });
  // When deferring to Guard, skip the `!` command path here so the two bots
  // don't both answer. Keyword commands and TTS still run locally.
  if (!isHome) return; // guest channels display only — see the isHome note above

  const deferToGuard = process.env.RELAY_DEFER_COMMANDS === 'true' && relayClient.isConnected();
  await dispatchCommand(event, 'chat', user, text, { keywordOnly: deferToGuard });

  // Chat TTS
  if (process.env.TTS_ENABLED === 'true' && process.env.TTS_CHAT_ENABLED === 'true') {
    const minPerm = process.env.TTS_CHAT_PERMISSION || 'everyone';
    if (checkPermission(event, minPerm) && ttsShouldSpeak(event.chatter_user_login || user)) {
      const sayName = process.env.TTS_CHAT_SAY_NAME !== 'false';
      speakTTS(sayName ? `${ttsSpeakableName(user)} says: ${text}` : text);
    }
  }
}

async function handleWhisperMessage(event) {
  // Whisper event shape: { from_user_name, whisper: { text } }
  // Anyone on Twitch can whisper the broadcaster, so a whisper carries no rank:
  // no badges, and the broadcaster id only matches when it really is them (it
  // can't be, since Twitch won't let you whisper yourself). So whispers reach
  // 'everyone' commands and nothing above. This used to hand every whisper a
  // broadcaster badge "for full permissions"; that only did nothing because
  // BADGE_LEVEL has no broadcaster entry, one edit away from letting any
  // stranger run moderator commands, !run included where it is set to mod.
  const fakeEvent = {
    broadcaster_user_id: event?.to_user_id || '',
    // Never '' like the line above: two empty ids would compare equal and
    // read as the broadcaster.
    chatter_user_id:     event?.from_user_id || 'unknown-whisperer',
    badges: [],
  };
  await dispatchCommand(fakeEvent, 'whisper',
    event?.from_user_name || 'unknown',
    event?.whisper?.text || '');
}

// Category master switches. Absent means on, so an existing install that has never
// seen these keys keeps working exactly as before rather than going silent.
function featureOn(key) {
  return process.env[key] !== 'false';
}

async function runPluginCommand(pluginCmd, cmd, permEvent, source, user, args) {
  if (!pluginCmd.sources || !pluginCmd.sources.includes(source)) return;
  if (!checkPermission(permEvent, pluginCmd.permission || 'everyone')) {
    addLog('plugin', `!${cmd}`, `${user} — permission denied`, false);
    return;
  }
  try {
    await pluginCmd.handler({ user, args, source, event: permEvent });
    addLog('plugin', `!${cmd}`, `${user} (${source})`);
  } catch (err) {
    addLog('plugin', `!${cmd}`, `Error: ${err.message}`, false);
  }
}

async function dispatchCommand(permEvent, source, user, text, opts = {}) {
  // Master switch for the whole Commands category. Gated here rather than at each
  // caller because chat, whispers, redemptions, the dashboard socket and the Guard
  // relay all funnel through this one function.
  if (!featureOn('COMMANDS_ENABLED')) return;
  text = (text || '').trim();

  // Keyword matching — runs on every message regardless of ! prefix
  for (const [name, custom] of Object.entries(state.customCommands)) {
    const matchType = custom.match || 'command';
    if (matchType === 'command') continue;
    if (!custom.enabled) continue;
    if (!custom.sources || !custom.sources.includes(source)) continue;
    const trigger = (custom.trigger || name).toLowerCase();
    const haystack = text.toLowerCase();
    const hit = matchType === 'contains'
      ? haystack.includes(trigger)
      : haystack.startsWith(trigger);
    if (!hit) continue;
    if (!checkPermission(permEvent, custom.permission)) continue;
    const response = fillTemplate(custom.response || '', { user });
    if (response) await sendChatMessage(response);
    addLog('system', `keyword:${name}`, `${user} — "${text}"`);
    // Don't return — multiple keyword commands can fire on the same message
  }

  // keywordOnly: relay defer mode still runs keyword/contains matches locally
  // (Guard has no equivalent), but hands `!` commands to Guard.
  if (opts.keywordOnly || !text.startsWith('!')) return;

  const parts = text.slice(1).split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const args = parts.slice(1);

  // Always-on watermark — runs before any config/permission checks
  if (cmd === 'info') { await cmdInfo(); return; }

  const cfg = state.commands[cmd];
  const custom = state.customCommands[cmd];

  // Before the "unknown command" return: plugin commands are in neither table.
  const pluginCmd = state.pluginCommands[cmd];
  if (!cfg && !custom && pluginCmd) return runPluginCommand(pluginCmd, cmd, permEvent, source, user, args);

  if (!cfg && !custom) return;

  const activeCfg = cfg || custom;
  if (!activeCfg.enabled) return;

  // Source gate
  if (!activeCfg.sources || !activeCfg.sources.includes(source)) return;

  if (!checkPermission(permEvent, activeCfg.permission)) {
    addLog('system', `!${cmd}`, `${user} (${source}) — permission denied (need ${activeCfg.permission})`, false);
    return;
  }

  // Custom command — just send the response
  if (custom && !cfg) {
    const response = fillTemplate(custom.response || '', { user });
    if (response) await sendChatMessage(response);
    addLog('system', `!${cmd}`, `${user} — custom command`);
    return;
  }


  switch (cmd) {
    case 'song':       await cmdSong(user); break;
    case 'sr':         await cmdSongRequest(user, args.join(' ')); break;
    case 'play':       await cmdMediaControl(user, 'play'); break;
    case 'pause':      await cmdMediaControl(user, 'pause'); break;
    case 'skip':       await cmdMediaControl(user, 'next'); break;
    case 'prev':       await cmdMediaControl(user, 'prev'); break;
    case 'scene':      await cmdScene(user, args.join(' ')); break;
    case 'source':     await cmdSource(user, args[0], args[1]); break;
    case 'sound':      await cmdSound(user, args.join(' ')); break;
    case 'record':     await cmdRecord(user, args[0]); break;
    case 'run':        await cmdRun(user, args[0]); break;
    case 'killswitch': await cmdKillswitch(user); break;
    case 'tts':        await cmdTTS(user, args.join(' ')); break;
  }
}

// --- Chat response sender ---
// When set, a command's chat reply is captured here instead of being sent to
// Twitch: the relay client uses this so Guard can post the reply from its own
// bot identity. Set/cleared around each relayed command (drained serially).
let replyInterceptor = null;
function setReplyInterceptor(fn) { replyInterceptor = fn; }

// `channel` defaults to our own room, so every existing caller is unchanged.
// Returns { ok, error } — the HTTP route used to report success even when Twitch
// rejected the message, which is the wrong answer for a chat client.
async function sendChatMessage(text, sender = 'auto', channel = process.env.TWITCH_CHANNEL) {
  if (!text) return { ok: false, error: 'No message' };
  if (replyInterceptor) { replyInterceptor(String(text)); return { ok: true }; }
  const clientId = getEffectiveClientId();
  const target = String(channel || '').toLowerCase();
  if (!target) return { ok: false, error: 'No channel' };

  // Determine which credentials to use based on requested sender:
  //   'broadcaster' → always use broadcaster token (TWITCH_OAUTH), send as broadcaster
  //   'bot' / 'auto' → use bot token+username if configured, else fall back to broadcaster
  const forcebroadcaster = sender === 'broadcaster';
  const hasBotCreds = !forcebroadcaster && process.env.TWITCH_BOT_OAUTH && process.env.TWITCH_BOT_USERNAME;

  const rawToken = (hasBotCreds
    ? process.env.TWITCH_BOT_OAUTH
    : (process.env.TWITCH_OAUTH || process.env.TWITCH_BOT_OAUTH || '')
  ).replace(/^oauth:/i, '');
  if (!rawToken) return { ok: false, error: 'No Twitch token' };

  try {
    // Need broadcaster ID to address the chat room, and sender ID for the bot (or broadcaster)
    const broadcasterId = await getTwitchUserId(target, rawToken);
    if (!broadcasterId) {
      addLog('system', 'chat', `Could not resolve broadcaster ID for channel "${target}"`, false);
      return { ok: false, error: `Unknown channel "${target}"` };
    }

    // Sender is the bot account if username is set and we're not forcing broadcaster
    const botUsername = hasBotCreds ? (process.env.TWITCH_BOT_USERNAME || '') : '';
    const senderId = botUsername
      ? await getTwitchUserId(botUsername, rawToken)
      : await getTwitchUserId(process.env.TWITCH_CHANNEL, rawToken);   // us, whichever room this is going to
    if (!senderId) {
      addLog('system', 'chat', `Could not resolve sender ID for bot username "${botUsername}" — is it correct?`, false);
      return { ok: false, error: `Unknown bot username "${botUsername}"` };
    }

    const chatRes = await fetch('https://api.twitch.tv/helix/chat/messages', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${rawToken}`,
        'Client-Id': clientId,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        broadcaster_id: broadcasterId,
        sender_id: senderId,
        message: text.slice(0, 500) // Twitch chat message limit
      })
    });
    if (!chatRes.ok) {
      const body = await chatRes.text().catch(() => '');
      // Helix wraps the useful part in {message}. Sub-only, follower-only,
      // slow mode and bans all land here, so the caller needs the reason.
      let reason = `${chatRes.status}`;
      try { reason = JSON.parse(body).message || reason; } catch {}
      addLog('system', 'chat', `Chat send failed in #${target}: ${reason}`, false);
      return { ok: false, error: reason };
    }
    return { ok: true };
  } catch (err) {
    addLog('system', 'chat', `Failed to send message: ${err.message}`, false);
    return { ok: false, error: err.message };
  }
}

// Fill a response template with context vars
function fillTemplate(template, vars) {
  if (!template) return '';
  return template
    // With no link, take the space or separator in front of {link} with it.
    // First, so a song title containing "{link}" is left alone.
    .replace(vars.link ? /\{link\}/g : /[\s|:,\u00b7\u2013\u2014-]*\{link\}/g, () => vars.link || '')
    .replace(/\{user\}/g, vars.user || '')
    .replace(/\{song\}/g, vars.song || '')
    .replace(/\{result\}/g, vars.result || '')
    .replace(/\{query\}/g, vars.query || '')
    .trim();
}

// --- Media control modes ---
// One adapter per mode, so the four commands that used to each carry their own
// four-branch if-chain (cmdSong, cmdMediaControl, POST /media, and the two
// polling switches) share a single lookup. Adding a mode used to mean five
// pasted copies, and they had already drifted: POST /media never handled
// Spotify at all and silently fell through to Jellyfin.
//
// nowPlaying() returns { title, artist, isPlaying } or null. control() performs
// play/pause/next/prev and throws on failure - the callers do the logging,
// since only they know whether they answer in chat or over HTTP.

async function cascadeControl(action) {
  const map = { play: 'playpause', pause: 'playpause', next: 'next', prev: 'prev' };
  const r = await cascadeFetch('/cascade/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: map[action] || action })
  });
  if (!r.ok) throw new Error(`Cascade returned ${r.status}`);
}

async function spotifyControl(action) {
  const path   = { play: '/me/player/play', pause: '/me/player/pause', next: '/me/player/next', prev: '/me/player/previous' }[action];
  const method = { play: 'PUT', pause: 'PUT', next: 'POST', prev: 'POST' }[action] || 'POST';
  if (!path) throw new Error(`Unknown action: ${action}`);
  if (!spotifyIsConfigured()) throw new Error('Spotify is not connected');
  // spotifyApiCall hands back the response without inspecting it, so an action
  // Spotify refused - 404 with no active device being much the commonest - was
  // being reported to chat as a success.
  const res = await spotifyApiCall(path, method);
  if (!res.ok) throw new Error(res.status === 404 ? 'Spotify has no active device' : `Spotify returned ${res.status}`);
}

async function jellyfinControl(action) {
  const command = { play: 'Unpause', pause: 'Pause', next: 'NextTrack', prev: 'PreviousTrack' }[action];
  if (!command) throw new Error(`Unknown action: ${action}`);
  const session = await getActiveSession();
  if (!session) throw new Error('No active session');
  await jellyfinRequest(`/Sessions/${session.Id}/Playing/${command}`, 'POST');
}

function jellyfinArt(item) {
  const base = jellyfinBaseUrl || process.env.JELLYFIN_URL;
  // Jellyfin serves item images without a token, so the overlay can load this
  // directly - no proxy route and no credential in a browser-source URL. The
  // tag busts the cache when the artwork is replaced.
  const artId = item.AlbumId || item.Id;
  const artTag = item.AlbumPrimaryImageTag || item.ImageTags?.Primary;
  return base && artId ? `${base}/Items/${artId}/Images/Primary?maxHeight=600${artTag ? `&tag=${artTag}` : ''}` : null;
}

async function jellyfinNowPlaying() {
  const session = await getActiveSession();
  const item = session?.NowPlayingItem;
  if (!item) return null;
  return {
    id:     item.Id || null,
    title:  item.Name || '',
    artist: item.Artists?.[0] || item.AlbumArtist || 'Unknown Artist',
    album:  item.Album || '',
    art: jellyfinArt(item),
    durationMs: item.RunTimeTicks ? Math.round(item.RunTimeTicks / 10000) : null,
    positionMs: session.PlayState?.PositionTicks ? Math.round(session.PlayState.PositionTicks / 10000) : null,
    isPlaying: !session.PlayState?.IsPaused,
  };
}

// The OS helper answers with one pre-joined "Artist — Title" string, because
// that is all the platform scripts can get. Split it back apart so every
// adapter returns the same shape; an em dash inside a title is why this splits
// on the first separator only.
// JXA rather than AppleScript on purpose. AppleScript resolves an app's terms
// when it compiles, so on a Mac without Spotify installed `player state` inside
// `tell application "Spotify"` was a syntax error and the whole script, Music
// half included, never ran. JXA looks them up at run time.
// ponytail: Spotify and Music only. Browsers and other players go through
// MediaRemote, which macOS 15.4+ locks to entitled processes.
const DARWIN_NOW_PLAYING_JXA = `
function run() {
  const found = [];
  for (const name of ['Spotify', 'Music']) {
    try {
      const app = Application(name);
      if (!app.running()) continue;
      const state = app.playerState();
      if (state !== 'playing' && state !== 'paused') continue;
      const t = app.currentTrack;
      let art = null;
      try { art = name === 'Spotify' ? t.artworkUrl() : null; } catch (e) {}
      found.push({
        title: t.name(), artist: t.artist(), album: t.album(), art,
        isPlaying: state === 'playing',
        // Spotify reports milliseconds, Music seconds.
        durationMs: Math.round(name === 'Spotify' ? t.duration() : t.duration() * 1000),
        positionMs: Math.round(app.playerPosition() * 1000),
      });
    } catch (e) { /* not installed, or Automation permission denied */ }
  }
  // A playing app beats one left paused in the background.
  const pick = found.find(f => f.isPlaying) || found[0];
  return pick ? JSON.stringify(pick) : '';
}`;

function darwinNowPlaying() {
  const { execFile } = require('child_process');
  return new Promise(resolve => {
    execFile('osascript', ['-l', 'JavaScript', '-e', DARWIN_NOW_PLAYING_JXA], { timeout: 5000 }, (err, stdout) => {
      try { resolve(stdout.trim() ? JSON.parse(stdout) : null); } catch { resolve(null); }
    });
  });
}

const winNowPlaying = require('./win-now-playing');
const winNowPlayingState = winNowPlaying.createState();

async function osNowPlaying() {
  if (process.platform === 'darwin') return darwinNowPlaying();
  if (process.platform === 'win32') return winNowPlaying.query(winNowPlayingState);
  const line = await getOSNowPlaying();
  if (!line) return null;
  const i = line.indexOf(' — ');
  return i === -1
    ? { title: line, artist: '', isPlaying: true }
    : { title: line.slice(i + 3), artist: line.slice(0, i), isPlaying: true };
}

// --- Cider ---
// Cider's local REST API, same idea as Cascade's control server but a documented
// first-party feature (Settings -> Connectivity -> Manage External Application
// Access). The header is `apptoken`: Cider's own docs say `apitoken`, and that
// is simply wrong - verified against a running Cider, apptoken returns 200 and
// apitoken 403.
const CIDER_HOST = 'http://127.0.0.1:10767';
const CIDER_API = `${CIDER_HOST}/api/v1`;

/** Cider's config, where the tokens generated in its UI are stored. */
/**
 * Where Cider keeps spa-config.yml, per platform, newest-install-shape first.
 *
 * Windows does not use the sh.cider.genten name at all. Older builds used
 * C2Windows; the current Store build (CiderCollective) uses sh.cider.dotnet. An
 * MSIX or Store install adds a second layer, because a packaged app's writes to
 * %APPDATA% are redirected into its own LocalCache sandbox.
 *
 * Deliberately exact paths, never a scan of %LOCALAPPDATA%\Packages. Walking other
 * applications' directories looking for credential-shaped files is the literal
 * behaviour of info-stealer malware, and endpoint protection flags the shape rather
 * than the intent. If Cider ever changes its package identity this stops resolving
 * and the user sets CIDER_TOKEN by hand, which is a better failure than shipping
 * something that reads like a credential harvester.
 */
function ciderConfigPaths() {
  const os = require('os'), path = require('path');
  const file = 'spa-config.yml';
  if (process.platform === 'darwin') {
    // Cider 4.1 moved to `cider`. Tried first: the old file can hold a stale token.
    return ['cider', 'sh.cider.genten'].map(dir => path.join(os.homedir(), 'Library', 'Application Support', dir, file));
  }
  if (process.platform === 'win32') {
    const roaming = process.env.APPDATA || '';
    const local   = process.env.LOCALAPPDATA || '';
    const msixPkg = '27554FireDevElijahKlauman.CiderEA_270bejk4xgzqp';
    // The current Store build, as found on a real install: a different package
    // identity and a different folder name (sh.cider.dotnet, not C2Windows).
    const collectivePkg = 'CiderCollective.Cider_a6qxe093bx5xj';
    return [
      local   && path.join(local, 'Packages', collectivePkg, 'LocalCache', 'Roaming', 'sh.cider.dotnet', file),
      // Unpackaged install of that same build. Inferred from the folder name, not seen.
      roaming && path.join(roaming, 'sh.cider.dotnet', file),
      roaming && path.join(roaming, 'C2Windows', file),
      local   && path.join(local, 'Packages', msixPkg, 'LocalCache', 'Roaming', 'C2Windows', file),
    ].filter(Boolean);
  }
  return [path.join(os.homedir(), '.config', 'sh.cider.genten', file)];
}

/**
 * An app token for Cider, preferring an explicitly configured one.
 *
 * The fallback scrapes the first token out of Cider's YAML rather than pulling
 * in a YAML parser for one field. Re-read each call so generating a token in
 * Cider does not need a Crosscurrent restart.
 */
let ciderTokenCache = { path: '', mtimeMs: 0, token: '' };

function ciderToken() {
  if (process.env.CIDER_TOKEN) return process.env.CIDER_TOKEN;
  for (const file of ciderConfigPaths()) {
    try {
      // Keyed on mtime so a token generated in Cider is picked up without a Crosscurrent
      // restart, the original reason this was re-read every call, without actually
      // re-reading another application's config on every now-playing poll.
      const { mtimeMs } = fs.statSync(file);
      if (ciderTokenCache.path === file && ciderTokenCache.mtimeMs === mtimeMs) {
        if (ciderTokenCache.token) return ciderTokenCache.token;
        continue;
      }
      const raw = fs.readFileSync(file, 'utf8');
      const block = raw.slice(raw.indexOf('apiTokens:'));
      const token = block.match(/token:\s*(\S+)/)?.[1] || '';
      ciderTokenCache = { path: file, mtimeMs, token };
      if (token) return token;
    } catch { /* not this one, try the next */ }
  }
  return '';
}

function ciderIsConfigured() { return !!ciderToken(); }

async function ciderFetch(path, method = 'GET', body = null) {
  const token = ciderToken();
  if (!token) throw new Error('No Cider app token (Settings \u2192 Connectivity \u2192 Manage External Application Access)');
  const headers = { apptoken: token };
  if (body) headers['Content-Type'] = 'application/json';
  // Paths are v1 unless they say otherwise; only queue ordering needs v2.
  const url = path.startsWith('/api/') ? CIDER_HOST + path : CIDER_API + path;
  const r = await fetch(url, {
    method, signal: AbortSignal.timeout(6000), headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw Object.assign(new Error(r.status === 403 ? 'Cider rejected the app token' : `Cider returned ${r.status}`), { status: r.status });
  return r;
}

async function ciderControl(action) {
  // Cider has real play and pause, so these do not collapse into a toggle the
  // way Cascade's do - !play on an already-playing track is a no-op, not a stop.
  const path = { play: '/playback/play', pause: '/playback/pause', next: '/playback/next', prev: '/playback/previous' }[action];
  if (!path) throw new Error(`Unknown action: ${action}`);
  await ciderFetch(path, 'POST');
}

/**
 * Apple Music artwork URLs can carry {w}/{h} placeholders, which 404 unless
 * substituted. Cider resolves them itself before reporting a track - verified
 * against a live queue - so this is usually a no-op, kept for the sources that
 * hand them over raw.
 */
function ciderArtUrl(url) {
  return typeof url === 'string' ? url.replace(/\{w\}/g, '600').replace(/\{h\}/g, '600') : null;
}

async function ciderNowPlaying() {
  try {
    const [npRes, playRes] = await Promise.all([
      ciderFetch('/playback/now-playing'),
      ciderFetch('/playback/is-playing').catch(() => null),
    ]);
    const info = (await npRes.json())?.info;
    // Verified against a running Cider: the envelope is { status, info }, and
    // with nothing loaded `info` carries only shuffle/repeat/library flags and
    // no track at all - which is what a missing name means here.
    if (!info?.name) return null;
    const isPlaying = playRes ? (await playRes.json())?.is_playing ?? true : true;
    return {
      id:     catalogId(info.playParams),
      url:    webLink(info.url),
      title:  info.name,
      artist: info.artistName || '',
      album:  info.albumName || '',
      art:    ciderArtUrl(info.artwork?.url),
      durationMs: info.durationInMillis ?? null,
      // Cider reports elapsed time in seconds, unlike every other field here.
      positionMs: info.currentPlaybackTime != null ? Math.round(info.currentPlaybackTime * 1000) : null,
      isPlaying,
    };
  } catch { return null; }
}

// --- Song request backends ---
// search(query, limit) resolves to a list of { id, type, name, artist, album,
// explicit }, best match first; queueNext(item, ahead) puts one of them next in the
// player, behind the requests in `ahead` if the player can do that. songType is the
// `type` of its songs, and takes() how it queues them: see nextToSend.
// A mode without both simply cannot take song requests, and says so rather than
// dropping every request into the wishlist. A search that could not run throws.

async function jellyfinSearch(query, limit = 1) {
  await requireJellyfin();
  const items = await searchTwice(query, async term =>
    (await jellyfinRequest(searchPath(term, { userId: jellyfinUserId, limit })))?.Items || []);
  return items.map(item => ({
    id: item.Id, type: 'jellyfin',
    name: item.Name || '',
    artist: item.Artists?.[0] || item.AlbumArtist || '',
    album: item.Album || '',
    durationMs: item.RunTimeTicks ? Math.round(item.RunTimeTicks / 10000) : null,
    art: proxyArt(jellyfinArt(item)),
    // Jellyfin has no reliable explicit flag on audio, so nothing to filter on.
    explicit: false,
  }));
}

async function jellyfinQueueNext(item) {
  const session = await getControllableSession();
  if (!session) throw new Error('Jellyfin sees no player to send it to');
  await jellyfinRequest(`/Sessions/${session.Id}/Playing?playCommand=PlayNext&itemIds=${item.id}`, 'POST');
}

/** Apple Music catalog search, through Cider's passthrough to the user's own
 *  subscription. Cider exposes no search of its own; run-v3 forwards a raw
 *  Apple Music API path. */
async function ciderSearch(query, limit = 1) {
  const songs = await findSongs({
    query, limit, storefront: process.env.CIDER_STOREFRONT || 'us',
    run: async path => (await ciderFetch('/amapi/run-v3', 'POST', { path })).json().catch(() => null),
    // The dashboard's box searches on every pause in typing, which would fill the log.
    onRetry: (term, why) => { if (limit === 1) addLog('system', 'cider', `"${query}": ${why}. Searching for "${term}" instead`); },
  });
  return songs.map(({ id, attributes: a = {} }) => ({
    id, type: 'songs',
    name: a.name || '',
    artist: a.artistName || '',
    album: a.albumName || '',
    durationMs: a.durationInMillis ?? null,
    art: proxyArt(ciderArtUrl(a.artwork?.url)),
    explicit: a.contentRating === 'explicit',
  }));
}

let ciderHasQueueApi = true;
async function ciderQueueNext(item, ahead) {
  const err = await queueBehindWaiting({
    id: item.id,
    waiting: ahead.filter(e => e.sent && e.id !== queuePlayingId).map(e => e.resolvedItem.id),
    // Schema is { type, id } - both required strings, per the endpoint's own
    // validation error.
    add: () => ciderFetch('/playback/play-next', 'POST', { type: item.type || 'songs', id: item.id }),
    api: async (path, method, body) => {
      const r = await ciderFetch(path, method, body);
      return method === 'POST' ? null : r.json();
    },
  });
  // 404 is a Cider from before /api/v2. From here on it gets one request at a time.
  if (err?.status === 404) ciderHasQueueApi = false;
  else if (err) addLog('system', 'cider', `Queued to play next, but could not put it behind earlier requests: ${err.message}`, false);
}

async function spotifySearch(query, limit = 1) {
  if (!spotifyIsConfigured()) throw new Error('Spotify is not connected');
  // Spotify refuses more than 10 for apps in its development mode.
  const res = await spotifyApiCall(`/search?q=${encodeURIComponent(query)}&type=track&limit=${Math.min(limit, 10)}`);
  if (!res.ok) throw new Error(`Spotify returned ${res.status}`);
  return ((await res.json())?.tracks?.items || []).map(t => ({
    id: t.uri, type: 'track',
    name: t.name || '',
    artist: t.artists?.map(a => a.name).join(', ') || '',
    album: t.album?.name || '',
    durationMs: t.duration_ms ?? null,
    art: proxyArt(t.album?.images?.[0]?.url),
    explicit: !!t.explicit,
  }));
}

async function spotifyQueueNext(item) {
  // Spotify has no "play next" - add-to-queue appends after the current track,
  // which is the closest thing it offers.
  const res = await spotifyApiCall(`/me/player/queue?uri=${encodeURIComponent(item.id)}`, 'POST');
  if (!res.ok) throw new Error(res.status === 404 ? 'Spotify has no active device' : `Spotify returned ${res.status}`);
}

// probe throws when the player is not reachable. It drives the statusbar's
// Media dot, so it has to be cheap: it runs every 30 seconds.
const MEDIA_MODES = {
  cascade:  { label: 'Cascade',        nowPlaying: cascadeGetNowPlaying,  control: cascadeControl,
              search: jellyfinSearch, queueNext: jellyfinQueueNext, songType: 'jellyfin', takes: () => 'next',
              probe: cascadeProbe },
  spotify:  { label: 'Spotify',        nowPlaying: spotifyGetCurrentTrack, control: spotifyControl, available: spotifyIsConfigured,
              search: spotifySearch,  queueNext: spotifyQueueNext, songType: 'track', takes: () => 'last',
              probe: async () => {
                if (!spotifyIsConfigured()) throw new Error('Spotify is not connected');
                const r = await spotifyApiCall('/me');
                if (!r.ok) throw new Error(`Spotify returned ${r.status}`);
              } },
  jellyfin: { label: 'Jellyfin',       nowPlaying: jellyfinNowPlaying,    control: jellyfinControl,
              search: jellyfinSearch, queueNext: jellyfinQueueNext, songType: 'jellyfin', takes: () => 'next',
              probe: () => jellyfinRequest('/System/Info/Public') },
  cider:    { label: 'Cider',          nowPlaying: ciderNowPlaying,       control: ciderControl,   available: ciderIsConfigured,
              search: ciderSearch,    queueNext: ciderQueueNext, songType: 'songs', takes: () => ciderHasQueueApi ? 'any' : 'next',
              probe: () => ciderFetch('/playback/active') },
  // ponytail: no probe, OS keys have nothing to connect to so they always read as connected.
  // A missing playerctl/xdotool on Linux only shows up when a command runs.
  os:       { label: 'OS media keys',  nowPlaying: osNowPlaying,          control: sendOSMediaKey },
};

/** The configured mode, falling back to 'os' for an unset or unknown value. */
function mediaMode() {
  const m = process.env.MEDIA_CONTROL_MODE;
  return MEDIA_MODES[m] ? m : 'os';
}

function mediaAdapter() {
  return MEDIA_MODES[mediaMode()];
}

/** Probe whichever player is selected and flip the Media status dot on a change. */
async function checkMediaConnection() {
  const mode = mediaMode();
  const { label, probe } = MEDIA_MODES[mode];
  let connected = true;
  try { if (probe) await probe(); } catch { connected = false; }
  // The mode changed mid-probe, so this answer is about a player no longer selected.
  if (mediaMode() !== mode) return;
  state.media.lastChecked = new Date().toISOString();
  if (state.media.connected === connected) return;
  state.media.connected = connected;
  broadcast({ event: 'status', service: 'media', connected, paused: false });
  addLog('jellyfin', connected ? 'connect' : 'disconnect', `${label} ${connected ? 'reachable' : 'unreachable'}`, connected);
}

checkMediaConnection();
setInterval(checkMediaConnection, 30000);

/** "Artist — Title", or null. Shared by !song, the pollers and the overlay. */
function formatTrack(track) {
  if (!track?.title) return null;
  return track.artist ? `${track.artist} — ${track.title}` : track.title;
}

// --- Command implementations ---

// A command that fails logs it and, until now, said nothing in chat - so from
// chat's side a misconfigured command was indistinguishable from a working one
// that had nothing to say. Whoever ran it deserves to know it did not work.
// { until, cooldown } per command name.
const cmdWarn = new Map();
const CMD_WARN_BASE_MS = 20_000;
const CMD_WARN_MAX_MS  = 5 * 60_000;

/**
 * Report a failed command: to the log always, and to chat on a cooldown.
 *
 * The cooldown escalates. A broken command is an invitation to spam it, and a
 * bot that answers every invocation is both a self-inflicted timeout and a way
 * for chat to make it shout on demand. So each attempt that arrives while the
 * warning is still cooling down doubles the wait, up to five minutes; a quiet
 * spell decays it back to the base.
 */
function cmdFailed(source, cmd, user, reason) {
  addLog(source, `!${cmd}`, user ? `${user} — ${reason}` : reason, false);
  if (!user) return;

  const now = Date.now();
  const st = cmdWarn.get(cmd) || { until: 0, cooldown: CMD_WARN_BASE_MS };

  if (now < st.until) {
    // Still cooling down and they tried again: that is the abuse case, so back
    // further off rather than just staying quiet.
    st.cooldown = Math.min(st.cooldown * 2, CMD_WARN_MAX_MS);
    st.until = now + st.cooldown;
    cmdWarn.set(cmd, st);
    return;
  }
  // Quiet for a full cooldown past expiry - treat it as a fresh incident.
  if (now > st.until + st.cooldown) st.cooldown = CMD_WARN_BASE_MS;
  st.until = now + st.cooldown;
  cmdWarn.set(cmd, st);

  // Deliberately not a configurable template: this fires when the setup is
  // wrong, which is exactly when a user-edited response is least trustworthy.
  // The reason is whatever the underlying failure said, which for an exec or a
  // fetch is a multi-line error carrying local paths, hostnames and script
  // source. The log above keeps all of it; chat is public, so it gets a short
  // single line.
  const brief = String(reason).replace(/\s+/g, ' ').trim().slice(0, 100);
  sendChatMessage(`@${user} — I couldn't run "!${cmd}" (${brief}). Is it set up right?`).catch(() => {});
}


async function cmdSong(user) {
  const { label, nowPlaying } = mediaAdapter();
  try {
    const track = await nowPlaying();
    const song = formatTrack(track);
    if (!song) {
      addLog('system', '!song', `${user} — nothing playing`);
      await sendChatMessage(`@${user} — Nothing is playing right now.`);
      return;
    }
    addLog('system', '!song', `${user} → ${song} [${label}]`);
    const tmpl = state.commands.song?.response;
    if (tmpl) await sendChatMessage(fillTemplate(tmpl, { user, song, link: webLink(track.url) }));
  } catch (err) { cmdFailed('system', 'song', user, err.message); }
}
async function cmdSongRequest(user, query) {
  if (!query) return;
  await handleSongRequest(user, query, 'chat');
}

async function cmdMediaControl(user, action) {
  const { label, control } = mediaAdapter();
  const resultMap = { play: '\u25b6\ufe0f Resumed', pause: '\u23f8 Paused', next: '\u23ed Skipped to next', prev: '\u23ee Back to previous' };
  const tmpl = state.commands[action]?.response;
  try {
    await control(action);
    addLog('system', `!${action}`, `${user} \u2192 ${label}`);
    if (tmpl) await sendChatMessage(fillTemplate(tmpl, { user, result: resultMap[action] || '\u25b6\ufe0f Done' }));
  } catch (err) { cmdFailed('system', action, user, `${label}: ${err.message}`); }
}
async function cmdScene(user, scene) {
  if (!state.obs.connected) { cmdFailed('obs', 'scene', user, 'OBS is not connected'); return; }
  if (!scene) {
    // No argument — list available scenes
    try {
      const { scenes, currentProgramSceneName } = await obs.call('GetSceneList');
      const names = scenes.map(s => s.sceneName === currentProgramSceneName ? `[${s.sceneName}]` : s.sceneName).reverse();
      await sendChatMessage(`Scenes: ${names.join(', ')} — use !scene <name>`);
      addLog('obs', '!scene', `${user} — listed scenes`);
    } catch (err) { addLog('obs', '!scene', err.message, false); }
    return;
  }
  try { await obs.call('SetCurrentProgramScene', { sceneName: scene }); addLog('obs', '!scene', `${user} → ${scene}`); }
  catch (err) { cmdFailed('obs', 'scene', user, err.message); }
}

async function cmdSource(user, source, onoff) {
  if (!state.obs.connected) { cmdFailed('obs', 'source', user, 'OBS is not connected'); return; }
  if (!source) {
    // No argument — list sources in the current scene
    try {
      const { currentProgramSceneName } = await obs.call('GetSceneList');
      const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: currentProgramSceneName });
      const names = sceneItems.map(i => `${i.sourceName}(${i.sceneItemEnabled ? 'on' : 'off'})`);
      await sendChatMessage(`Sources in "${currentProgramSceneName}": ${names.join(', ')} — use !source <name> on|off`);
      addLog('obs', '!source', `${user} — listed sources`);
    } catch (err) { cmdFailed('obs', 'source', user, err.message); }
    return;
  }
  const visible = onoff?.toLowerCase() !== 'off';
  try {
    const { scenes } = await obs.call('GetSceneList');
    for (const scene of scenes) {
      const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene.sceneName });
      const item = sceneItems.find(i => i.sourceName === source);
      if (item) {
        await obs.call('SetSceneItemEnabled', { sceneName: scene.sceneName, sceneItemId: item.sceneItemId, sceneItemEnabled: visible });
        addLog('obs', '!source', `${user} → ${source} ${visible ? 'on' : 'off'}`);
        return;
      }
    }
    addLog('obs', '!source', `Source not found: ${source}`, false);
    await sendChatMessage(`@${user} Source "${source}" not found. Use !source to list available sources.`);
  } catch (err) { cmdFailed('obs', 'source', user, err.message); }
}

async function cmdSound(user, sound) {
  if (!featureOn('AUDIO_ENABLED')) return;
  if (!sound) return;
  const fs = require('fs'), path = require('path');
  if (sound.startsWith('http://') || sound.startsWith('https://')) {
    broadcast({ event: 'play_sound', url: sound });
    addLog('sound', '!sound', `${user} → ${sound}`);
    return;
  }
  // Absolute path support — works in Electron via file:// URL
  if (path.isAbsolute(sound)) {
    if (!fs.existsSync(sound)) { addLog('sound', '!sound', `File not found: ${sound}`, false); return; }
    const fileUrl = 'file:///' + sound.replace(/\\/g, '/').replace(/^\//, '');
    broadcast({ event: 'play_sound', url: fileUrl });
    addLog('sound', '!sound', `${user} → ${sound}`);
    return;
  }
  const ext = ['mp3','wav','ogg','flac'].find(e => fs.existsSync(path.join(SOUNDS_DIR, `${sound}.${e}`)));
  if (!ext) { addLog('sound', '!sound', `File not found: ${sound}`, false); return; }
  broadcast({ event: 'play_sound', url: `/sounds/${sound}.${ext}` });
  addLog('sound', '!sound', `${user} → ${sound}.${ext}`);
}

async function cmdRecord(user, action) {
  if (!state.obs.connected) { cmdFailed('obs', 'record', user, 'OBS is not connected'); return; }
  try {
    if (action === 'start') { await obs.call('StartRecord'); addLog('obs', '!record', `${user} → started`); }
    else if (action === 'stop') { await obs.call('StopRecord'); addLog('obs', '!record', `${user} → stopped`); }
    else addLog('obs', '!record', `${user} — unknown action: ${action}`, false);
  } catch (err) { cmdFailed('obs', 'record', user, err.message); }
}

async function cmdRun(user, scriptUrl) {
  if (!scriptUrl) return;
  if (!scriptUrl.startsWith('http://') && !scriptUrl.startsWith('https://')) {
    addLog('system', '!run', `${user} — invalid URL`, false); return;
  }
  // Was: skip the check entirely when the allowlist is empty. That made an
  // unconfigured !run fetch and execute any URL a broadcaster pasted. Empty now
  // means nothing is allowed, which is what the event-trigger path always did.
  const allowlist = parseAllowlist(process.env.SCRIPT_ALLOWLIST);
  if (!allowlist.length) {
    addLog('system', '!run', `${user} — blocked: no domains in the script allowlist`, false); return;
  }
  if (!hostAllowed(scriptUrl, allowlist)) {
    addLog('system', '!run', `${user} — blocked domain: ${scriptUrl}`, false); return;
  }
  try {
    const fetchRes = await fetch(scriptUrl);
    if (!fetchRes.ok) throw new Error(`HTTP ${fetchRes.status}`);
    const scriptContent = await fetchRes.text();
    const ext = scriptUrl.split('?')[0].split('.').pop().toLowerCase();
    const platform = require('os').platform();
    const tmpFile = require('path').join(require('os').tmpdir(), `crosscurrent_script_${Date.now()}.${ext}`);
    require('fs').writeFileSync(tmpFile, scriptContent);
    const { exec } = require('child_process');
    let command;
    if (ext === 'sh' && platform !== 'win32') command = `bash "${tmpFile}"`;
    else if (ext === 'ps1' && platform === 'win32') command = `powershell -ExecutionPolicy Bypass -File "${tmpFile}"`;
    else if (ext === 'bat' && platform === 'win32') command = `cmd /c "${tmpFile}"`;
    else { require('fs').unlinkSync(tmpFile); addLog('system', '!run', `Unsupported on ${platform}`, false); return; }
    addLog('system', '!run', `${user} → running ${ext.toUpperCase()}`);
    exec(command, (err) => {
      try { require('fs').unlinkSync(tmpFile); } catch {}
      if (err) addLog('system', '!run', `Script failed: ${err.message}`, false);
      else addLog('system', '!run', 'Script completed');
    });
  } catch (err) { addLog('system', '!run', err.message, false); }
}

async function cmdKillswitch(user) {
  if (!state.obs.connected) { cmdFailed('obs', 'killswitch', user, 'OBS is not connected'); return; }
  try {
    await obs.call('StopStream'); addLog('obs', '!killswitch', `${user} → stream stopped`);
    try { await obs.call('StopRecord'); addLog('obs', '!killswitch', 'Recording stopped'); } catch {}
  } catch (err) { addLog('obs', '!killswitch', err.message, false); }
}

async function cmdTTS(user, text) {
  if (process.env.TTS_ENABLED !== 'true') return;
  if (!text) return;
  speakTTS(text);
  addLog('system', '!tts', `${user}: ${text}`);
}

// Always on and checked before any permission, so it needs its own floor: without
// one, anyone in chat can make the broadcaster's account post this as fast as
// they can type. 30s matches Guard's cooldown on the same command, so the two
// stay in step when Guard is the one relaying it.
const INFO_COOLDOWN_MS = 30_000;
let infoReadyAt = 0;

async function cmdInfo() {
  const now = Date.now();
  if (now < infoReadyAt) return;
  infoReadyAt = now + INFO_COOLDOWN_MS;

  const { version } = require('./package.json');
  await sendChatMessage(`Crosscurrent v${version} | https://github.com/Cha0s1nc/cha0s-stream`);
  addLog('system', '!info', `Sent app info (v${version})`);
}

// --- Alert trigger ---
async function triggerAlert(alertData) {
  const mode = process.env.ALERT_MODE || 'browser_source';
  if (mode === 'disabled') return;

  // Play alert sound if one is configured for this type
  const alertCfg = getAlertCustomConfig() || ALERT_CUSTOM_DEFAULTS;
  const alertTypeCfg = alertCfg.types?.[alertData.type];
  if (alertTypeCfg?.sound && alertTypeCfg.sound.trim()) {
    await cmdSound('alert', alertTypeCfg.sound.trim()).catch(() => {});
  }

  // Browser Source mode: push event to WebSocket clients — alerts.html picks it up
  if (mode === 'browser_source' || mode === 'both') {
    broadcast({ event: 'alert', ...alertData });
  }

  // OBS WebSocket mode: flash a named source on/off for a configurable duration
  if ((mode === 'obs_websocket' || mode === 'both') && state.obs.connected) {
    const sourceName = (process.env.ALERT_OBS_SOURCE || '').trim();
    const duration = parseInt(process.env.ALERT_OBS_DURATION) || 5000;
    if (!sourceName) return;

    try {
      const { scenes } = await obs.call('GetSceneList');
      for (const scene of scenes) {
        const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene.sceneName });
        const item = sceneItems.find(i => i.sourceName === sourceName);
        if (item) {
          // Show the source
          await obs.call('SetSceneItemEnabled', {
            sceneName: scene.sceneName, sceneItemId: item.sceneItemId, sceneItemEnabled: true
          });
          // Clear any existing hide-timer for this source so rapid alerts extend the display
          if (obsAlertTimers.has(sourceName)) clearTimeout(obsAlertTimers.get(sourceName));
          const timer = setTimeout(async () => {
            obsAlertTimers.delete(sourceName);
            try {
              await obs.call('SetSceneItemEnabled', {
                sceneName: scene.sceneName, sceneItemId: item.sceneItemId, sceneItemEnabled: false
              });
            } catch {}
          }, duration);
          obsAlertTimers.set(sourceName, timer);
          break;
        }
      }
    } catch (err) {
      addLog('obs', 'alert', `Source flash failed: ${err.message}`, false);
    }
  }
}

// --- Redeem handler ---
async function handleRedeem(redeemTitle, user, input) {
  pluginEvents.emit('redeem', { title: redeemTitle, user, input });
  const action = state.redeemActions[redeemTitle];
  if (!action) {
    const srMode = process.env.SONG_REQUEST_MODE || 'chat';
    const srRedeemName = process.env.SONG_REQUEST_REDEEM_NAME || '';
    if (srMode === 'channel_points' && srRedeemName && redeemTitle === srRedeemName) {
      await handleSongRequest(user, input, 'redeem');
    }
    return;
  }
  try {
    if (action.type === 'script') await cmdRun(user, action.script);
    else if (action.type === 'sound') await cmdSound(user, action.sound);
    else if (action.type === 'scene') await cmdScene(user, action.scene);
    else if (action.type === 'source') await cmdSource(user, action.source, action.visible !== false ? 'on' : 'off');
  } catch (err) { addLog('system', `redeem:${redeemTitle}`, `Action failed: ${err.message}`, false); }
}

// --- Song request handler ---
// --- Song request filtering ---
// Blocked artists and songs are matched case-insensitively as substrings, so
// "kanye" catches "Kanye West" without anyone maintaining exact spellings. That
// also means a short entry can over-match: "war" would block "Warpaint". The
// settings copy says so.
const SR_FILTER_DEFAULTS = { blockedArtists: [], blockedSongs: [], allowExplicit: true };

function getSongRequestFilters() {
  try {
    const raw = process.env.SONG_REQUEST_FILTERS;
    if (raw) return { ...SR_FILTER_DEFAULTS, ...JSON.parse(raw) };
  } catch {}
  return { ...SR_FILTER_DEFAULTS };
}

/** Why this request is refused, or null to allow it. */
function songRequestBlockedReason(item) {
  const f = getSongRequestFilters();
  if (!f.allowExplicit && item.explicit) return 'it is marked explicit';
  const artist = (item.artist || '').toLowerCase();
  const name   = (item.name   || '').toLowerCase();
  const hit = (list, hay) => (Array.isArray(list) ? list : [])
    .map(v => String(v).trim().toLowerCase()).filter(Boolean)
    .find(v => hay.includes(v));
  const badArtist = hit(f.blockedArtists, artist);
  if (badArtist) return `"${badArtist}" is on the blocked artists list`;
  const badSong = hit(f.blockedSongs, name);
  if (badSong) return `"${badSong}" is on the blocked songs list`;
  return null;
}

/** 'approve' (default) holds requests for a mod; 'open' queues them straight. */
function songRequestMode() {
  return process.env.SONG_REQUEST_APPROVAL === 'open' ? 'open' : 'approve';
}

async function handleSongRequest(user, query, source) {
  if (!query || process.env.SONG_REQUEST_ENABLED === 'false') return;
  const asked = requestStamp(); // before the search, so a slow one does not cost anybody their place
  const { label, search, queueNext } = mediaAdapter();
  const tmpl = state.commands.sr?.response;
  const reply = async (result) => { if (tmpl) await sendChatMessage(fillTemplate(tmpl, { user, query, result })); };
  addLog('system', '!sr', `${user} requested: ${query}`);

  // OS media keys can drive a player but cannot search one, so say that rather
  // than wishlisting every request as "not found".
  if (!search || !queueNext) {
    addLog('system', '!sr', `${label} cannot take song requests`, false);
    await reply(`song requests aren't available in ${label} mode.`);
    return;
  }

  let item = null;
  try {
    [item = null] = await search(query);
  } catch (err) {
    addLog('system', '!sr', `${label}: ${err.message}`, false);
    await reply(`I couldn't search ${label} (${err.message}).`);
    return;
  }

  if (!item) {
    const entry = { ...asked, id: asked.id.replace('req', 'wish'), user, query };
    state.wishlist.unshift(entry);
    if (state.wishlist.length > 200) state.wishlist.pop();
    broadcast({ event: 'wishlist_add', entry });
    addLog('system', '!sr', `"${query}" not found — added to wishlist`, false);
    await reply(`"${query}" wasn't found — added to the wishlist!`);
    return;
  }

  // Filters run on the resolved track, not the raw query: someone asking for
  // "that one song" should still be caught by the artist it resolves to.
  const blocked = songRequestBlockedReason(item);
  if (blocked) {
    addLog('system', '!sr', `Blocked: ${item.artist} — ${item.name} (${blocked})`, false);
    await reply(`"${item.artist} — ${item.name}" can't be requested: ${blocked}.`);
    return;
  }

  const track = `${item.artist} — ${item.name}`;
  const entry = { ...asked, user, query, source, resolvedItem: item, status: 'pending' };
  addInOrder(state.queue, entry);
  if (songRequestMode() === 'open') {
    try {
      await inTurn(() => placeRequest(entry));
      broadcast({ event: 'queue_add', entry });
      addLog('system', '!sr', `Queued (open): ${track}`);
      await reply(`"${track}" added to the queue!`);
    } catch (err) {
      state.queue = state.queue.filter(e => e !== entry);
      saveRequests();
      addLog('system', '!sr', `Queue failed: ${err.message}`, false);
      await reply(`I found "${track}" but couldn't queue it (${err.message}).`);
    }
    return;
  }

  broadcast({ event: 'queue_add', entry });
  addLog('system', '!sr', `Pending approval: ${track}`);
  await reply(`"${track}" is waiting for a mod to approve it.`);
}

// --- Service reconnect ---
app.post('/api/reconnect/:service', (req, res) => {
  const { service } = req.params;
  if (service === 'obs') {
    state.obs.paused = false;
    state.obs.failCount = 0;
    connectOBS();
  } else if (service === 'media') {
    checkMediaConnection(); // triggers an immediate check outside the 30s cycle
  } else if (service === 'twitch') {
    state.twitch.paused = false;
    twitchReconnectAttempts = 0;
    twitchAuthFailed = false;
    connectTwitchEventSub();
  } else {
    return res.status(400).json({ error: 'Unknown service' });
  }
  res.json({ ok: true });
});

// Frontend can't hit Cascade's control server directly anymore (it now requires
// the token file only the backend can read), so proxy the presence check through here.
// Same shape as the Cascade check below: the browser cannot read Cider's token
// file, so the presence probe is proxied through here.
// Artwork proxy.
//
// The overlay reads the cover's pixels on a canvas to pick its accent colour,
// and a cross-origin image taints the canvas so those pixels cannot be read at
// all. Serving art from our own origin sidesteps that, and keeps the Jellyfin
// address out of a browser-source URL as a side effect.
//
// Origin-restricted rather than open: this happily fetches whatever it is
// given, and an open fetcher bound to localhost is worth closing even when only
// local pages can reach it.
const ART_HOST_ALLOWLIST = [
  'i.scdn.co', 'mosaic.scdn.co', 'image-cdn-ak.spotifycdn.com', 'image-cdn-fa.spotifycdn.com', // Spotify
  'is1-ssl.mzstatic.com', 'is2-ssl.mzstatic.com', 'is3-ssl.mzstatic.com',
  'is4-ssl.mzstatic.com', 'is5-ssl.mzstatic.com', 'a1.mzstatic.com',                            // Apple Music / Cider
];

function artUrlAllowed(target) {
  // Whichever Jellyfin we are actually pointed at, however it is addressed.
  const base = jellyfinBaseUrl || process.env.JELLYFIN_URL;
  if (base) {
    try { if (new URL(base).host === target.host) return true; } catch {}
  }
  return ART_HOST_ALLOWLIST.includes(target.host);
}

// The current Windows media thumbnail, held in memory by win-now-playing.js.
app.get('/api/art/os', (req, res) => {
  if (!winNowPlayingState.art) return res.status(404).end();
  res.set('Content-Type', winNowPlayingState.type);
  res.set('Cache-Control', 'no-store');
  res.send(winNowPlayingState.art);
});

app.get('/api/art', async (req, res) => {
  let target;
  try { target = new URL(req.query.u || ''); } catch { return res.status(400).end(); }
  if (!/^https?:$/.test(target.protocol)) return res.status(400).end();
  if (!artUrlAllowed(target)) return res.status(403).end();
  try {
    const r = await fetch(target, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return res.status(502).end();
    const type = r.headers.get('content-type') || '';
    if (!type.startsWith('image/')) return res.status(415).end();
    res.set('Content-Type', type);
    // Art for a given item does not change, and the overlay re-requests it on
    // every track change.
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch { res.status(504).end(); }
});

// Running and authorised are separate questions. This used to answer "running"
// only when a call with the app token worked, so a Cider that was open but whose
// token Stream could not find looked exactly like no Cider at all. The page hides
// the Cider button until it sees Cider running, and the token override field only
// shows in Cider mode: missing the token automatically (easy on Windows, where
// Cider's config lives in one of several places) locked the way to fix it.
app.get('/api/cider/status', async (req, res) => {
  const token = ciderToken();
  try {
    const r = await fetch(`${CIDER_API}/playback/active`, {
      headers: token ? { apptoken: token } : {},
      signal: AbortSignal.timeout(1500),
    });
    // Any HTTP answer on Cider's port means Cider is up; only a good one means the
    // token works.
    res.json({ running: true, authorized: r.ok });
  } catch {
    res.json({ running: false, authorized: false });
  }
});

// Cider 4.1 can hand out its own token: it asks the user in a popup and this
// request waits for the answer, up to 100 seconds. The token stays on this side.
const CIDER_SCOPES = ['playback', 'queue', 'library'];

app.post('/api/cider/connect', async (req, res) => {
  const fail = error => res.json({ ok: false, error });
  let r, body;
  try {
    r = await fetch(`${CIDER_HOST}/api/v2/auth/request`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_name: 'Crosscurrent', scopes: CIDER_SCOPES }),
      signal: AbortSignal.timeout(110_000),
    });
    body = await r.json().catch(() => null);
  } catch (err) {
    return fail(err.name === 'TimeoutError' ? connectError(408) : 'Cider is not running on this computer. Open it and try again.');
  }
  if (!r.ok) return fail(connectError(r.status, body?.error?.code, r.headers.get('retry-after')));
  const { token, scopes } = body?.data || {};
  if (!token) return fail('Cider approved it but sent no token. Try again.');
  process.env.CIDER_TOKEN = token;
  persistSettings();
  addLog('system', 'cider', 'Connected to Cider');
  checkMediaConnection();
  if (mediaMode() === 'cider') nowPlayingStartPolling();
  // The popup lets the user untick things, so say what will not work.
  res.json({ ok: true, missing: CIDER_SCOPES.filter(s => !(scopes || []).includes(s)) });
});

app.get('/api/cascade/status', async (req, res) => {
  try {
    await cascadeProbe();
    res.json({ running: true });
  } catch { res.json({ running: false }); }
});

// --- HTTP Routes (kept for external compat) ---
app.post('/media', async (req, res) => {
  const { action } = req.body;
  const { nowPlaying, control } = mediaAdapter();

  if (action === 'song') {
    try {
      const song = formatTrack(await nowPlaying());
      return res.json(song ? { song } : { nothing: true });
    } catch (err) { return res.status(500).json({ error: err.message }); }
  }

  if (!['play', 'pause', 'next', 'prev'].includes(action)) {
    return res.status(400).json({ error: `Unknown action: ${action}` });
  }
  try { await control(action); return res.json({ ok: true }); }
  catch (err) { return res.status(503).json({ error: err.message }); }
});
app.post('/sound', async (req, res) => {
  await cmdSound('http', req.body.sound);
  res.json({ ok: true });
});

// --- Sound file management ---
const AUDIO_EXTS = ['.mp3', '.wav', '.ogg', '.flac'];
app.get('/api/sounds', (req, res) => {
  const fs = require('fs'), path = require('path');
  const files = fs.readdirSync(SOUNDS_DIR)
    .filter(f => AUDIO_EXTS.includes(path.extname(f).toLowerCase())).sort();
  res.json({ sounds: files, dir: SOUNDS_DIR });
});
app.post('/api/sounds/upload', express.raw({ type: '*/*', limit: '20mb' }), (req, res) => {
  const fs = require('fs'), path = require('path');
  const rawName = (req.headers['x-filename'] || 'upload.mp3').replace(/[/\\:*?"<>|]/g, '_');
  const ext = path.extname(rawName).toLowerCase();
  if (!AUDIO_EXTS.includes(ext)) return res.status(400).json({ error: 'Invalid file type' });
  fs.writeFileSync(path.join(SOUNDS_DIR, rawName), req.body);
  const name = path.basename(rawName, ext);
  addLog('system', 'sounds', `Uploaded: ${rawName}`);
  res.json({ ok: true, name, filename: rawName });
});
app.delete('/api/sounds/:filename', (req, res) => {
  const fs = require('fs'), path = require('path');
  const filename = req.params.filename;
  if (/[\/\\]|\.\./u.test(filename) || !AUDIO_EXTS.includes(path.extname(filename).toLowerCase()))
    return res.status(400).json({ error: 'Invalid filename' });
  const filePath = path.join(SOUNDS_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Not found' });
  fs.unlinkSync(filePath);
  addLog('system', 'sounds', `Deleted: ${filename}`);
  res.json({ ok: true });
});
app.post('/scene', async (req, res) => {
  await cmdScene('http', req.body.scene);
  res.json({ ok: true });
});
app.post('/source', async (req, res) => {
  const { source, visible } = req.body;
  await cmdSource('http', source, visible ? 'on' : 'off');
  res.json({ ok: true });
});
app.post('/recording', async (req, res) => {
  await cmdRecord('http', req.body.action);
  res.json({ ok: true });
});
app.post('/killswitch', async (req, res) => {
  await cmdKillswitch('http');
  res.json({ ok: true });
});
app.post('/run', async (req, res) => {
  await cmdRun('http', req.body.script);
  res.json({ ok: true });
});

// --- Queue API ---
app.get('/api/queue', (req, res) => res.json({ queue: state.queue, history: state.history, wishlist: state.wishlist }));

app.post('/api/queue/add', async (req, res) => {
  const { user, query, itemId, itemName, itemArtist, itemAlbum, itemDurationMs, itemArt } = req.body;
  const extra = {
    durationMs: Number.isFinite(itemDurationMs) ? itemDurationMs : null,
    // Only our own proxy path: this lands in an <img> on the dashboard.
    art: typeof itemArt === 'string' && itemArt.startsWith('/api/art?u=') ? itemArt : null,
  };
  // The search box looks in the selected player, or in Jellyfin with OS media keys.
  const type = mediaAdapter().songType || 'jellyfin';
  const entry = { ...requestStamp(), user: user || 'streamer', query: query || itemName, source: 'manual', resolvedItem: itemId ? { id: itemId, type, name: itemName, artist: itemArtist, album: itemAlbum, ...extra } : null, status: 'pending' };
  addInOrder(state.queue, entry);
  broadcast({ event: 'queue_add', entry });
  addLog('jellyfin', 'queue', `Manually queued: ${itemArtist} — ${itemName}`);
  res.json({ ok: true, entry });
});

app.post('/api/queue/:id/approve', async (req, res) => {
  const { status, body } = await approveQueueEntry(req.params.id, null);
  res.status(status).json(body);
});

app.post('/api/queue/:id/skip', (req, res) => {
  const { status, body } = skipQueueEntry(req.params.id, null);
  res.status(status).json(body);
});

app.delete('/api/wishlist/:id', (req, res) => {
  const idx = state.wishlist.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  state.wishlist.splice(idx, 1);
  broadcast({ event: 'wishlist_remove', id: req.params.id });
  res.json({ ok: true });
});

// The Requests page's search box: the same search !sr uses, in whichever player
// is selected, so a picked result is a song that player can queue.
app.get('/api/media/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ items: [] });
  // OS media keys have no search of their own, so the box keeps to Jellyfin there.
  const { label, search } = mediaAdapter();
  try {
    res.json({ items: await (search || jellyfinSearch)(q, 20) });
  } catch (err) { res.status(502).json({ error: `Could not search ${search ? label : 'Jellyfin'}: ${err.message}` }); }
});

// A switched-off overlay has to actually go blank at its address. Hiding it from
// the settings page is not enough: OBS still holds a browser source pointing
// here, and an "off" that keeps rendering is not off.
const OVERLAY_BLANK = '<!doctype html><meta charset="utf-8"><title>Overlay off</title><body style="margin:0;background:transparent"></body>';
function overlayRoute(file, isOn) {
  return (req, res) => {
    // The dashboard's own preview asks with ?preview=1, so an overlay can still
    // be styled before it is switched on. OBS never sends it.
    const off = !featureOn('OVERLAYS_MASTER_ENABLED') || !isOn(getOverlaysEnabled());
    if (off && req.query.preview !== '1') {
      return res.type('html').send(OVERLAY_BLANK);
    }
    res.sendFile(require('path').join(__dirname, 'public', file));
  };
}

// --- Alerts route (Browser Source overlay) ---
app.get('/alerts',  overlayRoute('alerts.html', e => e.events));
app.get('/chat',    overlayRoute('chat.html', e => e.chat));
// The combined page renders whichever of the two are on, so it only goes dark
// when both are off.
app.get('/overlay', overlayRoute('overlay.html', e => e.events || e.chat));
// Its own page rather than a layer in /overlay, matching /alerts and /chat: it
// is a small card you position and size as its own OBS source. Configured by
// query string (align, art, bar, hide) - see the top of nowplaying.html.
app.get('/nowplaying', overlayRoute('nowplaying.html', e => e.nowplaying));
// ── Chat overlay config ──────────────────────────────────────────
const CHAT_OVERLAY_DEFAULTS = {
  maxMessages: 8, lifetime: 30000,
  fontSize: 15, bgOpacity: 75, bgColor: '#000000',
  showBadges: true, showTimestamps: false, position: 'left',
  customCSS: '',
};
function getChatOverlayConfig() {
  try { const r = process.env.CHAT_OVERLAY_CONFIG; if (r) return JSON.parse(r); } catch {}
  return null;
}
app.get('/api/chat/config', (req, res) => {
  res.json({ ...CHAT_OVERLAY_DEFAULTS, ...(getChatOverlayConfig() || {}), trackedChannel: trackedOverlayChannel(), browserSourceUrl: `http://localhost:${PORT}/chat` });
});
app.post('/api/chat/send', async (req, res) => {
  const text   = (req.body?.message || '').trim();
  const sender = req.body?.sender || 'auto'; // 'bot' | 'broadcaster' | 'auto'
  const channel = req.body?.channel || undefined; // undefined => our own channel
  if (!text) return res.status(400).json({ error: 'No message' });
  if (!state.twitch.connected) return res.status(503).json({ error: 'Twitch not connected' });
  try {
    // Slash commands are dealt with here and nowhere else.
    const result = await handleCompose(text, {
      send: message => sendChatMessage(message, sender, channel),
      run: parsed => runInChannel(parsed, channel),
    });
    if (!result?.ok) return res.status(502).json({ error: result?.error || 'Send failed' });
    res.json({ ok: true, notice: result.message });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// A command acts in the pane's channel as the broadcaster account, whatever the
// sender switch says: the bot's token can only send messages.
async function commandContext(channel) {
  const login = normalizeLogin(channel || process.env.TWITCH_CHANNEL);
  const lookup = name => getTwitchUserId(name, process.env.TWITCH_OAUTH || '');
  return { helix: account.helix, me: state.twitch.broadcasterId, lookup, channel: login, channelId: login && await lookup(login) };
}

async function runInChannel(parsed, channel) {
  const ctx = await commandContext(channel);
  if (!ctx.channelId || !ctx.me) return { ok: false, error: 'No channel to run that in' };
  const result = await runCommand(parsed, ctx);
  addLog('system', 'mod', `/${parsed.cmd} in #${ctx.channel}: ${result.ok ? 'done' : result.error}`, result.ok);
  return result;
}

app.get('/api/chat/commands', (req, res) => res.json({ commands: commandList() }));

app.post('/api/chat/hold', async (req, res) => {
  const hold = holds.get(String(req.body?.id || ''));
  if (!hold) return res.status(404).json({ error: 'That one has already been answered' });
  const result = await answerHold(hold, req.body?.action, { helix: account.helix, me: state.twitch.broadcasterId });
  if (result.done) holds.remove(hold.id);
  if (!result.ok) return res.status(502).json({ error: result.error });
  res.json({ ok: true });
});

// Message buttons: { enabled, buttons }. Saved like the filters above.
app.get('/api/chat/mod-buttons', (req, res) => res.json(modButtonConfig(process.env.CHAT_MOD_BUTTONS)));

app.post('/api/chat/mod-buttons', (req, res) => {
  const buttons = req.body?.buttons;
  if (!Array.isArray(buttons) || buttons.length > MOD_BUTTONS_MAX) return res.status(400).json({ error: `Up to ${MOD_BUTTONS_MAX} buttons` });
  for (const [index, button] of buttons.entries()) {
    const error = buttonProblem(button);
    if (error) return res.status(400).json({ error, index });
  }
  const config = modButtonConfig({ enabled: req.body.enabled, buttons });
  process.env.CHAT_MOD_BUTTONS = JSON.stringify(config);
  persistSettings();
  broadcast({ event: 'chat_mod_buttons', ...config });
  res.json({ ok: true, ...config });
});

// Same runner as a typed command, so there is one path to Twitch.
app.post('/api/chat/mod-button', async (req, res) => {
  try {
    const ctx = await commandContext(req.body?.channel);
    const { parsed, error } = prepareButton(modButtonConfig(process.env.CHAT_MOD_BUTTONS), req.body, {
      channel: ctx.channel,
      channelId: ctx.channelId,
      canModerate: ctx.channelId === ctx.me || account.canModerate(ctx.channelId),
    });
    if (error) return res.status(403).json({ error });
    const result = await runInChannel(parsed, ctx.channel);
    if (!result.ok) return res.status(502).json({ error: result.error });
    res.json({ ok: true, notice: result.message });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Which channel the chat overlays render. Empty means our own channel, so an
// existing install keeps behaving exactly as it did before guest channels
// existed. Without this every joined channel's chat would pour into the OBS
// browser source, which is the one place it must not appear.
function trackedOverlayChannel() {
  return normalizeLogin(process.env.CHAT_OVERLAY_CHANNEL) || normalizeLogin(process.env.TWITCH_CHANNEL);
}

app.get('/api/chat/tracked', (req, res) => {
  res.json({ tracked: trackedOverlayChannel(), home: normalizeLogin(process.env.TWITCH_CHANNEL) });
});

app.post('/api/chat/tracked', (req, res) => {
  const login = normalizeLogin(req.body?.channel);
  if (req.body?.channel && !login) return res.status(400).json({ error: 'Invalid channel' });
  process.env.CHAT_OVERLAY_CHANNEL = login;
  persistSettings();
  // Overlays already listen for this and re-fetch their config.
  broadcast({ event: 'overlay_config_update', scope: 'chat' });
  addLog('system', 'chat', `Overlay chat now tracking #${trackedOverlayChannel()}`);
  res.json({ ok: true, tracked: trackedOverlayChannel() });
});

// Stream panel layout: [{ name, panes: [{kind, channel, grow}] }].
// Stored as one JSON string like the other structured configs. The client owns
// the shape and validates it on load, so this end just holds the blob.
app.get('/api/chat/tabs', (req, res) => {
  res.json({ tabs: process.env.CHAT_TABS || '', home: normalizeLogin(process.env.TWITCH_CHANNEL) });
});

app.post('/api/chat/tabs', (req, res) => {
  if (!Array.isArray(req.body?.tabs)) return res.status(400).json({ error: 'tabs must be an array' });
  process.env.CHAT_TABS = JSON.stringify(req.body.tabs);
  persistSettings();
  res.json({ ok: true });
});

// Scrollback for a channel we just opened, so a pane shows history instead of
// filling from empty. recent-messages.robotty.de is a third-party service run by
// one person, not by us and not by Twitch: cache what it gives us, keep the
// timeout short, and treat any failure as simply "no history".
const HISTORY_TTL_MS = 5 * 60 * 1000;
const historyCache = new Map();   // login -> { at, messages }

app.get('/api/chat/history', async (req, res) => {
  const login = normalizeLogin(req.query.channel);
  const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 200);
  if (!login) return res.status(400).json({ error: 'Invalid channel' });

  const hit = historyCache.get(login);
  if (hit && Date.now() - hit.at < HISTORY_TTL_MS) return res.json({ messages: hit.messages.slice(-limit) });

  if (process.env.CHAT_HISTORY_ENABLED === 'false') return res.json({ messages: [] });

  try {
    const r = await fetch(
      `https://recent-messages.robotty.de/api/v2/recent-messages/${encodeURIComponent(login)}?limit=200&hide_moderated_messages=true`,
      { headers: { 'User-Agent': 'Crosscurrent/1.0' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) return res.json({ messages: [] });
    const body = await r.json();
    const lines = body?.messages || [];
    // The service is asked to leave moderated messages out; any CLEARCHAT or
    // CLEARMSG line that still comes back is applied too, as is anything removed
    // here while this request was out.
    const removals = [...lines.map(parseIrcModeration).filter(Boolean), ...recentRemovals];
    const messages = withoutRemoved(lines
      .map(parseIrcMessage)
      .filter(m => m && m.channel === login), removals);
    historyCache.set(login, { at: Date.now(), messages });
    res.json({ messages: messages.slice(-limit) });
  } catch (err) {
    // Never fatal: an empty pane is a much smaller problem than a broken one.
    addLog('system', 'chat', `Chat history unavailable for #${login}: ${err.message}`, false);
    res.json({ messages: [] });
  }
});

// Chat filters: { presets: {...}, rules: [...] }. Same blob-in-an-env-var pattern
// as the tabs and overlay configs; the client owns the shape.
app.get('/api/chat/filters', (req, res) => {
  res.json({ filters: process.env.CHAT_FILTERS || '' });
});

app.post('/api/chat/filters', (req, res) => {
  if (!req.body || typeof req.body !== 'object') return res.status(400).json({ error: 'Invalid body' });
  process.env.CHAT_FILTERS = JSON.stringify(req.body);
  persistSettings();
  res.json({ ok: true });
});

// Guest chat channels. The home channel is implicit and never listed here.
app.get('/api/chat/channels', (req, res) => {
  res.json({ home: normalizeLogin(process.env.TWITCH_CHANNEL), channels: guests.list() });
});

app.post('/api/chat/channels', async (req, res) => {
  const result = await guests.join(req.body?.channel);
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ ok: true, login: result.login, channels: guests.list() });
});

app.delete('/api/chat/channels/:login', async (req, res) => {
  const result = await guests.leave(req.params.login);
  if (!result.ok) return res.status(404).json({ error: result.error });
  res.json({ ok: true, login: result.login, channels: guests.list() });
});

app.post('/api/chat/config', (req, res) => {
  if (!req.body || typeof req.body !== 'object') return res.status(400).json({ error: 'Invalid body' });
  process.env.CHAT_OVERLAY_CONFIG = JSON.stringify(req.body);
  persistSettings();
  broadcast({ event: 'overlay_config_update', scope: 'chat' });
  res.json({ ok: true });
});

// ── Combined overlay config (mode + alert + chat merged) ──────────────────────
// Which overlays the user has switched on. Replaces the old single
// OVERLAY_MODE choice, which forced one-of - now that every overlay has its own
// page and its own browser source, they are independent.
const OVERLAYS_ENABLED_DEFAULTS = { events: true, chat: false, nowplaying: false };
function getOverlaysEnabled() {
  try {
    const raw = process.env.OVERLAYS_ENABLED;
    // An older build's Overlays master switch wrote "true"/"false" into this
    // same key, so anyone who touched it has a bare boolean stored here. Falling
    // back to the defaults is the only sane reading of that.
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') return { ...OVERLAYS_ENABLED_DEFAULTS, ...parsed };
    if (parsed !== null) return { ...OVERLAYS_ENABLED_DEFAULTS };
  } catch {}
  // First run after an upgrade: derive from whatever OVERLAY_MODE said, so an
  // existing setup keeps working without being reconfigured.
  const legacy = process.env.OVERLAY_MODE;
  if (legacy === 'chat')  return { ...OVERLAYS_ENABLED_DEFAULTS, events: false, chat: true };
  if (legacy === 'both')  return { ...OVERLAYS_ENABLED_DEFAULTS, events: true,  chat: true };
  return { ...OVERLAYS_ENABLED_DEFAULTS };
}

const NOWPLAYING_DEFAULTS = {
  theme: 'card', accent: 'auto', width: 440, size: 15, radius: 14,
  align: 'bottom-left', art: true, album: true, req: true, bar: true, times: true, hide: true,
};
function getNowPlayingConfig() {
  try {
    const raw = process.env.NOWPLAYING_CONFIG;
    if (raw) return { ...NOWPLAYING_DEFAULTS, ...JSON.parse(raw) };
  } catch {}
  return { ...NOWPLAYING_DEFAULTS };
}

/** The overlay is configured entirely by query string, so its settings ARE its
 *  URL - built here so the dashboard and any caller agree on one answer. */
function nowPlayingUrl(cfg = getNowPlayingConfig(), host = `localhost:${PORT}`) {
  const q = new URLSearchParams();
  if (cfg.theme  !== NOWPLAYING_DEFAULTS.theme)  q.set('theme', cfg.theme);
  if (cfg.accent !== NOWPLAYING_DEFAULTS.accent) q.set('accent', cfg.accent);
  if (+cfg.width  !== NOWPLAYING_DEFAULTS.width)  q.set('width', cfg.width);
  if (+cfg.size   !== NOWPLAYING_DEFAULTS.size)   q.set('size', cfg.size);
  if (+cfg.radius !== NOWPLAYING_DEFAULTS.radius) q.set('radius', cfg.radius);
  if (cfg.align  !== NOWPLAYING_DEFAULTS.align)  q.set('align', cfg.align);
  for (const k of ['art', 'album', 'req', 'bar', 'times']) if (!cfg[k]) q.set(k, '0');
  if (cfg.hide === false) q.set('hide', '0');
  const qs = q.toString();
  return `http://${host}/nowplaying${qs ? '?' + qs : ''}`;
}

app.get('/api/overlay/config', (req, res) => {
  let alertCfg = {};
  try { const r = process.env.ALERT_CUSTOM_CONFIG; if (r) alertCfg = JSON.parse(r); } catch {}
  const enabled = getOverlaysEnabled();
  const npCfg = getNowPlayingConfig();
  res.json({
    // Kept for the combined /overlay page, which still asks what to render.
    // Derived rather than stored so the switches are the single source of truth.
    mode: enabled.events && enabled.chat ? 'both' : enabled.chat ? 'chat' : 'alerts',
    enabled,
    alert:            alertCfg,
    chat:             { ...CHAT_OVERLAY_DEFAULTS, ...(getChatOverlayConfig() || {}), trackedChannel: trackedOverlayChannel() },
    nowPlaying:       npCfg,
    browserSourceUrl: `http://localhost:${PORT}/overlay`,
    alertsUrl:        `http://localhost:${PORT}/alerts`,
    chatUrl:          `http://localhost:${PORT}/chat`,
    nowPlayingUrl:    nowPlayingUrl(npCfg),
  });
});

// ── 7TV badges ────────────────────────────────────────────────────────────────
// 7TV has no endpoint that maps a channel's chatters to their badges: the old
// v3 /cosmetics route is gone, and their own extension gets them over a
// websocket protocol. What v4 does give us is a full badge catalogue (127 of
// them) plus a per-user lookup, and GraphQL aliasing lets us ask about many
// users in one request. So: fetch the catalogue once, then batch-resolve users.
const SEVENTV_GQL = 'https://7tv.io/v4/gql';
const SEVENTV_BADGE_TTL_MS = 12 * 60 * 60 * 1000;  // badges effectively never change
const SEVENTV_BATCH = 40;                          // users per GraphQL request

let sevenTvBadgeCatalog = null;    // badgeId -> { url, title }
let sevenTvCatalogTime = 0;
const sevenTvUserBadge = new Map();  // twitchUserId -> badgeId | null (null = has none)

async function sevenTvGql(query) {
  const r = await fetch(SEVENTV_GQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Crosscurrent/1.0' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`7TV GraphQL ${r.status}`);
  const body = await r.json();
  if (body.errors?.length) throw new Error(body.errors[0]?.message || '7TV GraphQL error');
  return body.data;
}

async function loadSevenTvCatalog() {
  if (sevenTvBadgeCatalog && Date.now() - sevenTvCatalogTime < SEVENTV_BADGE_TTL_MS) return sevenTvBadgeCatalog;
  const data = await sevenTvGql('{badges{badges{id name description images{url scale}}}}');
  const out = {};
  for (const b of (data?.badges?.badges || [])) {
    // scale 1 is 18px, matching Twitch's own badge images in chat.
    const img = (b.images || []).find(i => i.scale === 1) || (b.images || [])[0];
    if (b.id && img?.url) out[b.id] = { url: img.url, title: b.description || b.name || '7TV badge' };
  }
  sevenTvBadgeCatalog = out;
  sevenTvCatalogTime = Date.now();
  addLog('system', 'chat', `7TV: loaded ${Object.keys(out).length} badges`);
  return out;
}

// One request per SEVENTV_BATCH users, using GraphQL aliases. A user with no
// badge is cached as null so we never ask about them twice.
async function resolveSevenTvUsers(ids) {
  const unknown = ids.filter(id => id && !sevenTvUserBadge.has(id));
  for (let i = 0; i < unknown.length; i += SEVENTV_BATCH) {
    const slice = unknown.slice(i, i + SEVENTV_BATCH);
    const query = '{users{' + slice.map((id, n) =>
      `u${n}: userByConnection(platform: TWITCH, platformId: "${id}") { style { activeBadgeId } }`
    ).join(' ') + '}}';
    try {
      const data = await sevenTvGql(query);
      slice.forEach((id, n) => {
        sevenTvUserBadge.set(id, data?.users?.[`u${n}`]?.style?.activeBadgeId || null);
      });
    } catch (err) {
      // Cache nothing on failure so a later request can retry, but do not let a
      // 7TV outage hold up chat rendering.
      addLog('system', 'chat', `7TV badge lookup failed: ${err.message}`, false);
      return;
    }
  }
}

app.get('/api/chat/7tv-badges', async (req, res) => {
  if (process.env.SEVENTV_BADGES_ENABLED === 'false') return res.json({ badges: {} });
  const ids = String(req.query.ids || '').split(',').map(x => x.trim()).filter(x => /^\d+$/.test(x)).slice(0, 200);
  if (!ids.length) return res.json({ badges: {} });
  try {
    const catalog = await loadSevenTvCatalog();
    await resolveSevenTvUsers(ids);
    const badges = {};
    for (const id of ids) {
      const badgeId = sevenTvUserBadge.get(id);
      if (badgeId && catalog[badgeId]) badges[id] = catalog[badgeId];
    }
    res.json({ badges });
  } catch (err) {
    addLog('system', 'chat', `7TV badges unavailable: ${err.message}`, false);
    res.json({ badges: {} });
  }
});

// ── Twitch badge cache ────────────────────────────────────────────────────────
// Builds a flat map: "set_id/version_id" → { url, title }
// e.g. "subscriber/3" → { url: "https://static-cdn.jtvnw.net/...", title: "3-Month Subscriber" }
// The title is the only thing worth showing on hover and Twitch is its only
// source: "12-Month Subscriber" cannot be derived from the set id.
// Badges are per channel for the same reason emotes are: sub badges, bit badges
// and custom mod icons all differ per broadcaster.
//   { global: {map,time}, channels: { [id]: {map,time} } }
let badgeCache = { global: { map: null, time: 0 }, channels: {} };
const BADGE_TTL_MS = 60 * 60 * 1000; // 1 hour

function badgesInto(map, data) {
  for (const set of (data || [])) {
    for (const v of (set.versions || [])) {
      map[`${set.set_id}/${v.id}`] = { url: v.image_url_1x, title: v.title || set.set_id };
    }
  }
}

async function fetchBadges(channelId) {
  const token    = process.env.TWITCH_OAUTH;
  const clientId = getEffectiveClientId();
  if (!token || !clientId) return { map: {}, ok: false };
  const headers = { 'Authorization': `Bearer ${token.replace(/^oauth:/i, '')}`, 'Client-Id': clientId };
  const url = channelId
    ? `https://api.twitch.tv/helix/chat/badges?broadcaster_id=${channelId}`
    : 'https://api.twitch.tv/helix/chat/badges/global';
  const map = {};
  try {
    const r = await fetch(url, { headers });
    if (!r.ok) return { map, ok: false };
    badgesInto(map, (await r.json()).data);
    return { map, ok: true };
  } catch {
    return { map, ok: false };
  }
}

async function getBadgeSlot(slot, channelId) {
  if (slot.map !== null && (Date.now() - slot.time) < BADGE_TTL_MS) return slot.map;
  const { map, ok } = await fetchBadges(channelId);
  if (!ok && slot.map !== null) return slot.map;
  slot.map = map;
  slot.time = Date.now();
  return map;
}

app.get('/api/chat/badges', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const channelId = await resolveEmoteChannelId(req.query.channel);
    const global = await getBadgeSlot(badgeCache.global, null);
    let channel = {};
    if (channelId) {
      const slot = badgeCache.channels[channelId] || (badgeCache.channels[channelId] = { map: null, time: 0 });
      channel = await getBadgeSlot(slot, channelId);
    }
    res.json({ ...global, ...channel });
  } catch (err) {
    addLog('system', 'chat', `Badge endpoint error: ${err.message}`, false);
    res.json({ ...(badgeCache.global.map || {}) });
  }
});

// ── 7TV persistent emote cache ────────────────────────────────────────────────
// Env var name kept for compatibility — electron/main.js points it at userData.
const EMOTE_CACHE_FILE = process.env.SEVENTV_CACHE_FILE || require('path').join(__dirname, 'emote-cache.json');
const EMOTE_TTL_MS     = 30 * 60 * 1000; // re-check every 30 min

// Emotes are cached per channel, not as one flat map. Two channels routinely use
// the same emote name for different images, so a single shared map renders the
// wrong picture in the wrong pane. It also meant changing TWITCH_CHANNEL silently
// kept serving the previous account's emotes.
//   { global: {map,time}, channels: { [twitchUserId]: {map,time} } }
let emoteCache = { global: { map: null, time: 0 }, channels: {} };

function loadEmoteCacheFromDisk() {
  try {
    const data = JSON.parse(fs.readFileSync(EMOTE_CACHE_FILE, 'utf8'));
    // Files written by the old single-map version have no `global` key. They fail
    // this check and get refetched, which beats migrating a 30-minute cache.
    if (!data || typeof data.global !== 'object' || !data.global) return;
    emoteCache = { global: data.global, channels: data.channels || {} };
    addLog('system', 'chat', `Emotes: restored ${Object.keys(emoteCache.global.map || {}).length} global ` +
      `and ${Object.keys(emoteCache.channels).length} channel set(s) from disk`);
  } catch { /* no cache yet — that's fine */ }
}

function saveEmoteCacheToDisk() {
  try {
    fs.writeFileSync(EMOTE_CACHE_FILE, JSON.stringify(emoteCache), 'utf8');
  } catch (err) {
    addLog('system', 'chat', `Emotes: failed to write disk cache: ${err.message}`, false);
  }
}

function buildEmoteUrl(emote) {
  const host = emote?.data?.host;
  if (!host?.url) return null;
  const files = host.files || [];
  const file =
    files.find(f => f.name === '2x.webp') ||
    files.find(f => f.name === '1x.webp') ||
    files.find(f => /\.webp$/i.test(f.name)) ||
    files[0];
  if (!file) return null;
  const base = host.url.startsWith('//') ? `https:${host.url}` : host.url;
  return `${base}/${file.name}`;
}

const EMOTE_HEADERS = { 'User-Agent': 'Crosscurrent/1.0' };

// FFZ nests emotes under sets[*].emoticons for both the global and room endpoints,
// so walking every set handles both without special-casing default_sets vs room.set.
function ffzExtract(data, map) {
  let n = 0;
  for (const set of Object.values(data?.sets || {})) {
    for (const e of (set?.emoticons || [])) {
      const raw = e?.urls?.['2'] || e?.urls?.['1'] || e?.urls?.['4'];
      if (!e?.name || !raw) continue;
      map[e.name] = raw.startsWith('//') ? `https:${raw}` : raw;
      n++;
    }
  }
  return n;
}

function sevenTvExtract(data, map) {
  let n = 0;
  // Global returns {emotes}, the per-user endpoint returns {emote_set:{emotes}}.
  for (const e of (data?.emotes || data?.emote_set?.emotes || [])) {
    const url = buildEmoteUrl(e);
    if (e?.name && url) { map[e.name] = url; n++; }
  }
  return n;
}

function bttvExtract(data, map) {
  let n = 0;
  // Global returns a bare array; a channel returns {channelEmotes, sharedEmotes}.
  const list = Array.isArray(data)
    ? data
    : [...(data?.channelEmotes || []), ...(data?.sharedEmotes || [])];
  for (const e of list) {
    if (e?.code && e?.id) { map[e.code] = `https://cdn.betterttv.net/emote/${e.id}/2x`; n++; }
  }
  return n;
}

// Returns true when the call actually succeeded. That is what lets the caller tell
// "this channel genuinely has no emotes" (a real answer worth caching) from "the
// fetch failed" (keep serving stale). The old code treated both as failure, so a
// channel with no emotes could never stop serving another account's cached set.
async function fetchEmoteSet(label, url, map, extract) {
  try {
    const r = await fetch(url, { headers: EMOTE_HEADERS });
    if (!r.ok) {
      // 404 from a channel endpoint means "not registered with this provider",
      // which is a legitimate empty answer rather than an outage.
      if (r.status === 404) return true;
      addLog('system', 'chat', `${label} fetch failed: HTTP ${r.status}`, false);
      return false;
    }
    extract(await r.json(), map);
    return true;
  } catch (err) {
    addLog('system', 'chat', `${label} fetch error: ${err.message}`, false);
    return false;
  }
}

// Providers are applied 7TV last so it wins a name collision, matching what most
// viewers see. Channel emotes beat global because the two maps are merged
// separately by the route.
async function fetchEmotes(channelId) {
  const map = {};
  const ok = [];
  const scope = channelId ? 'channel' : 'global';
  const on = { seventv: process.env.SEVENTV_ENABLED !== 'false',
               bttv:    process.env.BTTV_ENABLED    !== 'false',
               ffz:     process.env.FFZ_ENABLED     !== 'false' };

  if (on.ffz) ok.push(await fetchEmoteSet(`FFZ ${scope}`,
    channelId ? `https://api.frankerfacez.com/v1/room/id/${channelId}`
              : 'https://api.frankerfacez.com/v1/set/global', map, ffzExtract));

  if (on.bttv) ok.push(await fetchEmoteSet(`BTTV ${scope}`,
    channelId ? `https://api.betterttv.net/3/cached/users/twitch/${channelId}`
              : 'https://api.betterttv.net/3/cached/emotes/global', map, bttvExtract));

  if (on.seventv) ok.push(await fetchEmoteSet(`7TV ${scope}`,
    channelId ? `https://7tv.io/v3/users/twitch/${channelId}`
              : 'https://7tv.io/v3/emote-sets/global', map, sevenTvExtract));

  return { map, ok: ok.length > 0 && ok.every(Boolean) };
}

// Accepts a numeric Twitch id or a login; falls back to our own channel.
async function resolveEmoteChannelId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return state.twitch.broadcasterId || null;
  if (/^\d+$/.test(raw)) return raw;
  const login = normalizeLogin(raw);
  if (!login) return null;
  try {
    return await getTwitchUserId(login, process.env.TWITCH_OAUTH || '');
  } catch {
    return null;
  }
}

// Refreshes one cache slot if it is stale, and returns its map. On a failed fetch
// the stale map is kept and returned rather than blanking the pane.
async function getEmoteSlot(slot, channelId, force) {
  const fresh = slot.map !== null && !force && (Date.now() - slot.time) < EMOTE_TTL_MS;
  if (fresh) return slot.map;
  const { map, ok } = await fetchEmotes(channelId);
  if (!ok && slot.map !== null) return slot.map;
  slot.map = map;
  slot.time = Date.now();
  return map;
}

// Only write the disk cache when something actually changed. Replaces the old MD5
// checksum bookkeeping — comparing the serialized cache does the same job.
let lastSavedEmoteCache = '';

// Marks every slot stale so the next request refetches. Keeps the maps in place
// so panes keep rendering until the new data lands.
function invalidateEmoteCache() {
  emoteCache.global.time = 0;
  for (const slot of Object.values(emoteCache.channels)) slot.time = 0;
}

// Load disk cache at startup
loadEmoteCacheFromDisk();
lastSavedEmoteCache = JSON.stringify(emoteCache);

app.get('/api/chat/emotes', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const force     = req.query.refresh === '1';
    const channelId = await resolveEmoteChannelId(req.query.channel);

    const global = await getEmoteSlot(emoteCache.global, null, force);

    let channel = {};
    if (channelId) {
      const slot = emoteCache.channels[channelId] || (emoteCache.channels[channelId] = { map: null, time: 0 });
      channel = await getEmoteSlot(slot, channelId, force);
    }

    // Channel emotes shadow global ones of the same name, which is what viewers see.
    const merged = { ...global, ...channel };

    const serialized = JSON.stringify(emoteCache);
    if (serialized !== lastSavedEmoteCache) {
      lastSavedEmoteCache = serialized;
      saveEmoteCacheToDisk();
    }
    res.json(merged);
  } catch (err) {
    addLog('system', 'chat', `Emote endpoint error: ${err.message}`, false);
    // Serve whatever is cached rather than an error — a blank pane is worse.
    res.json({ ...(emoteCache.global.map || {}) });
  }
});

// Manual emote refresh — busts the in-memory cache for the requested provider(s)
app.post('/api/tts/test', (req, res) => {
  const text = (req.body?.text || 'Crosscurrent TTS is working.').slice(0, 200);
  enqueueTTS(text); // bypasses TTS_ENABLED so you can test before enabling
  addLog('system', 'tts', `Test: "${text}"`);
  res.json({ ok: true });
});

app.post('/api/emotes/refresh', (req, res) => {
  // ponytail: `which` is logged but not honoured — one cache slot holds all three
  // providers merged, so there is nothing to clear selectively. Split the slot per
  // provider if a single provider ever needs refreshing on its own.
  const which = (req.body || {}).which || 'all';
  invalidateEmoteCache();
  addLog('system', 'chat', `Emote cache cleared (${which}) — will re-fetch on next request`);
  res.json({ ok: true });
});

// Debug endpoint — visit /api/chat/emotes/debug to see exactly what 7TV returns
// Debug endpoint — /api/chat/emotes/debug[?channel=forsen] shows what is cached
// and what each provider currently returns for that channel.
app.get('/api/chat/emotes/debug', async (req, res) => {
  const channelId = await resolveEmoteChannelId(req.query.channel);
  const slot      = channelId ? emoteCache.channels[channelId] : null;
  const age       = t => (t ? Math.round((Date.now() - t) / 1000) : null);

  const live = { global: await fetchEmotes(null) };
  if (channelId) live.channel = await fetchEmotes(channelId);

  res.json({
    homeBroadcasterId: state.twitch.broadcasterId || null,
    resolvedChannelId: channelId,
    providers: {
      seventv: process.env.SEVENTV_ENABLED !== 'false',
      bttv:    process.env.BTTV_ENABLED    !== 'false',
      ffz:     process.env.FFZ_ENABLED     !== 'false',
    },
    cache: {
      globalSize:      Object.keys(emoteCache.global.map || {}).length,
      globalAgeSec:    age(emoteCache.global.time),
      channelSize:     slot ? Object.keys(slot.map || {}).length : null,
      channelAgeSec:   slot ? age(slot.time) : null,
      cachedChannels:  Object.keys(emoteCache.channels),
    },
    liveFetch: {
      globalCount:  Object.keys(live.global.map).length,
      globalOk:     live.global.ok,
      channelCount: live.channel ? Object.keys(live.channel.map).length : null,
      channelOk:    live.channel ? live.channel.ok : null,
      channelNames: live.channel ? Object.keys(live.channel.map).slice(0, 15) : null,
    },
  });
});

// --- Alerts config API ---
const ALERT_CUSTOM_DEFAULTS = {
  position: 'bottom-left',
  duration: 6000,
  animation: 'slide-left',
  maxVisible: 4,
  customCSS: '',
  types: {
    follow:  { enabled: true, color: '#9b59b6', message: '{user} just followed!',                        sound: '' },
    cheer:   { enabled: true, color: '#ffd60a', message: '{user} cheered {bits} bits!',                  sound: '' },
    sub:     { enabled: true, color: '#ff2d78', message: '{user} subscribed! ({tier})',                  sound: '' },
    resub:   { enabled: true, color: '#0ee5ff', message: '{user} resubbed for {months} months! ({tier})', sound: '' },
    giftsub: { enabled: true, color: '#ff9f0a', message: '{user} gifted {count} subs! ({tier})',          sound: '' }
  }
};

function getAlertCustomConfig() {
  try {
    const raw = process.env.ALERT_CUSTOM_CONFIG;
    if (raw) return JSON.parse(raw);
  } catch {}
  return null;
}

app.get('/api/alerts/config', (req, res) => {
  res.json({
    mode: process.env.ALERT_MODE || 'browser_source',
    obsSource: process.env.ALERT_OBS_SOURCE || '',
    obsDuration: parseInt(process.env.ALERT_OBS_DURATION) || 5000,
    browserSourceUrl: `http://localhost:${PORT}/alerts`,
    custom: getAlertCustomConfig() || ALERT_CUSTOM_DEFAULTS
  });
});

app.post('/api/alerts/config', (req, res) => {
  const { mode, obsSource, obsDuration, custom } = req.body;
  const validModes = ['browser_source', 'obs_websocket', 'both', 'disabled'];
  if (mode && validModes.includes(mode)) process.env.ALERT_MODE = mode;
  if (typeof obsSource === 'string') process.env.ALERT_OBS_SOURCE = obsSource;
  if (obsDuration != null && !isNaN(parseInt(obsDuration))) process.env.ALERT_OBS_DURATION = String(parseInt(obsDuration));
  if (custom && typeof custom === 'object') process.env.ALERT_CUSTOM_CONFIG = JSON.stringify(custom);
  persistSettings();
  broadcast({ event: 'alerts_config_update', mode: process.env.ALERT_MODE, obsSource: process.env.ALERT_OBS_SOURCE, obsDuration: parseInt(process.env.ALERT_OBS_DURATION) || 5000 });
  broadcast({ event: 'overlay_config_update', scope: 'alerts' });
  addLog('system', 'settings', `Alert config updated — mode: ${process.env.ALERT_MODE}`);
  res.json({ ok: true });
});

app.post('/api/alerts/test', async (req, res) => {
  const type = req.body.type || 'follow';
  const testData = {
    follow:   { type: 'follow', user: 'TestUser' },
    cheer:    { type: 'cheer',  user: 'TestUser', bits: 100, message: 'PogChamp!' },
    sub:      { type: 'sub',    user: 'TestUser', tier: 'Tier 1' },
    resub:    { type: 'resub',  user: 'TestUser', tier: 'Tier 1', months: 6, message: 'Love the stream!' },
    giftsub:  { type: 'giftsub', user: 'TestUser', count: 5, tier: 'Tier 1' }
  };
  const payload = testData[type] || testData.follow;
  await triggerAlert(payload);
  addLog('system', 'alert', `Test alert sent: ${type}`);
  res.json({ ok: true });
});


// --- Event Triggers ---
const EVENT_TRIGGER_DEFAULTS = {
  follow:  { enabled: false, response: 'Welcome {user}, thanks for the follow! \u{1F49C}', sound: '', script: '' },
  cheer:   { enabled: false, response: 'Thanks for the {bits} bits, {user}! ⚡',       sound: '', script: '' },
  sub:     { enabled: false, response: 'Welcome to the squad, {user}! ⭐',             sound: '', script: '' },
  resub:   { enabled: false, response: '{user} has been subscribed for {months} months! \u{1F501}', sound: '', script: '' },
  giftsub: { enabled: false, response: '{user} just gifted {count} subs! \u{1F381}',       sound: '', script: '' }
};

function getEventTriggers() {
  try {
    const raw = process.env.EVENT_TRIGGERS;
    if (raw) {
      const parsed = JSON.parse(raw);
      const out = {};
      for (const [type, def] of Object.entries(EVENT_TRIGGER_DEFAULTS)) {
        out[type] = Object.assign({}, def, parsed[type] || {});
      }
      return out;
    }
  } catch {}
  return JSON.parse(JSON.stringify(EVENT_TRIGGER_DEFAULTS));
}

async function fireTrigger(type, vars) {
  // Alert TTS — fires independently of whether the event trigger itself is enabled
  if (process.env.TTS_ENABLED === 'true' && process.env.TTS_ALERTS_ENABLED === 'true') {
    const alertTypes = (process.env.TTS_ALERT_TYPES || 'follow,cheer,sub,resub,giftsub').split(',').map(s => s.trim());
    if (alertTypes.includes(type)) {
      const ttsMessages = {
        follow:  `${vars.user} just followed!`,
        cheer:   `${vars.user} cheered ${vars.bits} bits!`,
        sub:     `${vars.user} just subscribed!`,
        resub:   `${vars.user} resubscribed for ${vars.months} months!`,
        giftsub: `${vars.user} gifted ${vars.count} subs!`,
      };
      speakTTS(ttsMessages[type] || type);
    }
  }

  const triggers = getEventTriggers();
  const t = triggers[type];
  if (!t || !t.enabled) return;
  if (t.response && t.response.trim()) {
    const msg = t.response
      .replace(/\{user\}/g,    vars.user    ?? '')
      .replace(/\{bits\}/g,    String(vars.bits    ?? ''))
      .replace(/\{months\}/g,  String(vars.months  ?? ''))
      .replace(/\{count\}/g,   String(vars.count   ?? ''))
      .replace(/\{tier\}/g,    vars.tier    ?? '')
      .replace(/\{message\}/g, vars.message ?? '');
    await sendChatMessage(msg).catch(err =>
      addLog('system', 'trigger', `Chat response failed for ${type}: ${err.message}`, false)
    );
  }
  if (t.sound && t.sound.trim()) {
    await cmdSound('trigger', t.sound.trim()).catch(err =>
      addLog('system', 'trigger', `Sound failed for ${type}: ${err.message}`, false)
    );
  }
  if (t.script && t.script.trim()) {
    try {
      const allowlist = parseAllowlist(process.env.SCRIPT_ALLOWLIST);
      const { execFile } = require('child_process');
      const path = require('path');
      const scriptPath = path.resolve(t.script.trim());
      const scriptDir  = path.dirname(scriptPath);
      if (!pathAllowed(scriptPath, allowlist)) {
        addLog('system', 'trigger', `Script blocked (not allowlisted): ${scriptPath}`, false);
        return;
      }
      const args = [type, vars.user ?? '', String(vars.bits ?? ''), String(vars.months ?? ''), String(vars.count ?? ''), vars.tier ?? ''];
      execFile(scriptPath, args, { cwd: scriptDir, timeout: 10000 }, (err, stdout) => {
        if (err) addLog('system', 'trigger', `Script error (${type}): ${err.message}`, false);
        else if (stdout.trim()) addLog('system', 'trigger', `Script output (${type}): ${stdout.trim()}`);
      });
    } catch (err) {
      addLog('system', 'trigger', `Script launch failed (${type}): ${err.message}`, false);
    }
  }
}

app.get('/api/triggers', (req, res) => {
  res.json({ triggers: getEventTriggers() });
});

app.post('/api/dev/reset', (req, res) => {
  const fs = require('fs');
  // Clear all known keys from process.env
  [...PERSIST_KEYS, ...SETTINGS_KEYS].forEach(k => delete process.env[k]);
  // Wipe the .env file
  try { fs.writeFileSync(dotenvPath, '', 'utf8'); } catch {}
  addLog('system', 'dev', 'All settings wiped — restart or re-enter credentials to reconnect.');
  res.json({ ok: true });
});

app.post('/api/triggers/test', async (req, res) => {
  const type = req.body.type;
  const testVars = {
    follow:  { user: 'TestUser' },
    cheer:   { user: 'TestUser', bits: 100,  message: 'PogChamp!' },
    sub:     { user: 'TestUser', tier: 'Tier 1' },
    resub:   { user: 'TestUser', tier: 'Tier 1', months: 6, message: 'Love the stream!' },
    giftsub: { user: 'TestUser', count: 5, tier: 'Tier 1' },
  };
  if (!testVars[type]) return res.status(400).json({ error: 'Unknown trigger type' });
  await fireTrigger(type, testVars[type]);
  addLog('system', 'trigger', `Test trigger fired: ${type}`);
  res.json({ ok: true });
});

app.post('/api/triggers', (req, res) => {
  const { triggers } = req.body;
  if (!triggers || typeof triggers !== 'object') return res.status(400).json({ error: 'Invalid' });
  const current = getEventTriggers();
  for (const [type, val] of Object.entries(triggers)) {
    if (!current[type]) continue;
    if (typeof val.enabled  === 'boolean') current[type].enabled  = val.enabled;
    if (typeof val.response === 'string')  current[type].response = val.response;
    if (typeof val.sound    === 'string')  current[type].sound    = val.sound;
    if (typeof val.script   === 'string')  current[type].script   = val.script;
  }
  process.env.EVENT_TRIGGERS = JSON.stringify(current);
  persistSettings();
  addLog('system', 'settings', 'Event triggers updated');
  res.json({ ok: true });
});

app.get('/api/redeems', (req, res) => res.json({ redeems: state.redeemActions }));
app.post('/api/redeems', (req, res) => {
  const { redeems } = req.body;
  if (typeof redeems !== 'object') return res.status(400).json({ error: 'Invalid' });
  state.redeemActions = redeems;
  process.env.REDEEM_ACTIONS = JSON.stringify(redeems);
  persistSettings();
  addLog('system', 'settings', 'Redeem actions updated');
  res.json({ ok: true });
});

// --- OBS Control API ---
app.get('/api/obs/scenes', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  try {
    const { scenes, currentProgramSceneName } = await obs.call('GetSceneList');
    res.json({ scenes: scenes.map(s => s.sceneName).reverse(), current: currentProgramSceneName });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/obs/scene', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  const { scene } = req.body;
  if (!scene) return res.status(400).json({ error: 'scene required' });
  try {
    await obs.call('SetCurrentProgramScene', { sceneName: scene });
    broadcast({ event: 'obs_scene', scene });
    addLog('obs', 'scene', `Switched to "${scene}"`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/obs/sources', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  try {
    const { scenes, currentProgramSceneName } = await obs.call('GetSceneList');
    const scene = scenes.find(s => s.sceneName === currentProgramSceneName) || scenes[scenes.length - 1];
    if (!scene) return res.json({ sources: [], scene: null });
    const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene.sceneName });
    const overlayNames = new Set(overlayObsSources.map(s => s.name));
    res.json({
      scene: scene.sceneName,
      sources: sceneItems.map(i => {
        const overlay = overlayNames.has(i.sourceName);
        return { id: i.sceneItemId, name: i.sourceName, enabled: i.sceneItemEnabled, kind: overlay ? 'Crosscurrent overlay' : sourceKind(i), overlay };
      })
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/obs/source', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  const { scene, id, enabled } = req.body;
  if (!scene || id == null) return res.status(400).json({ error: 'scene and id required' });
  try {
    await obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId: id, sceneItemEnabled: enabled });
    broadcast({ event: 'obs_source', scene, id, enabled });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/obs/status', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  try {
    const [streamStatus, recordStatus, stats] = await Promise.all([
      obs.call('GetStreamStatus'),
      obs.call('GetRecordStatus'),
      obs.call('GetStats').catch(() => null), // nice to have; the rest must still come back
    ]);
    res.json({
      fps: stats?.activeFps ?? null,
      cpu: stats?.cpuUsage ?? null,
      // Frames the stream output dropped, which is what OBS's own status bar calls dropped.
      droppedPercent: streamStatus.outputActive && streamStatus.outputTotalFrames
        ? streamStatus.outputSkippedFrames / streamStatus.outputTotalFrames * 100 : null,
      bitrateKbps: obsBitrate(streamStatus, Date.now()),
      streaming: streamStatus.outputActive,
      streamTime: streamStatus.outputTimecode,
      recording: recordStatus.outputActive,
      recordTime: recordStatus.outputTimecode,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/obs/stream', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  const { action } = req.body; // 'start' | 'stop' | 'toggle'
  try {
    if (action === 'start')       await obs.call('StartStream');
    else if (action === 'stop')   await obs.call('StopStream');
    else if (action === 'toggle') await obs.call('ToggleStream');
    addLog('obs', 'stream', `Stream ${action}`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/obs/record', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  const { action } = req.body; // 'start' | 'stop' | 'toggle'
  try {
    if (action === 'start')       await obs.call('StartRecord');
    else if (action === 'stop')   await obs.call('StopRecord');
    else if (action === 'toggle') await obs.call('ToggleRecord');
    addLog('obs', 'record', `Recording ${action}`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const readMixer = () => mixer.readMixer(obs, { savedMic: process.env.MIXER_MIC, overlayNames: new Set(overlayObsSources.map(s => s.name)) });

app.get('/api/obs/mixer', async (req, res) => {
  if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
  try { res.json(await readMixer()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Every change names a source and says what it should be, never "toggle".
function mixerPost(path, valid, run) {
  app.post(`/api/obs/mixer/${path}`, async (req, res) => {
    if (!state.obs.connected) return res.status(503).json({ error: 'OBS not connected' });
    const body = req.body || {};
    if (typeof body.name !== 'string' || !body.name || !valid(body)) return res.status(400).json({ error: 'Invalid' });
    try {
      if (await run(body) === false) return res.status(400).json({ error: 'Invalid' });
      mixerChanged();
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

mixerPost('level', b => mixer.clampDb(b.db) !== null,
  b => obs.call('SetInputVolume', { inputName: b.name, inputVolumeDb: mixer.clampDb(b.db) }));
mixerPost('mute', b => typeof b.muted === 'boolean', async ({ name, muted }) => {
  await mixer.setMute(obs, name, muted);
  addLog('obs', 'mixer', `${muted ? 'Muted' : 'Unmuted'} "${name}"`);
});
mixerPost('stream', b => typeof b.on === 'boolean', async ({ name, on }) => {
  await mixer.setStream(obs, name, on);
  addLog('obs', 'mixer', `Stream ${on ? 'on' : 'off'} for "${name}"`);
});
mixerPost('monitor', b => typeof b.on === 'boolean', async ({ name, on }) => {
  await mixer.setMonitor(obs, name, on);
  addLog('obs', 'mixer', `Headphones ${on ? 'on' : 'off'} for "${name}"`);
});
mixerPost('mic', () => true, async ({ name }) => {
  if (!(await readMixer()).mic.candidates.includes(name)) return false;
  process.env.MIXER_MIC = name;
  persistSettings();
});

app.get('/api/commands', (req, res) => res.json({ commands: state.commands }));
app.post('/api/commands', (req, res) => {
  const { commands } = req.body;
  if (typeof commands !== 'object') return res.status(400).json({ error: 'Invalid' });
  for (const [key, val] of Object.entries(commands)) {
    if (state.commands[key]) {
      if (typeof val.enabled === 'boolean') state.commands[key].enabled = val.enabled;
      if (PERMISSION_LEVELS.includes(val.permission)) state.commands[key].permission = floorPermission(key, val.permission);
      if (Array.isArray(val.sources)) state.commands[key].sources = val.sources;
      if (typeof val.response === 'string') state.commands[key].response = val.response;
    }
  }
  process.env.COMMANDS_CONFIG = JSON.stringify(state.commands);
  persistSettings();
  broadcast({ event: 'commands_update', commands: state.commands });
  relayClient.commandsChanged();
  addLog('system', 'settings', 'Command config updated');
  res.json({ ok: true });
});

app.get('/api/custom-commands', (req, res) => res.json({ commands: state.customCommands }));
app.post('/api/custom-commands', (req, res) => {
  const { commands } = req.body;
  if (typeof commands !== 'object') return res.status(400).json({ error: 'Invalid' });
  state.customCommands = {};
  for (const [key, val] of Object.entries(commands)) {
    const name = key.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!name) continue;
    const match = ['command','contains','starts'].includes(val.match) ? val.match : 'command';
    state.customCommands[name] = {
      enabled:    typeof val.enabled === 'boolean' ? val.enabled : true,
      permission: PERMISSION_LEVELS.includes(val.permission) ? val.permission : 'everyone',
      sources:    Array.isArray(val.sources) ? val.sources : ['chat'],
      response:   typeof val.response === 'string' ? val.response : '',
      description: typeof val.description === 'string' ? val.description : '',
      match,
      trigger:    match !== 'command' && typeof val.trigger === 'string' ? val.trigger : '',
    };
  }
  process.env.CUSTOM_COMMANDS = JSON.stringify(state.customCommands);
  persistSettings();
  broadcast({ event: 'custom_commands_update', commands: state.customCommands });
  relayClient.commandsChanged();
  addLog('system', 'settings', 'Custom commands updated');
  res.json({ ok: true });
});

// --- Plugin API ---
app.get('/api/plugins', (req, res) => {
  const plugins = Array.from(loadedPlugins.values()).map(({ manifest, filePath, enabled }) => ({
    id:          manifest.id,
    name:        manifest.name,
    version:     manifest.version  || '1.0.0',
    description: manifest.description || '',
    author:      manifest.author   || '',
    panel:       manifest.panel    || null,
    enabled,
    file:        require('path').basename(filePath),
    commands:    Object.keys(state.pluginCommands).filter(c => state.pluginCommands[c].pluginId === manifest.id)
  }));
  res.json({ plugins });
});

app.post('/api/plugins/:id/toggle', (req, res) => {
  const entry = loadedPlugins.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Plugin not found' });
  entry.enabled = !entry.enabled;
  pluginStore[`__enabled_${req.params.id}`] = entry.enabled;
  savePluginStore();
  unhookPlugin(req.params.id);
  loadPlugin(entry.filePath);
  broadcast({ event: 'plugins_update' });
  res.json({ ok: true, enabled: entry.enabled });
});

app.post('/api/plugins/upload', (req, res) => {
  const { filename, content } = req.body;
  if (!filename || !content) return res.status(400).json({ error: 'Missing filename or content' });
  if (!filename.endsWith('.js')) return res.status(400).json({ error: 'Only .js files are allowed' });
  const safeName = require('path').basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = require('path').join(PLUGINS_DIR, safeName);
  try {
    fs.writeFileSync(filePath, content, 'utf8');
    const manifest = loadPlugin(filePath);
    if (!manifest) { fs.unlinkSync(filePath); return res.status(400).json({ error: 'Plugin failed to load — check format' }); }
    broadcast({ event: 'plugins_update' });
    res.json({ ok: true, id: manifest.id, name: manifest.name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/plugins/:id', (req, res) => {
  const entry = loadedPlugins.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'Plugin not found' });
  try { fs.unlinkSync(entry.filePath); } catch {}
  unhookPlugin(req.params.id);
  loadedPlugins.delete(req.params.id);
  delete pluginStore[req.params.id];
  delete pluginStore[`__enabled_${req.params.id}`];
  savePluginStore();
  broadcast({ event: 'plugins_update' });
  addLog('plugin', 'unload', `Removed: ${entry.manifest.name}`);
  res.json({ ok: true });
});

app.get('/api/state', (req, res) => res.json({
  obs: state.obs, media: state.media, twitch: state.twitch, log: state.log,
  mediaMode: process.env.MEDIA_CONTROL_MODE || 'os',
  srMode: process.env.SONG_REQUEST_MODE || 'chat',
  srRedeemName: process.env.SONG_REQUEST_REDEEM_NAME || '',
  srEnabled: process.env.SONG_REQUEST_ENABLED !== 'false'
}));

const SETTINGS_KEYS = [
  'JELLYFIN_URL','JELLYFIN_API_KEY','JELLYFIN_USERNAME','JELLYFIN_PASSWORD','JELLYFIN_DEVICE_ID',
  'OBS_HOST','OBS_PORT','OBS_PASSWORD','LISTENER_PORT','SCRIPT_ALLOWLIST','TWITCH_CLIENT_ID',
  'TWITCH_CLIENT_SECRET','MEDIA_CONTROL_MODE','CIDER_TOKEN','SONG_REQUEST_MODE','SONG_REQUEST_REDEEM_NAME',
  'SONG_REQUEST_ENABLED','SONG_REQUEST_APPROVAL','SONG_REQUEST_FILTERS','CIDER_STOREFRONT',
  'TWITCH_BOT_USERNAME','TWITCH_BOT_OAUTH','TWITCH_OAUTH','TWITCH_CHANNEL',
  'ALERT_MODE','ALERT_OBS_SOURCE','ALERT_OBS_DURATION','OVERLAYS_ENABLED','NOWPLAYING_CONFIG','OVERLAY_MODE',
  'SEVENTV_ENABLED','BTTV_ENABLED','FFZ_ENABLED','SEVENTV_BADGES_ENABLED',
  'SPOTIFY_CLIENT_ID','SPOTIFY_ACCESS_TOKEN','SPOTIFY_REFRESH_TOKEN','SPOTIFY_TOKEN_EXPIRY',
  'TTS_ENABLED','TTS_VOICE','TTS_RATE',
  'TTS_CHAT_ENABLED','TTS_CHAT_PERMISSION','TTS_CHAT_SAY_NAME','TTS_CHAT_MAX_LENGTH',
  'TTS_IGNORE_USERS','TTS_NAME_ALIASES',
  'COMMANDS_ENABLED','MEDIA_ENABLED','AUDIO_ENABLED','OVERLAYS_MASTER_ENABLED',
  'TTS_BITS_THRESHOLD',
  'TTS_REDEMPTIONS_ENABLED','TTS_REDEMPTION_NAMES',
  'TTS_ALERTS_ENABLED','TTS_ALERT_TYPES',
  'RELAY_ENABLED','RELAY_URL','RELAY_DEFER_COMMANDS',
  'URL_ACTIONS_ENABLED',
];

app.get('/settings', (req, res) => {
  const settings = {};
  for (const key of SETTINGS_KEYS) {
    if (process.env[key] !== undefined) settings[key] = process.env[key];
  }
  // Write-only: the page needs to know there is a Cider token, never what it is.
  settings.CIDER_TOKEN_SET = !!settings.CIDER_TOKEN;
  delete settings.CIDER_TOKEN;
  res.json(settings);
});

// What the init message carries: when one of these changes, every page gets a new one.
const INIT_KEYS = ['MEDIA_CONTROL_MODE','SONG_REQUEST_MODE','SONG_REQUEST_REDEEM_NAME',
  'ALERT_MODE','ALERT_OBS_SOURCE','ALERT_OBS_DURATION','TWITCH_BOT_USERNAME'];

/**
 * Takes changed settings while running, and reconnects only what they touch.
 * Anything not named here is read from process.env each time it is used.
 *
 * LISTENER_PORT is the exception: the server keeps the port it opened with. In the
 * app, main.js starts a new listener for that one.
 */
function applySettings(patch) {
  const updated = []; // keys whose value actually changed
  for (const [key, value] of Object.entries(patch)) {
    if (!SETTINGS_KEYS.includes(key)) continue;
    const current = process.env[key] ?? '';
    if (current !== value) {
      process.env[key] = value;
      updated.push(key);
    }
  }
  const changed = (...keys) => updated.some(k => keys.includes(k));
  if (updated.length) addLog('system', 'settings', `Changed: ${updated.join(', ')}`);
  // Saving the connection settings also gives a paused service another go.
  if (changed('OBS_HOST', 'OBS_PORT', 'OBS_PASSWORD') || (state.obs.paused && 'OBS_HOST' in patch)) reconnectOBS();
  if (changed('TWITCH_OAUTH', 'TWITCH_CHANNEL', 'TWITCH_CLIENT_ID') || (state.twitch.paused && 'TWITCH_OAUTH' in patch)) {
    twitchAuthFailed = false;  // clear auth-failure latch so reconnect is allowed with new credentials
    twitchReconnectAttempts = 0;
    state.twitch.paused = false;
    dropTwitchSocket();
    connectTwitchEventSub();
  }
  if (updated.some(k => k.startsWith('JELLYFIN_'))) {
    jellyfinToken = null; jellyfinUserId = null; jellyfinBaseUrl = null;
    jellyfinBorrowed = false; jellyfinProblem = ''; jellyfinBorrowTriedAt = 0;
  }
  if (updated.some(k => k.startsWith('JELLYFIN_')) || changed('MEDIA_CONTROL_MODE', 'CIDER_TOKEN')) checkMediaConnection();
  if (changed('MEDIA_CONTROL_MODE', 'CIDER_TOKEN', 'MEDIA_ENABLED')) {
    ciderHasQueueApi = true;
    for (const e of state.queue) delete e.during; // that was the other player's song
    nowPlayingStartPolling();
    // The poller only speaks up about a song, so a silent player would leave the
    // last one's on the overlay.
    broadcast(nowPlayingPayload(null));
  }
  if (changed('SEVENTV_ENABLED', 'BTTV_ENABLED', 'FFZ_ENABLED')) {
    // Bust the emote cache, and have the open pages fetch again
    invalidateEmoteCache();
    broadcast({ event: 'seventv_ready' });
  }
  // The relay signs in with the Twitch token.
  if (updated.some(k => k.startsWith('RELAY_')) || changed('TWITCH_OAUTH')) relayClient.reload();
  // Turning the Commands category off changes what this app can run, so the relay
  // has to hear about it. Without this Guard keeps forwarding triggers and gets
  // ok with no reply, which reads as a working command that answered nothing.
  if (changed('COMMANDS_ENABLED')) relayClient.commandsChanged();
  if (updated.length) persistSettings();
  // An overlay switched off while OBS has it on air reads differently.
  if (changed('OVERLAYS_ENABLED', 'OVERLAYS_MASTER_ENABLED')) broadcastOverlayStates();
  if (changed(...INIT_KEYS)) broadcast(initPayload());
  return updated;
}

app.post('/settings', (req, res) => res.json({ ok: true, updated: applySettings(req.body) }));

// Everything a page needs to start from. Pages take it again at any time.
function initPayload() {
  return {
    event: 'init',
    obs: state.obs, media: state.media, twitch: state.twitch, log: state.log,
    mediaMode: process.env.MEDIA_CONTROL_MODE || 'os',
    srMode: process.env.SONG_REQUEST_MODE || 'chat',
    srRedeemName: process.env.SONG_REQUEST_REDEEM_NAME || '',
    srEnabled: process.env.SONG_REQUEST_ENABLED !== 'false',
    queue: state.queue, history: state.history, wishlist: state.wishlist,
    commands: state.commands,
    customCommands: state.customCommands,
    relay: relayClient.status(),
    plugins: Array.from(loadedPlugins.values()).map(({ manifest, enabled }) => ({
      id: manifest.id, name: manifest.name, version: manifest.version || '1.0.0',
      description: manifest.description || '', author: manifest.author || '',
      panel: manifest.panel || null, enabled
    })),
    alertMode: process.env.ALERT_MODE || 'browser_source',
    alertObsSource: process.env.ALERT_OBS_SOURCE || '',
    alertObsDuration: parseInt(process.env.ALERT_OBS_DURATION) || 5000,
    alertBrowserSourceUrl: `http://localhost:${PORT}/alerts`,
    devMode: DEV_MODE,
    botUsername: process.env.TWITCH_BOT_USERNAME || '',
    overlayUsage: overlayStates(),
    chatMod: chatModInfo(),
    holds: holds.list(),
  };
}

wss.on('connection', (ws, req) => {
  const overlay = overlayForSocket(req.url);
  if (overlay) {
    overlaySockets.set(ws, overlay);
    ws.on('close', () => { overlaySockets.delete(ws); broadcastOverlayStates(); });
    broadcastOverlayStates();
  }
  ws.on('close', () => { if (mixerSockets.delete(ws)) syncMeters(); });
  // Whatever is playing right now, so a source that connected mid-song is not
  // blank until the next track change.
  ws.send(JSON.stringify(nowPlayingPayload(nowPlayingCurrent)));
  ws.send(JSON.stringify(initPayload()));

  // Handle incoming commands from WebSocket clients (e.g. Macro Deck plugin)
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg.action) return;

    try {
      switch (msg.action) {
        case 'mixer_meters':
          if (msg.on === true) mixerSockets.add(ws); else mixerSockets.delete(ws);
          syncMeters();
          break;
        case 'obs_scene':
          if (msg.scene && state.obs.connected) {
            await obs.call('SetCurrentProgramScene', { sceneName: msg.scene });
            broadcast({ event: 'obs_scene', scene: msg.scene });
            addLog('obs', 'ws:scene', `Switched to "${msg.scene}"`);
          }
          break;
        case 'obs_stream':
          if (state.obs.connected) {
            if (msg.start === true)       await obs.call('StartStream');
            else if (msg.start === false) await obs.call('StopStream');
            else                          await obs.call('ToggleStream');
            addLog('obs', 'ws:stream', msg.start != null ? (msg.start ? 'started' : 'stopped') : 'toggled');
          }
          break;
        case 'obs_record':
          if (state.obs.connected) {
            if (msg.start === true)       await obs.call('StartRecord');
            else if (msg.start === false) await obs.call('StopRecord');
            else                          await obs.call('ToggleRecord');
            addLog('obs', 'ws:record', msg.start != null ? (msg.start ? 'started' : 'stopped') : 'toggled');
          }
          break;
        case 'obs_source':
          if (state.obs.connected && msg.scene && msg.id != null) {
            await obs.call('SetSceneItemEnabled', { sceneName: msg.scene, sceneItemId: msg.id, sceneItemEnabled: !!msg.enabled });
            broadcast({ event: 'obs_source', scene: msg.scene, id: msg.id, enabled: !!msg.enabled });
          }
          break;
        case 'chat_send':
          // Deliberately no channel argument. This socket has no auth, so letting
          // it name a channel would let anything on the network post as us in
          // any room. The dashboard sends through /api/chat/send instead.
          // Commands do not run from this socket, and must not go out as chat either.
          if (msg.text && !isCommandText(msg.text)) await sendChatMessage(msg.text, msg.sender || 'auto');
          break;
        case 'command': {
          // Execute any built-in or custom command as broadcaster, bypassing chat
          const fakeEvent = { badges: [{ set_id: 'broadcaster' }] };
          const text = `!${(msg.cmd || '').replace(/^!/, '')}${msg.args ? ' ' + msg.args : ''}`;
          await dispatchCommand(fakeEvent, 'chat', msg.user || 'MacroDeck', text);
          break;
        }
        default:
          break;
      }
    } catch (err) {
      addLog('system', 'ws:cmd', `Error handling "${msg.action}": ${err.message}`, false);
    }
  });
});

// --- Twitch OAuth flow ---
// Uses Authorization Code + PKCE flow (no client secret needed).
// A built-in Client ID is baked in; users can override it in Advanced settings.
//
// Redirect URIs to register in dev.twitch.tv:
//   http://localhost:3773/twitch/auth/callback  ← dedicated auth port (primary)
//   http://localhost:3000/twitch/auth/callback  ← fallbacks (in case port 3773 is blocked)
//   http://localhost:3001/twitch/auth/callback
//   http://localhost:3002/twitch/auth/callback
//
// Flow:
//   1. POST /twitch/auth/start (or /bot/start) → opens system browser
//   2. Twitch redirects to GET /twitch/auth/callback?code=xxx&state=xxx
//   3. Server exchanges code → token via PKCE (no secret required)
//   4. Server fetches username, auto-saves channel / bot-username, broadcasts via WebSocket
//   5. Dashboard updates status and saves tokens

const TWITCH_SCOPES = BROADCASTER_SCOPES.join(' ');

const TWITCH_BOT_SCOPES = 'user:write:chat';

// Dedicated auth port — always used as the primary redirect URI.
// Falls back to LISTENER_PORT if this port can't be bound.
const AUTH_PORT = 3773;
let authServerPort = null;

// Pending flows keyed by state token: { type, clientId, redirectUri, pkceVerifier, expiresAt }
const pendingOAuthFlows = new Map();

// Clean up expired flows every 10 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of pendingOAuthFlows) {
    if (val.expiresAt < now) pendingOAuthFlows.delete(key);
  }
  for (const [key, val] of spotifyPendingAuth) {
    if (val.expiresAt < now) spotifyPendingAuth.delete(key);
  }
}, 600000);

function generateCodeVerifier() {
  return crypto.randomBytes(32).toString('base64url');
}
function generateCodeChallenge(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

function openBrowser(url) {
  const { exec } = require('child_process');
  const platform = require('os').platform();
  const safe = url.replace(/"/g, '\\"');
  const cmd = platform === 'win32' ? `start "" "${safe}"` :
              platform === 'darwin' ? `open "${safe}"` : `xdg-open "${safe}"`;
  exec(cmd, (err) => {
    if (err) addLog('system', 'twitch', `Could not open browser: ${err.message}`, false);
  });
}

function getRedirectUri() {
  // Prefer the dedicated auth port; fall back to the main app port if auth server didn't start.
  const port = authServerPort || process.env.LISTENER_PORT || PORT;
  return `http://localhost:${port}/twitch/auth/callback`;
}

function startOAuthFlow(clientId, scopes, flowType, res) {
  const redirectUri = getRedirectUri();
  const stateToken = crypto.randomBytes(16).toString('hex');
  const clientSecret = process.env.TWITCH_CLIENT_SECRET;

  const flow = { type: flowType, clientId, redirectUri, expiresAt: Date.now() + 600000 };

  const params = {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes,
    state: stateToken
  };

  if (!clientSecret) {
    // No secret — use PKCE (always the case for the built-in client ID)
    flow.pkceVerifier = generateCodeVerifier();
    params.code_challenge = generateCodeChallenge(flow.pkceVerifier);
    params.code_challenge_method = 'S256';
  }

  pendingOAuthFlows.set(stateToken, flow);

  const authUrl = `https://id.twitch.tv/oauth2/authorize?` + new URLSearchParams(params);
  // Open the system browser on behalf of the user (desktop installs)
  openBrowser(authUrl);
  addLog('system', 'twitch', `OAuth: opened browser (${flowType})`);
  // Also return authUrl so the frontend can show a fallback link
  res.json({ ok: true, redirectUri, authUrl });
}

app.get('/twitch/auth/info', (req, res) => {
  res.json({ redirectUri: getRedirectUri() });
});

app.post('/twitch/auth/start', (req, res) => {
  startOAuthFlow(getEffectiveClientId(), TWITCH_SCOPES, 'broadcaster', res);
});

app.post('/twitch/auth/bot/start', (req, res) => {
  startOAuthFlow(getEffectiveClientId(), TWITCH_BOT_SCOPES, 'bot', res);
});

// Shared OAuth callback handler — mounted on both the main app and the dedicated auth server
async function handleOAuthCallback(req, res) {
  const pageStyle = `<style>
    body { font-family: -apple-system, sans-serif; background: #111113; color: #f5f5f7;
           display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { background: #1c1c1e; border: 1px solid #3a3a3c; border-radius: 12px;
            padding: 28px 36px; text-align: center; max-width: 420px; }
    h2 { margin: 0 0 8px; font-size: 18px; }
    p  { margin: 0; font-size: 13px; color: #aeaeb2; }
    .ok   { color: #32d74b; font-size: 32px; }
    .fail { color: #ff453a; font-size: 32px; }
  </style>`;

  function page(icon, title, msg) {
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Crosscurrent</title>${pageStyle}</head>
      <body><div class="card"><div>${icon}</div><h2>${title}</h2><p>${msg}</p></div></body></html>`;
  }

  const { code, state, error, error_description } = req.query;

  if (error) {
    addLog('system', 'twitch', `OAuth denied: ${error}`, false);
    // Escaped: this is whatever the redirect URL says, and anyone can build that URL.
    return res.send(page('❌', 'Authorization cancelled', escapeHtml(error_description || error)));
  }
  if (!code || !state) {
    return res.send(page('❌', 'Missing parameters', 'No code or state in the redirect. Please try again.'));
  }

  const flow = pendingOAuthFlows.get(state);
  if (!flow) {
    return res.send(page('❌', 'Session expired', 'This authorization link has expired. Please try again from the app.'));
  }
  if (flow.expiresAt < Date.now()) {
    pendingOAuthFlows.delete(state);
    return res.send(page('❌', 'Session expired', 'The authorization timed out. Please try again.'));
  }
  pendingOAuthFlows.delete(state);

  try {
    const clientSecret = process.env.TWITCH_CLIENT_SECRET;
    const bodyParams = new URLSearchParams({
      client_id: flow.clientId,
      code,
      grant_type: 'authorization_code',
      redirect_uri: flow.redirectUri
    });
    if (clientSecret) {
      bodyParams.set('client_secret', clientSecret);
    } else if (flow.pkceVerifier) {
      bodyParams.set('code_verifier', flow.pkceVerifier);
    }

    const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: bodyParams
    });
    const tokenData = await tokenRes.json();

    if (!tokenRes.ok || !tokenData.access_token) {
      const msg = tokenData.message || `HTTP ${tokenRes.status}`;
      addLog('system', 'twitch', `OAuth token exchange failed: ${msg}`, false);
      return res.send(page('❌', 'Token exchange failed', escapeHtml(msg) + '<br><br>Check your Client ID in Advanced settings.'));
    }

    // Fetch the username for the account that just authorized
    let username = '';
    try {
      const userRes = await fetch('https://api.twitch.tv/helix/users', {
        headers: {
          'Authorization': `Bearer ${tokenData.access_token}`,
          'Client-Id': flow.clientId
        }
      });
      if (userRes.ok) {
        const userData = await userRes.json();
        username = userData.data?.[0]?.login || '';
      }
    } catch {}

    const oauthToken = `oauth:${tokenData.access_token}`;

    if (flow.type === 'bot') {
      process.env.TWITCH_BOT_OAUTH = oauthToken;
      if (username) { process.env.TWITCH_BOT_USERNAME = username; }
      persistSettings();
      addLog('system', 'twitch', `Bot OAuth token acquired${username ? ` (${username})` : ''}`);
      broadcast({ event: 'oauth_bot_token', token: oauthToken, username });
      res.send(page('✅', 'Bot authorized!', `Logged in as <strong>${escapeHtml(username || 'unknown')}</strong>. You can close this tab.`));
    } else {
      process.env.TWITCH_OAUTH = oauthToken;
      if (username) { process.env.TWITCH_CHANNEL = username; }
      persistSettings();
      addLog('system', 'twitch', `OAuth token acquired${username ? ` (${username})` : ''}`);
      broadcast({ event: 'oauth_token', token: oauthToken, username });
      // Reconnect EventSub with the fresh token
      dropTwitchSocket();
      setTimeout(connectTwitchEventSub, 500);
      res.send(page('✅', 'Authorized!', `Logged in as <strong>${escapeHtml(username || 'unknown')}</strong>. You can close this tab.`));
    }
  } catch (err) {
    addLog('system', 'twitch', `OAuth callback error: ${err.message}`, false);
    res.send(page('❌', 'Error', escapeHtml(err.message)));
  }
}

// Mount callback on main app (handles fallback ports 3000–3002 for browser usage)
app.get('/twitch/auth/callback', handleOAuthCallback);

// --- Spotify OAuth routes ---
// PKCE, not the plain code flow: that one needs the client secret at /api/token,
// which a desktop app can't keep. And 127.0.0.1, not localhost: Spotify refuses
// localhost redirect URIs and matches the registered one exactly.
const SPOTIFY_REDIRECT_URI = `http://127.0.0.1:${PORT}/api/spotify/callback`;
const spotifyPendingAuth = new Map(); // state -> { verifier, expiresAt }

// The callback page reflects Spotify's error text, and this origin can drive the
// broadcaster socket, so nothing from the query string goes out unescaped.
function spotifyAuthPage(message) {
  const safe = String(message).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  return `<html><body style="font-family:sans-serif;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><h2>${safe}</h2></body></html>`;
}

app.get('/api/spotify/auth', (req, res) => {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  if (!clientId) return res.status(400).send('SPOTIFY_CLIENT_ID not set. Add it in Settings → Spotify.');
  const state = crypto.randomBytes(16).toString('hex');
  const verifier = generateCodeVerifier();
  spotifyPendingAuth.set(state, { verifier, expiresAt: Date.now() + 600000 });
  const params = new URLSearchParams({
    client_id:             clientId,
    response_type:         'code',
    redirect_uri:          SPOTIFY_REDIRECT_URI,
    scope:                 SPOTIFY_SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge:        generateCodeChallenge(verifier),
    show_dialog:           'true',
  });
  res.redirect(`https://accounts.spotify.com/authorize?${params}`);
});

app.get('/api/spotify/callback', async (req, res) => {
  const { code, error, state } = req.query;
  const pending = spotifyPendingAuth.get(state);
  spotifyPendingAuth.delete(state);
  if (error || !code) return res.send(spotifyAuthPage(`Spotify auth failed: ${error || 'no code'}`));
  if (!pending || pending.expiresAt < Date.now()) return res.send(spotifyAuthPage('Spotify auth expired or did not start here. Try Connect again.'));
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  try {
    const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:    'authorization_code',
        code,
        redirect_uri:  SPOTIFY_REDIRECT_URI,
        client_id:     clientId,
        code_verifier: pending.verifier,
      }),
    });
    const data = await tokenRes.json();
    if (!data.access_token) throw new Error(data.error_description || 'Token exchange failed');
    process.env.SPOTIFY_ACCESS_TOKEN  = data.access_token;
    process.env.SPOTIFY_REFRESH_TOKEN = data.refresh_token;
    process.env.SPOTIFY_TOKEN_EXPIRY  = String(Date.now() + (data.expires_in - 60) * 1000);
    persistSettings();
    broadcast({ event: 'spotify_connected' });
    addLog('system', 'spotify', 'Spotify connected');
    checkMediaConnection();
    if (mediaMode() === 'spotify') nowPlayingStartPolling();
    res.send(spotifyAuthPage('✓ Spotify connected! You can close this tab.'));
  } catch (err) {
    res.send(spotifyAuthPage(`Spotify auth failed: ${err.message}`));
  }
});

/**
 * Forget a connected account.
 *
 * Clears the stored credentials and tears down whatever they were driving.
 * Only the token is dropped - channel and bot username are left alone, since
 * they are also plain settings a user may have typed themselves.
 */
app.post('/api/twitch/disconnect/:which', (req, res) => {
  const which = req.params.which;
  if (which === 'broadcaster') {
    process.env.TWITCH_OAUTH = '';
    persistSettings();
    // Drop the socket rather than waiting for Twitch to reject the dead token.
    dropTwitchSocket();
    state.twitch.connected = false;
    broadcast({ event: 'status', service: 'twitch', connected: false, paused: false });
    broadcast({ event: 'twitch_disconnected', which });
    addLog('system', 'twitch', 'Broadcaster account disconnected');
  } else if (which === 'bot') {
    // The bot is only ever a sender; nothing is subscribed on its behalf, so
    // there is no socket to tear down. sendChatMessage falls back to the
    // broadcaster on its own once these are empty.
    process.env.TWITCH_BOT_OAUTH = '';
    process.env.TWITCH_BOT_USERNAME = '';
    persistSettings();
    broadcast({ event: 'twitch_disconnected', which });
    addLog('system', 'twitch', 'Bot account disconnected — messages will send as the broadcaster');
  } else {
    return res.status(400).json({ error: 'Unknown account' });
  }
  res.json({ ok: true });
});

app.post('/api/cider/disconnect', (req, res) => {
  process.env.CIDER_TOKEN = '';
  persistSettings();
  if (mediaMode() === 'cider') nowPlayingStopPolling();
  addLog('system', 'cider', 'Cider token cleared');
  checkMediaConnection();
  res.json({ ok: true });
});

app.post('/api/spotify/disconnect', (req, res) => {
  process.env.SPOTIFY_ACCESS_TOKEN  = '';
  process.env.SPOTIFY_REFRESH_TOKEN = '';
  process.env.SPOTIFY_TOKEN_EXPIRY  = '';
  persistSettings();
  if (mediaMode() === 'spotify') nowPlayingStopPolling();
  broadcast({ event: 'spotify_disconnected' });
  addLog('system', 'spotify', 'Spotify disconnected');
  checkMediaConnection();
  res.json({ ok: true });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    // Exit 0 on purpose. electron/main.js restarts the listener on any non-zero
    // exit, so throwing here produced an unhandled 'error', a stack trace, and
    // a re-fork every 3 seconds forever - against a port that was never going
    // to free up. The usual cause is a second copy of the app already running.
    console.error(`Port ${PORT} is already in use. Another copy of Crosscurrent is probably running - close it, or change the listener port in Settings.`);
    process.exit(0);
  }
  console.error(`Listener server error: ${err.message}`);
  process.exit(0);
});

// 127.0.0.1, not every interface: this dashboard acts as the broadcaster, so nothing
// but this machine may reach it. Overlays must be loaded by OBS on this same machine.
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Listener running on http://localhost:${PORT}`);
  nowPlayingStartPolling();
});

// --- Dedicated OAuth auth server (port 3773) ---
// Skipped when running inside Electron — main.js owns the OAuth flow there and
// spins up its own one-time server on port 3773 per-auth-attempt, which is far
// more reliable than a persistent server that can be lost on listener restarts.
if (!process.env.ELECTRON_MODE) {
  const authApp = express();
  const authServer = http.createServer(authApp);
  authApp.get('/twitch/auth/callback', handleOAuthCallback);
  authServer.listen(AUTH_PORT, '127.0.0.1', () => {
    authServerPort = AUTH_PORT;
    console.log(`Auth server running on http://localhost:${AUTH_PORT}`);
  }).on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`Auth port ${AUTH_PORT} already in use — OAuth will fall back to main app port`);
    }
  });
}

relayClient.init({
  state,
  broadcast,
  addLog,
  dispatchCommand,
  approveQueueEntry,
  skipQueueEntry,
  setReplyInterceptor,
});

// --- URL actions (url-actions.js): links like fallwater-crosscurrent://music/next,
// passed on by electron/main.js. Off unless turned on in Settings, since any web
// page can open a link: the parser already keeps out everything that starts or
// stops the stream, sends chat or runs a command.
const { oldestPending } = require('./url-actions');
async function runUrlAction(action) {
  if (process.env.URL_ACTIONS_ENABLED !== 'true') {
    addLog('system', 'url', 'A link was opened, but URL actions are off in Settings', false);
    return;
  }
  // Run here rather than through the chat commands, which answer in chat.
  switch (action?.kind) {
    case 'music': {
      if (!['play', 'pause', 'next', 'prev'].includes(action.action)) return;
      const { label, control } = mediaAdapter();
      await control(action.action);
      addLog('system', `url:${action.action}`, `link \u2192 ${label}`);
      return;
    }
    case 'scene':
      if (typeof action.name !== 'string' || !action.name) return;
      if (!state.obs.connected) { addLog('obs', 'url:scene', 'OBS is not connected', false); return; }
      await obs.call('SetCurrentProgramScene', { sceneName: action.name });
      addLog('obs', 'url:scene', `link \u2192 ${action.name}`);
      return;
    case 'source': {
      if (typeof action.name !== 'string' || !action.name) return;
      if (!state.obs.connected) { addLog('obs', 'url:source', 'OBS is not connected', false); return; }
      const { scenes } = await obs.call('GetSceneList');
      for (const scene of scenes) {
        const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: scene.sceneName });
        const item = sceneItems.find(i => i.sourceName === action.name);
        if (!item) continue;
        await obs.call('SetSceneItemEnabled', { sceneName: scene.sceneName, sceneItemId: item.sceneItemId, sceneItemEnabled: !!action.visible });
        addLog('obs', 'url:source', `link \u2192 ${action.name} ${action.visible ? 'on' : 'off'}`);
        return;
      }
      addLog('obs', 'url:source', `Source not found: ${action.name}`, false);
      return;
    }
    case 'sound':
      // A sound from the sounds folder by name: never an address or a path.
      if (typeof action.name === 'string' && /^[^\/\\:]+$/.test(action.name) && !action.name.includes('..')) await cmdSound('link', action.name);
      return;
    case 'queue': {
      const entry = oldestPending(state.queue);
      if (!entry) { addLog('jellyfin', 'queue', 'Link: no request is waiting'); return; }
      if (action.action === 'approve-next') await approveQueueEntry(entry.id, 'link');
      else if (action.action === 'skip-next') skipQueueEntry(entry.id, 'link');
      return;
    }
    default:
      addLog('system', 'url', 'A link Crosscurrent does not know', false);
  }
}
process.on('message', (msg) => {
  if (msg?.type === 'url-action') runUrlAction(msg.action).catch(err => addLog('system', 'url', err.message, false));
});
