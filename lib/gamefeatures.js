'use strict';

const fs = require('fs');
const path = require('path');

// Feature flags per catalogue release (lib/gamedb.js): things a game uses or supports that are good to know about (Game Sharing, an
// install to the memory stick, the camera ...).  Source of truth is data/game-features.tsv (feature, product IDs, note, source); every
// release one of the listed IDs belongs to gets the flag.  Stored in game_release_features, rewritten completely by
// `tools/gamedb features write` (also run after `build`, so merged release ids never keep stale rows).
const DATA_FILE = path.join(__dirname, '..', 'data', 'game-features.tsv');

// key, label, shown on pages (hidden ones are still stored and in the API).
const FEATURES = [
	['gameshare', 'Game Sharing', false],   // PPSSPP doesn't emulate it yet
	['installed_data', 'Installed data', true],
	['camera', 'Camera', true],
	['gps', 'GPS', true],
];
const BY_KEY = new Map(FEATURES.map(([key, label, shown]) => [key, { key, label, shown }]));
module.exports.FEATURES = FEATURES.map(([key, label, shown]) => ({ key, label, shown }));
module.exports.label = key => BY_KEY.has(key) ? BY_KEY.get(key).label : null;
module.exports.shown = key => BY_KEY.has(key) && BY_KEY.get(key).shown;

function readFile()
{
	const out = [];
	const lines = fs.readFileSync(DATA_FILE, 'utf8').split('\n');
	lines.forEach((line, i) =>
	{
		const t = line.replace(/\s*#.*$/, '');
		if (!t.trim())
			return;
		const [feature, ids, note, source] = t.split('\t').map(x => (x || '').trim());
		if (!BY_KEY.has(feature))
			throw new Error('game-features.tsv line ' + (i + 1) + ': unknown feature "' + feature + '"');
		out.push({ feature, serials: ids.split(/\s+/).filter(Boolean).map(s => s.replace(/-/g, '').toUpperCase()), note: note || null,
			source: source || 'manual', line: i + 1, title: (line.match(/#\s*(.*)$/) || [])[1] || '' });
	});
	return out;
}

// Computes and (write = true) stores the flags.  Returns a summary (unmatched = file lines whose IDs are in no release).
module.exports.rebuild = async function (pool, write)
{
	const entries = readFile();
	const [serials] = await pool.query(`SELECT serial, id_release FROM game_release_serials`, null);
	const releaseOf = new Map(serials.map(s => [s.serial, s.id_release]));
	const rows = new Map();   // id_release + feature -> row (first line wins; notes of later lines are appended)
	const unmatched = [];
	for (const e of entries)
	{
		const rels = new Set(e.serials.map(s => releaseOf.get(s)).filter(Boolean));
		if (!rels.size)
			unmatched.push(e);
		for (const id_release of rels)
		{
			const k = id_release + ' ' + e.feature;
			if (!rows.has(k))
				rows.set(k, { id_release, feature: e.feature, note: e.note, source: e.source });
			else if (e.note && rows.get(k).note !== e.note)
				rows.get(k).note = rows.get(k).note ? rows.get(k).note + '; ' + e.note : e.note;
		}
	}
	const summary = { lines: entries.length, rows: rows.size, by_feature: {}, unmatched };
	for (const r of rows.values())
		summary.by_feature[r.feature] = (summary.by_feature[r.feature] || 0) + 1;
	if (!write)
		return summary;
	const conn = await pool.getConnection();
	try
	{
		await conn.beginTransaction();
		await conn.query(`DELETE FROM game_release_features`, null);
		for (const r of rows.values())
		{
			await conn.query(`INSERT INTO game_release_features (id_release, feature, note, source) VALUES (:id_release, :feature, :note, :source)`, r);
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

// [{ feature, label, shown, note, source }] for one release.
module.exports.forRelease = async function (pool, id_release)
{
	const [rows] = await pool.query(`
		SELECT feature, note, source
		FROM game_release_features
		WHERE id_release = :id_release`, { id_release });
	const order = new Map(FEATURES.map(([key], i) => [key, i]));
	return rows.filter(r => BY_KEY.has(r.feature)).sort((a, b) => order.get(a.feature) - order.get(b.feature))
		.map(r => ({ feature: r.feature, label: BY_KEY.get(r.feature).label, shown: BY_KEY.get(r.feature).shown, note: r.note, source: r.source }));
};

// Releases with a feature: [{ id_release, title, kind, serials, note, source }], by title.
module.exports.releasesWith = async function (pool, feature)
{
	const [rows] = await pool.query(`
		SELECT f.id_release, r.title, r.kind, f.note, f.source,
			(SELECT GROUP_CONCAT(s.serial ORDER BY s.serial SEPARATOR ' ') FROM game_release_serials s WHERE s.id_release = f.id_release) AS serials
		FROM game_release_features f
		JOIN game_releases r USING (id_release)
		WHERE f.feature = :feature
		ORDER BY r.title`, { feature });
	return rows.map(r => ({ id_release: r.id_release, title: r.title, kind: r.kind, serials: r.serials ? r.serials.split(' ') : [], note: r.note,
		source: r.source }));
};
