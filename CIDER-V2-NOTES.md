# Cider 4.1 API notes

Measured on 2026-12-22 against Cider 4.1.0 on macOS (`framework: "pixie"`), base commit 25bb1ad. Docs: https://taproom.cider.sh/docs/api, and `GET /api/v2/events/catalog` on a running Cider, which is more current than the site.

## Works as expected
- `POST /api/v2/auth/request` with `{app_name, scopes}` needs no token. It blocks until the user answers Cider's popup (100 s limit) and returns `{data:{token, scopes}}`. Scopes can come back fewer than asked. 403 denied, 408 timeout, 409 another popup open, 429 cooldown with Retry-After. Send the token as `apptoken`.
- The same scoped token works on v1 for `now-playing`, `is-playing`, `play-next` and `play-later`. v1 and v2 `now-playing` return the same track fields, v1 under `info`, v2 under `data`.
- The song link is `url` in now-playing, on both versions.
- `GET /api/v2/client/info` without a token is a 401 with `UNAUTHORIZED_APP_TOKEN`, though the site says any token will do and the catalog calls it scopeless. A 401 there still means Cider is up.
- Live events: Socket.IO on the same port. The `ws` package we already have is enough: open `ws://127.0.0.1:10767/socket.io/?EIO=4&transport=websocket`, answer `0...` with `40`, answer `2` with `3`, read `42["API:Playback",{type,data}]`. No token needed. Pause arrived in 138 ms. A seek shows up with the next `playbackTimeDidChange`, about 1 s. `nowPlayingItemDidChange` fires twice for one change, so dedupe it. `type` is the full name, such as `playbackStatus.playbackStateDidChange`. The catalog also lists a plain `/ws` endpoint with the same events, which Cider's Connectivity settings can switch off. Not tried.

## Traps
- **Requests play in reverse today.** `play-next` / `add-next` always inserts right after the current song, so three approvals in a row land last one first (measured: positions 80, 79, 78).
- `play-later`, `add-later`, and `add-after` with only `{type,id}` all append to the very end, behind the whole playlist (633 songs in the test). A request sent that way would effectively never play. `add-after` may take a target, but that is undocumented.
- What works: `add-next`, then `POST /api/v2/queue/move {from: P+1, to: P+1+n}`, where P is `data.position` from `GET /api/v2/queue/position` and n is how many of our requests are still waiting. Three songs landed in order. Read P again each time, because the song may have changed.
- Queue positions count the whole queue, songs already played included. `DELETE /api/v2/queue/items/:index` takes the same numbering.
- A library song's id looks like `i.abc123`. The catalog id, which is what our requests store, is `playParams.catalogId`. Compare on that. A song added by catalog id has no `catalogId`, only a numeric `playParams.id`.
- **The queue lags behind its own reply.** `play-next` answered in 4 ms and the song showed in `GET /api/v2/queue` about 60 ms later. Read too soon and you get the old list, so wait until `meta.total` has grown.
- Right after a song change, now-playing can have no `currentPlaybackTime`.
- The catalog says that while Cider FM is live, adds and moves are ignored but still succeed. Not tried.
- 4.1 on macOS keeps its settings in `~/Library/Application Support/cider/spa-config.yml`. `ciderConfigPaths()` only knows `sh.cider.genten`, so it misses the new file and can pick up a stale token from the old one. Windows and Linux 4.1 paths are not checked.
- Cider's catalog says a token without scopes is refused. The website says old tokens still have full access. Not tested; assume a saved token can stop working and offer Connect.

## Not checked
The format of the 4.1 `spa-config.yml` (nobody has read it, so the token scrape of it is only tested against a made-up file). Which scope v1 `amapi/run-v3` needs; Connect asks for `library` on the assumption that search wants it, as v2 `amapi` does.

Windows, Linux, versions before 4.1, a denied or timed out popup, crossfade, and Autoplay or shuffle changing the queue between the add and the move.
