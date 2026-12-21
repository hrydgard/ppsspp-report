# data/

Game ID <-> name sources used by lib/gamenames.js (the ad hoc games pages).

| File | From | Refresh |
|---|---|---|
| `redump.csv` | PPSSPP repo `assets/redump.csv` (redump.org PSP disc list) | copy over when PPSSPP updates it |
| `aemu_game_db.json` | PPSSPP repo `ext/aemu_postoffice/server_cpp/game_db.json` (AemuPostoffice, GPL-3.0): English names + crosslinks (region variant -> main ID) | copy over when the submodule updates |
| `adhoc-aliases.json` | hand-kept here | add names listed as unmatched at the bottom of /adhoc/games |

The fourth source is the report database's own `games` table (titles the app reports from PARAM.SFO), read at start and every 6 hours.
