'use strict';

const fs = require('fs');
const path = require('path');
const pool = require('./db');

// Game IDs <-> names, for the ad hoc games page (lib/adhoc.js): ad hoc servers name games inconsistently ("Monster Hunter 2G",
// "Monster Hunter FU / 2G", "モンスターハンターP2ndG"), some list product IDs and some don't.  Sources (see data/README.md):
//   data/aemu_game_db.json   the AemuPostoffice server's game list: English names + crosslinks (region variant -> main ID), the
//                            same region groups the ad hoc servers use.
//   data/redump.csv          PPSSPP's disc list: English + original-language title per serial.
//   data/adhoc-aliases.json  hand-kept: names some servers use that nothing else matches -> an ID.
//   games table              titles the app reports from each game's PARAM.SFO (the only source for most PSN NP* titles).
// Region variants are grouped (union-find) by the aemu crosslinks and by identical redump titles.  Not compat.ini: its comment
// blocks often cover a whole series (SOCOM 1 + 3), which would merge different games.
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

// "ULUS-10002, ULUS 10002GH, ULES-00151/P" -> ['ULUS10002', 'ULES00151']
function serialsIn(text)
{
	return [...new Set([...String(text).matchAll(/([A-Z]{4})[ -]?(\d{5})/g)].map(m => m[1] + m[2]))];
}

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

// Which ID of a group names it: the aemu main ID, else the first US, EU, Japanese, other one.
function regionRank(id)
{
	const p = id.substr(0, 4);
	if (/^(UL|UC)US|^NPU/.test(p))
		return 0;
	if (/^(UL|UC)ES|^NPE/.test(p))
		return 1;
	if (/^(UL|UC)J|^NPJ/.test(p))
		return 2;
	return 3;
}

async function build()
{
	const parent = new Map();
	const find = (x) =>
	{
		if (!parent.has(x))
			parent.set(x, x);
		while (parent.get(x) != x)
		{
			parent.set(x, parent.get(parent.get(x)));
			x = parent.get(x);
		}
		return x;
	};
	const union = (a, b) => { parent.set(find(a), find(b)); };

	// aemu: names of main IDs + crosslinks.
	const aemu = JSON.parse(fs.readFileSync(path.join(DATA, 'aemu_game_db.json'), 'utf8'));
	const aemuNames = new Map(Object.entries(aemu.names || {}).filter(([id]) => SERIAL.test(id)));
	for (const [from, to] of Object.entries(aemu.crosslinks || {}))
	{
		if (SERIAL.test(from) && SERIAL.test(to))
			union(from, to);
	}

	// redump: one row per disc; group the Games category by identical normalized title.  A serial printed on discs of different
	// games (ULUS17008 is on both Monster Hunter Freedom 2 and Freedom Unite) doesn't join anything.
	const redump = new Map();
	const byTitle = new Map();
	const rows = parseCsv(fs.readFileSync(path.join(DATA, 'redump.csv'), 'utf8'));
	const titlesOf = new Map();
	for (const r of rows)
	{
		for (const s of serialsIn(r.Serial))
		{
			if (!titlesOf.has(s))
				titlesOf.set(s, new Set());
			titlesOf.get(s).add(normalize(r.Title));
		}
	}
	const joinTitle = (title, s) =>
	{
		const t = normalize(title);
		if (!t)
			return;
		if (byTitle.has(t))
			union(byTitle.get(t), s);
		else
			byTitle.set(t, s);
	};
	for (const r of rows)
	{
		for (const s of serialsIn(r.Serial))
		{
			if (!redump.has(s))
				redump.set(s, { title: r.Title, foreign: r['Foreign Title'], region: r.Region });
			if (r.Category == 'Games' && titlesOf.get(s).size == 1)
				joinTitle(r.Title, s);
		}
	}
	// aemu names join the same-titled redump group too (aemu "God Eater Burst" = ULUS10563; redump calls the US/EU discs "Gods
	// Eater Burst" and only the Japanese ones "God Eater Burst").
	for (const [id, name] of aemuNames)
		joinTitle(name, id);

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

	// Groups: root -> member IDs; key = the ID that names the group.
	const members = new Map();
	for (const id of new Set([...parent.keys(), ...aemuNames.keys(), ...redump.keys(), ...reported.keys()]))
	{
		const root = find(id);
		if (!members.has(root))
			members.set(root, []);
		members.get(root).push(id);
	}
	const keyOf = new Map();
	const groups = new Map();
	for (const ids of members.values())
	{
		ids.sort((a, b) => (aemuNames.has(b) - aemuNames.has(a)) || regionRank(a) - regionRank(b) || a.localeCompare(b));
		const key = ids[0];
		for (const id of ids)
			keyOf.set(id, key);
		groups.set(key, ids);
	}

	const titleOf = (key) =>
	{
		const ids = groups.get(key) || [key];
		for (const id of ids)
		{
			if (aemuNames.has(id))
				return aemuNames.get(id);
		}
		for (const pass of [(r) => /USA|Europe/.test(r.region), () => true])
		{
			for (const id of ids)
			{
				if (redump.has(id) && pass(redump.get(id)))
					return redump.get(id).title;
			}
		}
		const best = ids.filter(id => reported.has(id)).sort((a, b) => reported.get(b).n - reported.get(a).n)[0];
		return best ? reported.get(best).title : key;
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
	for (const [name, id] of Object.entries(aliases))
	{
		if (SERIAL.test(String(id)))
			addName(name, String(id), 1000);
	}

	index = { keyOf, groups, titleOf, names, aemuNames, redump, reported, aliases, builtAt: new Date(), memo: new Map() };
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
	};
};
