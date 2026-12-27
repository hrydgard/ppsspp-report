'use strict';

const fs = require('fs');
const path = require('path');
const gamedb = require('./gamedb');

// One category per catalogue release (lib/gamedb.js), for filtering the game list.  Stored in game_releases.category
// (+ category_source), rewritten by `tools/gamedb categories write` (also run after `build`).  Sources, first one that gives an answer:
//   1. data/game-categories.tsv: hand assignments (serial <tab> category <tab> title as a comment)
//   2. release kind: nonstandard IDs (homebrew, mods with made-up IDs) -> homebrew, apps -> app
//   3. the old hand-made genre tags (tables genres / game_genres, per id_game), summed over the release's serials
//   4. Wikidata genres (data/wikidata-psp.json) of the release's matched item (game_release_links)
// Game IDs that aren't in the catalogue at all count as homebrew where the list is filtered.
// Also writes game_releases.developer / publisher / engine (English names from Wikidata, comma-separated; null without a Wikidata match).
const DATA = path.join(__dirname, '..', 'data');
const HAND_FILE = path.join(DATA, 'game-categories.tsv');
const WIKIDATA_FILE = path.join(DATA, 'wikidata-psp.json');

const CATEGORIES = [
	['action', 'Action'],
	['action_rpg', 'Action RPG'],
	['rpg', 'RPG'],
	['tactical_rpg', 'Tactical RPG'],
	['strategy', 'Strategy'],
	['stealth', 'Stealth'],
	['arcade', 'Arcade'],
	['fighting', 'Fighting'],
	['racing', 'Racing'],
	['sports', 'Sports'],
	['shooter', 'Shooter'],
	['platformer', 'Platformer'],
	['puzzle', 'Puzzle'],
	['rhythm', 'Music & rhythm'],
	['adventure', 'Adventure & visual novel'],
	['simulation', 'Simulation'],
	['party', 'Party, board & card'],
	['app', 'Apps & utilities'],
	['homebrew', 'Homebrew & mods'],
];
const IDS = CATEGORIES.map(c => c[0]);
module.exports.CATEGORIES = CATEGORIES.map(([id, label]) => ({ id, label }));
module.exports.label = id => (CATEGORIES.find(c => c[0] === id) || [null, null])[1];

// When a release has several, the more specific one wins a tie; plain "action" counts half (many games carry it next to the real one).
const SPECIFICITY = ['fighting', 'racing', 'sports', 'rhythm', 'adventure', 'tactical_rpg', 'strategy', 'stealth', 'action_rpg', 'rpg', 'shooter',
	'platformer', 'puzzle', 'simulation', 'party', 'app', 'arcade', 'action', 'homebrew'];

const OLD_GENRES = {
	'RPG': 'rpg', 'Turn-based RPG': 'rpg', 'Dungeon crawler': 'rpg', 'Roguelike': 'rpg',
	'Action RPG': 'action_rpg',
	'Tactical RPG': 'tactical_rpg', 'Strategy': 'strategy', 'Tower defense': 'strategy',
	'Action': 'action', "Beat 'em up": 'action', 'Hack and slash': 'action', 'Stealth': 'stealth', 'Arcade': 'arcade',
	'Platformer': 'platformer', 'Runner': 'platformer',
	'Puzzle': 'puzzle', 'Sports': 'sports', 'Shooter': 'shooter', 'Simulation': 'simulation', 'Rhythm': 'rhythm',
	'Fighting': 'fighting', 'Racing': 'racing',
	'Visual novel': 'adventure', 'Book': 'adventure',
	'Party': 'party', 'Board game': 'party',
	'Utility': 'app', 'Editor': 'app', 'Tech demo': 'app',
	'Port': 'homebrew',
	// 'Minis' is a store section, not a genre.
};

// Wikidata genre labels (English) -> category, first match wins.
const WIKIDATA_RULES = [
	[/action-adventure/, 'action'],
	[/fighting|wrestling/, 'fighting'],
	[/racing|kart|driving|vehicular combat/, 'racing'],
	[/sports|football|soccer|baseball|basketball|golf|tennis|boxing|skateboard|snowboard|fishing|bowling|cricket|hockey|billiard|cue sports/, 'sports'],
	[/rhythm|music video game|dance/, 'rhythm'],
	[/visual novel|adventure game|interactive fiction|dating sim|point-and-click|text adventure|otome|eroge|bishōjo|bishojo/, 'adventure'],
	[/tactical role/, 'tactical_rpg'],
	[/strategy|tower defense|tactics|wargame|4x/, 'strategy'],
	[/stealth/, 'stealth'],
	[/action role/, 'action_rpg'],
	[/role-playing|roguelike|dungeon crawl/, 'rpg'],
	[/shooter|shoot 'em up|shoot-'em-up|bullet hell|light gun/, 'shooter'],
	[/platform|metroidvania/, 'platformer'],
	[/puzzle|maze/, 'puzzle'],
	[/simulat|life sim|construction|business|management|pet|god game/, 'simulation'],
	[/party|board|card|mahjong|pachinko|pachislot|quiz|trivia|gambling|casino|educational/, 'party'],
	[/^arcade/, 'arcade'],
	[/action|beat 'em up|hack and slash|survival horror|horror/, 'action'],
];

function readHand()
{
	const out = new Map();
	if (!fs.existsSync(HAND_FILE))
		return out;
	for (const line of fs.readFileSync(HAND_FILE, 'utf8').split('\n'))
	{
		const t = line.replace(/#.*$/, '').trim();
		if (!t)
			continue;
		const [serial, category] = t.split('\t').map(x => x && x.trim());
		if (!IDS.includes(category))
			throw new Error('game-categories.tsv: unknown category "' + category + '" for ' + serial);
		out.set(serial, category);
	}
	return out;
}

function pick(scores)
{
	let best = null;
	for (const [cat, score] of scores)
	{
		if (!best || score > best[1] + 1e-9 || (Math.abs(score - best[1]) < 1e-9 && SPECIFICITY.indexOf(cat) < SPECIFICITY.indexOf(best[0])))
			best = [cat, score];
	}
	return best ? best[0] : null;
}

// Returns [{ id_release, title, kind, serials, category, source }] for every stored release.
async function compute(pool)
{
	const [releases] = await pool.query(`SELECT id_release, title, kind FROM game_releases`, null);
	const [serials] = await pool.query(`SELECT serial, id_release FROM game_release_serials`, null);
	const [genres] = await pool.query(`
		SELECT gg.id_game, gr.title, gg.hits FROM game_genres AS gg INNER JOIN genres AS gr USING (id_genre)`, null);
	const [wdLinks] = await pool.query(`SELECT id_release, target FROM game_release_links WHERE type = 'wikidata'`, null);

	const serialsOf = new Map();
	for (const s of serials)
	{
		if (!serialsOf.has(s.id_release))
			serialsOf.set(s.id_release, []);
		serialsOf.get(s.id_release).push(s.serial);
	}
	const releaseOfSerial = new Map(serials.map(s => [s.serial, s.id_release]));
	const oldScores = new Map();   // id_release -> Map(category -> score)
	for (const g of genres)
	{
		const serial = String(g.id_game).split('_')[0].replace(/-/g, '').toUpperCase();
		const rel = releaseOfSerial.get(serial);
		const cat = OLD_GENRES[g.title];
		if (!rel || !cat)
			continue;
		if (!oldScores.has(rel))
			oldScores.set(rel, new Map());
		const m = oldScores.get(rel);
		m.set(cat, (m.get(cat) || 0) + Math.max(1, Number(g.hits) || 1) * (cat === 'action' ? 0.5 : 1));
	}
	const wdItems = fs.existsSync(WIKIDATA_FILE) ? new Map(JSON.parse(fs.readFileSync(WIKIDATA_FILE, 'utf8')).items.map(i => [i.id, i])) : new Map();
	const wdOf = new Map(wdLinks.map(l => [l.id_release, wdItems.get(l.target)]));
	const hand = readHand();

	const result = releases.map(r =>
	{
		const ser = serialsOf.get(r.id_release) || [];
		const wd = wdOf.get(r.id_release);
		const names = list => list && list.length ? list.slice().sort().join(', ').substr(0, 255) : null;
		const out = { id_release: r.id_release, title: r.title, kind: r.kind, serials: ser, category: null, source: null,
			developer: wd ? names(wd.developers) : null, publisher: wd ? names(wd.publishers) : null, engine: wd ? names(wd.engines) : null };
		const handCat = ser.map(s => hand.get(s)).find(Boolean);
		if (handCat)
			return Object.assign(out, { category: handCat, source: 'manual' });
		if (r.kind === 'nonstandard')
			return Object.assign(out, { category: 'homebrew', source: 'kind' });
		if (r.kind === 'app')
			return Object.assign(out, { category: 'app', source: 'kind' });
		const old = oldScores.get(r.id_release);
		if (old && old.size)
			return Object.assign(out, { category: pick(old), source: 'genres' });
		const item = wdOf.get(r.id_release);
		if (item && item.genres && item.genres.length)
		{
			const scores = new Map();
			for (const label of item.genres)
			{
				const rule = WIKIDATA_RULES.find(([re]) => re.test(label.toLowerCase()));
				if (rule)
					scores.set(rule[1], (scores.get(rule[1]) || 0) + (rule[1] === 'action' ? 0.5 : 1));
			}
			const cat = pick(scores);
			if (cat)
				return Object.assign(out, { category: cat, source: 'wikidata' });
		}
		return out;
	});

	// Demos, pre-release and unverified copies without a category take the one of the full game with the same title.
	const strip = t => gamedb.joinKey(String(t || '').replace(/体験版|お試し版|\b(demo|trial|taikenban|preview|sample|beta|kiosk|disc)\b|\(.*?\)/gi, ' '));
	const byTitle = new Map();
	for (const r of result)
	{
		if (r.category && r.kind === 'game')
			byTitle.set(strip(r.title), r.category);
	}
	for (const r of result)
	{
		if (!r.category && r.kind !== 'game')
		{
			const cat = byTitle.get(strip(r.title));
			if (cat)
				Object.assign(r, { category: cat, source: 'title' });
		}
	}
	return result;
}
module.exports.compute = compute;

// Computes and (write = true) stores categories.  Returns a summary; unassigned lists releases without one.
module.exports.rebuild = async function (pool, write)
{
	const rows = await compute(pool);
	const summary = { total: rows.length, by_category: {}, by_source: {}, unassigned: rows.filter(r => !r.category),
		with_developer: rows.filter(r => r.developer).length, with_publisher: rows.filter(r => r.publisher).length,
		with_engine: rows.filter(r => r.engine).length };
	for (const r of rows)
	{
		summary.by_category[r.category || '(none)'] = (summary.by_category[r.category || '(none)'] || 0) + 1;
		summary.by_source[r.source || '(none)'] = (summary.by_source[r.source || '(none)'] || 0) + 1;
	}
	if (!write)
		return summary;
	const conn = await pool.getConnection();
	try
	{
		await conn.beginTransaction();
		for (const r of rows)
		{
			await conn.query(`UPDATE game_releases SET category = :category, category_source = :source, developer = :developer, publisher = :publisher,
				engine = :engine WHERE id_release = :id_release`,
				{ category: r.category, source: r.source, developer: r.developer, publisher: r.publisher, engine: r.engine, id_release: r.id_release });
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
