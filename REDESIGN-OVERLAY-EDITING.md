# Overlay editing today: what exists, for the Overlay editor redesign

Pulled from the code at `cd3e31c` on `dev` (Crosscurrent, then Cha0s Stream) and `Cha0sSite` `public/project/stream/overlay-editor.html`. Companion to `REDESIGN-INVENTORY.md`.

## 1. Where editing happens

| Place | Repo | Can change | Can't change |
|---|---|---|---|
| **Dashboard, Settings > Overlays** (one panel per overlay) | Stream, `public/index.html` | Every config field below, plus a Custom CSS box for Events and for Chat. Saves to the listener, and Events and Chat reach OBS live. | Anything visual beyond those fields without writing CSS. Now Playing has no CSS box. Combined has no panel of its own. |
| **Web Overlay Editor** at `chaosinc.xyz/project/stream/overlay-editor` (the old `/github/projects/cha0s-stream/overlay-editor` 301s there) | **Cha0sSite**, `public/project/stream/overlay-editor.html`, a standalone 1104-line page. An identical copy sits in `cha0sserverpage`. | Generates CSS for the Alerts and Chat overlays, with a live preview inside the page. Output is CSS only, copied or downloaded as a `.css` file. | It never talks to the app: it reads no config and writes none. Now Playing and Combined aren't covered. |
| **OBS's own browser source "Custom CSS" field** | OBS | Anything, on any overlay, Now Playing included. | Nothing Stream knows about. The chat CSS the web editor generates is labeled "Paste into: OBS Browser Source → Custom CSS", even though the dashboard has its own chat CSS box. |

**The website's flow is wrong about upload.** The site says "Upload your config, restyle the overlay live, then paste the CSS back into the app." There's no upload: the editor has no file input and no import, and it starts from its own hardcoded defaults. The real flow is: style from defaults, copy or download the CSS, paste it into the app's Custom CSS box (Events can also import a `.css` file). The site's example snippet targets `.alert-card`, a class that doesn't exist (it's `.alert`).

## 2. Editable properties per overlay

"Preview" means the dashboard shows it rendered before it reaches OBS. "OBS" means how the change reaches a running browser source.

### Events (alerts), `/alerts`

Stored in `ALERT_MODE`, `ALERT_OBS_SOURCE`, `ALERT_OBS_DURATION`, and `ALERT_CUSTOM_CONFIG` (json). Saved through `POST /api/alerts/config`, which broadcasts `overlay_config_update {scope:'alerts'}`, and the page re-fetches `/api/alerts/config`. **OBS: live, no refresh.** **Preview: none in the dashboard.** There's no iframe; the only way to see it is to fire a test alert at the real overlay (see 4).

| Key | Type | Range / options | Default |
|---|---|---|---|
| `ALERT_MODE` | choice | disabled, browser_source, obs_websocket, both | browser_source |
| `ALERT_OBS_SOURCE` | text | exact OBS source name; shown for obs_websocket or both | empty |
| `ALERT_OBS_DURATION` | number (ms) | no bounds in the UI | 5000 |
| `custom.position` | choice | bottom-left, bottom-right, top-left, top-right | bottom-left |
| `custom.animation` | choice | slide-left, slide-right, slide-up, fade. The timing is fixed (in 0.45s, out 0.35s) | slide-left |
| `custom.duration` | number (ms) | no bounds | 6000 |
| `custom.maxVisible` | number | no bounds | 4 |
| `custom.types.<follow\|cheer\|sub\|resub\|giftsub>.enabled` | toggle | | true |
| `...color` | color | sets `--alert-color` inline on the card | follow #9b59b6, cheer #ffd60a, sub #ff2d78, resub #0ee5ff, giftsub #ff9f0a |
| `...message` | text | variables: follow `{user}`; cheer `{user} {bits} {message}`; sub `{user} {tier}`; resub `{user} {tier} {months} {message}`; giftsub `{user} {count} {tier}` | see the inventory |
| `...sound` | text + upload button | sound file name or URL, plays on this machine | empty |
| `custom.customCSS` | CSS text | see 3 | empty |

Every card has a fixed emoji icon per type. There's no icon setting in the app (the web editor does images by CSS only).

### Chat, `/chat`

Stored in `CHAT_OVERLAY_CONFIG` (json) and saved through `POST /api/chat/config`, which **replaces the whole object** with whatever is sent. It broadcasts `overlay_config_update {scope:'chat'}`. **OBS: live, no refresh. Preview: none in the dashboard.**

| Field | Type | Range (UI min/max) | Default |
|---|---|---|---|
| position | choice | left, right | left |
| maxMessages | number | 2 to 20 | 8 |
| lifetime | number, shown in s, stored in ms | 5 to 300 s | 30 s (30000) |
| fontSize | number px | 10 to 28 | 15 |
| bgColor | color | | #000000 |
| bgOpacity | number % | 0 to 100 | 75 |
| showBadges | toggle | | true |
| showTimestamps | toggle | | false |
| customCSS | CSS text | see 3 | empty |

Plus `CHAT_OVERLAY_CHANNEL`, which channel the overlay follows. Emotes (7TV, BTTV, FFZ) come from the Connections toggles, not from here.

### Now Playing, `/nowplaying`

**Its settings are its URL.** `NOWPLAYING_CONFIG` is saved, but the page reads only its query string, so changing a setting changes the URL. **OBS: not live. The user has to paste the new URL into the OBS source.** **Preview: yes, live.** The panel has an iframe of the real page (`?align=center&hide=0&preview=1` added) that updates on every input.

| Field | Query param | Type | Range / options | Default |
|---|---|---|---|---|
| theme | `theme` | choice | card, minimal, label, vinyl, banner, frosted, edge | card |
| accent | `accent` | auto or color | auto pulls the color from the album art | auto |
| align | `align` | choice | bottom-left, bottom-right, left (top left), right (top right), center | bottom-left |
| width | `width` | number px | 180 to 1200 | 440 |
| size | `size` | number px | 9 to 48 (everything scales off it) | 15 |
| radius | `radius` | number px | 0 to 60 | 14 |
| art, album, req, bar, times | `art=0` etc. | toggles | | all on |
| (no UI) | `hide=0` | | stay on screen when playback stops | hides when stopped |

No custom CSS box, so only OBS's own field. Exposed CSS variables: `--accent --size --radius --width --panel --text --text2 --font`, the root element is `.np` with `data-theme`, and the body has `data-align`.

### Combined, `/overlay`

No settings of its own. It renders the Events and Chat configs together (both custom CSS boxes apply, each in its own style tag) and re-reads both on any `overlay_config_update`. **OBS: live. Preview: none.** It's on when Events or Chat is on.

## 3. Custom CSS

| Overlay | Where it goes | Target classes the app lists beside the box | Validation |
|---|---|---|---|
| Events | `<style id="custom-styles">`, after the base and animation styles, so it wins on equal specificity | "Available: .alert .alert-follow .alert-cheer .alert-sub .alert-resub .alert-giftsub; Inner: .alert-icon .alert-label .alert-main; Color var: --alert-color". The cheer/resub message line was also named `.alert-sub`, which collided with the Sub card's type class; it is now `.alert-message`, and the list includes `.alert-body`, `.alert-message` and `.alert.leaving`. | None. Stored as a raw string, injected as text, no size limit. Can import a `.css` file. |
| Chat | `<style id="custom-styles">` | "body · .chat-msg · .chat-name · .chat-text · .chat-badge · .chat-badges · .chat-ts". Not listed but real: `.chat-emote .chat-colon .chat-source`. | None |
| Combined | `custom-alert-styles` and `custom-chat-styles`, same strings as above | same as above | None |
| Now Playing | none (OBS field only) | see variables above | n/a |

There's no scoping: the CSS applies to the whole page, so `body` and anything else can be targeted. CSS can't run script, so the risk is breaking your own overlay, nothing worse.

**Two web-editor bugs that matter for the new design:**
- **Accent colors do nothing.** The editor writes `.alert-follow { --alert-color: ... }`, but `alerts.html` sets `--alert-color` inline from the app's per-type color, and inline wins. The app's color field is the real control.
- **Fonts don't reach OBS.** The editor's preview loads Google Fonts with a `<link>`, but the CSS it generates only sets `font-family`, with no `@import`. In OBS the font falls back unless it's installed locally.

## 4. Preview and test data

- **Now Playing:** a real iframe preview with live data. With nothing playing it shows the empty state: placeholder art (an accent gradient), no title. **There's no sample track.**
- **Events and Chat:** no preview in the dashboard. The pages can be framed: `?preview=1` already exists for Now Playing, and the overlay detection ignores preview sockets.
- **Test alerts:** `POST /api/alerts/test {type}` fires TestUser data (cheer 100 bits "PogChamp!", sub Tier 1, resub 6 months, gift 5 subs). It goes through the real `triggerAlert`, so it **shows on the live OBS overlay, flashes the OBS source and plays the alert sound.** The only UI for it is the Dev tab, which only appears in dev mode (a `.debug` file or `DEV_MODE=true`). Event triggers have their own Test (`POST /api/triggers/test`), which runs the trigger's chat, sound and script.
- **Test chat messages:** none. There's no route for a fake chat message.

A preview-only test (render in the editor without touching OBS) would need a small addition: either the iframe drives itself with fake events through `postMessage`, or a preview socket that receives only test events.

## 5. Import and export

- **App:** config lives in the settings store as JSON strings (`ALERT_CUSTOM_CONFIG`, `CHAT_OVERLAY_CONFIG`, `NOWPLAYING_CONFIG`) and is only edited through the panels. There's no export or import of overlay config, except importing a `.css` file into the Events CSS box.
- **Web editor:** outputs **CSS only** (Copy, or Download as a `.css` file), with a header comment and only the rules that differ from its defaults. It never outputs JSON, and none of its controls map onto app config keys. Its chat position, max messages and so on duplicate settings the app already has as real fields, so the same thing can be set in two places.

## 6. Requested or implied but not built

- **Drag to position:** no. Position is four corners for alerts, left or right for chat, five spots for Now Playing.
- **Per-scene layouts:** no. One config per overlay, global.
- **Fonts:** no font setting in the app. The web editor's font picker is broken for OBS (see 3).
- **Animation timing:** the four animation choices are fixed at 0.45s in and 0.35s out. Only display duration is adjustable.
- **Alert icons:** a fixed emoji per type in the app; images only through CSS.
- **Raids and other alert types:** not subscribed.
- **Now Playing "stay on screen when stopped":** exists as `hide=0`, no UI.
- **Config round trip:** the website promises it, but there's no export, no import and no shared format.

## Panel checks

- **Twitch OAuth redirect URI:** `http://localhost:3773/twitch/auth/callback`. 3773 is the dedicated auth port in both the Electron and standalone builds. Standalone falls back to `http://localhost:<LISTENER_PORT>/twitch/auth/callback` if 3773 is taken. Twitch accepts `localhost`, unlike Spotify. (A race in the current UI could make the Copy field show and copy "undefined"; that's fixed on dev.)
- **`REDEEM_ACTIONS` types:** the stored shape is `{ "<exact reward name>": action }`, with four action types:
  - `script` "Run Script": `{type, script}`, a URL run through `!run`'s allowlist.
  - `sound` "Play Sound": `{type, sound}`, a file name or URL.
  - `scene` "OBS Scene": `{type, scene}`, switches scene.
  - `source` "OBS Source": `{type, source, visible}`, shows or hides a source (visible defaults to true).

  There's **no "Run command" type**, so "Run command: !source ..." should become "OBS Source: <name> → on/off". Song requests by redeem are separate: they use `SONG_REQUEST_REDEEM_NAME`, not this table, and a reward with an action here never reaches song requests.
