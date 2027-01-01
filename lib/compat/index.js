'use strict';

const adhoc = require('../adhoc');
const async = require('async');
const fs = require('fs/promises');
const gamecategories = require('../gamecategories');
const gamefeatures = require('../gamefeatures');
const gamelinks = require('../gamelinks');
const gamenames = require('../gamenames');
const pool = require('../db');
const releaselist = require('../releaselist');
const info = require('./info');
const lookups = require('../lookups');
const list = require('./list');
const multer = require('multer');
const pagination = require('../helpers/pagination');
const Plates = require('plates');
const report = require('./report');
const settings = require('../settings');
const stats = require('../stats');
const blockrules = require('../blockrules');
const suggest = require('./suggest');
const uploadCache = require('../uploads/cache');
const util = require('util');

let g_server;

exports.addRoutes = function (server)
{
	g_server = server;

	g_server.app.post('/report/compat', report_compat);

	g_server.app.get('/', list_index);
	g_server.getSecure('/games', list_all);
	g_server.getSecure('/game/:id_game', game_info);
	g_server.getSecure('/game/:id_game/reports', game_info);
	g_server.getSecure('/release/:key', release_page);
	g_server.getSecure('/releases', releases_page);
	releaselist.start();
};

// Ingest counter outcome (lib/stats.js) from an addCompat error.
function compatErrorOutcome(err)
{
	const text = err && err.message ? err.message : '';
	if (text === 'Bad version')
		return 'blocked_version';
	if (text === 'Compat failed verification')
		return 'failed_verification';
	if (text.startsWith('Rejected PPSSSPP'))
		return 'invalid_game';
	if (text === 'Homebrew without version ignored')
		return 'homebrew_no_version';
	if (text.startsWith('Unknown rating'))
		return 'unknown_rating';
	return 'error';
}

async function report_compat(req, res)
{
	let outcome = null;
	try
	{
		const upload = util.promisify(multer({ dest: 'uploads/' }).fields([
			{ name: 'screenshot', maxCount: 1 },
			{ name: 'icon', maxCount: 1 },
		]));

		try
		{
			await upload(req, res);
		}
		catch (err)
		{
			outcome = 'bad_upload';
			throw err;
		}

		stats.countVersion('compat', req.body.version);

		// Too old: answer as if accepted (so the client doesn't retry or complain), but store nothing.
		if (settings.isVersionTooOld(req.body.version))
		{
			outcome = 'too_old_version';
			res.setHeader('Content-Type', 'text/plain; charset=utf-8');
			res.end('1');
			return;
		}

		// Games matching a block rule with scope all (tools/block): accepted, not stored.
		if (blockrules.match('compat', req.body))
		{
			outcome = 'blocked_game';
			res.setHeader('Content-Type', 'text/plain; charset=utf-8');
			res.end('1');
			return;
		}

		let params = Object.create(req.body);
		if (req.files && req.files.screenshot && req.files.screenshot.length != 0)
			params.screenshot = req.files.screenshot[0];
		if (req.files && req.files.icon && req.files.icon.length != 0)
			params.icon = req.files.icon[0];

		const results = await async.auto({
			add: report.addCompat.bind(report, params),
			suggestions: async () => {
				if (params.suggestions)
					return suggest.query.bind(suggest, params);
				return null;
			},
		});

		outcome = 'stored';
		res.setHeader('Content-Type', 'text/plain; charset=utf-8');
		if (results.suggestions === null || results.suggestions.length === 0)
			res.end('1');
		else
			res.end(results.suggestions.join('\n'));
	}
	catch (err)
	{
		if (outcome === null)
			outcome = compatErrorOutcome(err);
		console.error(err);
		res.setHeader('Content-Type', 'text/plain; charset=utf-8');
		res.end('0');
	}
	finally
	{
		stats.count('compat', outcome || 'error');
		await removeLeftoverUploads(req);
	}
}

// multer saves uploads as uploads/<random name>; addCompat moves the ones it keeps into uploads/<game>/.
// Anything still at its temp path now was rejected or failed (bad version, unknown rating, DB error, ...)
// and would otherwise stay there forever. Before this, ~191k such files (15G) had piled up.
async function removeLeftoverUploads(req)
{
	if (!req.files)
		return;
	for (const files of Object.values(req.files))
	{
		for (const file of files)
		{
			try
			{
				await fs.unlink(file.path);
			}
			catch (err)
			{
				// ENOENT: it was moved into place (or already removed), which is the normal case.
				if (err.code !== 'ENOENT')
					console.error(err);
			}
		}
	}
}

async function list_index(req, res)
{
	try
	{
		if (!req.secure && process.env.OPENSHIFT_EXTERNAL_URL)
		{
			const secureUrl = process.env.OPENSHIFT_EXTERNAL_URL + req.originalUrl;
			res.redirect(301, secureUrl);
			res.end();
			return;
		}
		res.setHeader('Content-Type', 'text/html; charset=utf-8');

		let data = await async.auto({
			compat_latest: list.getLatest.bind(list, {}),
			compat_highest_rated: list.getHighestRated.bind(list, {})
		});

		data.compat_latest = data.compat_latest.map(decodeGameId);
		data.compat_highest_rated = data.compat_highest_rated.map(decodeGameId);

		let map = Plates.Map();
		map.class('compat_latest').to('compat_latest');
		map.class('compat_highest_rated').to('compat_highest_rated');
		map.class('title').to('title');
		map.class('region_version').to('region_version');
		map.class('region').to('region');
		map.class('version').to('version');
		map.class('label').to('compat');
		map.class('label').insert('compat_label');
		map.where('style').is('rating-active').insert('overall_css_percent');
		map.where('href').is('game_url').insert('game_url');

		res.end(Plates.bind(String(g_server.getStatic('./pages/index.html')), data, map));
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

async function list_all(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');

		const params = {
			page: parseInt(req.query.page || 1, 10),
			region: req.query.region,
			name: req.query.name,
			compat: req.query.compat,
			order: req.query.order,
			genre: req.query.genre,
			family: req.query.family,
		};

		const paramsFilter = {
			region: req.query.region,
			name: req.query.name,
			order: req.query.order,
			genre: req.query.genre,
		};

		let data = await async.auto({
			games: list.getAll.bind(list, params),
			count: list.getCount.bind(list, params),
			perfect_count: list.getCount.bind(list, Object.assign({ compat: 'perfect' }, paramsFilter)),
			playable_count: list.getCount.bind(list, Object.assign({ compat: 'playable' }, paramsFilter)),
			ingame_count: list.getCount.bind(list, Object.assign({ compat: 'ingame' }, paramsFilter)),
			menu_count: list.getCount.bind(list, Object.assign({ compat: 'menu' }, paramsFilter)),
			none_count: list.getCount.bind(list, Object.assign({ compat: 'none' }, paramsFilter)),
			unknown_count: list.getCount.bind(list, Object.assign({ compat: 'unknown' }, paramsFilter)),
		});

		const pages = Math.ceil(data.count / 100);
		const pagingHtml = pagination.format(params.page, pages, p => makePageLink('/games', p, req.query));
		data.games = data.games.map(decodeGameId).map(addLastTested);

		let map = Plates.Map();
		map.class('games').to('games');
		map.class('tested_date').to('tested_date');
		map.class('tested_version').to('tested_version_short');
		map.class('title').to('title');
		map.class('region_version').to('region_version');
		map.class('region').to('region');
		map.class('version').to('version');
		map.class('label').to('compat');
		map.class('label').insert('compat_label');
		map.where('style').is('rating-active').insert('overall_css_percent');
		map.where('href').is('game_url').insert('game_url');
		if (pagingHtml)
			map.class('pagination-holder').append(pagingHtml);

		let filtersMap = Plates.Map();
		filtersMap.class('perfect_count').to('perfect_count');
		filtersMap.class('playable_count').to('playable_count');
		filtersMap.class('ingame_count').to('ingame_count');
		filtersMap.class('menu_count').to('menu_count');
		filtersMap.class('none_count').to('none_count');
		filtersMap.class('unknown_count').to('unknown_count');

		map.class('filters').append(Plates.bind(String(g_server.getStatic('./pages/games/filters.html')), data, filtersMap));

		res.end(Plates.bind(String(g_server.getStatic('./pages/games.html')), data, map));
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

async function game_info(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');

		if (!lookups.isValidGameId(req.params.id_game))
			return res.status(404).end(String(g_server.getStatic('./pages/errors/404.html')));

		// /game/:id = overview (summary + latest 5 reports); /game/:id/reports = every report, 50 per page.
		const full = /\/reports\/?$/.test(req.path);
		const params = {
			id_game: req.params.id_game,
			page: full ? Math.max(1, parseInt(req.query.page || 1, 10) || 1) : 1,
			limit: full ? 50 : 5,
		};
		if (!full && req.query.page && req.query.page != 1)
			return res.redirect(301, makePageLink('/game/' + encodeURIComponent(params.id_game) + '/reports', req.query.page, req.query));

		let data = await async.auto({
			game: info.getGameData.bind(info, params),
			reports: info.getReports.bind(info, params),
			reports_count: info.getReportCount.bind(info, params),
			summary: async () => full ? null : info.getSummary(params),
			release: async () => info.releaseOf(params.id_game),
			versions: info.getOtherVersions.bind(info, params),
			links: async () => gamelinks.forSerial(pool, params.id_game),
			genres: info.getGenres.bind(info, params),
			configs: ['reports', async function (args)
			{
				const config_ids = args.reports.map(r => r.id_config);
				return info.getConfigs(config_ids);
			}],
			icon: ['game', async function (args)
			{
				return uploadCache.iconExists(args.game.id_game);
			}],
			screenshots: ['game', async function (args)
			{
				return uploadCache.getScreenshots(args.game.id_game);
			}],
			version_icons: ['versions', async function (args)
			{
				return async.map(args.versions, async function (g)
				{
					return uploadCache.iconExists(g.id_game);
				});
			}],
		});

		if (!data.game)
		{
			// /game/<product ID> (ULUS10041, ULUS-10041, or a version nobody reported): go to the game's best page.
			// /game/<product ID> without a version (ULUS10041, ULUS-10041): the game's page over all versions.
			if (!full && !params.id_game.includes('_'))
			{
				const rel = await info.findRelease(params.id_game);
				if (rel && rel.redirect)
					return res.redirect(301, '/release/' + rel.redirect);
			}
			// A version nobody reported, or a product ID outside the catalogue: the best version page.
			const target = await info.findGamePage(params.id_game);
			if (target && target !== params.id_game)
				return res.redirect(302, '/game/' + encodeURIComponent(target) + (full ? '/reports' : ''));
			res.status(404).end(String(g_server.getStatic('./pages/errors/404.html')));
			return;
		}

		data.game = decodeGameId(data.game);
		data.versions = data.versions.map(decodeGameId);
		if (data.game.version && data.game.region)
			data['page-title'] = data.game.title + ' (' + data.game.version + ', ' + data.game.region + ')';
		else
			data['page-title'] = data.game.title;

		data.logs_url = '/logs/game/' + params.id_game;
		data.game_page_url = '/game/' + encodeURIComponent(params.id_game);
		data.reports_url = data.game_page_url + '/reports';
		data.only_overview = full ? 'hide' : '';
		data.only_full = full ? '' : 'hide';
		data.no_reports = data.reports_count ? '' : 'hide';
		data.all_reports_text = 'All ' + Number(data.reports_count).toLocaleString('en-US') + ' reports';
		if (full)
			data['page-title'] += ': compatibility reports';

		data.reports = data.reports.map(function (row)
		{
			row.latest_report_short = row.latest_report.toISOString().replace(/T.*$/, '');
			row.graphics_css_percent = "width: " + (row.graphics_stars * 100 / 3) + "%;";
			row.speed_css_percent = "width: " + (row.speed_stars * 100 / 3) + "%;";
			row.gameplay_css_percent = "width: " + (row.gameplay_stars * 100 / 3) + "%;";

			row.compat_label = 'label label-important';
			switch (row.compat_ident)
			{
			case 'perfect': row.compat_label = 'label label-success'; break;
			case 'playable': row.compat_label = 'label label-info'; break;
			case 'ingame': row.compat_label = 'label label-warning'; break;
			case 'menu': row.compat_label = 'label label-important'; break;
			case 'none': row.compat_label = 'label label-important'; break;
			}

			row.config_data = row.id_config in data.configs ? escape_html(JSON.stringify(data.configs[row.id_config])) : '';
			row.id = 'report-compat-' + row.id_compat;

			return row;
		});

		const pages = Math.ceil(data.reports_count / 50);
		const pagingHtml = full ? pagination.format(params.page, pages, p => makePageLink(data.reports_url, p, req.query)) : '';

		if (data.icon)
			data.icon_img = '<img src="' + data.icon + '" alt="" />';
		else
			data.icon_img = '';

		data.screenshots.sort((a, b) => {
			const apos = a.lastIndexOf('-');
			const bpos = b.lastIndexOf('-');

			const apad = ('00000000' + a.substr(apos + 1)).substr(-12);
			const bpad = ('00000000' + b.substr(bpos + 1)).substr(-12);

			return bpad.localeCompare(apad);
		});

		data.screenshots = data.screenshots.slice(0, 50);
		data.screenshot = data.screenshots.map(f => {
			// Kinda ugly...
			const basename = String(f).match(/\/([^/]+?)\.jpg$/);
			if (basename && basename[1])
				return '<a href="' + data.reports_url + '#report-' + basename[1] + '"><img src="' + f + '" alt="User screenshot of game" /></a>';
			else
				return '<img src="' + f + '" alt="User screenshot of game" />';
		});

		data.versions = data.versions.map((g, i) => {
			if (data.version_icons[i])
				g.icon_img = '<img src="' + data.version_icons[i] + '" alt="" />';
			else
				g.icon_img = '';
			if (g.version && g.region)
				g.title = g.title + ' (' + g.version + ', ' + g.region + ', ' + g.id_game.split('_')[0] + ')';
			return g;
		}).filter(g => g.id_game !== data.game.id_game);
		data.mods = data.versions.filter(g => g.mod).map(g =>
		{
			g.compat = g.mod + ', ' + formatCount(g.reports);
			g.compat_label = 'label';
			return g;
		});
		data.versions = data.versions.filter(g => !g.mod);
		data.no_versions = data.versions.length === 0 ? 'hide' : '';
		data.no_mods = data.mods.length === 0 ? 'hide' : '';

		data.genres = data.genres.map(genre => '<a href="/games?genre=' + genre.toLowerCase() + '">' + genre + '</a>');

		let map = Plates.Map();
		map.class('page-title').to('page-title');
		map.where('href').is('logs_url').insert('logs_url');

		map.class('reports').to('reports');
		map.class('icon_img').to('icon_img');
		map.class('screenshot').to('screenshot');
		map.class('versions').to('versions');
		map.class('mods').to('mods');
		map.where('class').is('no_mods').insert('no_mods');
		map.where('href').is('game_url').insert('game_url');
		map.where('class').is('no_versions').insert('no_versions');
		map.class('latest_report_short').to('latest_report_short');
		map.class('platform').to('platform');
		map.class('cpu').to('cpu');
		map.class('gpu').to('gpu');
		map.class('title').to('title');
		map.class('version').to('version');
		map.class('label').to('compat');
		map.class('label').insert('compat_label');
		map.class('genres').to('genres');
		map.where('style').is('graphics_css_percent').insert('graphics_css_percent');
		map.where('style').is('speed_css_percent').insert('speed_css_percent');
		map.where('style').is('gameplay_css_percent').insert('gameplay_css_percent');
		map.where('style').is('rating-active').insert('overall_css_percent');
		map.where('data-config').is('data-config').insert('config_data');
		map.where('data-disc-crc').is('data-disc-crc').insert('disc_crc');
		map.where('id').is('id_compat').insert('id');
		if (pagingHtml)
			map.class('pagination-holder').append(pagingHtml);

		map.class('game-links').append(linksHtml(data.links));
		map.class('release-line').append(data.release && Number(data.release.versions) > 1 ?
			'<p><a href="/release/' + data.release.id_release + '"><strong>' + escape_html(data.release.title) + '</strong>: all versions and regions</a></p>' :
			'<p></p>');
		map.class('compat-summary').append(summaryHtml(data.summary, data.reports_count));
		map.where('class').is('only_overview').insert('only_overview');
		map.where('class').is('only_full').insert('only_full');
		map.where('class').is('no_reports').insert('no_reports');
		map.where('href').is('reports_url').insert('reports_url');
		map.where('href').is('game_page_url').insert('game_page_url');
		map.class('all_reports_text').to('all_reports_text');

		res.end(Plates.bind(String(g_server.getStatic('./pages/game.html')), data, map));
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

// /release/:key: one game over all its product IDs and versions.  key = catalogue id; a product ID or a merged id redirects.
// The game's entry on /adhoc/games (seen on an ad hoc server in the last 7 days), or null.  Same grouping as the ad hoc pages.
async function adhocGameFor(serialList)
{
	try
	{
		const st = await adhoc.games();
		const keys = new Set(serialList.map(s => (gamenames.groupOf(s) || { key: s }).key));
		return st.games.find(g => keys.has(g.key) || g.ids.some(id => serialList.includes(id))) || null;
	}
	catch (err)
	{
		console.error('Release page: ad hoc lookup failed', err.message);
		return null;
	}
}

async function release_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const rel = await info.findRelease(req.params.key);
		if (!rel)
			return res.status(404).end(String(g_server.getStatic('./pages/errors/404.html')));
		if (rel.redirect)
			return res.redirect(301, '/release/' + rel.redirect);

		const [{ versions, mods }, serials, links, features] = await Promise.all([
			info.getReleaseVersions(rel.id_release), info.getReleaseSerials(rel.id_release), gamelinks.forRelease(pool, rel.id_release),
			gamefeatures.forRelease(pool, rel.id_release).catch(() => [])]);
		const ids = versions.map(v => v.id_game);
		const [summary, latest] = await Promise.all([
			ids.length ? info.getSummary({ id_games: ids }) : null, info.getLatestReports(ids, 10)]);
		const total = versions.reduce((n, v) => n + v.reports, 0);
		const best = versions.slice().sort((a, b) => b.reports - a.reports)[0];
		const icon = best ? await uploadCache.iconExists(best.id_game) : null;
		const e = escape_html;
		const day = d => d ? new Date(d).toISOString().substr(0, 10) : '';
		const label = (ident, title) =>
		{
			const r = RATINGS.find(([id]) => id === ident);
			return title ? '<span class="' + (r ? r[2] : 'label') + '">' + e(title) + '</span>' : '<span class="muted">-</span>';
		};
		const regionOf = id => decodeGameId({ id_game: id }).region;

		let html = '<div class="game-header"><div>' + (icon ? '<div class="icon_img"><img src="' + icon + '" alt="" /></div>' : '') +
			'<h2 class="page-title">' + e(rel.title) + '</h2>' +
			(rel.title_orig && rel.title_orig !== rel.title ? '<p class="muted">' + e(rel.title_orig) + '</p>' : '') + '</div></div>';

		const meta = [];
		const cat = gamecategories.label(rel.category);
		if (cat)
			meta.push(['Category', e(cat)]);
		if (rel.developer)
			meta.push(['Developer', e(rel.developer)]);
		if (rel.publisher)
			meta.push(['Publisher', e(rel.publisher)]);
		if (rel.engine)
			meta.push(['Engine', e(rel.engine)]);
		meta.push(['Product IDs', serials.map(s => '<a href="#versions">' + e(s.serial) + '</a>' + (s.kind !== 'game' ? ' <span class="muted">(' + e(s.kind) + ')</span>' : '')).join(', ')]);
		if (rel.kind !== 'game')
			meta.push(['Kind', e(rel.kind)]);
		const shownFeatures = features.filter(f => f.shown);
		if (shownFeatures.length)
			meta.push(['Features', shownFeatures.map(f => e(f.label) + (f.note ? ' <span class="muted">(' + e(f.note) + ')</span>' : '')).join(', ')]);
		const online = await adhocGameFor(serials.map(s => s.serial));
		if (online)
			meta.push(['Ad hoc', '<a href="/adhoc/games/' + encodeURIComponent(online.key) + '">Online play</a> <span class="muted">(' +
				(online.players_now ? online.players_now + (online.players_now == 1 ? ' player' : ' players') + ' now' :
					'last seen ' + day(online.last_seen)) + ')</span>']);
		html += '<table class="table compat-summary-table release-meta"><tbody>' +
			meta.map(([k, v]) => '<tr><th style="text-align:left;width:9em">' + k + '</th><td>' + v + '</td></tr>').join('') + '</tbody></table>';

		html += linksHtml(links).replace(/^<div>|<\/div>$/g, '');
		html += summaryHtml(summary, total).replace(/^<div>|<\/div>$/g, '');

		html += '<h2 id="versions">Versions:</h2>';
		if (versions.length)
		{
			html += '<div style="overflow-x:auto"><table class="table compat-summary-table"><thead><tr><th>Product ID</th><th>Version</th><th>Region</th>' +
				'<th>Title</th><th>Reports</th><th>Rating</th><th>Latest report</th></tr></thead><tbody>' +
				versions.map(v => '<tr><td><a href="/game/' + encodeURIComponent(v.id_game) + '">' + e(v.serial) + '</a></td><td>' +
					e(v.id_game.replace(/^[^_]+_/, '')) + '</td><td>' + e(regionOf(v.id_game)) + '</td><td>' + e(String(v.title || '').substr(0, 60)) +
					'</td><td>' + formatCount(v.reports).replace(/ reports?$/, '') + '</td><td>' + label(v.compat_ident, v.compat) + '</td><td>' + day(v.latest_report) +
					'</td></tr>').join('') + '</tbody></table></div>';
		}
		else
			html += '<p>No reports from any version yet.</p>';
		const unreported = serials.filter(s => !versions.some(v => v.serial === s.serial) && !mods.some(m => m.serial === s.serial));
		if (unreported.length)
			html += '<p class="muted">Not reported yet: ' + unreported.map(s => e(s.serial)).join(', ') + '</p>';

		if (latest.length)
		{
			html += '<h2>Latest compatibility reports:</h2><div style="overflow-x:auto"><table class="table compat-summary-table"><thead><tr><th>Date</th>' +
				'<th>Version</th><th>Platform</th><th>GPU</th><th>PPSSPP</th><th>Compat</th></tr></thead><tbody>' +
				latest.map(r => '<tr><td>' + day(r.latest_report) + '</td><td><a href="/game/' + encodeURIComponent(r.id_game) + '/reports">' + e(r.id_game) +
					'</a></td><td>' + e(r.platform) + '</td><td>' + e(r.gpu) + '</td><td>' + e(r.version) + '</td><td>' + label(r.compat_ident, r.compat) +
					'</td></tr>').join('') + '</tbody></table></div>';
		}
		if (mods.length)
		{
			html += '<h2>Mods and modified copies using these IDs:</h2><p class="muted">Reported under this game\'s product IDs, but the title or ' +
				'version doesn\'t match the real game (mods, hacks, fan translations, bad dumps).</p><ul>' +
				mods.slice(0, 30).map(m => '<li><a href="/game/' + encodeURIComponent(m.id_game) + '">' + e(String(m.title || '(no title)').substr(0, 80)) +
					'</a> <span class="label">' + e(m.mod) + ', ' + formatCount(m.reports) + '</span></li>').join('') + '</ul>';
		}

		const page = String(g_server.getStatic('./pages/release.html'))
			.replace('<title>PPSSPP Reporting: Game</title>', '<title>' + e(rel.title) + ' - PPSSPP Reporting</title>')
			.replace('<div class="release-content"></div>', '<div class="release-content">' + html + '</div>');
		res.end(page);
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

// /releases: the game list by release (lib/releaselist.js), the "Games" menu item.  /games stays as the list per game version.
const RELEASE_ORDERS = { '': 'Rated first, by name', title: 'By name', latest: 'Latest report first', highest: 'Highest user rating first',
	reports: 'Most reports first' };

// Release kinds other than full games, tagged in the list so a demo isn't mistaken for a duplicate of the game.
const RELEASE_KINDS = { demo: 'Demo', minis: 'Minis', ps3_hd: 'PS3 HD', ps1: 'PS1', preproduction: 'Prototype', unverified: 'Unverified', bonus: 'Bonus' };

async function releases_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const q = req.query;
		const st = await releaselist.ready();
		const str = v => typeof v === 'string' ? v : '';
		const categories = releaselist.categories();
		const regionNames = Object.values(releaselist.REGIONS).concat('Homebrew');
		const f = {
			name: str(q.name).trim().substr(0, 100),
			compat: ['perfect', 'playable', 'ingame', 'menu', 'none', 'unknown'].includes(q.compat) ? q.compat : '',
			region: regionNames.includes(q.region) ? q.region : '',
			category: q.category === 'all' || q.category === 'none' || categories.some(c => c.id === q.category) ? q.category : '',
			order: q.order in RELEASE_ORDERS ? q.order : '',
		};
		const PAGE = 100;
		const page = Math.max(1, Math.min(1000, parseInt(str(q.page) || '1', 10) || 1));
		const result = releaselist.list(st, Object.assign({ offset: (page - 1) * PAGE, limit: PAGE }, f));
		const tested = await list.getTestedVersions(result.rows.filter(r => r.rating).map(r => r.rating.id_game));

		const e = escape_html;
		const day = d => d ? new Date(d).toISOString().substr(0, 10) : '';
		const keep = extra =>
		{
			const p = Object.assign({}, f, extra);
			const parts = Object.keys(p).filter(k => p[k] !== '' && p[k] !== undefined && !(k === 'page' && p[k] == 1))
				.map(k => encodeURIComponent(k) + '=' + encodeURIComponent(p[k]));
			return e('/releases' + (parts.length ? '?' + parts.join('&') : ''));
		};
		const labelClass = ident => (RATINGS.find(([id]) => id === ident) || [null, null, 'label'])[2];
		const selectHtml = (name, options, value) => '<select name="' + name + '">' + Object.keys(options).map(k =>
			'<option value="' + e(k) + '"' + (k === value ? ' selected' : '') + '>' + e(options[k]) + '</option>').join('') + '</select>';

		let html = '<h2 class="page-title">Games</h2>' +
			'<p>One row per game, covering all its regions, product IDs and versions. The rating is the newest compatibility report from any of ' +
			'them; open a game to see each version. Looking for a single product ID? Search for it, or see the <a href="/games">list by game version</a>.</p>';

		html += '<form method="get" action="/releases" class="version-filter">' +
			'<input type="search" name="name" placeholder="Name or product ID" style="width: 14em" value="' + e(f.name) + '"> ' +
			selectHtml('region', Object.assign({ '': 'All regions' }, Object.fromEntries(regionNames.map(r => [r, r]))), f.region) + ' ' +
			selectHtml('category', Object.assign({ '': 'All categories' },
				Object.fromEntries(categories.map(c => [c.id, c.label])), { none: 'No category yet', all: 'Everything, incl. homebrew' }), f.category) + ' ' +
			selectHtml('order', RELEASE_ORDERS, f.order) + ' ' +
			(f.compat ? '<input type="hidden" name="compat" value="' + e(f.compat) + '">' : '') +
			'<button type="submit">Apply</button></form>';

		const compatLinks = [['', 'All', 'label label-inverse', result.total_unfiltered]].concat(RATINGS.map(([id, title, cls]) => [id, title, cls, result.counts[id]]),
			[['unknown', 'Unreported', 'label', result.counts.unknown]]);
		html += '<p class="release-compat-filter">' + compatLinks.map(([id, title, cls, n]) =>
			'<a href="' + keep({ compat: id, page: 1 }) + '" class="' + cls + (f.compat === id ? ' active' : '') + '"' +
			(f.compat === id ? ' style="outline: 2px solid currentColor; outline-offset: 1px"' : '') + '>' + e(title) + ' (' + Number(n || 0).toLocaleString('en-US') +
			')</a>').join(' ') + '</p>';

		if (result.letters && result.rows.length)
		{
			// The fixed top bar would cover a row scrolled to by #rN.
			html += '<style>.release-letters { font-size: 17px; word-spacing: 7px; margin: 1ex 0 } .release-list tr { scroll-margin-top: 80px }</style>';
			html += '<p class="release-letters">' + ['#'].concat('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')).map(l =>
			{
				const i = result.letters[l];
				return i === undefined ? '<span class="muted">' + l + '</span>' :
					'<a href="' + keep({ page: Math.floor(i / PAGE) + 1 }) + '#r' + i + '">' + l + '</a>';
			}).join(' ') + '</p>';
		}

		if (result.rows.length)
		{
			html += '<table class="table table-striped stackable release-list"><thead><tr class="stack-head"><th>Name</th><th>Region</th><th>Category</th>' +
				'<th>Compatibility</th><th>Last Tested</th><th>User Rating</th><th>Reports</th></tr></thead><tbody>';
			for (const [n, r] of result.rows.entries())
			{
				const rt = r.rating;
				const v = rt ? String(tested.get(rt.id_game) || '').replace(/-g[0-9a-f]{6,}.*$/, '') : '';
				const ids = (RELEASE_KINDS[r.kind] ? ' <span class="label">' + RELEASE_KINDS[r.kind] + '</span>' : '') +
					(r.serials.length > 1 ? ' <small class="muted">' + r.serials.length + ' IDs</small>' : '');
				html += '<tr id="r' + ((page - 1) * PAGE + n) + '"><td data-label="Name">' + (r.url ? '<a href="' + e(r.url) + '">' + e(r.title) + '</a>' : e(r.title)) + ids + '</td>' +
					'<td data-label="Region">' + e(r.regions.join(', ')) + '</td>' +
					'<td data-label="Category">' + e(gamecategories.label(r.category) || '') + '</td>' +
					'<td data-label="Compat"><span class="' + (rt ? labelClass(rt.ident) : 'label') + '">' + e(rt ? rt.title : 'Unreported') + '</span></td>' +
					'<td data-label="Last Tested">' + (rt ? day(rt.latest_report) + (v ? ' <small>' + e(v) + '</small>' : '') : '') + '</td>' +
					'<td data-label="Rating">' + (rt ? '<div class="rating"><div class="rating-active" style="width: ' + (rt.stars * 100 / 3) + '%;"></div></div>' : '') + '</td>' +
					'<td data-label="Reports">' + (r.reports ? r.reports.toLocaleString('en-US') : '') + '</td></tr>';
			}
			html += '</tbody></table>';
		}
		else
			html += '<p>No games match. Try another spelling, or search the <a href="/games' + (f.name ? '?name=' + e(encodeURIComponent(f.name)) : '') +
				'">list by game version</a>.</p>';

		const pages = Math.ceil(result.total / PAGE);
		html += '<div class="pagination-holder">' + pagination.format(page, pages, p => keep({ page: p })) + '</div>';

		const out = String(g_server.getStatic('./pages/release.html'))
			.replace('<title>PPSSPP Reporting: Game</title>', '<title>PPSSPP Reporting: Games</title>')
			.replace('<div class="release-content"></div>', '<div class="release-content">' + html + '</div>');
		res.end(out);
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

function makePageLink(path, page, params)
{
	if (page == undefined)
		return '';

	let formatted = [];

	if (page != 1)
		formatted.push('page=' + page);

	for (const k in params)
	{
		if (k != 'page')
			formatted.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
	}

	if (formatted.length == 0)
		return path;

	return path + '?' + formatted.join('&');
}

// "Last Tested" on the game list: the date of the report behind the shown rating, and its PPSSPP version
// without the git hash (v1.20.3-45-gabcdef0 -> v1.20.3-45, i.e. 45 commits after v1.20.3).
function addLastTested(row)
{
	row.tested_date = row.latest_report ? row.latest_report.toISOString().replace(/T.*$/, '') : '';
	row.tested_version_short = row.tested_version ? String(row.tested_version).replace(/-g[0-9a-f]{6,}.*$/, '') : '';
	return row;
}

const RATINGS = [['perfect', 'Perfect', 'label label-success'], ['playable', 'Playable', 'label label-info'], ['ingame', 'Ingame', 'label label-warning'],
	['menu', 'Menu/Intro', 'label label-important'], ['none', "Doesn't boot", 'label label-important']];

// Compatibility summary on the game page (info.getSummary): ratings all time vs last 12 months (share, count, average stars),
// then platforms (reports, most common rating, share rated perfect or playable).  Always one element (Plates).
function summaryHtml(summary, total)
{
	if (!summary || !summary.ratings.length)
		return '<div></div>';
	const fmt = n => Number(n).toLocaleString('en-US');
	const day = d => d ? new Date(d).toISOString().substr(0, 10) : '';
	const pct = (n, of) => of ? Math.round(n * 100 / of) + '%' : '';
	const byRating = {};
	let all = 0, recent = 0, first = null, latest = null;
	const stars = { all: [0, 0, 0], recent: [0, 0, 0] };
	for (const r of summary.ratings)
	{
		byRating[r.rating] = r;
		all += Number(r.n);
		recent += Number(r.recent);
		stars.all[0] += Number(r.graphics); stars.all[1] += Number(r.speed); stars.all[2] += Number(r.gameplay);
		stars.recent[0] += Number(r.graphics_recent); stars.recent[1] += Number(r.speed_recent); stars.recent[2] += Number(r.gameplay_recent);
		if (!first || r.first < first)
			first = r.first;
		if (!latest || r.latest > latest)
			latest = r.latest;
	}
	const avg = (sum, n) => n ? (sum / n).toFixed(1) + ' / 3' : '';
	const row = (label, key, n) =>
	{
		let cells = '';
		for (const [id] of RATINGS)
		{
			const c = byRating[id] ? Number(key === 'all' ? byRating[id].n : byRating[id].recent) : 0;
			cells += '<td>' + (c ? pct(c, n) + ' <span class="muted">(' + fmt(c) + ')</span>' : '<span class="muted">-</span>') + '</td>';
		}
		const s = stars[key];
		return '<tr><th>' + label + '</th><td>' + fmt(n) + '</td>' + cells + '<td>' + avg(s[0], n) + '</td><td>' + avg(s[1], n) + '</td><td>' + avg(s[2], n) + '</td></tr>';
	};
	let html = '<div><h2>Compatibility summary:</h2>';
	html += '<p>' + fmt(all) + ' reports, from ' + day(first) + ' to ' + day(latest) + '.</p>';
	html += '<div style="overflow-x:auto"><table class="table compat-summary-table"><thead><tr><th></th><th>Reports</th>' +
		RATINGS.map(([, label, cls]) => '<th><span class="' + cls + '">' + label + '</span></th>').join('') +
		'<th>Graphics</th><th>Speed</th><th>Gameplay</th></tr></thead><tbody>';
	html += row('All time', 'all', all);
	if (recent && recent < all)
		html += row('Last 12 months', 'recent', recent);
	html += '</tbody></table></div>';

	const plats = new Map();
	for (const p of summary.platforms)
	{
		if (!plats.has(p.platform))
			plats.set(p.platform, { n: 0, good: 0, top: null, topN: 0, latest: null });
		const x = plats.get(p.platform);
		const n = Number(p.n);
		x.n += n;
		if (p.rating === 'perfect' || p.rating === 'playable')
			x.good += n;
		if (n > x.topN)
		{
			x.top = p.rating;
			x.topN = n;
		}
		if (!x.latest || p.latest > x.latest)
			x.latest = p.latest;
	}
	const list = [...plats].sort((a, b) => b[1].n - a[1].n);
	if (list.length)
	{
		html += '<div style="overflow-x:auto"><table class="table compat-summary-table"><thead><tr><th>Platform</th><th>Reports</th><th>Most common rating</th>' +
			'<th>Perfect or playable</th><th>Latest report</th></tr></thead><tbody>';
		for (const [name, x] of list.slice(0, 8))
		{
			const r = RATINGS.find(([id]) => id === x.top);
			html += '<tr><td>' + escape_html(name) + '</td><td>' + fmt(x.n) + '</td><td>' + (r ? '<span class="' + r[2] + '">' + r[1] + '</span>' : '') +
				'</td><td>' + pct(x.good, x.n) + '</td><td>' + day(x.latest) + '</td></tr>';
		}
		if (list.length > 8)
		{
			const rest = list.slice(8).reduce((n, [, x]) => n + x.n, 0);
			html += '<tr><td class="muted" colspan="5">' + (list.length - 8) + ' more platforms, ' + fmt(rest) + ' reports</td></tr>';
		}
		html += '</tbody></table></div>';
	}
	return html + '</div>';
}

const FORUM_KINDS = { compat: 'Compatibility', cheats: 'Cheats', textures: 'Texture packs', adhoc: 'Ad hoc', discussion: 'Discussion' };

// External links and forum threads of the game's release (lib/gamelinks.js).  Always one element (Plates reads a string without
// a tag as a file name).
function linksHtml(links)
{
	const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
	if (!links || (!links.external.length && !links.forum.length))
		return '<div></div>';
	let html = '<div>';
	if (links.external.length)
	{
		html += '<p>Elsewhere: ' + links.external.map(l => '<a href="' + esc(l.url) + '" rel="nofollow noopener">' + esc(l.name) + '</a>').join(' &middot; ') + '</p>';
	}
	if (links.forum.length)
	{
		const shown = links.forum.slice(0, 12);
		html += '<h2>Forum threads:</h2><ul class="forum-threads">' + shown.map(f => '<li><a href="' + esc(f.url) + '">' + esc(f.subject) + '</a> <span class="muted">' +
			esc(FORUM_KINDS[f.kind] || f.kind) + '</span></li>').join('') + '</ul>';
		if (links.forum.length > shown.length)
			html += '<p class="muted">' + (links.forum.length - shown.length) + ' more threads on the forum.</p>';
	}
	return html + '</div>';
}

function formatCount(n)
{
	return n === 1 ? '1 report' : n + ' reports';
}

function decodeGameId(info)
{
	info.format = info.id_game[0] == 'U' ? 'umd' : 'download';
	switch (info.id_game[2])
	{
	case 'A': info.region = 'Asia'; break;
	case 'E': info.region = 'Europe'; break;
	case 'H': info.region = 'Southeast Asia'; break;
	case 'I': info.region = 'Internal'; break;
	case 'J': info.region = 'Japan'; break;
	case 'K': info.region = 'Korea'; break;
	case 'U': info.region = 'USA'; break;
	case 'X': info.region = 'Sample'; break;
	default: info.region = 'Homebrew'; break;
	}
	const id_prefix = info.id_game.substr(0, 2);
	if (id_prefix !== 'NP' && id_prefix !== 'UL' && id_prefix !== 'UC')
		info.region = 'Homebrew';

	info.version = info.id_game.replace(/^[^_]+_/, '').replace(/[^0-9.]+/, '');
	info.compat_label = 'label';
	switch (info.compat_ident)
	{
	case 'perfect': info.compat_label = 'label label-success'; break;
	case 'playable': info.compat_label = 'label label-info'; break;
	case 'ingame': info.compat_label = 'label label-warning'; break;
	case 'menu': info.compat_label = 'label label-important'; break;
	case 'none': info.compat_label = 'label label-important'; break;
	}
	if (!info.compat)
		info.compat = 'Unreported';

	info.region_version = (info.region + ' ' + info.version).trim();
	info.overall_css_percent = "width: " + (info.overall_stars * 100 / 3) + "%;";
	info.game_url = '/game/' + info.id_game;

	return info;
}

function escape_html(text)
{
	return text.replace(/&/g, '&amp;').
		replace(/</g, '&lt;').
		replace(/"/g, '&quot;').
		replace(/'/g, '&#039;');
}
