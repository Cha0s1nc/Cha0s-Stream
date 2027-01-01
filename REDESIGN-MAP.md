# Calm redesign: code map

Written against `0737d13` on `redesign/calm`. Line numbers are for `public/index.html` at that commit unless a file is named; they drift as soon as someone edits, so search for the name when they are off.

## The setup

- The whole dashboard is one file, `public/index.html`: CSS, then markup, then plain JS. No build step, no framework, no dependencies to add. `listener.js` serves it and holds the API. `electron/main.js` is the window.
- Colors, type and spacing come from `public/calm-tokens.css` through The app's own names in `:root` (20). Use those names, never a raw color. Never put `--accent` on something that means a status; use `--green`, `--yellow`, `--red`.
- Designs: `~/Cha0s Design/Cha0s Calm/exports/stream/*.png`, 1440x900, dark. Notes: `~/Cha0s Design/Cha0s Calm/README.md`, "Stream concept" to "Code port". Every setting, its key, default and when it shows: `REDESIGN-INVENTORY.md`. Overlays: `REDESIGN-OVERLAY-EDITING.md`.
- The board shows the look. The code decides what exists. If a board shows something with no data behind it, leave it out and say so; never fake a value.

## Shared pieces, already in Calm's shapes

| Class | Line | Use |
|---|---|---|
| `.btn` with `.btn-primary` `.btn-secondary` `.btn-danger` `.btn-sm` | 383 | pills |
| `.link-btn` (`.danger`) | 398 | text actions: Edit, Copy URL, Remove |
| `.card`, `.card-head`, `.caps`, `.tag` | 402 | bordered card, its header row, caps label, small tag |
| `.toggle` + `.toggle-track` | 413 | switch, 36x20 |
| `.seg-control` + `.seg-btn` | 419 | choice |
| `.setting-input` | 376 | field |
| `.filter-btn` | 302 | chip; active is a solid accent |
| `.page-title`, `.page-card` | 122 | page heading, a page body that is one card |
| `.empty-state`, `.dot` | 334, 152 | |
| `escHtml()` | 1382 | every string that did not come from this file, always |

Also used outside `index.html`: `public/chat-pane.js` builds chat panes with `.pane-*`, `.stream-*` and `.cpane*` classes, and `syncObsSplitCol()` (1526) puts `.scene-btn` and `.obs-ctrl-btn` inside a chat pane. Keep those two classes working there.

## Pages

- Navigation: `.nav-item[data-panel=x]` shows `#tab-x` (1121). `test/html-structure.test.js` checks that the two lists match.
- WebSocket: `connect()` (1147). `init` arrives again on every reconnect, so anything drawn from it must replace, not append.
- **OBS**: CSS 272, markup 736, JS `loadObsPanel` 1391 to `startObsStatusPoll` 1548. Server: `/api/obs/*` in `listener.js` 3513 to 3586. Overlay states: `renderOverlayStates` 1631.
- **Requests**: CSS 422 to 467, markup 778, JS 2938 to 3156. The sidebar badge is `updateSidebarCounts` (1720); it counts `#queue-list .btn-approve`. Server: `/api/queue*`, `/api/wishlist/:id` in `listener.js` 2621, playback `POST /media` 2547, now playing payload 865.
- **Plugins**: CSS 513, markup 802, JS 2459. Server 3646. A plugin's `panel` is its own HTML and is meant to be raw.
- **Settings**: CSS 335 to 381 and 469 to 543 (minus plugins), markup 811 to 1093. Categories: 1826. Every group stays in the DOM and `data-cat` / `data-mode` decide what shows. Saving: `SETTINGS_FIELDS`-style map at 2567, `loadSettings` 2720, `persistSettings` 2029. Theme: 3791; the old picker's markup is at 662 and its dot at 658.
- **Chat**: markup 763, logic in `public/chat-pane.js`. Not being ported yet: the board drops panes, tabs and filters the app has.

## Checking your work

Never run `npm run listener`, `npm start` or the Electron app: they use live Twitch and OBS credentials. Never read `.env`. Use the sample-data server you were given (`node mock-X.js <worktree> <port>`); it refuses every write and lists the attempts at `/__writes`. Extend your own copy when a page needs more sample data.

Tests: `NODE_PATH=~/VScode/Cha0s-Stream/node_modules node --test` from the worktree.

Look at every page you change at 1440x900 and 800x500, in dark and light (`setThemeMode('light')` in the page). Wait a second after a page switch before a screenshot, or you catch the fade.
