# Crosscurrent redesign inventory: settings, log, WebSocket

Pulled from the code at `35b7aee` on `dev` plus the uncommitted Spotify PKCE fix. Sources: `public/index.html` (settings markup and field map), `listener.js` (`PERSIST_KEYS`, defaults, `addLog`, `broadcast`), `electron/main.js` (`STORE_SCHEMA`). Every setting is stored as a string; "type" below is the control the current dashboard uses.

Types: toggle, choice (segmented or select, options listed), text, number, list (comma or newline separated), secret (password field), color, json (an object stored under one key, edited as several fields).

## Category master switches

Shown as a switch in the category header. Absent means on.

| Category | Key | Default | Tooltip in the current app |
|---|---|---|---|
| Commands | `COMMANDS_ENABLED` | true | Stop answering chat commands entirely. Custom commands and redeems included. |
| Media | `MEDIA_ENABLED` | true | Stop controlling the player. Now Playing and every media command go quiet. |
| Song Requests | `SONG_REQUEST_ENABLED` | true | Stop taking song requests. The queue stays as it is. |
| Overlays | `OVERLAYS_MASTER_ENABLED` | true | Stop serving every overlay. Browser sources go blank until this is back on. |
| Audio | `AUDIO_ENABLED` | true | Stop text to speech and sound effects playing on this machine. |

Connections and Advanced have no master switch on purpose (each service has its own connect state; Advanced is not a feature).

## Commands

Not form fields: three editable tables, each with its own Save button.

- **Built-in commands** (`COMMANDS_CONFIG`, json). Columns: enabled, command, description, permission, sources, response. Rows and defaults:
  - `!song` everyone, `!sr` everyone (sources also include `redemption_input`), `!tts` everyone
  - `!play` `!pause` `!skip` `!prev` `!scene` `!source` `!sound` `!record` moderator
  - `!run` and `!killswitch`: off by default, broadcaster only, and the backend never lets their permission drop below moderator.
  - Permission choices everywhere: everyone, subscriber (Subscribers+), vip (VIPs+), moderator (Moderators+), lead_moderator (Lead Mods+), broadcaster (Broadcaster only).
  - Sources: chat, whisper, redemption_input (multi-select dropdown).
  - Response supports `{user}`, `{song}`, `{result}`.
- **Custom commands** (`CUSTOM_COMMANDS`, json). Columns: enabled, trigger, match (`command` = !name, `contains`, `starts`), permission, sources, response, delete. Add form above the table.
- **Event triggers** (`EVENT_TRIGGERS`, json). Per Twitch event (follow, cheer, sub, resub, giftsub), each with enabled, chat response (blank skips), sound (name or URL), script path (optional), Test button.
- **Channel point redeems** (`REDEEM_ACTIONS`, json). Its own group; maps a reward name to an action. Needs Twitch affiliate.

## Media

| Key | Label | Type | Default | Shown when |
|---|---|---|---|---|
| `MEDIA_CONTROL_MODE` | Media Control Mode | choice: cascade, cider, jellyfin, os, spotify | os (backend), the UI highlights jellyfin until init arrives | always. Cascade and Cider buttons are hidden unless that app is detected on this machine |
| `JELLYFIN_URL` | Server URL | text | empty | mode = jellyfin |
| `JELLYFIN_API_KEY` | API Key | secret | empty | mode = jellyfin |
| `JELLYFIN_PASSWORD` | Password (used instead of API key) | secret | empty | mode = jellyfin |
| `JELLYFIN_USERNAME` | Username | text | empty | mode = jellyfin |
| `JELLYFIN_DEVICE_ID` | Device ID (blank = auto) | text | empty | mode = jellyfin |
| (read from Cider) | App Token status | status line | n/a | mode = cider |
| `CIDER_TOKEN` | Override Token | secret | empty | mode = cider |
| `CIDER_STOREFRONT` | (no UI, set internally) | text | empty | n/a |
| (OAuth) | Spotify Account | connect / disconnect button + status | not connected | mode = spotify |
| `SPOTIFY_CLIENT_ID` | Client ID | text | empty, no built-in exists | mode = spotify |
| `SPOTIFY_ACCESS_TOKEN`, `SPOTIFY_REFRESH_TOKEN`, `SPOTIFY_TOKEN_EXPIRY` | (no UI) | secret | empty | set by the OAuth flow |

Spotify setup facts for the flow: redirect URI `http://127.0.0.1:3000/api/spotify/callback` exactly (port follows `LISTENER_PORT`), app owner needs Premium, other accounts must be added in the Spotify dashboard's User Management, max 5. Player controls need an active Spotify device (otherwise "Spotify has no active device").

Cascade and OS modes have no settings group. Cascade is found automatically; OS uses media keys (and on macOS reads Spotify/Music directly).

## Song Requests

| Key | Label | Type | Default | Shown when |
|---|---|---|---|---|
| `SONG_REQUEST_ENABLED` | Enable Song Requests | toggle | true | always (also the category switch) |
| `SONG_REQUEST_APPROVAL` | Request Handling | choice: approve (Approve first), open (Open) | approve | always |
| `SONG_REQUEST_FILTERS.allowExplicit` | Allow Explicit | toggle | true | always. Has no effect in Jellyfin mode (Jellyfin does not report explicit) |
| `SONG_REQUEST_FILTERS.blockedArtists` | Blocked Artists | list, one per line | empty | always |
| `SONG_REQUEST_FILTERS.blockedSongs` | Blocked Songs | list, one per line | empty | always |
| `SONG_REQUEST_MODE` | Request Mode | choice: chat (Chat (!sr)), channel_points (Channel Points) | chat | always |
| `SONG_REQUEST_REDEEM_NAME` | Redeem Name | text | empty | mode = channel_points |

Search and queueing go through the active media mode (Jellyfin search for Cascade/Jellyfin, Apple Music for Cider, Spotify search for Spotify).

## Connections

### Twitch

| Key | Label | Type | Default | Notes |
|---|---|---|---|---|
| (OAuth) | Broadcaster Account | connect / disconnect + status | not connected | |
| (OAuth) | Bot Account (optional) | connect / disconnect + status | not connected | messages send as broadcaster without it |
| `SEVENTV_ENABLED` | 7TV Emotes | toggle | off | |
| `SEVENTV_BADGES_ENABLED` | 7TV badges | toggle | off | no dashboard UI today |
| `BTTV_ENABLED` | BTTV Emotes | toggle | off | |
| `FFZ_ENABLED` | FFZ Emotes | toggle | off | |
| `TWITCH_CHANNEL` | Channel | text | empty | auto-filled on connect. Advanced disclosure from here down |
| `TWITCH_BOT_USERNAME` | Bot Username | text | empty | auto-filled |
| `TWITCH_OAUTH` | Broadcaster Token | secret | empty | auto-filled |
| `TWITCH_BOT_OAUTH` | Bot Token | secret | empty | auto-filled |
| `TWITCH_CLIENT_ID` | Client ID | secret | built-in | override only |
| `TWITCH_CLIENT_SECRET` | Client Secret | secret | empty | only for confidential apps |

The Twitch group also shows the OAuth redirect URI with a Copy button (from `/twitch/auth/info`).

### OBS WebSocket

| Key | Label | Type | Default |
|---|---|---|---|
| `OBS_HOST` | Host | text | localhost |
| `OBS_PORT` | Port | text | 4455 |
| `OBS_PASSWORD` | Password | secret | empty |

### Guard Relay

| Key | Label | Type | Default | Shown when |
|---|---|---|---|---|
| `RELAY_ENABLED` | Connect to Guard | toggle | off | always. Long disclosure about stapi.chaosinc.xyz relaying the token and commands |
| `RELAY_URL` | Relay URL | text | blank = `wss://stapi.chaosinc.xyz/agent` | always |
| `RELAY_DEFER_COMMANDS` | Let Guard answer chat commands | toggle | off | always; only acts while connected |

## Overlays

Top level is a card grid: Events, Chat, Now Playing, Combined Source. Each card has an on switch and a "URL" copy button; Combined has no settings of its own.

| Key | Label | Type | Default |
|---|---|---|---|
| `OVERLAYS_ENABLED` | per-card switches | json `{events, chat, nowplaying}` | `{events: true, chat: false, nowplaying: false}` |
| `OVERLAY_MODE` | (legacy, no UI) | text | read once to seed `OVERLAYS_ENABLED` on upgrade |

### Events (alerts) panel

| Key | Label | Type | Default | Shown when |
|---|---|---|---|---|
| `ALERT_MODE` | Delivery Method | choice: disabled (Off), browser_source (Browser Source), obs_websocket (OBS Source), both (Both) | browser_source | always |
| `ALERT_OBS_SOURCE` | OBS Source Name | text | empty | mode = obs_websocket or both |
| `ALERT_OBS_DURATION` | Alert Duration (ms) | number | 5000 | mode = obs_websocket or both |
| `ALERT_CUSTOM_CONFIG.position` | Position | choice: bottom-left, bottom-right, top-left, top-right | bottom-left | |
| `ALERT_CUSTOM_CONFIG.animation` | Animation | choice: slide-left, slide-right, slide-up, fade | slide-left | |
| `ALERT_CUSTOM_CONFIG.duration` | Display Duration (ms) | number | 6000 | |
| `ALERT_CUSTOM_CONFIG.maxVisible` | Max Visible | number | 4 | |
| `ALERT_CUSTOM_CONFIG.types.<type>` | per alert type: enabled, color, message, sound | toggle / color / text / text | follow `#9b59b6` "{user} just followed!", cheer `#ffd60a` "{user} cheered {bits} bits!", sub `#ff2d78` "{user} subscribed! ({tier})", resub `#0ee5ff` "{user} resubbed for {months} months! ({tier})", giftsub `#ff9f0a` "{user} gifted {count} subs! ({tier})", all enabled, no sound | |
| `ALERT_CUSTOM_CONFIG.customCSS` | custom CSS | text | empty | |

The Events card says "Follows, subs, cheers and raids", but raids are not subscribed to. Five types only: follow, cheer, sub, resub, giftsub.

### Chat overlay panel (`CHAT_OVERLAY_CONFIG`, json)

| Field | Label | Type | Default |
|---|---|---|---|
| position | Position | choice: left, right | left |
| maxMessages | Max Messages | number | 8 |
| lifetime | Message Lifetime (s) | number (stored as ms) | 30 (30000) |
| fontSize | Font Size (px) | number | 15 |
| bgColor, bgOpacity | Background | color + number % | `#000000`, 75 |
| showBadges | Show Badges | toggle | on |
| showTimestamps | Show Timestamps | toggle | off |
| customCSS | custom CSS | text | empty |

Plus `CHAT_OVERLAY_CHANNEL` (which channel the overlay follows).

### Now Playing panel (`NOWPLAYING_CONFIG`, json)

| Field | Label | Type | Default |
|---|---|---|---|
| theme | Theme | choice: card, minimal, label, vinyl, banner, frosted, edge | card |
| accent | Accent Colour | toggle "Auto" (from album art) + color | auto |
| align | Position | choice: bottom-left, bottom-right, left (Top Left), right (Top Right), center | bottom-left |
| width | Width (px) | number | 440 |
| size | Text Size (px) | number | 15 |
| radius | Corner Radius (px) | number | 14 |
| art | Album Art | toggle | on |
| album | Album Name | toggle | on |
| req | Requested By | toggle | on (hidden on tracks nobody requested) |
| bar | Progress Bar | toggle | on (never shows in OS mode: no track length) |
| times | Times | toggle | on |

## Audio

### TTS

| Key | Label | Type | Default | Depends on |
|---|---|---|---|---|
| `TTS_ENABLED` | Enable TTS | toggle | off | master for everything below |
| `TTS_VOICE` | Voice | text | system default | OS voice names |
| `TTS_RATE` | Rate (wpm) | number | blank (~150) | |
| `TTS_CHAT_ENABLED` | Read chat messages | toggle | off | |
| `TTS_CHAT_PERMISSION` | Minimum permission | choice: the six permission levels | everyone | chat reading |
| `TTS_CHAT_SAY_NAME` | Say username | toggle | on | chat reading |
| `TTS_CHAT_MAX_LENGTH` | Max message length | number | 200 | chat reading |
| `TTS_BITS_THRESHOLD` | Cheer threshold | number | 0 (= off) | |
| `TTS_REDEMPTIONS_ENABLED` | Read redemptions | toggle | off | |
| `TTS_REDEMPTION_NAMES` | Redemption names | list | blank = all with text input | redemptions |
| `TTS_ALERTS_ENABLED` | Speak alerts | toggle | off | |
| `TTS_ALERT_TYPES` | Alert types | list: follow, cheer, sub, resub, giftsub | all five (placeholder) | alerts |
| `TTS_IGNORE_USERS` | Never read these users | list | empty (common bots and this app's bot are always skipped) | |
| `TTS_NAME_ALIASES` | Name pronunciations | list of login=spoken name | empty | |

The last two sit in a group titled "Sounds" in the markup, but they are TTS settings.

### Sounds

A list of uploaded sound files (`/sounds`), used by `!sound`, triggers and alert types. No settings keys.

## Advanced

| Key | Label | Type | Default |
|---|---|---|---|
| beta updates (Electron store, not a listener key) | Beta Updates | toggle | off, or on if the build is a beta |
| `SCRIPT_ALLOWLIST` | Allowed Domains | list (comma) | empty = blocks all `!run` and trigger scripts |
| `LISTENER_PORT` | Port | number | 3000 |

Also stored with no settings UI: `CHAT_CHANNELS`, `CHAT_TABS`, `CHAT_FILTERS`, `CHAT_PANE_WINDOWS`, `CHAT_HISTORY_ENABLED` (owned by the Chat pane). `MOD_ENABLED` may still sit in old `.env` files but nothing reads it.

## Activity log

Every entry: `{ id, time (ISO), type, command, detail, ok }`. 100 kept, newest first. Arrives in `init.log` and then as `{ event: 'log', entry }`.

`type` is the source; `command` is the action. What exists today:

| type | command values |
|---|---|
| `system` | `!song`, `!sr`, `!tts`, `!info`, `!run`, any `!<cmd>` (custom), `keyword:<name>`, `redeem:<title>`, `alert`, `chat` (send failures), `cider`, `spotify`, `twitch`, `tts`, `sounds`, `settings`, `trigger`, `ws:cmd`, `dev`, `redeem` |
| `obs` | `connect`, `disconnect`, `scene`, `stream`, `record`, `alert`, `!scene`, `!source`, `!record`, `!killswitch`, `ws:scene`, `ws:stream`, `ws:record` |
| `jellyfin` | `queue` |
| `sound` | `!sound` |
| `plugin` | `load`, `unload`, `!<cmd>` |
| `mod` | `relay:<trigger>`, detail `"<user> via Guard"` (a Guard command that ran here) |
| `chat`, `whisper`, `redemption_input` | `!<cmd>` with `ok: false`: a command refused (permission, cooldown, disabled), detail `"<user> — <reason>"` |

`detail` is free text. `ok: false` marks a failure or refusal.

## WebSocket (dashboard socket, `ws://127.0.0.1:3000`)

### Server to dashboard

On connect, two messages: `now_playing`, then `init`:

```
init: { obs, media, twitch, log, mediaMode, srMode, srRedeemName, srEnabled,
        queue, history, wishlist, commands, customCommands, relay,
        plugins: [{ id, name, version, description, author, panel, enabled }],
        alertMode, alertObsSource, alertObsDuration, alertBrowserSourceUrl,
        devMode, botUsername }
  obs:    { connected, reconnecting, failCount, paused }
  media:  { connected, lastChecked }
  twitch: { connected, failCount, paused, channels: { <login>: { id, subId, error } } }
  relay:  { enabled, connected, displaced, url, deferring }
```

| event | fields | meaning |
|---|---|---|
| `status` | `service` (obs, twitch, media), `connected`, `paused` | connection dot changes |
| `relay_status` | `enabled, connected, displaced, url, deferring` | Guard relay state |
| `now_playing` | `track` (preformatted string), `isPlaying, title, artist, album, requestedBy, art, durationMs, positionMs` | sent on change only; tick position locally |
| `chat` | `user, color, badges [{set_id,id}], message, fragments [{type,text,emoteId}], channel, channelId, id, userId, login, sourceChannel, ts` | a chat message, home or guest channel |
| `chat_channels` | `channels` | guest channel list changed |
| `alert` | `type` (follow, cheer, sub, resub, giftsub), `user`, plus `bits, message` / `tier` / `months, message` / `count, tier` | an alert fired |
| `log` | `entry` | see Activity log |
| `queue_add` / `queue_update` | `entry` | song request queue |
| `queue_remove` | `id` | |
| `history_add` | `entry` (queue entry + `playedAt`) | "played tonight" |
| `wishlist_add` | `entry { id, user, query, addedAt }` | a request that found nothing to play |
| `wishlist_remove` | `id` | |
| `commands_update` / `custom_commands_update` | `commands` | command tables changed |
| `plugins_update` | none | refetch plugin list |
| `plugin_data` | `pluginId, data` | live data for a plugin's panel |
| `obs_scene` | `scene` | program scene changed |
| `obs_source` | `scene, id, enabled` | scene item visibility changed |
| `obs_stream_state` / `obs_record_state` | `streaming` / `recording` | |
| `overlay_config_update` | `scope` (alerts, chat) | overlay pages reload config |
| `alerts_config_update` | `mode, obsSource, obsDuration` | |
| `play_sound` | `url` | dashboard plays a sound |
| `seventv_ready` | none | emote cache loaded |
| `oauth_token` / `oauth_bot_token` | `token, username` | Twitch auth finished |
| `twitch_disconnected` | `which` (broadcaster, bot) | |
| `spotify_connected` / `spotify_disconnected` | none | |

Queue entry: `{ id: 'req_<ms>', user, query, source (chat, channel_points, manual), resolvedItem { id, name, artist, album, explicit? } | null, status: 'pending' | 'approved', addedAt, playedAt? }`. Pending = waiting for approval. Approved = queued on the player; it stays in the queue until the player moves off it, then moves to history.

### Dashboard to server (`{ action, ... }`)

`obs_scene {scene}`, `obs_stream`, `obs_record`, `obs_source {scene, id, enabled}`, `chat_send`, `command {text}` (runs as broadcaster). Approve and deny go over HTTP, not the socket: `POST /api/queue/:id/approve`, `POST /api/queue/:id/skip` (deny), `POST /api/queue/add` (manual add).

## Gaps between the concept and the code

- **Approvals card:** only song requests are approvable today. Guard mod actions reach Stream only as finished `mod` log entries, with nothing to approve. AutoMod holds aren't subscribed to at all: that would need the `moderator:manage:automod` scope plus the `automod.message.hold` EventSub, and new approve/deny routes. So today the card is song requests only. AutoMod would be new backend work, and Guard approvals would be new relay protocol.
- **Double count:** in the code, Requests and Approvals would be the same `status: 'pending'` items. Count them in one place.
- **OBS hotkeys F1 to F5:** don't exist. Drop them.
- **OBS mixer:** nothing in the listener reads or sets audio levels today. It would need new obs-websocket calls (`GetInputVolume`, `SetInputMute`, `InputVolumeMeters`).
- **Download Wishlist:** this exists in the Requests tab today (requests that found nothing to play, with a Clear button) and isn't on the Requests board.
- **Raids:** the Events copy promises them, but they aren't subscribed.
- **Overlay states:** these need the detection work described separately (per-page WebSocket tag plus OBS `obsSourceActiveChanged`). Not built yet.
