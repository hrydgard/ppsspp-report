const pool = require('../db');
const gamenames = require('../gamenames');

module.exports.getGameData = async function (parameters)
{
	return pool.executeFirst(`
		SELECT g.title, g.id_game, cmpr.title AS compat, cmpr.identifier AS compat_ident, cmp.overall_stars
		FROM games AS g
			LEFT JOIN compatibility AS cmp USING (id_game)
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE g.id_game = :id_game
		LIMIT 5`, parameters);
};

module.exports.getReports = async function (parameters)
{
	let clauses = [
		"rcmp.id_game = :id_game",
	];

	const makeWhere = function (additional)
	{
		let where = '';
		const all = clauses.concat(additional || []);
		if (all.length === 1)
			where = 'WHERE ' + all[0];
		else if (all.length > 1)
			where = 'WHERE ' + all.join(' AND ');
		return where;
	};

	parameters.limit = parameters.limit || 50;
	parameters.offset = (parameters.page - 1) * parameters.limit;
	const [results] = await pool.execute(`
		SELECT
			cmpr.title AS compat, cmpr.identifier AS compat_ident, cpu.summary AS cpu,
			gpu.nickname AS gpu, p.title AS platform, v.title AS version,
			rcmp.latest_report, rcmp.graphics_stars, rcmp.speed_stars, rcmp.gameplay_stars,
			rcmp.id_config, rcmp.disc_crc, rcmp.id_compat
		FROM report_compatibility AS rcmp
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
			INNER JOIN cpus AS cpu USING (id_cpu)
			INNER JOIN gpus AS gpu USING (id_gpu)
			INNER JOIN platforms AS p USING (id_platform)
			INNER JOIN versions AS v USING (id_version)
		${makeWhere()}
		ORDER BY rcmp.latest_report DESC
		LIMIT :offset, :limit`, parameters);
	return results;
};

// Summary of all compatibility reports of one game (game page): per rating, all time and the last 12 months, with average stars;
// per platform.  One pass over the game's reports (index id_game).
module.exports.getSummary = async function (parameters)
{
	const [ratings] = await pool.execute(`
		SELECT cmpr.identifier AS rating, COUNT(*) AS n, SUM(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR) AS recent,
			SUM(rcmp.graphics_stars) AS graphics, SUM(rcmp.speed_stars) AS speed, SUM(rcmp.gameplay_stars) AS gameplay,
			SUM(IF(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR, rcmp.graphics_stars, 0)) AS graphics_recent,
			SUM(IF(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR, rcmp.speed_stars, 0)) AS speed_recent,
			SUM(IF(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR, rcmp.gameplay_stars, 0)) AS gameplay_recent,
			MIN(rcmp.latest_report) AS first, MAX(rcmp.latest_report) AS latest
		FROM report_compatibility AS rcmp
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE rcmp.id_game = :id_game
		GROUP BY cmpr.identifier`, { id_game: parameters.id_game });
	const [platforms] = await pool.execute(`
		SELECT p.title AS platform, cmpr.identifier AS rating, COUNT(*) AS n, MAX(rcmp.latest_report) AS latest
		FROM report_compatibility AS rcmp
			INNER JOIN platforms AS p USING (id_platform)
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE rcmp.id_game = :id_game
		GROUP BY p.title, cmpr.identifier`, { id_game: parameters.id_game });
	return { ratings, platforms };
};

module.exports.getReportCount = async function (parameters)
{
	let clauses = [
		"rcmp.id_game = :id_game",
	];

	const makeWhere = function (additional)
	{
		let where = '';
		const all = clauses.concat(additional || []);
		if (all.length === 1)
			where = 'WHERE ' + all[0];
		else if (all.length > 1)
			where = 'WHERE ' + all.join(' AND ');
		return where;
	};

	return pool.executeGrab(`
		SELECT COUNT(rcmp.id_compat) AS c
		FROM report_compatibility AS rcmp
			INNER JOIN cpus AS cpu USING (id_cpu)
			INNER JOIN gpus AS gpu USING (id_gpu)
			INNER JOIN platforms AS p USING (id_platform)
			INNER JOIN versions AS v USING (id_version)
		` + makeWhere(), parameters);
};

// The other product IDs of the same release (lib/gamedb.js): other regions, re-releases, UMD/PSN, one entry per serial (its
// most-reported real version).  Copies that look modified (mods, hacks, fan translations reusing a real ID, bogus versions;
// gamenames.modReason) are returned separately with mod = reason, for every serial of the release including the page's own.
module.exports.getOtherVersions = async function (parameters)
{
	await gamenames.ready();
	const [results] = await pool.execute(`
		SELECT
			g.id_game, g.title, s2.serial, s2.serial = s1.serial AS own, gr.title AS release_title, cmpr.title AS compat,
			cmpr.identifier AS compat_ident, cmp.overall_stars,
			(SELECT COUNT(*) FROM report_compatibility AS rc WHERE rc.id_game = g.id_game) AS reports
		FROM game_release_serials AS s1
			INNER JOIN game_release_serials AS s2 USING (id_release)
			INNER JOIN game_releases AS gr USING (id_release)
			INNER JOIN games AS g
				ON LEFT(g.id_game, 9) = s2.serial
			LEFT JOIN compatibility AS cmp
				ON cmp.id_game = g.id_game
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE s1.serial = LEFT(:id_game, 9)`, parameters);
	const best = new Map();
	const mods = [];
	for (const r of results)
	{
		r.reports = Number(r.reports);
		r.mod = gamenames.modReason(r.id_game, r.title);
		if (r.mod)
		{
			if (r.id_game !== parameters.id_game)
				mods.push(r);
			continue;
		}
		if (Number(r.own))
			continue;
		const cur = best.get(r.serial);
		if (!cur || r.reports > cur.reports || (r.reports === cur.reports && r.id_game < cur.id_game))
			best.set(r.serial, r);
	}
	const clean = r =>
	{
		if (!r.title || r.title === '(untitled homebrew)')
			r.title = r.mod ? '(no title)' : r.release_title;
		if (r.title.length > 80)
			r.title = r.title.substr(0, 77) + '...';
		delete r.serial;
		delete r.own;
		delete r.release_title;
		return r;
	};
	return [
		...[...best.values()].sort((a, b) => a.id_game.localeCompare(b.id_game)),
		...mods.sort((a, b) => b.reports - a.reports || a.id_game.localeCompare(b.id_game)).slice(0, 30),
	].map(clean);
};

// The page to show for a product ID that has no page of its own: the serial's most-reported real version (not a mod), else the
// most-reported real version of another serial of the same release (lib/gamedb.js).  null if none.
module.exports.findGamePage = async function (id)
{
	const m = /^([A-Za-z]{4})[-_ ]?(\d{5})/.exec(String(id || '').trim());
	if (!m)
		return null;
	const serial = (m[1] + m[2]).toUpperCase();
	await gamenames.ready();
	const [rows] = await pool.query(`
		SELECT g.id_game, g.title, LEFT(g.id_game, 9) = :serial AS own,
			(SELECT COUNT(*) FROM report_compatibility AS rc WHERE rc.id_game = g.id_game) AS reports
		FROM games AS g
		WHERE LEFT(g.id_game, 9) = :serial
			OR LEFT(g.id_game, 9) IN (SELECT s2.serial FROM game_release_serials AS s1 INNER JOIN game_release_serials AS s2 USING (id_release)
				WHERE s1.serial = :serial)`, { serial });
	const real = rows.filter(r => !gamenames.modReason(r.id_game, r.title));
	const pick = list => list.sort((a, b) => Number(b.reports) - Number(a.reports) || b.id_game.localeCompare(a.id_game))[0];
	const best = pick(real.filter(r => Number(r.own))) || pick(real) || pick(rows.filter(r => Number(r.own)));
	return best ? best.id_game : null;
};

module.exports.getGenres = async function (parameters)
{
	const [results] = await pool.execute(`
		SELECT gr.title
		FROM genres AS gr
			INNER JOIN game_genres AS ggr USING (id_genre)
		WHERE ggr.id_game = :id_game
		ORDER BY gr.id_genre`, parameters);
	return results.map(r => r.title);
};

module.exports.getConfigs = async function (config_ids)
{
	if (config_ids.length === 0)
		return {};

	const [results] = await pool.query(`
		SELECT id_config, title, value
		FROM config_values
			INNER JOIN config_settings USING (id_config_setting)
			INNER JOIN config_data USING (id_config_data)
		WHERE id_config IN (:config_ids)`, { config_ids });

	let configs = {};
	for (const result of results)
	{
		if (!(result.id_config in configs))
			configs[result.id_config] = {};

		configs[result.id_config][result.title] = result.value;
	}

	return configs;
};
