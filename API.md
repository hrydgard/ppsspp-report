# report.ppsspp.org JSON API

JSON over the same data as the `/logs` pages. Base URL: `https://report.ppsspp.org/api/v1`. Reading needs no key; the two write
endpoints need the shared secret. `GET /api/v1` describes the endpoints and terms too. Add `pretty=1` to any GET for indented JSON.

**Send your own User-Agent** (e.g. `ppsspp-report-agent/1.0`): Cloudflare blocks some default ones, like Python's `urllib`
(`Python-urllib/3.x` gets 403).

## What the data is

PPSSPP builds (v1.19.0 and newer; older reports are dropped) send log messages when something unusual happens in a game.

- A **kind** is the message template, the format string in the PPSSPP source, e.g. kind 967
  `Error in shader program link: info: %s\nfs: %s\n%s\nvs: %s\n%s`. Search the PPSSPP source for the template to find where it's logged.
- A **message** is one stored row per (kind, game, exact text). The same text from the same game is stored once; repeat reports
  only increase hit counters per version, platform, GPU, CPU and config. A text that differs by one character (another shader ID,
  another address) is a different message.
- **hits** = reports summed over versions. Each per-version counter stops at 65,535, so very common messages are undercounted.
- **text_truncated**: texts are cut at 4,096 characters when stored. Long shader sources often are.
- **Versions** order by release, then commit count: `v1.20.4` < `v1.20.4-605-gabc` < `v1.20.5`. Dev and beta builds work everywhere a
  version is taken.

### Status

| Status | Meaning | Reopens (becomes `reoccurring`) when |
|---|---|---|
| `new` | open | - |
| `resolved` | fixed in `fixed_version` | the same message (kind, game, exact text) is reported from `fixed_version` or newer |
| `ignored` | won't fix, or pruned | only if it was ignored *as of* a version, and is then reported from that version or newer (the pruning didn't work) |
| `reoccurring` | was resolved/ignored, came back | - |

Lists default to `new` + `reoccurring`, so resolved and ignored messages drop out. `status=any` shows everything. Messages carry
`fixed_version`, `fixed_version_value`, `note` and `resolved_at`. Resolutions made before 2026-11-08 have only `fixed_version_value`.

## Summaries (start here)

Three endpoints answer the usual questions in one call. Hit counts come from every report; the `reports` / `summary` /
`crash_reports` parts summarize the newest 1000 **stored** reports (kept since 2026-11-12, newest 100 per message) and say how many
they looked at. `min_version` / `max_version` work as elsewhere (a release as `max_version` includes its dev builds).

- `GET /games/:id/summary`: everything about one game. `:id` is a serial (`ULJM05800`) or game id (`ULJM05800_1.02`). By default
  the game's other regions/editions are included (same grouping as the ad hoc games page: aemu crosslinks + redump titles);
  `group=0` for just that serial, or with a full game id just that version. Returns `game` (serials, the game ids found),
  `totals`, `kinds` (non-crash kinds with hits in range), `messages` (top 100), `crash_groups` (with `hits_in_range`,
  `first_version`, the first line of the top crash text) and `crash_reports` (summary). `compare=v1.20.4` adds `hits_compare` = hits
  from that release and its dev builds. With `min_version`, `new_in_range` means "no hits from any version below min_version".
  `status` defaults to `any`.
- `GET /kinds/:id/stats`: one kind in numbers: `totals`, `new_in_range`, `releases` (hits per release, dev builds under their
  release), `versions` (newest 50 exact versions; `versions_total`), top 25 `games` and distinct `texts` (with `first_version`,
  `new_in_range`, an example message), and `reports` (summary). `status` defaults to `any`.
- `GET /crashes/:id/reports`: the crash group's individual reports (newest 100, cursor `next`) and, on the first page, a
  `summary`: versions, platforms, OS, device models, GPUs, `cpu_core` (JIT / IR Interpreter / Interpreter / JIT using IR),
  `seconds_played` (min/median/p90/max, emulated seconds since boot), `savestate_used`, `crash_manual`, `file_type`, `disc_db`,
  `module_sets`, `crash_pc` (PC as module+offset), `settings_changed` (most often non-default settings), `adhoc` (see below).

`first_version` (oldest version reported from) is also on every message and crash group. Crash reports only exist from v1.20.4-5123
dev builds on, so a crash can't look older than that.

**Not in reports**: network/ad hoc settings (relay mode, server), fast memory, "ignore bad memory accesses", register dumps. The
`modules` list only has real loaded modules: modules PPSSPP emulates in HLE (all the net/ad hoc ones) never appear.

**Ad hoc state** (crash reports from PPSSPP 2.0.2+): `adhoc` on a report = `{inited, ctl_inited, matching_inited, game_mode,
ctl_state, relay, pdp_sockets, ptp_sockets}` at the crash (`ctl_state` = ADHOCCTL_STATE_*: 0 disconnected, 1 connected, 2 scanning,
3 game mode, 4 discover, 5 wol; `relay` = the aemu postoffice relay is in use); `null` from older builds. Summaries count
`reports_with_state`, `active` (library/adhocctl initialized or sockets open), `relay`, `game_mode`, `ctl_state`, socket spreads.

```sh
UA='User-Agent: ppsspp-report-agent/1.0'
curl -sH "$UA" 'https://report.ppsspp.org/api/v1/games/ULJM05800/summary?min_version=v2.0&compare=v1.20.4&pretty=1'
curl -sH "$UA" 'https://report.ppsspp.org/api/v1/kinds/970/stats?min_version=v2.0&pretty=1'
curl -sH "$UA" 'https://report.ppsspp.org/api/v1/crashes?game=ULJM05800_1.02&order=hits&pretty=1'
curl -sH "$UA" 'https://report.ppsspp.org/api/v1/crashes/1540/reports?pretty=1'
```

## Reading

| Endpoint | What |
|---|---|
| `GET /kinds` | Kinds with unresolved messages (or per `status`): id, template, blocked, games. `min_version`: only kinds reported from that version or newer |
| `GET /kinds/:id` | One kind and its message count |
| `GET /kinds/:id/groups` | Distinct texts of a kind with games, messages, hits, latest report, `latest_version`; most hits first; 100 per page (`page`, `next`). |
| `GET /kinds/:id/messages` | Full messages, newest first: text, game, status details, hits, first/latest report, `latest_version`, and the 10 most recent versions, platforms, GPUs (with driver string) and CPUs, each with totals. `limit` (default 25, max 100), `next` link for the following page |
| `GET /messages/:id` | One message with everything, plus the PPSSPP settings of the 3 most recent configs it was reported with |
| `GET /messages/:id/reports` | The message's individual reports, newest first (see below). `before` cursor, `next` link |
| `GET /reports` | The newest individual reports of all messages as they came in, repeats included; each also has `kind`, `game`, `text_start` (first 400 characters) and `status`. Only open (new/reoccurring) messages of kinds that aren't blocked, unless `all=1`. `min_version` / `max_version` limit it to reports from those versions (a release as `max_version`, like v2.0.1, includes its dev builds) |
| `GET /block-rules` | Game block rules: reports from matching games are dropped. `id`, `match`, `pattern`, `scope`, `note`, `hits`, `last_hit` |
| `GET /message-blocks` | Blocked message texts: `id`, `kind`, `text`, `game` (null = every game), `message` (the message it was made from), `note`, `hits` (reports dropped), `last_hit` |
| `GET /stats` | Ingest counters: per hour and outcome, how many reports were stored or dropped and why; `versions`: incoming reports per PPSSPP version, counted before dropping, over 1/7/30 days |

Filters (`/kinds/:id/groups` and `/kinds/:id/messages`):

| Param | Meaning |
|---|---|
| `min_version` | `v1.20.4` or `1.20.4`: only reports from this version or newer |
| `max_version` | upper bound, inclusive; `max_version=v1.20.4` excludes `v1.20.4-605-g...` (newer) |
| `since` | `YYYY-MM-DD`: only messages reported (from those versions) on or after that date |
| `status` | `new`, `resolved`, `reoccurring`, `ignored`, `any` |
| `fixed_version` | only messages resolved/ignored at exactly this version, to check what you closed |
| `text` | exact message text (messages only); each group's `messages_url` uses it |

`latest_version` is the highest version that reported the text, so "does it still happen in the newest beta?" needs no message fetch.

### Individual reports

Since 2026-11-12 every stored report is also kept on its own, the newest 100 per message (the counters above still count all
of them). Each has `reported_at`, `version`, `platform`, `gpu`, `cpu`, `settings` (the PPSSPP settings the app reported; a few old ones are left out at their defaults), `settings_changed`
(the ones that differ from PPSSPP's defaults, `{value, default}`; lib/configdefaults.js), and what the app
sent with it: `seconds_played` (emulated seconds since the game booted; newer builds), `ticks` (emulated CPU cycles, a string),
`fps`, `vps`, `savestate_used`, `pixel_width`/`pixel_height`, `sdkver`, `module_ver`, `firmware`, `file_type`, `disc_container`,
`os`, `os_build`, `device_model`, `module_name` and `module_crc` (boot module and the CRC32 of its ELF, hex; stored since 2026-11-30),
and from newer builds `disc_size` (bytes), `disc_db` (disc image vs PPSSPP's game DB: `match`, `size_mismatch` = most likely a
modified game, `unknown_id`, `""` = no disc image) and `crash_manual` (crash reported with the button). Crash reports from newer builds
(since 2026-12-14) also have `modules`: the game's loaded modules, `[{name, load_address, size}]` sorted by `load_address` (numbers;
the module's code is at `load_address <= A < load_address + size`, so the PC/RA in the crash text map to module+offset); `null` when not sent. With it, `crash_at` has the crash's `pc` and `ra`
(`ra` null when the text has none) as `{address, name, offset}` (`name`/`offset` null when the address is in no listed module). Fields a build doesn't send are `null` or `""`. Same data in HTML: `/logs/message/:id`
(the Hits number on the `/logs` pages links there) and `/logs/all`.

### Crash groups

Crash messages ("Crash: ..." kinds) of a game are grouped by location: `module.section+offset` of the top stack frame that names a module (e.g. `pes2010_psp.text+45a4c`; the same wherever the
game was loaded), else `pc:<PC>` (`ra:<RA>` for jumps to a bad address). Stack texts that differ further down are one group, and so are different crash types at one point (a bad pointer
can come out as `Read Word` or `Unknown`): `type` is the latest (`Read Word`, `CPU Jump`, `break instruction`...), `types` all seen.

- `GET /crashes`: groups, newest report first. `status` (`open` = new + reoccurring, default; `new`, `resolved`, `reoccurring`,
  `ignored`, `any`), `min_version` (latest report from that version or newer), `real_ids=1` (only real PSP serials like ULUS10537,
  not mods with made-up IDs), `unmodified=1` (leave out groups whose every report came from a modified disc image), `game`,
  `location` (one crash point in every game), `order=hits`, `limit`, `page`. Each has `hits`, `hits_modified_disc`,
  `messages` (distinct texts), `other_games` (same location), `first_report`, `latest_report`, `latest_version`.
- `GET /crashes/:id`: one group with `message_list` (its texts, most hits first).
- HTML: `/crashes` (the Crashes tab) and `/crashes/:id` (texts, the same crash point in other games, the individual reports).

### GPU models

The app reports a GPU string per driver build (130k+ distinct strings). The server groups them into **models** (`Adreno 506`,
`Mali-G52`, `NVIDIA GeForce GTX 1050`), each string with a graphics API (`GL`, `GLES`, `Vulkan`, `D3D11`, `D3D9`, `Metal`) and a
driver version without build hashes (`r38p1-01eac0`, `V@0502.0`, `32.0.15.6094`; parser: lib/gpumodels.js). About 3,700 models
appear in reports. Model ids are stable (table report_gpu_models).

The statistics are computed in the server, not per request, so every call is fast (under 0.1 s) and the whole list can be
paged through freely:
- every 30 minutes: compat reports, platforms, devices, CPU strings, drivers, crash groups, last seen (`computed_at`);
- every 6 hours: open messages per model and kind (`messages_computed_at`; `null` until the first run, and then
  `open_messages` / `open_message_hits` are `null` too).

For a minute or two after a server restart both endpoints answer **503** `{"error": ...}`; retry later.

#### `GET /gpus`

Models, most recently seen first. Every model with at least one compat report or message is listed.

| Param | Meaning |
|---|---|
| `vendor` | exact vendor name: `Qualcomm`, `ARM`, `Huawei`, `Imagination`, `Apple`, `Samsung`, `NVIDIA`, `AMD`, `Intel`, `Broadcom`, `Vivante`, `VIA`, `SiS`, `Microsoft`, `Software` (llvmpipe, SwiftShader, Basic Render Driver), `Virtual` (VMware, VirtualBox, virgl), `Unknown`, or the raw GL vendor string for rare ones |
| `platform` | exact platform name as in `platforms` (`Android`, `Windows`, `Linux`, `Mac`, `iOS`, ...) |
| `api` | `GL`, `GLES`, `Vulkan`, `D3D11`, `D3D9`, `Metal`: models with at least one GPU string from that API |
| `text` | part of "vendor model", case-insensitive (`adreno 6`, `mali-g`, `rtx`) |
| `since` | `YYYY-MM-DD`: last seen on or after that date |
| `min_version` | newest PPSSPP version seen with the model is at least this (`v1.20.0`) |
| `order` | `last_seen` (default), `compat` (most compat reports), `messages` (most open message hits), `crashes` (most open crash groups), `drivers` (most driver versions), `model` (name) |
| `limit`, `page` | page size (default 25, max 100) and page number; `next` is the URL of the next page, absent on the last one |

Response: `{ total, computed_at, messages_computed_at, gpus: [...], next }`. Each model:

| Field | Meaning |
|---|---|
| `id`, `url`, `html` | model id, its API URL, its web page |
| `vendor`, `model` | as above |
| `apis` | `[{name, count}]`: count = distinct GPU strings (driver builds) seen per API, not reports |
| `platforms` | `[{name, count}]`: reports per platform |
| `compat_reports`, `compat_first`, `compat_latest` | compat (game rating) reports from this GPU, all time, and their date range |
| `open_messages`, `open_message_hits` | open (new/reoccurring) messages of non-blocked kinds reported from this GPU, and the hits from this GPU. A message reported from several GPUs counts for each of them |
| `open_crash_groups` | open crash groups (`/crashes`) with at least one message from this GPU |
| `driver_versions`, `newest_driver` | number of distinct (API, driver) pairs; the most recently seen one `{api, driver}` |
| `last_seen` | latest compat report or message hit from this GPU |
| `newest_version` | newest PPSSPP version seen with it |
| `devices` | `[{name, count}]` top 5 `Manufacturer:Model` strings, from message reports of builds since late 2026 (`device_model`), so it's sparse; count = reports |
| `cpu_strings` | `[{name, count}]` top 5 CPU strings from compat reports (core count stripped). On Android this is often the board or SoC (`MT6580`, `sc8830`, `SAMSUNG Exynos7580`), so it's the best device hint for older reports |

Dates are ISO 8601 UTC.

#### `GET /gpus/:id`

One model: everything above (with the top 20 `devices` and `cpu_strings`), plus:

| Field | Meaning |
|---|---|
| `gpu_strings` | number of raw GPU strings grouped into this model |
| `os` | `[{name, count}]` OS versions from message reports (`Android API 31`, ...), top 10 |
| `compat_ratings` | `[{name, count}]` compat reports per rating: `perfect`, `playable`, `ingame`, `menu`, `none` |
| `drivers` | every driver version, most recently seen first: `{api, driver, compat_reports, last_seen, gpu_strings}` |
| `message_kinds` | the 25 open kinds with the most hits from this GPU: `{kind, template, open_messages, hits, url}`. Follow `url` (`/kinds/:id`, `/kinds/:id/messages`) for the texts |
| `crash_groups` | ids of the open crash groups; details at `/crashes/:id` |
| `extensions` | per API, the extension list of the newest driver: `{api, driver, names: [...]}` |

Unknown id: 404. Bad parameters: 400 with `{"error": "..."}` naming the problem.

#### Examples

```sh
UA='ppsspp-report-agent/1.0'
# Biggest Android GPUs by compat reports
curl -A "$UA" 'https://report.ppsspp.org/api/v1/gpus?platform=Android&order=compat&limit=50'
# GPUs causing the most open message hits, seen this year
curl -A "$UA" 'https://report.ppsspp.org/api/v1/gpus?order=messages&since=2026-01-01'
# All Adreno 6xx models
curl -A "$UA" 'https://report.ppsspp.org/api/v1/gpus?text=adreno%206&limit=100'
# One model in full (Mali-400): drivers, ratings, top message kinds, extensions
curl -A "$UA" 'https://report.ppsspp.org/api/v1/gpus/66?pretty=1'
```

To see whether a message kind is GPU-specific, compare its hits across models (`message_kinds` of each), or use
`/kinds/:id/messages`, whose messages list the GPUs (with driver strings) that reported them.

Caveats: the grouping is heuristic. Garbage or empty strings from old builds end up in vendor `Unknown`, and a few rare GPUs keep a
raw vendor name. Counts cover everything ever stored (compat reports go back to 2014),
so use `since` / `min_version` for current hardware. HTML versions: `/gpus` (the GPUs tab) and `/gpus/:id`.

## Writing

Both endpoints need `Authorization: Bearer <secret>` (one shared secret; ask the server owner), over https, in a POST with a JSON
(or form) body. Every write is logged on the server. Repeating a call is harmless: messages already in the requested state are
reported as `unchanged`. Do a `dry_run` first.

### `POST /resolve`

| Field | Meaning |
|---|---|
| `action` | `resolve` (default), `ignore` or `reopen` (back to `new`) |
| `messages` | list of message ids (up to 1000), e.g. all messages of one cause; the response has a result per id. Or a single `message` |
| `kind` | instead of ids: the open (`new`/`reoccurring`) messages of a kind, optionally narrowed by `text` (exact) |
| `gpu` | instead of or with `kind`: only messages reported *exclusively* from GPUs whose name contains this (case-insensitive; unnamed GPUs don't count), e.g. `Mali-4` for Mali-400/450/470. Without `kind` it covers all kinds |
| `fixed_version` | with `kind`/`gpu`: narrow to messages resolved/ignored at exactly this version (needed, or `text`/`gpu`, to `reopen` a kind) |
| `version` | the fixed-in version, e.g. `v1.20.5` or `v1.20.4-4634-g9f286ee`. Required for `resolve`; optional for `ignore` (ignore as of a version, so it reopens if it still comes from newer builds); not for `reopen` |
| `note` | free text, e.g. the commit or PR (up to 1024 characters) |
| `dry_run` | `true`: report what would change, change nothing |
| `force` | `true`: also change messages already reported from `version` or newer (normally skipped as `skipped_seen_in_version`: the fix evidently didn't cover them) |

With `kind`/`gpu`, only open messages are changed; resolved/ignored ones keep their version and note (pass their ids to change
them). The response then has totals plus `by_kind`. With `messages`, each id gets a `result`: `resolved` / `ignored` / `reopened`
(or `would_be_...` in a dry run), `unchanged`, `skipped_seen_in_version` (with `seen_version`), `not_found`.

    curl -X POST https://report.ppsspp.org/api/v1/resolve -A ppsspp-report-agent/1.0 \
         -H "Authorization: Bearer $SECRET" -H 'Content-Type: application/json' \
         -d '{"messages": [2791541, 2791540], "version": "v1.20.4-516-gb68d4c0c48", "note": "b68d4c0c48", "dry_run": true}'

    # Mali-400/450 only, everywhere, won't fix:
    -d '{"action": "ignore", "gpu": "Mali-4", "note": "Mali-400 not supported", "dry_run": true}'

### `POST /crashes/resolve`

`{"crashes": [12, 34], "action": "resolve", "version": "v1.20.5", "note": "..."}`: like `/resolve`, for crash groups. The groups'
messages get the same status (resolve/ignore change the open ones, reopen the closed ones). A group already reported from `version`
or newer is skipped (`skipped_seen_in_version`) unless `force`. `dry_run` only reports. A resolved group is reopened
(`reoccurring`) when it's reported from the fixed version or newer.

### `POST /crashes/:id/note`

`{"note": "Known issue: ... Turn off X in Settings > Graphics."}` sets the note for players on a crash group (max 512 characters;
`""` clears it). It shows on `/crashes` pages and as `user_note` in the API. Meant to be sent back to PPSSPP when it reports a known
crash, for display (not wired up yet: the report reply is still `1`).

### `POST /kinds/:id/block`

`{"blocked": true}` drops all new reports of the kind (they're accepted but not stored); `{"blocked": false}` undoes it. Takes
effect immediately. Already stored messages stay.

### `POST /block-rules`

`{"match": "module", "pattern": "pes2010_psp", "scope": "all", "note": "eFootball/PES mods", "ignore_existing": true}` adds a rule:
reports from matching games are accepted but dropped (within a minute). `match`: `game` (exact ID), `game_prefix`, `title` (JS regex,
case-insensitive), `module` (boot module or a module in a crash stack). `scope`: `all` (default; compat reports too), `messages`,
`crashes`. `dry_run: true` only returns what it would match (games, stored/open messages). `ignore_existing` marks the matching games'
open messages ignored. `keep_real_ids: true` skips games with a real PSP serial unless the report's `disc_db` is `size_mismatch`. `POST /block-rules/:id/delete` removes one.

### `POST /messages/:id/block`

Blocks one message: new reports of the same kind with the same text from the same game are accepted but dropped (outcome
`blocked_message` on /stats). `{"all_games": true}` blocks the text in every game. Also `note`, `dry_run` (only counts what it
covers). The covered open messages are marked ignored (note "Blocked (message block #N)"), so they leave the lists; `GET
/messages/:id` then has `blocked_by: N`. `POST /message-blocks/:id/delete` removes a block and reopens the messages it ignored.
Use this for one noisy text; `POST /kinds/:id/block` drops a whole kind.

## Ad hoc servers (for PPSSPP)

`GET /adhoc-servers` returns PPSSPP's ad hoc server list (the same JSON as
`https://metadata.ppsspp.org/adhoc-servers.json`, every field unchanged) with a `monitor` object added to each server: the
results of the checks this server runs every 15 minutes (from Sweden). Each check is a TCP connect to port 27312 (ad hoc server)
and 27313 (relay); no login is sent.

| Field | |
|---|---|
| `status` | `up` (both ports answer), `partial` (one does), `down` (neither, or DNS failed), `unknown` (not checked yet) |
| `checked_at` | time of the latest check (ISO, UTC) |
| `ping_ms` | connect time to port 27312 (else 27313) at the latest check: one round trip **from Sweden** (a rough guide only, not the player's ping); `null` if no answer |
| `adhoc_port_ms`, `relay_port_ms` | the two ports separately |
| `avg_ping_ms_24h` | average connect time to 27312 over 24 hours |
| `players` | players at the latest check, from the server's status file (`null` if it has none or it couldn't be read) |
| `uptime_24h`, `uptime_7d` | percent of checks where port 27312 answered |
| `last_up` | latest check where port 27312 answered (null if none since `monitored_since`) |
| `monitored_since` | oldest check still stored (history is kept 30 days; for a new server, its first check). Uptimes and `last_up` only cover the time since then |

Servers that were down at the latest check are moved to the end of the list; otherwise the order is the list's own (both groups keep it). A top-level `monitor` object describes the checks. Cached for a minute. The page `/adhoc` shows the same.

`GET /adhoc-games` lists the games being played on those servers, from each server's status file at each check, matched to one
game across servers and regions (servers name games differently; names and IDs are matched using the AemuPostoffice game list,
redump.csv, the titles in reports and a small alias list). `?game=ULUS10391` (any product ID of the game) returns just that game
(with zero players if nobody is playing it): meant for the app, to show where the running game is being played.

| Field | |
|---|---|
| `key`, `title`, `ids` | the game: its main ID, display title, and all product IDs (regions) counted as this game |
| `players_now` | players at the latest check (`checked_at` at the top level), all servers together |
| `servers_now` | `[{host, server, players, rooms}]` at the latest check, most players first |
| `peak_24h` | most players at one check in the last 24 hours; `null` until there are 24 hours of data (`data_since` at the top level) |
| `player_hours_7d` | players x check interval, summed over 7 days (sessions between checks are missed); `null` until there are 24 hours of data, and covering only the time since `data_since` until there's a week |
| `last_seen` | latest check where it had players (7 days back) |

Games with players in the last 7 days, most players now first. Names that couldn't be matched to a game are left out here (the
page `/adhoc/games` lists them). Cached for a minute.

## Errors

JSON `{"error": "..."}` with 400 (bad parameter), 401 (missing or wrong secret), 404 (no such kind/message), 503 (query took too
long, or writes not enabled).

## Example: shader compile/link failures

    GET /api/v1/kinds/967/groups?min_version=v1.20.4             # what's still failing in recent builds, by text
    GET /api/v1/kinds/967/messages?min_version=v1.20.4&limit=10  # full shader sources, GPUs and drivers
    GET /api/v1/messages/2791541                                 # one message with the settings it was reported with

A shader message's text holds the driver's info log first, then the fragment shader (`fs:`) and vertex shader (`vs:`) sources.
`gpus.recent[].driver` is the GL/Vulkan driver string. Things to look at: which GPUs/drivers fail (`gpus`), whether it still happens in
current builds (`latest_version`), and how widespread it is (`hits`, `games` in groups).
