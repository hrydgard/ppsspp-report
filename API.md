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

## Reading

| Endpoint | What |
|---|---|
| `GET /kinds` | Kinds with unresolved messages (or per `status`): id, template, blocked, games. `min_version`: only kinds reported from that version or newer |
| `GET /kinds/:id` | One kind and its message count |
| `GET /kinds/:id/groups` | Distinct texts of a kind with games, messages, hits, latest report, `latest_version`; most hits first; 100 per page (`page`, `next`). |
| `GET /kinds/:id/messages` | Full messages, newest first: text, game, status details, hits, first/latest report, `latest_version`, and the 10 most recent versions, platforms, GPUs (with driver string) and CPUs, each with totals. `limit` (default 25, max 100), `next` link for the following page |
| `GET /messages/:id` | One message with everything, plus the PPSSPP settings of the 3 most recent configs it was reported with |
| `GET /messages/:id/reports` | The message's individual reports, newest first (see below). `before` cursor, `next` link |
| `GET /reports` | The newest individual reports of all messages as they came in, repeats included; each also has `kind`, `game`, `text_start` (first 400 characters) and `status`. Only open (new/reoccurring) messages of kinds that aren't blocked, unless `all=1` |
| `GET /block-rules` | Game block rules: reports from matching games are dropped. `id`, `match`, `pattern`, `scope`, `note`, `hits`, `last_hit` |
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
modified game, `unknown_id`, `""` = no disc image) and `crash_manual` (crash reported with the button). Fields a build doesn't send are `null` or `""`. Same data in HTML: `/logs/message/:id`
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

The app reports a GPU string per driver build (130k+ distinct strings); they are grouped into models (`Adreno 506`, `Mali-G52`,
`NVIDIA GeForce GTX 1050`) with an API (`GL`, `GLES`, `Vulkan`, `D3D11`, `D3D9`, `Metal`) and a driver version without build hashes
(lib/gpumodels.js). Statistics are precomputed in the server: every 30 minutes (compat reports, last seen, devices, crash groups) and
every 6 hours (open messages per model and kind); `computed_at` / `messages_computed_at` say when. Right after a restart the
endpoints answer 503 for about a minute.

- `GET /gpus`: models, most recently seen first. `vendor`, `platform`, `api`, `text` (part of the name), `since` (YYYY-MM-DD,
  last seen on or after), `min_version` (newest PPSSPP version seen with it), `order` (`last_seen`, `compat`, `messages`, `crashes`,
  `drivers`, `model`), `limit`, `page`. Each has `compat_reports`, `open_messages`, `open_message_hits`, `open_crash_groups`,
  `driver_versions`, `newest_driver`, `last_seen`, `newest_version`, `platforms`, `devices` (from `device_model`, sent by newer
  builds) and `cpu_strings` (from compat reports; on Android often the board or SoC).
- `GET /gpus/:id`: one model with every driver version (`compat_reports`, `last_seen`), `compat_ratings`, `message_kinds` (the open
  kinds with the most hits from it), `crash_groups` (open group ids), `os`, and `extensions` of the newest driver per API.
- HTML: `/gpus` (the GPUs tab) and `/gpus/:id`.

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
