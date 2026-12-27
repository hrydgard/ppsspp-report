'use strict';

const fs = require('fs');
const https = require('https');
const path = require('path');
const gamedb = require('./gamedb');

// Links from catalogue releases (lib/gamedb.js) to other places: Wikidata and what it links (Wikipedia, GameFAQs, MobyGames, IGDB),
// and forum threads.  Stored in game_release_links, rebuilt completely by `tools/gamedb links` (also run after `build`), so
// automatic links follow catalogue changes.  Hand corrections in data/game-overrides.json:
//   links:    [serial, type, target, label]   added (source manual)
//   no_links: [serial, type, target]          automatic links that are wrong
const DATA = path.join(__dirname, '..', 'data');
const WIKIDATA_FILE = path.join(DATA, 'wikidata-psp.json');
const FORUM_DB = /^\w+$/.test(process.env.FORUM_DB_NAME || '') ? process.env.FORUM_DB_NAME : 'dspforums';
const FORUM_URL = 'https://forums.ppsspp.org/showthread.php?tid=';

// Forums whose threads are about one game, by name, and what kind of link they make.  Others not listed are 'discussion'.
const FORUM_SKIP = new Set(['Development', 'Off-Topic', 'Dupes and other removed threads', 'Builds, releases and ports', 'iOS port',
	'Moderator Lounge', 'PhoenixStudio', 'Homebrew Software - Results']);
const FORUM_TYPE = {
	'Playable Games': 'compat', 'In-game': 'compat', 'Menu, Intro': 'compat', "Games that don't boot / totally black screen": 'compat',
	'Commercial Games - Compatibility and Results': 'compat', 'Minis': 'compat', 'Demo Compatibility': 'compat',
	'CWCheat codes': 'cheats', 'Texture Packs': 'textures', 'Ad-Hoc Multiplayer': 'adhoc',
};
// Titles too generic to find a game in free text (series names, words).
const GENERIC = new Set(['monster hunter', 'final fantasy', 'naruto', 'dragon ball', 'tekken', 'fifa', 'pes', 'ppsspp', 'psp', 'god of war',
	'gta', 'grand theft auto', 'need for speed', 'persona', 'tales of', 'patapon', 'lumines', 'bleach', 'one piece', 'gundam', 'disgaea',
	'pro evolution soccer', 'winning eleven', 'kingdom hearts', 'metal gear solid', 'call of duty', 'ridge racer', 'midnight club', 'burnout',
	'wipeout', 'loco roco', 'locoroco', 'daxter', 'ratchet and clank', 'resistance', 'killzone', 'socom', 'hot shots golf',
	'everybody s golf', 'ape escape', 'buzz', 'the sims', 'lego', 'spider man', 'star wars']);

const key = t => gamedb.joinKey(String(t || '').replace(/\s*\((?!dis[ck])[^)]*\)/gi, ''));

// --- Wikidata --------------------------------------------------------------------------------------------------------------------

const SPARQL = `
SELECT ?g ?en ?ja (GROUP_CONCAT(DISTINCT ?alias; separator="|") AS ?aliases) ?enwiki ?jawiki
  (GROUP_CONCAT(DISTINCT ?gamefaqs; separator="|") AS ?gf) (GROUP_CONCAT(DISTINCT ?moby; separator="|") AS ?mb)
  (GROUP_CONCAT(DISTINCT ?igdb; separator="|") AS ?ig)
  (GROUP_CONCAT(DISTINCT STRAFTER(STR(?series), "entity/"); separator="|") AS ?sr)
  (GROUP_CONCAT(DISTINCT STRAFTER(STR(?follows), "entity/"); separator="|") AS ?fo)
  (GROUP_CONCAT(DISTINCT ?genreLabel; separator="|") AS ?gn)
  (GROUP_CONCAT(DISTINCT ?devLabel; separator="|") AS ?dv) (GROUP_CONCAT(DISTINCT ?pubLabel; separator="|") AS ?pb)
  (GROUP_CONCAT(DISTINCT ?engLabel; separator="|") AS ?en2)
  (MIN(YEAR(?date)) AS ?year) WHERE {
  ?g wdt:P400 wd:Q170325 .
  OPTIONAL { ?g rdfs:label ?en FILTER(LANG(?en) = "en") }
  OPTIONAL { ?g rdfs:label ?ja FILTER(LANG(?ja) = "ja") }
  OPTIONAL { ?g skos:altLabel ?alias FILTER(LANG(?alias) IN ("en", "ja")) }
  OPTIONAL { ?enwiki schema:about ?g ; schema:isPartOf <https://en.wikipedia.org/> }
  OPTIONAL { ?jawiki schema:about ?g ; schema:isPartOf <https://ja.wikipedia.org/> }
  OPTIONAL { ?g wdt:P4769 ?gamefaqs }
  OPTIONAL { ?g wdt:P11688 ?moby }
  OPTIONAL { ?g wdt:P5794 ?igdb }
  OPTIONAL { ?g wdt:P179 ?series }
  OPTIONAL { ?g wdt:P155 ?follows }
  OPTIONAL { ?g wdt:P577 ?date }
  OPTIONAL { ?g wdt:P136 ?genre . ?genre rdfs:label ?genreLabel FILTER(LANG(?genreLabel) = "en") }
  OPTIONAL { ?g wdt:P178 ?dev . ?dev rdfs:label ?devLabel FILTER(LANG(?devLabel) = "en") }
  OPTIONAL { ?g wdt:P123 ?pub . ?pub rdfs:label ?pubLabel FILTER(LANG(?pubLabel) = "en") }
  OPTIONAL { ?g wdt:P408 ?eng . ?eng rdfs:label ?engLabel FILTER(LANG(?engLabel) = "en") }
} GROUP BY ?g ?en ?ja ?enwiki ?jawiki`;

// Downloads all Wikidata items with platform PlayStation Portable (Q170325) into data/wikidata-psp.json.
module.exports.fetchWikidata = function ()
{
	return new Promise((resolve, reject) =>
	{
		const url = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(SPARQL);
		const req = https.get(url, { headers: { 'User-Agent': 'ppsspp-report/1.0 (https://report.ppsspp.org)', Accept: 'application/sparql-results+json' } }, res =>
		{
			let body = '';
			res.setEncoding('utf8');
			res.on('data', d => body += d);
			res.on('end', () =>
			{
				if (res.statusCode !== 200)
					return reject(new Error('Wikidata answered ' + res.statusCode + ': ' + body.substr(0, 200)));
				const v = (b, k) => b[k] ? b[k].value : '';
				const split = s => s ? s.split('|').filter(Boolean) : [];
				const items = JSON.parse(body).results.bindings.map(b => ({
					id: v(b, 'g').replace(/^.*\//, ''), en: v(b, 'en') || null, ja: v(b, 'ja') || null, aliases: split(v(b, 'aliases')),
					enwiki: v(b, 'enwiki') || null, jawiki: v(b, 'jawiki') || null, gamefaqs: split(v(b, 'gf')), mobygames: split(v(b, 'mb')),
					igdb: split(v(b, 'ig')), series: split(v(b, 'sr')), follows: split(v(b, 'fo')), year: v(b, 'year') ? Number(v(b, 'year')) : null,
					genres: split(v(b, 'gn')), developers: split(v(b, 'dv')), publishers: split(v(b, 'pb')), engines: split(v(b, 'en2')),
				})).sort((a, b) => Number(a.id.substr(1)) - Number(b.id.substr(1)));
				fs.writeFileSync(WIKIDATA_FILE, JSON.stringify({ fetched: new Date().toISOString().substr(0, 10), source: 'query.wikidata.org, CC0', items }, null, '\t') + '\n');
				resolve(items.length);
			});
		});
		req.on('error', reject);
		req.setTimeout(120000, () => req.destroy(new Error('Wikidata query timed out')));
	});
};

// Releases <-> Wikidata items by exact (normalized) title, only where the title names one item and one release, and the item
// matches only that release.
function matchWikidata(releases)
{
	if (!fs.existsSync(WIKIDATA_FILE))
		return { links: [], review: [] };
	const items = JSON.parse(fs.readFileSync(WIKIDATA_FILE, 'utf8')).items;
	const byTitleRel = new Map(), byTitleItem = new Map();
	const add = (m, k, v) =>
	{
		if (k.length < 3)
			return;
		if (!m.has(k))
			m.set(k, new Set());
		m.get(k).add(v);
	};
	for (const rel of releases)
	{
		if (rel.kind === 'game' || rel.kind === 'minis')
			rel.titles.forEach(t => add(byTitleRel, key(t), rel));
	}
	const itemById = new Map(items.map(i => [i.id, i]));
	for (const it of items)
		[it.en, it.ja, ...it.aliases].filter(Boolean).forEach(t => add(byTitleItem, key(t), it.id));
	const pairs = new Map();      // release -> Set(item ids)
	for (const [t, rels] of byTitleRel)
	{
		const its = byTitleItem.get(t);
		if (its && rels.size === 1 && its.size === 1)
		{
			const rel = [...rels][0];
			if (!pairs.has(rel))
				pairs.set(rel, new Set());
			pairs.get(rel).add([...its][0]);
		}
	}
	const itemUses = new Map();
	for (const ids of pairs.values())
	{
		if (ids.size === 1)
			itemUses.set([...ids][0], (itemUses.get([...ids][0]) || 0) + 1);
	}
	const links = [], review = [];
	for (const [rel, ids] of pairs)
	{
		const id = [...ids][0];
		if (ids.size !== 1 || itemUses.get(id) !== 1)
		{
			review.push({ rel, items: [...ids] });
			continue;
		}
		const it = itemById.get(id);
		const label = it.en || it.ja || id;
		const l = (type, target, lab) => links.push({ rel, type, subtype: null, target: String(target).substr(0, 255), label: lab || label, source: 'wikidata', views: null });
		l('wikidata', id);
		if (it.enwiki)
			l('wikipedia', it.enwiki, 'English Wikipedia');
		if (it.jawiki)
			l('wikipedia', it.jawiki, 'Japanese Wikipedia');
		// GameFAQs and MobyGames ids on Wikidata are per platform version; with several there's no telling which is the PSP one.
		if (it.gamefaqs.length === 1)
			l('gamefaqs', 'https://gamefaqs.gamespot.com/-/' + encodeURIComponent(it.gamefaqs[0]) + '-');
		if (it.mobygames.length === 1)
			l('mobygames', 'https://www.mobygames.com/game/' + encodeURIComponent(it.mobygames[0]) + '/');
		if (it.igdb.length === 1)
			l('igdb', 'https://www.igdb.com/games/' + encodeURIComponent(it.igdb[0]));
	}
	return { links, review };
}

// --- Forum threads ---------------------------------------------------------------------------------------------------------------

async function loadThreads(pool)
{
	const [rows] = await pool.query(`
		SELECT t.tid, t.subject, t.views, f.name AS forum
		FROM ${FORUM_DB}.mybb_threads AS t INNER JOIN ${FORUM_DB}.mybb_forums AS f USING (fid)
		WHERE t.visible = 1`, null);
	return rows;
}

// Thread -> release: product IDs in the subject first (any forum), else the longest known title found in the subject (whole words,
// at least 2 words and 8 characters, not a generic series name, naming one release, not followed by a sequel number).
function matchThreads(releases, threads)
{
	const bySerial = new Map();
	const byTitle = new Map();
	for (const rel of releases)
	{
		rel.serials.forEach(s => bySerial.set(s.serial, rel));
		if (rel.kind !== 'game' && rel.kind !== 'minis')
			continue;
		for (const t of rel.titles)
		{
			const k = key(t);
			if (k.length >= 8 && k.split(' ').length >= 2 && !GENERIC.has(k))
			{
				if (!byTitle.has(k))
					byTitle.set(k, new Set());
				byTitle.get(k).add(rel);
			}
		}
	}
	// Whole-subject matches: any title, whatever its length ("Amagami", "flOw"), when the subject without tags, platforms and
	// product IDs is exactly that title.
	const byExact = new Map();
	for (const rel of releases)
	{
		if (rel.kind !== 'game' && rel.kind !== 'minis')
			continue;
		for (const t of rel.titles)
		{
			const k = key(t);
			if (k.length >= 3)
			{
				if (!byExact.has(k))
					byExact.set(k, new Set());
				byExact.get(k).add(rel);
			}
		}
	}
	const cleanSubject = subj => key(String(subj)
		.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
		.replace(/\b[A-Z]{4}[- _]?\d{5}\b/gi, ' ')
		.replace(/\b(android|windows|win|ios|iphone|ipad|pc|mac|linux|psp|ppsspp|playable|ingame|in-game|solved|help|psn|umd|minis?|usa|us|eu|europe|jpn?|japan|v?\d+\.\d+(\.\d+)?)\b/gi, ' ')
		.replace(/^[\s\-:|]+|[\s\-:|]+$/g, ''));
	const keys = [...byTitle.keys()].sort((a, b) => b.length - a.length);
	const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp('(?<![\\p{L}\\p{N}])(' + keys.map(escape).join('|') + ')(?![\\p{L}\\p{N}])', 'gu');
	const links = [];
	const stats = { threads: 0, serial: 0, title: 0, ambiguous: 0 };
	for (const t of threads)
	{
		if (FORUM_SKIP.has(t.forum))
			continue;
		stats.threads++;
		const subtype = FORUM_TYPE[t.forum] || 'discussion';
		const found = new Map();
		for (const m of String(t.subject).toUpperCase().matchAll(/\b([A-Z]{4})[- _]?(\d{5})\b/g))
		{
			const rel = bySerial.get(m[1] + m[2]);
			if (rel)
				found.set(rel, 'forum-serial');
		}
		if (!found.size)
		{
			const exact = byExact.get(cleanSubject(t.subject));
			if (exact && exact.size === 1)
				found.set([...exact][0], 'forum-title');
		}
		if (!found.size)
		{
			const ns = gamedb.norm(t.subject);
			let best = null;
			for (const m of ns.matchAll(pattern))
			{
				if (/^\s+(\d+|ii|iii|iv|2nd|3rd)\b/.test(ns.substr(m.index + m[1].length)))
					continue;
				if (!best || m[1].length > best.length)
					best = m[1];
			}
			if (best && byTitle.get(best).size === 1)
				found.set([...byTitle.get(best)][0], 'forum-title');
			else if (best)
				stats.ambiguous++;
		}
		for (const [rel, source] of found)
		{
			stats[source === 'forum-serial' ? 'serial' : 'title']++;
			links.push({ rel, type: 'forum', subtype, target: String(t.tid), label: String(t.subject).substr(0, 255), source, views: Number(t.views) || 0 });
		}
	}
	return { links, stats };
}

// --- Rebuild ---------------------------------------------------------------------------------------------------------------------

// Recomputes all links for the stored catalogue.  write = false: only counts.  Returns a summary.
module.exports.rebuild = async function (pool, write)
{
	const files = gamedb.loadFiles();
	const computed = gamedb.compute(files, await gamedb.loadReported(pool));
	const [stored] = await pool.query(`SELECT serial, id_release FROM game_release_serials`, null);
	const idOf = new Map(stored.map(r => [r.serial, r.id_release]));
	// Computed release -> stored id (by its serials; the catalogue is rebuilt first, so they agree).
	for (const rel of computed.releases)
		rel.id_release = idOf.get(rel.key) || null;
	const releases = computed.releases.filter(r => r.id_release);

	const wd = matchWikidata(releases);
	let forum = { links: [], stats: null }, forumError = null;
	try
	{
		forum = matchThreads(releases, await loadThreads(pool));
	}
	catch (err)
	{
		forumError = err.message;
	}

	const ov = files.overrides || {};
	const relOfSerial = new Map();
	releases.forEach(r => r.serials.forEach(s => relOfSerial.set(s.serial, r)));
	const suppressed = new Set((ov.no_links || []).map(([s, type, target]) => (relOfSerial.get(s) || {}).id_release + '|' + type + '|' + target));
	const manual = (ov.links || []).filter(([s]) => relOfSerial.has(s)).map(([s, type, target, label, subtype]) =>
		({ rel: relOfSerial.get(s), type, subtype: subtype || null, target: String(target), label: label || null, source: 'manual', views: null }));

	const seen = new Set();
	const rows = [];
	for (const l of [...manual, ...wd.links, ...forum.links])
	{
		const k = l.rel.id_release + '|' + l.type + '|' + l.target;
		if (seen.has(k) || (l.source !== 'manual' && suppressed.has(k)))
			continue;
		seen.add(k);
		rows.push([l.rel.id_release, l.type, l.subtype, l.target, l.label, l.source, l.views]);
	}
	const summary = {
		links: rows.length, wikidata_releases: new Set(wd.links.map(l => l.rel.id_release)).size, wikidata_review: wd.review,
		forum: forum.stats, forum_error: forumError, manual: manual.length, suppressed: suppressed.size,
		by_type: rows.reduce((o, r) => (o[r[1] + (r[2] ? '/' + r[2] : '')] = (o[r[1] + (r[2] ? '/' + r[2] : '')] || 0) + 1, o), {}),
	};
	if (!write)
		return summary;
	const conn = await pool.getConnection();
	try
	{
		await conn.beginTransaction();
		await conn.query(`DELETE FROM game_release_links`, null);
		for (let i = 0; i < rows.length; i += 1000)
		{
			await conn.query(`INSERT INTO game_release_links (id_release, type, subtype, target, label, source, views) VALUES ?`,
				[rows.slice(i, i + 1000)]);
		}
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
	return summary;
};

// Links of one release, grouped for pages: { wikidata, wikipedia: [], gamefaqs, mobygames, igdb, forum: { compat: [], ... }, forum_total }.
module.exports.forRelease = async function (pool, id_release)
{
	const [rows] = await pool.query(`SELECT type, subtype, target, label, source, views FROM game_release_links WHERE id_release = :id
		ORDER BY views DESC, target`, { id: id_release });
	const out = { external: [], forum: [] };
	for (const r of rows)
	{
		if (r.type === 'forum')
			out.forum.push({ url: FORUM_URL + r.target, subject: r.label, kind: r.subtype, views: r.views, source: r.source });
		else
		{
			const url = r.type === 'wikidata' ? 'https://www.wikidata.org/wiki/' + r.target : r.target;
			const name = { wikidata: 'Wikidata', gamefaqs: 'GameFAQs', mobygames: 'MobyGames', igdb: 'IGDB' }[r.type] || r.label;
			out.external.push({ type: r.type, url, name, source: r.source });
		}
	}
	const order = ['wikipedia', 'gamefaqs', 'mobygames', 'igdb', 'wikidata'];
	out.external.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.name.localeCompare(b.name));
	return out;
};
module.exports.FORUM_URL = FORUM_URL;
module.exports._matchThreads = matchThreads;   // tests

module.exports.forSerial = async function (pool, serial)
{
	const [rows] = await pool.query(`SELECT id_release FROM game_release_serials WHERE serial = :s`, { s: String(serial).substr(0, 9) });
	return rows.length ? module.exports.forRelease(pool, rows[0].id_release) : { external: [], forum: [] };
};
