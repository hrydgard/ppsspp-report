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
	// parameters.id_games: several (a release page); else the one id_game.
	const ids = parameters.id_games && parameters.id_games.length ? parameters.id_games : [parameters.id_game];
	const [ratings] = await pool.execute(`
		SELECT cmpr.identifier AS rating, COUNT(*) AS n, SUM(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR) AS recent,
			SUM(rcmp.graphics_stars) AS graphics, SUM(rcmp.speed_stars) AS speed, SUM(rcmp.gameplay_stars) AS gameplay,
			SUM(IF(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR, rcmp.graphics_stars, 0)) AS graphics_recent,
			SUM(IF(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR, rcmp.speed_stars, 0)) AS speed_recent,
			SUM(IF(rcmp.latest_report >= NOW() - INTERVAL 1 YEAR, rcmp.gameplay_stars, 0)) AS gameplay_recent,
			MIN(rcmp.latest_report) AS first, MAX(rcmp.latest_report) AS latest
		FROM report_compatibility AS rcmp
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE rcmp.id_game IN (:ids)
		GROUP BY cmpr.identifier`, { ids });
	const [platforms] = await pool.execute(`
		SELECT p.title AS platform, cmpr.identifier AS rating, COUNT(*) AS n, MAX(rcmp.latest_report) AS latest
		FROM report_compatibility AS rcmp
			INNER JOIN platforms AS p USING (id_platform)
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE rcmp.id_game IN (:ids)
		GROUP BY p.title, cmpr.identifier`, { ids });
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

// --- Release pages (/release/:id): one game across all its product IDs and versions (lib/gamedb.js). ---

// key = catalogue id (digits) or a product ID (ULUS10466, ULUS-10466, ulus10466_1.01).  Returns { id_release } for a product ID,
// { redirect: id } for a merged catalogue id, the release row for a current id, or null.
module.exports.findRelease = async function (key)
{
	key = String(key || '').trim();
	if (/^\d{1,9}$/.test(key))
	{
		const [rows] = await pool.query(`
			SELECT id_release, title, title_orig, kind, key_serial, serial_count, category, developer, publisher, engine
			FROM game_releases WHERE id_release = :id`, { id: Number(key) });
		if (rows.length)
			return rows[0];
		const [red] = await pool.query(`SELECT id_release FROM game_release_redirects WHERE id_old = :id`, { id: Number(key) });
		return red.length && red[0].id_release ? { redirect: red[0].id_release } : null;
	}
	const m = /^([A-Za-z]{4})[-_ ]?(\d{5})/.exec(key);
	if (!m)
		return null;
	const [rows] = await pool.query(`SELECT id_release FROM game_release_serials WHERE serial = :serial`, { serial: (m[1] + m[2]).toUpperCase() });
	return rows.length ? { redirect: rows[0].id_release } : null;
};

module.exports.releaseOf = async function (id_game)
{
	const [rows] = await pool.query(`
		SELECT r.id_release, r.title, r.serial_count,
			(SELECT COUNT(*) FROM game_release_serials AS s2 INNER JOIN games AS g ON LEFT(g.id_game, 9) = s2.serial
				WHERE s2.id_release = r.id_release) AS versions
		FROM game_release_serials AS s INNER JOIN game_releases AS r USING (id_release)
		WHERE s.serial = LEFT(:id_game, 9)`, { id_game: String(id_game) });
	return rows[0] || null;
};

// Every reported version (id_game) of the release's serials: reports, current rating, latest report.  Mods separated as in
// getOtherVersions.
module.exports.getReleaseVersions = async function (id_release)
{
	await gamenames.ready();
	const [rows] = await pool.query(`
		SELECT g.id_game, g.title, s.serial, s.kind AS serial_kind, cmpr.title AS compat, cmpr.identifier AS compat_ident,
			cmp.latest_report,
			(SELECT COUNT(*) FROM report_compatibility AS rc WHERE rc.id_game = g.id_game) AS reports
		FROM game_release_serials AS s
			INNER JOIN games AS g ON LEFT(g.id_game, 9) = s.serial
			LEFT JOIN compatibility AS cmp ON cmp.id_game = g.id_game
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE s.id_release = :id_release`, { id_release });
	for (const r of rows)
	{
		r.reports = Number(r.reports);
		r.mod = gamenames.modReason(r.id_game, r.title);
	}
	const order = (a, b) => b.reports - a.reports || a.id_game.localeCompare(b.id_game);
	return { versions: rows.filter(r => !r.mod).sort((a, b) => a.serial.localeCompare(b.serial) || a.id_game.localeCompare(b.id_game)),
		mods: rows.filter(r => r.mod).sort(order) };
};

module.exports.getReleaseSerials = async function (id_release)
{
	const [rows] = await pool.query(`SELECT serial, kind FROM game_release_serials WHERE id_release = :id_release ORDER BY serial`, { id_release });
	return rows;
};

// Latest compatibility reports over several id_games.
module.exports.getLatestReports = async function (ids, limit)
{
	if (!ids.length)
		return [];
	const [rows] = await pool.query(`
		SELECT rcmp.id_game, cmpr.title AS compat, cmpr.identifier AS compat_ident, gpu.nickname AS gpu, p.title AS platform,
			v.title AS version, rcmp.latest_report
		FROM report_compatibility AS rcmp
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
			INNER JOIN gpus AS gpu USING (id_gpu)
			INNER JOIN platforms AS p USING (id_platform)
			INNER JOIN versions AS v USING (id_version)
		WHERE rcmp.id_game IN (:ids)
		ORDER BY rcmp.latest_report DESC
		LIMIT :limit`, { ids, limit });
	return rows;
};
