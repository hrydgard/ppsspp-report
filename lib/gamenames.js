'use strict';

const fs = require('fs');
const path = require('path');
const pool = require('./db');
const gamedb = require('./gamedb');

// Game IDs <-> names, for the ad hoc games page (lib/adhoc.js): ad hoc servers name games inconsistently ("Monster Hunter 2G",
// "Monster Hunter FU / 2G", "モンスターハンターP2ndG"), some list product IDs and some don't.
// Groups (one game across regions and UMD/PSN) come from the game catalogue (lib/gamedb.js: tables game_releases +
// game_release_serials, built with tools/gamedb build; computed in memory if the tables are empty).  The names that find a group:
//   data/aemu_game_db.json   the AemuPostoffice server's game list (English names).
//   data/redump.csv          PPSSPP's disc list: English + original-language title per serial.
//   data/adhoc-aliases.json  hand-kept: names some servers use that nothing else matches -> an ID.
//   games table              titles the app reports from each game's PARAM.SFO (the only source for most PSN NP* titles).
//   the catalogue's display and original titles.
const DATA = path.join(__dirname, '..', 'data');
const REFRESH_MS = 6 * 60 * 60 * 1000;
const SERIAL = /^[A-Z]{4}\d{5}$/;

let index = null;          // built by build()
let building = null;

if (!process.env.GAMENAMES_NO_AUTOLOAD)
{
	const i1 = setInterval(() => { build().catch(err => console.error('Game names refresh failed', err)); }, REFRESH_MS);
	pool.onEnd(() => clearInterval(i1));
}

const { parseCsv, serialsIn } = gamedb;

const ABBREVIATIONS = {
	gta: 'grand theft auto', pes: 'pro evolution soccer', mh: 'monster hunter', fu: 'freedom unite', ff: 'final fantasy',
	mgs: 'metal gear solid', dbz: 'dragon ball z', nfs: 'need for speed', kof: 'the king of fighters',
};

// Comparable form of a game name: NFKC (full-width -> ASCII), lower case, no trailing region tag, no punctuation, common
// abbreviations spelled out.
function normalize(name)
{
	let t = String(name).normalize('NFKC').toLowerCase().trim();
	t = t.replace(/\s*\((u|e|j|us|usa|eu|europe|japan|jp|asia|korea|[a-z]+(, [a-z]+)+)\)\s*$/, '');
	t = t.replace(/&/g, ' and ').replace(/[™®©'’:.,!?\-–·/_~"]/g, ' ');
	return t.split(/\s+/).filter(Boolean).map(w => ABBREVIATIONS[w] || w).join(' ');
}
module.exports.normalize = normalize;

async function catalogue()
{
	try
	{
		const all = await gamedb.loadAll(pool);
		if (all.size)
			return [...all.values()];
	}
	catch (err)
	{
		console.error('Game names: catalogue tables not readable, computing it in memory', err.message);
	}
	const computed = gamedb.compute(gamedb.loadFiles(), await gamedb.loadReported(pool));
	return computed.releases.map(r => ({ id_release: null, title: r.title, title_orig: r.title_orig, kind: r.kind, key_serial: r.key,
		serials: r.serials.map(x => x.serial) }));
}

async function build()
{
	const aemu = JSON.parse(fs.readFileSync(path.join(DATA, 'aemu_game_db.json'), 'utf8'));
	const aemuNames = new Map(Object.entries(aemu.names || {}).filter(([id]) => SERIAL.test(id)));
	const redump = new Map();
	for (const r of parseCsv(fs.readFileSync(path.join(DATA, 'redump.csv'), 'utf8')))
	{
		for (const s of serialsIn(r.Serial))
		{
			if (!redump.has(s))
				redump.set(s, { title: r.Title, foreign: r['Foreign Title'], region: r.Region });
		}
	}

	// GameFAQs release pages: every region's title, per serial (for titleLooksReal).
	const gamefaqs = new Map();
	try
	{
		for (const page of JSON.parse(fs.readFileSync(path.join(DATA, 'gamefaqs.json'), 'utf8')))
		{
			for (const id of page.serials)
				gamefaqs.set(id, Object.values(page.titles || {}));
		}
	}
	catch (err)
	{
		console.error('Game names: data/gamefaqs.json not loaded', err.message);
	}

	// Titles the app reported (PARAM.SFO), most common one per serial.
	const reported = new Map();
	try
	{
		const [rows] = await pool.query(`
			SELECT LEFT(id_game, 9) AS id, title, COUNT(*) AS n
			FROM games
			WHERE id_game LIKE '_________\\_%' AND title != '' AND title != '(untitled homebrew)'
			GROUP BY id, title`, null);
		for (const r of rows)
		{
			if (!SERIAL.test(r.id))
				continue;
			const cur = reported.get(r.id);
			if (!cur || Number(r.n) > cur.n)
				reported.set(r.id, { title: String(r.title).trim(), n: Number(r.n) });
		}
	}
	catch (err)
	{
		console.error('Game names: reported titles not loaded', err.message);
	}

	let aliases = {};
	try
	{
		aliases = JSON.parse(fs.readFileSync(path.join(DATA, 'adhoc-aliases.json'), 'utf8')).aliases || {};
	}
	catch (err)
	{
		console.error('Game names: data/adhoc-aliases.json not loaded', err.message);
	}

	// Groups = catalogue releases; key = the release's naming serial (also used in /adhoc/games/<key> URLs).
	const releases = await catalogue();
	const keyOf = new Map();
	const groups = new Map();
	const releaseOf = new Map();
	for (const rel of releases)
	{
		groups.set(rel.key_serial, rel.serials);
		releaseOf.set(rel.key_serial, rel);
		for (const id of rel.serials)
			keyOf.set(id, rel.key_serial);
	}
	const titleOf = (key) =>
	{
		if (releaseOf.has(key))
			return releaseOf.get(key).title;
		if (aemuNames.has(key))
			return aemuNames.get(key);
		if (redump.has(key))
			return redump.get(key).title;
		return reported.has(key) ? reported.get(key).title : key;
	};

	// Name index: normalized name -> group key -> weight (aliases > aemu > redump > reported titles).
	const names = new Map();
	const addName = (name, id, weight) =>
	{
		const n = normalize(name || '');
		if (!n)
			return;
		const key = keyOf.get(id) || id;
		if (!names.has(n))
			names.set(n, new Map());
		const m = names.get(n);
		m.set(key, (m.get(key) || 0) + weight);
	};
	for (const [id, r] of redump)
	{
		addName(r.title, id, 5);
		addName(r.foreign, id, 5);
		addName(r.title.replace(/\s*\(.*?\)/g, ''), id, 5);
	}
	for (const [id, n] of aemuNames)
		addName(n, id, 10);
	for (const [id, r] of reported)
		addName(r.title, id, 2);
	for (const rel of releases)
	{
		addName(rel.title, rel.key_serial, 8);
		addName(rel.title_orig, rel.key_serial, 4);
	}
	for (const [name, id] of Object.entries(aliases))
	{
		if (SERIAL.test(String(id)))
			addName(name, String(id), 1000);
	}

	index = { keyOf, groups, titleOf, releaseOf, names, aemuNames, redump, reported, gamefaqs, aliases, builtAt: new Date(), memo: new Map(), known: new Map() };
	return index;
}

async function ready()
{
	if (index)
		return index;
	if (!building)
		building = build().finally(() => { building = null; });
	return building;
}
module.exports.ready = ready;
module.exports.rebuild = build;

// A game as an ad hoc server lists it (name + product IDs) -> { key, title, ids, matched_by }.  Unmatched names get key
// "~<normalized name>" and their own name as the title, so they still show (and can be given an alias).
module.exports.resolve = function (name, ids)
{
	if (!index)
		throw new Error('Game names not loaded');
	const memoKey = name + '\u0000' + (ids || []).join(',');
	if (index.memo.has(memoKey))
		return index.memo.get(memoKey);
	const group = (id, how) =>
	{
		const key = index.keyOf.get(id) || id;
		return { key, title: index.titleOf(key), ids: index.groups.get(key) || [key], matched_by: how };
	};
	let out = null;
	const valid = (ids || []).map(i => String(i).trim().toUpperCase()).filter(i => SERIAL.test(i));
	const bare = String(name || '').trim().toUpperCase();
	if (valid.length)
		out = group(valid.find(i => index.keyOf.has(i)) || valid[0], 'ids');
	else if (SERIAL.test(bare))
		out = group(bare, 'name is an ID');
	else
	{
		const m = index.names.get(normalize(name || ''));
		if (m)
		{
			const best = [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
			out = group(best, 'name');
		}
	}
	if (!out)
	{
		const n = normalize(name || '') || '(no name)';
		out = { key: '~' + n, title: String(name || '').trim() || '(no name)', ids: [], matched_by: null };
	}
	if (index.memo.size > 20000)
		index.memo.clear();
	index.memo.set(memoKey, out);
	return out;
};

// The group of one ID (for ?game= lookups), or null if no source knows it.
module.exports.groupOf = function (id)
{
	const s = String(id || '').trim().toUpperCase();
	if (!index || !SERIAL.test(s))
		return null;
	const key = index.keyOf.get(s) || s;
	return { key, title: index.titleOf(key), ids: index.groups.get(key) || [key] };
};

module.exports.info = function ()
{
	if (!index)
		return null;
	return {
		built_at: index.builtAt, ids: index.keyOf.size, groups: index.groups.size, names: index.names.size,
		aemu: index.aemuNames.size, redump: index.redump.size, reported: index.reported.size, aliases: Object.keys(index.aliases).length,
		catalogue: [...index.releaseOf.values()].some(r => r.id_release) ? 'stored' : 'computed in memory',
	};
};

// --- Real copy or mod? ---------------------------------------------------------------------------------------------------------

const NUMERALS = { ii: '2', iii: '3', iv: '4', second: '2', third: '3', fourth: '4', fifth: '5' };
const STOP = new Set(['the', 'of', 'a', 'and', 'portable', 'psp', 'edition', 'tm', 'version', 'ver']);
const NON_LATIN = /[\u0400-\u04ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff66-\uff9f]/;   // Cyrillic, kana, CJK, Hangul
// Product IDs pasted into titles ("Shadow Zone (UCES-01581)") aren't part of the name.
const stripIds = t => String(t || '').replace(/\b[A-Z]{4}[- ]?\d{5}\b/gi, ' ');
const titleWords = t => gamedb.norm(stripIds(t)).split(' ').map(w => ABBREVIATIONS[w] || NUMERALS[w] || w).join(' ').split(' ').filter(w => w && !STOP.has(w));
// Numbers in a title; years as two digits ("NHL 2007" = "NHL 07").
const titleNumbers = t => new Set(titleWords(t).filter(w => /^\d+$/.test(w)).map(w => Number(w)).map(n => n >= 1990 && n <= 2099 ? n % 100 : n));
// Letters and digits only: "SplinterCell", "YggdraUnion", "VALHALLAKNIGHTS" (PARAM.SFO titles without spaces).
const compact = t => gamedb.norm(stripIds(t)).replace(/ /g, '');

// Known titles of a serial's release (catalogue title + original title, redump, aemu, GameFAQs, and reported titles of serials
// redump doesn't know, which is what the catalogue joined them by).
function knownTitles(serial)
{
	const key = index.keyOf.get(serial) || serial;
	if (index.known.has(key))
		return index.known.get(key);
	const out = [];
	const rel = index.releaseOf.get(key);
	if (rel)
		out.push(rel.title, rel.title_orig);
	for (const id of index.groups.get(key) || [serial])
	{
		const r = index.redump.get(id);
		if (r)
			out.push(r.title.replace(/\s*\(.*?\)/g, ''), r.foreign);
		out.push(index.aemuNames.get(id), ...(index.gamefaqs.get(id) || []));
		if (!r && index.reported.has(id))
			out.push(index.reported.get(id).title);
	}
	const list = [...new Set(out.filter(Boolean))].map(t => ({ t, words: new Set(titleWords(t)), numbers: titleNumbers(t), compact: compact(t),
		latin: !NON_LATIN.test(t) }));
	index.known.set(key, list);
	return list;
}

// Does a game version reported under a real product ID look like the real game, or a mod / hack / fan translation reusing the ID?
// Returns null for a real copy, else a short reason.  Non-Latin titles nothing can be compared with get the benefit of the doubt.
module.exports.modReason = function (id_game, title)
{
	const serial = String(id_game).substr(0, 9);
	const t = String(title || '').trim();
	if (!/_\d\.\d\d$/.test(id_game))
		return 'unusual version number';
	if (!t || t === '(untitled homebrew)')
		return 'no title';
	if (/\b(mod|mods|modded|hack|hacked|patch|patched|beta|v\d+(\.\d+)+)\b/i.test(t) || /汉化|漢化|中文版|繁中|简中/.test(t))
		return 'title says modified or translated';
	if (!index)
		return null;
	const known = knownTitles(serial);
	if (NON_LATIN.test(t))
		return null;
	const latinKnown = known.filter(k => k.latin && k.words.size);
	if (!latinKnown.length)
		return null;
	const words = new Set(titleWords(t)), numbers = titleNumbers(t), c = compact(t);
	if (!words.size)
		return null;
	for (const k of latinKnown)
	{
		// Numbers the title has must be in the known title: mods add their own ("TEKKEN 7" on Tekken 6, "PES 2014" on PES 6),
		// while short PARAM.SFO titles often drop one ("Championship Manager" for 2006).
		if ([...numbers].some(n => !k.numbers.has(n)))
			continue;
		if (c.length >= 6 && (k.compact.includes(c) || c.includes(k.compact)))
			return null;
		let shared = 0;
		for (const w of words)
		{
			if (k.words.has(w))
				shared++;
		}
		if (shared / Math.min(words.size, k.words.size) >= 0.5)
			return null;
	}
	return 'title differs from the game';
};
