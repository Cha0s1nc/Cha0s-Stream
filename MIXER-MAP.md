# OBS mixer: code map

Written against `ea184eb`, updated for the Mixer page on `feature/obs-mixer`. The line numbers below are from before the page was built. Line numbers drift as soon as someone edits, so search for the name when they are off. General layout is in `REDESIGN-MAP.md` ("The setup", "Shared pieces").

## The design

- Board: `~/Cha0s Design/Cha0s Calm/exports/stream/55-mixer-obs.png` (1440x900, dark). Notes: `~/Cha0s Design/Cha0s Calm/README.md`, "Mixer".
- The board shows the look, the code decides what exists. Never fake a value.
- Built in this first part: the Mixer page for OBS's own audio. Not built: Automatic changes, Change mixer, choosing a mixer, Voicemeeter, Wave Link, and anything in Settings.

## Server, `listener.js`

- OBS connection 346 to 389: `obs`, `connectOBS()`, `state.obs.connected`. Events to the dashboard 391 to 403. `obs-websocket-js` is v5 and has `reidentify({ eventSubscriptions })`.
- OBS routes 3761 to 3860, `/api/obs/*`. All answer 503 `{ error: 'OBS not connected' }` when OBS is off. Follow that shape.
- `broadcast()` goes to every socket, overlays included. The socket handler is `wss.on('connection')` 4043, with a `switch (msg.action)` for messages from clients.
- `sourceKind()` in `obs-stats.js` turns an input kind into plain words. `overlayObsSources` holds which browser sources are Crosscurrent's own overlays.
- Settings that survive a restart are in `PERSIST_KEYS` (6). `persistSettings()` saves.
- `addLog(type, command, detail, ok)` writes to the activity log.

## Dashboard, `public/index.html`

- Sidebar 641 to 658, one `.nav-item[data-panel=x]` per `#tab-x`. The click handler is at 964. `test/html-structure.test.js` checks that the two lists match and that tags are balanced.
- OBS page: CSS 163 to 217, markup 676 to 735, script 1212 to 1405. `obsPost()`, `setObsOff()`, `showObsError()` and the `.obs-off` card are the patterns to reuse.
- Socket: `connect()`, right after the click handler. `init` arrives again on every reconnect, so replace, never append. OBS events are handled near 1125, status changes near 1033.
- Always `escHtml()` for names from OBS. Never put a name inside an inline `onclick`; use `data-` attributes and a listener.

## OBS, what matters here

- Only some inputs have audio. `GetInputVolume` on one without audio fails with code 604.
- Volume runs from -100 dB (silent) to +26 dB. OBS's own mixer stops at 0.
- An input has six audio tracks. The stream uses track 1 in Simple mode, and `AdvOut/TrackIndex` in Advanced mode (`GetProfileParameter`, `Output/Mode`).
- Monitoring: `SetInputAudioMonitorEnabled` is new in 5.8. Before that it is `SetInputAudioMonitorType`, now deprecated. `GetVersion` lists `availableRequests`.
- `InputVolumeMeters` is a high-volume event, off by default, every 50 ms.

## Where the Mixer page lives

- `obs-mixer.js`: reading OBS (`readMixer`, batched), mic choice, stream track, the checked writes (`setMute`, `setStream`, `setMonitor`), meter levels. `public/mixer-db.js`: clamping and dB wording, shared with the page. Tests in `test/obs-mixer.test.js`.
- `listener.js`: "Mixer page" block (sockets, meters through `reidentify`, events) and the `/api/obs/mixer*` routes. The saved mic is `MIXER_MIC`.
- Socket: the page sends `{action:'mixer_meters', on}`. Only those sockets get `mixer_meters`, `mixer_level` and `mixer_changed` (which makes the page read again).
- `public/index.html`: CSS "Mixer", `#tab-mixer`, script section "Mixer". Rows are kept and updated in place so focus and a drag survive.
