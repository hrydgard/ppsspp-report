'use strict';

const fs = require('fs');
const path = require('path');

// The game catalogue: groups PSP product IDs ("serials", ULUS10041) into releases = one game across regions, re-releases and
// UMD/PSN versions.  Stored in game_releases + game_release_serials (tools/gamedb build), with ids that stay stable across
// rebuilds.  Rules were worked out on exported data (see data/README.md); in short, in this order:
//   1.  aemu crosslinks (data/aemu_game_db.json): region variants the ad hoc servers treat as one game.
//   1b. GameFAQs release pages saved by hand (data/gamefaqs.json): every PSP serial on a page is one release.
//   2.  redump (data/redump.csv): discs with the identical title (Games category, a serial on one title only); aemu names join
//       the same way.  redump is the authority for disc serials: mods rewrite PARAM.SFO titles of real discs.
//   3.  Titles the app reports (games table): only for serials redump doesn't know (PSN, Japanese re-releases, Asian discs),
//       and never between two groups the aemu list names separately (SOCOM Fireteam Bravo 1 vs 3).
//   3b. The old game_families table (data/game-families-2021.tsv): full games only, minus families_reject.
//   4.  data/game-overrides.json: hand joins, kinds, titles.
// Demos, PS3 HD versions, mods etc. are never merged into games by the title rules; they are separate releases with their own kind.
const DATA = path.join(__dirname, '..', 'data');
const SERIAL = /^[A-Z]{4}\d{5}$/;
const STANDARD = /^(UL|UC|NP|UM|UT)[A-Z]{2}\d{5}$/;
const PS1 = /^S[CL][A-Z]{2}\d{5}$/;
const DEMO_WORDS = /\b(demo|trial|taikenban|preview)\b|体験版|お試し版|デモ/i;
const REDUMP_KINDS = { Demos: 'demo', Preproduction: 'preproduction', Applications: 'app', Educational: 'app', 'Bonus Discs': 'bonus' };

// Comparable form of a title.  Trademark signs go BEFORE NFKC, which turns "™" into the letters "TM".
function norm(s)
{
	let t = String(s || '').replace(/[\u2122\u00ae\u00a9\u2120]/g, '').normalize('NFKC').toLowerCase();
	t = t.replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/g, ' ');      // "Persona3" = "Persona 3"
	t = t.replace(/&/g, ' and ').replace(/\+/g, ' plus ');           // keep "SLOT+" apart from "SLOT"
	return t.replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();
}
module.exports.norm = norm;

// Title as used for joining: no disc number (multi-disc games are one release).
function joinKey(title)
{
	return norm(String(title || '').replace(/\(?\bdis[ck]\s*\d\)?/gi, ' '));
}

const region = s => s[2];
const medium = s => s.startsWith('NP') ? 'psn' : 'umd';

function kindOf(serial, titles, redumpCat, verified)
{
	if (!redumpCat && !verified && /^U[LC][UE]/.test(serial))
		return 'unverified';     // US/EU discs are (nearly) all in redump: others are mods, patches, prototypes with made-up serials
	if (redumpCat && redumpCat !== 'Games')
		return REDUMP_KINDS[redumpCat] || 'other';
	if (/^NP[A-Z][AB]/.test(serial) && serial[4] !== '8')
		return serial[2] === 'I' && serial[3] === 'A' ? 'app' : 'ps3_hd';   // PS3 "PSP Remaster" HD versions; NPIA = apps
	if (PS1.test(serial))
		return 'ps1';
	if (!STANDARD.test(serial))
		return 'nonstandard';
	if (serial.startsWith('NP') && (serial[3] === 'X' || serial[4] === '9'))
		return 'demo';           // PSN demos: NP?X and numbers 9xxxx
	if ((serial[3] === 'D' || serial[3] === 'T') && !serial.startsWith('NP'))
		return 'demo';
	if (serial.startsWith('NP') && serial[3] === 'Z')
		return 'minis';
	if (titles.some(t => DEMO_WORDS.test(t)))
		return 'demo';
	return 'game';
}

// Minimal RFC 4180 CSV (quoted fields, "" escapes); the first row is the header.
function parseCsv(text)
{
	const rows = [];
	let row = [], field = '', quoted = false;
	for (let i = 0; i < text.length; i++)
	{
		const c = text[i];
		if (quoted)
		{
			if (c == '"' && text[i + 1] == '"')
			{
				field += '"';
				i++;
			}
			else if (c == '"')
				quoted = false;
			else
				field += c;
		}
		else if (c == '"')
			quoted = true;
		else if (c == ',')
		{
			row.push(field);
			field = '';
		}
		else if (c == '\n' || c == '\r')
		{
			if (c == '\r' && text[i + 1] == '\n')
				i++;
			row.push(field);
			field = '';
			if (row.length > 1 || row[0] !== '')
				rows.push(row);
			row = [];
		}
		else
			field += c;
	}
	if (field !== '' || row.length)
	{
		row.push(field);
		rows.push(row);
	}
	const header = rows.shift().map(h => h.replace(/^\uFEFF/, ''));
	return rows.map(r => Object.fromEntries(header.map((h, i) => [h, r[i] || ''])));
}
module.exports.parseCsv = parseCsv;

// "ULUS-10002, ULUS 10002GH, ULES-00151/P" -> ['ULUS10002', 'ULES00151']
function serialsIn(text)
{
	return [...new Set([...String(text).matchAll(/([A-Z]{4})[ -]?(\d{5})/g)].map(m => m[1] + m[2]))];
}
module.exports.serialsIn = serialsIn;

const readJson = (file, fallback) => fs.existsSync(path.join(DATA, file)) ? JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8')) : fallback;

// The file-based sources.  dataDir is only for tests.
function loadFiles(dataDir)
{
	const dir = dataDir || DATA;
	const read = (f, fb) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : fb;
	const aemu = JSON.parse(read('aemu_game_db.json', '{}'));
	const redumpRows = parseCsv(read('redump.csv', 'Serial\n'));
	const families = [];
	for (const line of read('game-families-2021.tsv', '').split('\n'))
	{
		const [f, g] = line.split('\t');
		if (f && g)
			families.push([f, g.substr(0, 9)]);
	}
	return {
		aemu, redumpRows, families,
		gamefaqs: JSON.parse(read('gamefaqs.json', '[]')),
		overrides: JSON.parse(read('game-overrides.json', '{}')),
	};
}
module.exports.loadFiles = loadFiles;

// Reported titles + popularity from the database: games rows (id_game, title) and report counts per id_game.
async function loadReported(pool)
{
	const [games] = await pool.query(`SELECT id_game, title FROM games`, null);
	const [compat] = await pool.query(`SELECT id_game, COUNT(*) AS n FROM report_compatibility GROUP BY id_game`, null);
	const [msgs] = await pool.query(`SELECT id_game, COUNT(*) AS n FROM report_messages GROUP BY id_game`, null);
	return { games, counts: [...compat, ...msgs] };
}
module.exports.loadReported = loadReported;

// Builds the catalogue in memory.  files = loadFiles(), db = { games: [{id_game, title}], counts: [{id_game, n}] }.
// Returns { releases: [{ key, title, title_orig, kind, serials: [{ serial, kind, source }] }], stats }.
function compute(files, db)
{
	const ov = files.overrides || {};
	const pop = new Map();
	for (const r of db.counts)
		pop.set(String(r.id_game).substr(0, 9), (pop.get(String(r.id_game).substr(0, 9)) || 0) + Number(r.n));
	const popOf = s => pop.get(s) || 0;

	// Reported titles: serial -> Map(title -> weight); weighted by reports, as mods and bad dumps report odd titles rarely.
	const reported = new Map();
	for (const g of db.games)
	{
		const m = /^([A-Z]{4}\d{5})_\d\.\d\d$/.exec(g.id_game);
		const title = String(g.title || '').replace(/(\\[rn])+$/, '').trim();
		if (!m || !title || g.title === '(untitled homebrew)')
			continue;
		if (!reported.has(m[1]))
			reported.set(m[1], new Map());
		const t = reported.get(m[1]);
		t.set(title, (t.get(title) || 0) + 1 + popOf(m[1]));
	}
	const topReported = (s) =>
	{
		let best = null, bw = -1;
		for (const [t, w] of reported.get(s))
		{
			if (w > bw)
			{
				best = t;
				bw = w;
			}
		}
		return best;
	};

	const aemuNames = new Map(Object.entries(files.aemu.names || {}).filter(([k]) => SERIAL.test(k)));
	const aemuLinks = Object.entries(files.aemu.crosslinks || {}).filter(([a, b]) => SERIAL.test(a) && SERIAL.test(b));
	const redump = new Map();
	const redumpTitles = new Map();
	for (const r of files.redumpRows)
	{
		for (const s of serialsIn(r.Serial))
		{
			if (!redumpTitles.has(s))
				redumpTitles.set(s, new Set());
			redumpTitles.get(s).add(norm(r.Title));
			// A serial on several rows (retail disc + prototype): the Games row wins.
			if (!redump.has(s) || (r.Category === 'Games' && redump.get(s).Category !== 'Games'))
				redump.set(s, r);
		}
	}
	// keep_apart pairs; a serial kept apart from a GameFAQs page's first serial doesn't belong to that page (wrong listing).
	const split = new Set((ov.keep_apart || []).map(p => p.slice(0, 2).sort().join(',')));
	const onPage = (page, s) => page.serials.includes(s) && (s === page.serials[0] || !split.has([s, page.serials[0]].sort().join(',')));
	const gfTitle = new Map();
	for (const page of files.gamefaqs)
	{
		const en = page.titles.US || page.titles.EU || page.titles.JP;
		for (const s of page.serials)
		{
			if (en && onPage(page, s))
				gfTitle.set(s, en);
		}
	}

	const parent = new Map();
	const find = (x) =>
	{
		if (!parent.has(x))
			parent.set(x, x);
		while (parent.get(x) !== x)
		{
			parent.set(x, parent.get(parent.get(x)));
			x = parent.get(x);
		}
		return x;
	};
	const log = [];
	const source = new Map();
	const union = (a, b, why) =>
	{
		const ra = find(a), rb = find(b);
		if (ra === rb)
			return;
		parent.set(ra, rb);
		log.push([why, a, b]);
		for (const s of [a, b])
		{
			if (!source.has(s))
				source.set(s, why);
		}
	};

	const serials = new Set([...aemuNames.keys(), ...aemuLinks.flat(), ...redump.keys(), ...reported.keys(),
		...files.gamefaqs.flatMap(p => p.serials)]);
	for (const s of serials)
		find(s);

	const kind = new Map();
	for (const s of serials)
	{
		const titles = [...(reported.get(s) || new Map()).keys(), ...(redump.has(s) ? [redump.get(s).Title] : [])];
		kind.set(s, kindOf(s, titles, redump.has(s) ? redump.get(s).Category : null, aemuNames.has(s) || gfTitle.has(s)));
	}
	for (const [s, k] of Object.entries(ov.kind || {}))
		kind.set(s, k);

	const noJoin = new Set(ov.no_join || []);
	const apart = (a, b) => split.has([a, b].sort().join(',')) || noJoin.has(a) || noJoin.has(b) ||
		kind.get(a) === 'ps3_hd' || kind.get(b) === 'ps3_hd';

	// 1. aemu crosslinks.
	for (const [a, b] of aemuLinks)
	{
		if (!apart(a, b))
			union(a, b, 'aemu');
	}
	// 1b. GameFAQs pages.
	for (const page of files.gamefaqs)
	{
		for (const o of page.serials.slice(1))
		{
			if (!apart(page.serials[0], o))
				union(page.serials[0], o, 'gamefaqs');
		}
	}
	// 2. redump identical titles, then aemu names.
	const byTitle = new Map();
	const joinTitle = (title, s, why) =>
	{
		const t = joinKey(title);
		if (!t || apart(s, byTitle.has(t) ? byTitle.get(t) : s))
			return;
		if (byTitle.has(t))
			union(byTitle.get(t), s, why);
		else
			byTitle.set(t, s);
	};
	for (const s of [...redump.keys()].sort())
	{
		if (redump.get(s).Category === 'Games' && redumpTitles.get(s).size === 1)
			joinTitle(redump.get(s).Title, s, 'redump-title');
	}
	for (const s of [...aemuNames.keys()].sort())
	{
		if (kind.get(s) === 'game')
			joinTitle(aemuNames.get(s), s, 'aemu-name');
	}

	// 3. Reported titles, for serials redump doesn't know.
	const groupsNow = new Map();
	for (const s of serials)
	{
		const r = find(s);
		if (!groupsNow.has(r))
			groupsNow.set(r, new Set());
		groupsNow.get(r).add(s);
	}
	const titleIndex = new Map();
	for (const [root, members] of groupsNow)
	{
		for (const s of members)
		{
			if (kind.get(s) !== 'game' && kind.get(s) !== 'minis')
				continue;
			const names = new Set();
			if (redump.has(s) && redump.get(s).Category === 'Games')
				names.add(joinKey(redump.get(s).Title.replace(/\s*\((?!dis[ck])[^)]*\)/gi, '')));
			if (aemuNames.has(s))
				names.add(joinKey(aemuNames.get(s)));
			if (reported.has(s) && !redump.has(s))
				names.add(joinKey(topReported(s)));
			for (const n of names)
			{
				if (n.length >= 4)
				{
					if (!titleIndex.has(n))
						titleIndex.set(n, new Set());
					titleIndex.get(n).add(root);
				}
			}
		}
	}
	let candidates = 0;
	for (const s of [...reported.keys()].sort())
	{
		if ((kind.get(s) !== 'game' && kind.get(s) !== 'minis') || noJoin.has(s) || redump.has(s))
			continue;
		const roots = [...(titleIndex.get(joinKey(topReported(s))) || [])].filter(r => r !== find(s));
		if (roots.length !== 1)
			continue;
		const mine = groupsNow.get(find(s));
		const theirs = groupsNow.get(roots[0]);
		if ([...mine].some(o => aemuNames.has(o)) && [...theirs].some(o => aemuNames.has(o)))
			continue;
		candidates++;
		const into = [...theirs].sort()[0];
		if (!apart(s, into))
			union(s, into, 'reported-title');
	}

	// 3b. Old game_families.
	const reject = new Set((ov.families_reject || []).map(r => r[0]));
	const fams = new Map();
	for (const [f, s] of files.families)
	{
		if (!fams.has(f))
			fams.set(f, new Set());
		fams.get(f).add(s);
	}
	for (const f of [...fams.keys()].sort())
	{
		if (reject.has(f))
			continue;
		const games = [...fams.get(f)].filter(s => kind.get(s) === 'game').sort();
		for (const o of games.slice(1))
		{
			if (!apart(games[0], o))
				union(games[0], o, 'families');
		}
	}

	// 4. Hand joins.
	for (const [a, b] of ov.join || [])
	{
		for (const s of [a, b])
		{
			if (!kind.has(s))
			{
				serials.add(s);
				kind.set(s, (ov.kind || {})[s] || 'game');
			}
		}
		union(a, b, 'override');
	}

	const groups = new Map();
	for (const s of serials)
	{
		const r = find(s);
		if (!groups.has(r))
			groups.set(r, []);
		groups.get(r).push(s);
	}

	const titleOverrides = ov.title || {};
	const titleOf = (members) =>
	{
		const sorted = [...members].sort();
		for (const s of members)
		{
			if (titleOverrides[s])
				return titleOverrides[s];
		}
		for (const s of members)
		{
			if (aemuNames.has(s))
				return aemuNames.get(s);
		}
		for (const s of sorted)
		{
			if (gfTitle.has(s))
				return gfTitle.get(s);
		}
		for (const [want, games] of [[['USA', 'Europe'], true], [null, true], [null, false]])
		{
			for (const s of sorted)
			{
				const r = redump.get(s);
				if (r && (!games || r.Category === 'Games') && (!want || want.some(w => r.Region.includes(w))))
					return r.Title.replace(/\s*\((?:USA|Europe|Japan|Asia|Korea)[^)]*\)/g, '');
			}
		}
		let best = null;
		for (const s of members)
		{
			if (reported.has(s) && (!best || popOf(s) > popOf(best)))
				best = s;
		}
		return best ? topReported(best) : sorted[0];
	};
	// Original-language title: the Japanese (else Asian/Korean) name from redump's Foreign Title or the reported PARAM.SFO title,
	// when it differs from the display title.
	const titleOrigOf = (members, title) =>
	{
		const nonLatin = t => t && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(t);
		const order = [...members].sort((a, b) => ('JAKH'.indexOf(region(a)) + 10) % 14 - ('JAKH'.indexOf(region(b)) + 10) % 14 ||
			popOf(b) - popOf(a) || a.localeCompare(b));
		for (const s of order)
		{
			const r = redump.get(s);
			if (r && nonLatin(r['Foreign Title']))
				return r['Foreign Title'];
			if (!redump.has(s) && reported.has(s) && nonLatin(topReported(s)) && !/汉化|漢化|中文/.test(topReported(s)))
				return topReported(s);
		}
		return null;
	};
	// The serial that names a release: US, EU, Japanese, other; disc before PSN; aemu main IDs first.
	const rank = s => (aemuNames.has(s) ? 0 : 10) + ('UEJ'.includes(region(s)) ? 'UEJ'.indexOf(region(s)) : 3) * 2 + (medium(s) === 'psn' ? 1 : 0);
	const kindRank = ['game', 'minis', 'demo', 'ps3_hd', 'app', 'bonus', 'preproduction', 'unverified', 'ps1', 'nonstandard', 'other'];

	const releases = [];
	for (const members of groups.values())
	{
		members.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
		const title = titleOf(members);
		const kinds = members.map(s => kind.get(s));
		releases.push({
			key: members[0],
			title: String(title).substr(0, 255),
			// NFKC: half-width kana and full-width Latin in PARAM.SFO titles ("ｲﾝﾌｨﾆﾃｨ", "Ｖｏｌ．４") -> normal width.
			title_orig: (titleOrigOf(members, title) || '').normalize('NFKC').substr(0, 255) || null,
			kind: kindRank.find(k => kinds.includes(k)) || kinds[0],
			serials: members.map(s => ({ serial: s, kind: kind.get(s), source: members.length > 1 ? (source.get(s) || 'single') : 'single' })),
			pop: members.reduce((n, s) => n + popOf(s), 0),
			// Every known title (for matching other sources: lib/gamelinks.js).  Serials printed on discs of different games
			// (redump lists ULUS17008 as Monster Hunter Freedom 2 and Freedom Unite) contribute none.
			titles: [...new Set([title, ...members.flatMap(s =>
			{
				if (redumpTitles.has(s) && redumpTitles.get(s).size > 1)
					return [];
				const r = redump.get(s);
				return [r && r.Title.replace(/\s*\((?!dis[ck])[^)]*\)/gi, ''), r && r['Foreign Title'], aemuNames.get(s), gfTitle.get(s),
					...files.gamefaqs.filter(p => onPage(p, s)).flatMap(p => Object.values(p.titles || {})),
					!r && reported.has(s) ? topReported(s) : null];
			})].filter(Boolean))],
		});
	}
	const bySource = {};
	for (const [why] of log)
		bySource[why] = (bySource[why] || 0) + 1;
	return { releases, stats: { serials: serials.size, releases: releases.length, joins: bySource, reported_title_candidates: candidates } };
}
module.exports.compute = compute;
module.exports.joinKey = joinKey;

// --- Storage -------------------------------------------------------------------------------------------------------------------

// Matches computed releases to the stored ones so ids stay stable: each new release takes the old id that holds most of its
// serials (ties: lowest id), each old id is used once, biggest releases choose first.  Old ids nobody takes are redirected to the
// release that got most of their serials.
function plan(releases, oldSerials, oldReleases)
{
	const oldIdOf = new Map(oldSerials.map(r => [r.serial, r.id_release]));
	const order = [...releases].sort((a, b) => b.serials.length - a.serials.length || a.key.localeCompare(b.key));
	const taken = new Set();
	for (const rel of order)
	{
		const counts = new Map();
		for (const { serial } of rel.serials)
		{
			const id = oldIdOf.get(serial);
			if (id)
				counts.set(id, (counts.get(id) || 0) + 1);
		}
		const best = [...counts.entries()].filter(([id]) => !taken.has(id)).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
		rel.id_release = best ? best[0] : null;
		if (best)
			taken.add(best[0]);
	}
	const newIdOf = new Map();
	for (const rel of releases)
	{
		for (const { serial } of rel.serials)
			newIdOf.set(serial, rel);
	}
	const redirects = [];
	for (const old of oldReleases)
	{
		if (taken.has(old.id_release))
			continue;
		const counts = new Map();
		for (const r of oldSerials)
		{
			if (r.id_release === old.id_release && newIdOf.has(r.serial))
				counts.set(newIdOf.get(r.serial), (counts.get(newIdOf.get(r.serial)) || 0) + 1);
		}
		const to = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
		redirects.push({ id_old: old.id_release, to: to ? to[0] : null, title: old.title });
	}
	return { releases, redirects };
}

// What a rebuild would change, as readable lines.
function describe(p, oldSerials, oldReleases)
{
	const oldById = new Map(oldReleases.map(r => [r.id_release, r]));
	const oldMembers = new Map();
	for (const r of oldSerials)
	{
		if (!oldMembers.has(r.id_release))
			oldMembers.set(r.id_release, new Set());
		oldMembers.get(r.id_release).add(r.serial);
	}
	const lines = [];
	let created = 0, changed = 0;
	for (const rel of [...p.releases].sort((a, b) => b.pop - a.pop))
	{
		const now = rel.serials.map(s => s.serial);
		if (!rel.id_release)
		{
			created++;
			if (oldReleases.length)
				lines.push(`new: ${rel.title} [${now.join(' ')}]`);
			continue;
		}
		const before = oldMembers.get(rel.id_release) || new Set();
		const added = now.filter(s => !before.has(s)), removed = [...before].filter(s => !now.includes(s));
		const old = oldById.get(rel.id_release);
		const parts = [];
		if (added.length)
			parts.push('+' + added.join(' +'));
		if (removed.length)
			parts.push('-' + removed.join(' -'));
		if (old.title !== rel.title)
			parts.push(`title "${old.title}" -> "${rel.title}"`);
		if (old.kind !== rel.kind)
			parts.push(`kind ${old.kind} -> ${rel.kind}`);
		if ((old.title_orig || null) !== rel.title_orig)
			parts.push(`original title -> ${rel.title_orig || '(none)'}`);
		if (parts.length)
		{
			changed++;
			lines.push(`#${rel.id_release} ${rel.title}: ${parts.join(', ')}`);
		}
	}
	for (const r of p.redirects)
		lines.push(`#${r.id_old} ${r.title}: gone` + (r.to ? `, merged into ${r.to.id_release ? '#' + r.to.id_release : 'new'} ${r.to.title}` : ''));
	return { lines, created, changed, removed: p.redirects.length };
}

async function loadStored(pool)
{
	const [oldReleases] = await pool.query(`SELECT id_release, title, title_orig, kind FROM game_releases`, null);
	const [oldSerials] = await pool.query(`SELECT serial, id_release FROM game_release_serials`, null);
	return { oldReleases, oldSerials };
}

// Computes the catalogue and shows (and with write = true, stores) the changes.  Returns { stats, lines, created, changed, removed }.
module.exports.rebuild = async function (pool, write)
{
	const computed = compute(loadFiles(), await loadReported(pool));
	const { oldReleases, oldSerials } = await loadStored(pool);
	const p = plan(computed.releases, oldSerials, oldReleases);
	const d = describe(p, oldSerials, oldReleases);
	if (!write)
		return { stats: computed.stats, ...d };

	const conn = await pool.getConnection();
	try
	{
		await conn.beginTransaction();
		for (const rel of p.releases)
		{
			const row = { title: rel.title, title_orig: rel.title_orig, kind: rel.kind, key_serial: rel.key, serial_count: rel.serials.length };
			if (rel.id_release)
				await conn.query(`UPDATE game_releases SET title = :title, title_orig = :title_orig, kind = :kind, key_serial = :key_serial,
					serial_count = :serial_count WHERE id_release = :id`, { ...row, id: rel.id_release });
			else
			{
				const [res] = await conn.query(`INSERT INTO game_releases (title, title_orig, kind, key_serial, serial_count, created_at)
					VALUES (:title, :title_orig, :kind, :key_serial, :serial_count, NOW())`, row);
				rel.id_release = res.insertId;
			}
		}
		for (const r of p.redirects)
		{
			await conn.query(`INSERT INTO game_release_redirects (id_old, id_release, created_at) VALUES (:id_old, :to, NOW())
				ON DUPLICATE KEY UPDATE id_release = VALUES(id_release)`, { id_old: r.id_old, to: r.to ? r.to.id_release : null });
			await conn.query(`DELETE FROM game_releases WHERE id_release = :id`, { id: r.id_old });
		}
		// Older redirects that pointed at a release that is now gone follow it.
		await conn.query(`UPDATE game_release_redirects AS a INNER JOIN game_release_redirects AS b ON b.id_old = a.id_release
			SET a.id_release = b.id_release`, null);
		await conn.query(`DELETE FROM game_release_serials`, null);
		const rows = p.releases.flatMap(rel => rel.serials.map(s => [s.serial, rel.id_release, s.kind, s.source]));
		for (let i = 0; i < rows.length; i += 1000)
			await conn.query(`INSERT INTO game_release_serials (serial, id_release, kind, source) VALUES ?`, [rows.slice(i, i + 1000)]);
		await conn.commit();
	}
	catch (err)
	{
		await conn.rollback();
		throw err;
	}
	finally
	{
		conn.release();
	}
	return { stats: computed.stats, ...d };
};

// --- Lookups (for pages and lib/gamenames.js) ----------------------------------------------------------------------------------

// All releases with their serials: Map(id_release -> { id_release, title, title_orig, kind, key_serial, serials: [] }).
module.exports.loadAll = async function (pool)
{
	const [rels] = await pool.query(`SELECT id_release, title, title_orig, kind, key_serial FROM game_releases`, null);
	const [sers] = await pool.query(`SELECT serial, id_release, kind FROM game_release_serials ORDER BY serial`, null);
	const out = new Map(rels.map(r => [r.id_release, { ...r, serials: [] }]));
	for (const s of sers)
	{
		if (out.has(s.id_release))
			out.get(s.id_release).serials.push(s.serial);
	}
	return out;
};

module.exports.readJson = readJson;
