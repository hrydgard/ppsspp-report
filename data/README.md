# data/

Sources of the game catalogue (lib/gamedb.js, built into the game_releases tables with `tools/gamedb build`) and of the game
names the ad hoc pages match (lib/gamenames.js).

| File | From | Refresh |
|---|---|---|
| `redump.csv` | PPSSPP repo `assets/redump.csv` (redump.org PSP disc list) | copy over when PPSSPP updates it |
| `aemu_game_db.json` | PPSSPP repo `ext/aemu_postoffice/server_cpp/game_db.json` (AemuPostoffice, GPL-3.0): English names + crosslinks (region variant -> main ID) | copy over when the submodule updates |
| `gamefaqs.json` | GameFAQs "Release Data" pages saved by hand, parsed into serials + per-region titles (one entry per game) | add pages for games whose regions/re-releases don't join otherwise |
| `game-families-2021.tsv` | export of the old `game_families` table (previous maintainer's same-game groups, partly hand-made): family id, game id | frozen; used as a join source, see `families_reject` |
| `game-overrides.json` | hand-kept corrections: `join` (with a note), `keep_apart`, `no_join`, `kind`, `title`, `families_reject`, `links` / `no_links` (hand links, wrong automatic links) | edit, then `tools/gamedb diff` and `build` |
| `wikidata-psp.json` | Wikidata items with platform PSP (CC0): labels, Wikipedia, GameFAQs/MobyGames/IGDB ids, series; matched to releases by title for game_release_links (lib/gamelinks.js) | `tools/gamedb fetch-wikidata`, then `tools/gamedb links write` |
| `adhoc-aliases.json` | hand-kept here | add names listed as unmatched at the bottom of /adhoc/games |

The other source is the report database's own `games` table (titles the app reports from PARAM.SFO), weighted by report counts.

Rules, in short: redump is the authority for disc serials (mods rewrite PARAM.SFO titles of real discs); reported titles only join
serials redump doesn't know, and never two games the aemu list names separately; only full games join (demos, PS3 HD versions,
unverified/mod serials are releases of their own); "+" and numbers matter ("SLOT+" != "SLOT").  Release ids are stable: a rebuild
keeps each id with the release that holds most of its serials and redirects ids that disappear.
