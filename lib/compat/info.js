const pool = require('../db');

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

	parameters.offset = (parameters.page - 1) * 50;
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
		LIMIT :offset, 50`, parameters);
	return results;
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

// The other product IDs of the same release (lib/gamedb.js): other regions, re-releases, UMD/PSN.  One entry per serial: its
// most-reported game version, so mods and bad dumps that reuse a real serial (other titles, made-up versions) don't each get a line.
// The page's own serial is left out.
module.exports.getOtherVersions = async function (parameters)
{
	const [results] = await pool.execute(`
		SELECT
			g.id_game, g.title, s2.serial, gr.title AS release_title, cmpr.title AS compat, cmpr.identifier AS compat_ident,
			cmp.overall_stars,
			(SELECT COUNT(*) FROM report_compatibility AS rc WHERE rc.id_game = g.id_game) AS reports
		FROM game_release_serials AS s1
			INNER JOIN game_release_serials AS s2 USING (id_release)
			INNER JOIN game_releases AS gr USING (id_release)
			INNER JOIN games AS g
				ON LEFT(g.id_game, 9) = s2.serial
			LEFT JOIN compatibility AS cmp
				ON cmp.id_game = g.id_game
			LEFT JOIN compat_ratings AS cmpr USING (id_compat_rating)
		WHERE s1.serial = LEFT(:id_game, 9) AND s2.serial != s1.serial`, parameters);
	const plausible = r => (/_\d\.\d\d$/.test(r.id_game) ? 2 : 0) + (r.title && r.title !== '(untitled homebrew)' ? 1 : 0);
	const best = new Map();
	for (const r of results)
	{
		const cur = best.get(r.serial);
		if (!cur || Number(r.reports) > Number(cur.reports) ||
			(Number(r.reports) === Number(cur.reports) && (plausible(r) > plausible(cur) || (plausible(r) === plausible(cur) && r.id_game < cur.id_game))))
			best.set(r.serial, r);
	}
	return [...best.values()].map(r =>
	{
		if (!r.title || r.title === '(untitled homebrew)')
			r.title = r.release_title;
		delete r.serial;
		delete r.release_title;
		delete r.reports;
		return r;
	}).sort((a, b) => a.id_game.localeCompare(b.id_game));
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
