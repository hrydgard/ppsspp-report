'use strict';

// The game list by release (/releases): one row per catalogue release (lib/gamedb.js) instead of one per reported game version.
// Product IDs the catalogue doesn't know (homebrew, mods with made-up IDs) get a row per ID (all their versions together).
// Built in memory from a few whole-table queries and rebuilt every 10 minutes, so filtering, sorting and paging cost nothing.

const pool = require('./db');
const gamedb = require('./gamedb');
const gamenames = require('./gamenames');
const gamecategories = require('./gamecategories');

const REFRESH_MS = 10 * 60 * 1000;
const REGIONS = { A: 'Asia', E: 'Europe', H: 'Southeast Asia', I: 'Internal', J: 'Japan', K: 'Korea', U: 'USA', X: 'Sample' };
// Rating order for sorting by rating (best first).
const RATING_RANK = { perfect: 0, playable: 1, ingame: 2, menu: 3, none: 4 };

let state = null;          // { rows, builtAt, ms }
let building = null;

const isRealSerial = id => /^(UL|UC|NP)[AEHIJKUX]/.test(id);
const regionOf = id => isRealSerial(id) ? REGIONS[id[2]] : 'Homebrew';

async function build()
{
	const started = Date.now();
	await gamenames.ready();
	const [[releases], [serials], [games], [counts]] = await Promise.all([
		pool.query(`SELECT id_release, title, title_orig, kind, category FROM game_releases`),
		pool.query(`SELECT serial, id_release FROM game_release_serials`),
		pool.query(`
			SELECT g.id_game, g.title, cmp.latest_report, cmp.overall_stars, cmpr.identifier AS compat_ident, cmpr.title AS compat
			FROM games AS g
				LEFT JOIN compatibility AS cmp USING (id_game)
				LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
			WHERE g.id_game NOT IN ('', '_')`),
		pool.query(`SELECT id_game, COUNT(*) AS n FROM report_compatibility GROUP BY id_game`),
	]);
	const reportsOf = new Map(counts.map(c => [c.id_game, Number(c.n)]));
	const releaseOfSerial = new Map(serials.map(s => [s.serial, s.id_release]));

	const byRelease = new Map();
	for (const r of releases)
	{
		byRelease.set(r.id_release, {
			id_release: r.id_release, title: r.title, title_orig: r.title_orig, kind: r.kind, category: r.category || null,
			url: '/release/' + r.id_release, serials: [], versions: [], titles: new Set(), reports: 0,
		});
	}
	for (const s of serials)
	{
		const rel = byRelease.get(s.id_release);
		if (rel)
			rel.serials.push(s.serial);
	}

	const homebrew = new Map();
	for (const g of games)
	{
		const v = Object.assign({}, g, { reports: reportsOf.get(g.id_game) || 0 });
		const rel = byRelease.get(releaseOfSerial.get(g.id_game.substr(0, 9)));
		if (rel)
		{
			// Mods and modified copies reusing a real ID don't count towards the release (same rule as the release page).
			if (gamenames.modReason(g.id_game, g.title))
				continue;
			rel.versions.push(v);
			continue;
		}
		const key = g.id_game.replace(/_[^_]*$/, '') || g.id_game;
		if (!homebrew.has(key))
		{
			homebrew.set(key, { id_release: null, title: '', title_orig: null, kind: 'homebrew', category: 'homebrew', url: null,
				serials: [key], versions: [], titles: new Set(), reports: 0 });
		}
		homebrew.get(key).versions.push(v);
	}

	const rows = [];
	for (const row of [...byRelease.values(), ...homebrew.values()])
	{
		finish(row);
		if (row.id_release === null && !row.title)
			continue;
		rows.push(row);
	}
	return { rows, builtAt: new Date(), ms: Date.now() - started };
}

// Rating = the newest rated report over the release's versions; reports, regions, search text.
function finish(row)
{
	let shown = null;
	for (const v of row.versions)
	{
		row.reports += v.reports;
		if (v.title)
			row.titles.add(v.title);
		if (v.compat_ident && (!shown || v.latest_report > shown.latest_report))
			shown = v;
	}
	row.rating = shown ? { ident: shown.compat_ident, title: shown.compat, stars: shown.overall_stars, latest_report: shown.latest_report,
		id_game: shown.id_game } : null;
	if (row.id_release === null)
	{
		// Homebrew: the most reported version names it and is where the row links to.
		const top = row.versions.slice().sort((a, b) => b.reports - a.reports || String(b.id_game).localeCompare(a.id_game))[0];
		row.title = top && top.title ? top.title : '';
		row.url = top ? '/game/' + encodeURIComponent(top.id_game) : null;
	}
	// Non-standard IDs joined to a real game (ROSE00025 = 0-ji no Kane to Cinderella) don't make it "Homebrew".
	row.regions = [...new Set(row.serials.map(regionOf))].sort();
	if (row.regions.length > 1)
		row.regions = row.regions.filter(r => r !== 'Homebrew');
	row.version_count = row.versions.length;
	if (row.title)
		row.titles.add(row.title);
	if (row.title_orig)
		row.titles.add(row.title_orig);
	row.search = ' ' + [...row.titles].map(t => gamedb.norm(t)).join(' | ') + ' ';
	row.serial_text = ' ' + row.serials.join(' ') + ' ';
	delete row.titles;
	delete row.versions;
}

async function refresh()
{
	if (building)
		return building;
	building = build().then(s => { state = s; return s; }).finally(() => { building = null; });
	return building;
}

module.exports.ready = async function ()
{
	if (!state)
		await refresh();
	return state;
};

module.exports.start = function ()
{
	refresh().catch(err => console.error('releaselist: first build failed', err));
	setInterval(() => refresh().catch(err => console.error('releaselist: refresh failed', err)), REFRESH_MS).unref();
};

module.exports.status = () => state ? { built_at: state.builtAt, ms: state.ms, rows: state.rows.length } : null;

module.exports.REGIONS = REGIONS;

// Filters: compat (perfect|playable|ingame|menu|none|unknown), region (a REGIONS name or Homebrew), category (a category id,
// 'all' = everything incl. homebrew; default = everything but homebrew), name (title words or a product ID).
// order: '' (rated first, then title), latest, highest, reports, title.
module.exports.list = function (st, f)
{
	const cat = f.category || '';
	let rows = st.rows.filter(r =>
	{
		if (cat === '')
			return r.category !== 'homebrew';
		if (cat === 'all')
			return true;
		if (cat === 'none')
			return !r.category;
		return r.category === cat;
	});
	if (f.region)
		rows = rows.filter(r => r.regions.includes(f.region));
	if (f.name)
	{
		const idm = /^\s*([A-Za-z]{4})[-_ ]?(\d{5})\s*$/.exec(f.name);
		if (idm)
		{
			const serial = (idm[1] + idm[2]).toUpperCase();
			rows = rows.filter(r => r.serial_text.includes(' ' + serial + ' '));
		}
		else
		{
			const words = gamedb.norm(f.name).split(' ').filter(Boolean);
			rows = rows.filter(r => words.every(w => r.search.includes(w)) ||
				r.serial_text.toUpperCase().includes(String(f.name).trim().toUpperCase()));
		}
	}
	// Counts per rating for the filter buttons, before the rating filter.
	const counts = { perfect: 0, playable: 0, ingame: 0, menu: 0, none: 0, unknown: 0 };
	for (const r of rows)
		counts[r.rating ? r.rating.ident : 'unknown'] = (counts[r.rating ? r.rating.ident : 'unknown'] || 0) + 1;
	const total_unfiltered = rows.length;
	if (f.compat === 'unknown')
		rows = rows.filter(r => !r.rating);
	else if (f.compat)
		rows = rows.filter(r => r.rating && r.rating.ident === f.compat);

	// Leading quotes and punctuation (homebrew titles like '"eFootball 2026') don't count for the order.
	const sortKey = r => r.sort_key || (r.sort_key = r.title.replace(/^[^\p{L}\p{N}]+/u, ''));
	const byTitle = (a, b) => sortKey(a).localeCompare(sortKey(b), 'en', { sensitivity: 'base' }) || (a.id_release || 0) - (b.id_release || 0);
	const latest = r => r.rating ? r.rating.latest_report.getTime() : 0;
	const sorters = {
		'': (a, b) => (a.rating ? 0 : 1) - (b.rating ? 0 : 1) || byTitle(a, b),
		title: byTitle,
		latest: (a, b) => latest(b) - latest(a) || byTitle(a, b),
		highest: (a, b) => (b.rating ? b.rating.stars : -1) - (a.rating ? a.rating.stars : -1) ||
			(a.rating ? RATING_RANK[a.rating.ident] : 9) - (b.rating ? RATING_RANK[b.rating.ident] : 9) || latest(b) - latest(a) || byTitle(a, b),
		reports: (a, b) => b.reports - a.reports || byTitle(a, b),
	};
	rows = rows.slice().sort(sorters[f.order] || sorters['']);
	// A-Z bar (name orders only): the position of the first row per initial.  '#' = digits, symbols, non-Latin titles.
	let letters = null;
	if (!f.order || f.order === 'title')
	{
		letters = {};
		rows.forEach((r, i) =>
		{
			const c = sortKey(r).normalize('NFD').charAt(0).toUpperCase();
			const l = c >= 'A' && c <= 'Z' ? c : '#';
			if (!(l in letters))
				letters[l] = i;
		});
	}
	return { total: rows.length, total_unfiltered, counts, letters, rows: rows.slice(f.offset, f.offset + f.limit) };
};

module.exports.categories = () => gamecategories.CATEGORIES;
