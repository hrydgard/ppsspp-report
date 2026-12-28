const data = require('./data');
const configDefaults = require('../configdefaults');
const reports = require('./reports');
const stats = require('../stats');
const settings = require('../settings');
const lookups = require('../lookups');
const crashes = require('../crashes');
const modulesLib = require('../modules');
const adhocState = require('../adhocstate');
const gpus = require('../gpus');
const msgblocks = require('../msgblocks');
const gamenames = require('../gamenames');
const adhoc = require('../adhoc');
const Plates = require('plates');
const multer = require('multer');

let g_server;

module.exports.addRoutes = function (server)
{
	g_server = server;
	server.app.post('/report/message', report_message);

	server.app.get('/temp/recent', temp_recent);
	server.app.get('/temp/recent*', temp_recent);

	server.getSecure('/logs', logs);
	server.getSecure('/logs/version/:version', logs_version);
	server.getSecure('/logs/game/:id_game', logs_game);
	server.getSecure('/logs/kind/:id_msg_kind', logs_kind);
	server.getSecure('/logs/kind/:id_msg_kind/grouped', logs_kind_grouped);
	server.getSecure('/logs/platform/:id_platform', logs_platform);
	server.getSecure('/logs/cpu/:id_cpu', logs_cpu);
	server.getSecure('/logs/gpu/:id_gpu', logs_gpu);

	server.getSecure('/logs/kinds', logs_kind_index);
	server.getSecure('/logs/message/:id_msg', logs_message);
	server.getSecure('/logs/all', logs_all);
	server.getSecure('/stats', stats_page);
	server.getSecure('/crashes', crashes_page);
	server.getSecure('/crashes/:id_crash', crash_page);
	server.getSecure('/gpus', gpus_page);
	server.getSecure('/gpus/:id', gpu_page);
	// Public since 2026-12-21: "Ad hoc" in the header menu; /adhoc links to /adhoc/games.
	server.getSecure('/adhoc', adhoc_page);
	server.getSecure('/adhoc/games', adhoc_games_page);
	server.getSecure('/adhoc/games/:key', adhoc_game_page);
	server.getSecure('/adhoc/:host', adhoc_server_page);
};

// The player's IP: nginx's real_ip has already replaced Cloudflare's address (same order as lib/match getPublicIP).
function clientIP(req)
{
	return req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.ip;
}

function report_message(req, res)
{
	const upload = multer().fields([]);
	upload(req, res, async function (err)
	{
		if (err)
		{
			stats.count('message', 'bad_upload');
			console.log(err);
			return;
		}
		try
		{
			stats.countVersion('message', (req.body || {}).version);
			stats.count('message', await data.addMessage(req.body || {}, clientIP(req)));
		}
		catch (err)
		{
			stats.count('message', 'error');
			console.log(err);
		}
	});

	res.setHeader('Content-Type', 'text/plain; charset=utf-8');
	res.end('1');
}

function temp_recent(req, res)
{
	let dest = '/logs' + (req.params[0] ? req.params[0] : '');
	if (process.env.OPENSHIFT_EXTERNAL_URL)
		dest = process.env.OPENSHIFT_EXTERNAL_URL + dest;
	res.redirect(301, dest);
	res.end();
}

async function logs_common(args, req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');

		if ('status' in req.query)
			args.status = String(req.query.status);
		const before = parseInt(String(req.query.before || ''), 10);
		if (before > 0)
			args.before = before;
		if (args.id_msg_kind !== undefined && typeof req.query.text == 'string' && req.query.text.length <= 4096)
			args.text = req.query.text;
		const minVersion = parseMinVersion(req.query.min_version);
		if (minVersion.value)
			args.min_value = minVersion.value;
		const maxVersion = parseMaxVersion(req.query.max_version);
		if (maxVersion.value)
			args.max_value = maxVersion.value;

		const [messages_raw, total] = await Promise.all([
			data.getRecentMessageList(args),
			args.before === undefined ? data.countMessages(args) : null,
		]);
		let messages = messages_raw;
		let map = Plates.Map();
		map.class('messages').to('messages');
		map.where('title').is('id_game').insert('id_game');
		map.where('title').is('platform-info').insert('platform_info');
		map.class('title-text').to('title');
		map.class('title-text').use('title_uri').as('href');
		map.class('version-text').to('version');
		map.class('version-text').use('version_uri').as('href');
		map.class('latest_report-text').to('latest_report_short');
		map.where('title').is('latest_report').insert('latest_report');
		map.class('first_report-text').to('first_report_short');
		map.where('title').is('first_report').insert('first_report');
		map.class('message-text').to('message');
		map.class('message-text').use('message_uri').as('href');
		map.class('hits-text').to('hits_text');
		map.class('hits-text').use('hits_uri').as('href');

		map.tag('title').insert('title');
		map.class('page-title').use('page-title');

		let title = '';
		messages = messages.map(function (row)
		{
			row.latest_report_short = row.latest_report.toISOString().replace(/T.*$/, '');
			row.latest_report = row.latest_report.toISOString().replace('T', ' ').replace('.000Z', ' UTC');
			// Old rows can have 0000-00-00 (an invalid Date).
			const first = row.first_report instanceof Date && !isNaN(row.first_report) ? row.first_report : null;
			row.first_report_short = first ? first.toISOString().replace(/T.*$/, '') : '';
			row.first_report = first ? first.toISOString().replace('T', ' ').replace('.000Z', ' UTC') : 'unknown';
			row.title_uri = '/logs/game/' + encodeURIComponent(row.id_game);
			row.version_uri = '/logs/version/' + encodeURIComponent(row.version);
			row.message_uri = '/logs/kind/' + encodeURIComponent(row.id_msg_kind);
			row.platform_info = row.platforms + "\n" + row.gpus + "\n" + row.cpus;
			row.hits_text = formatNumber(row.hits);
			row.hits_uri = '/logs/message/' + encodeURIComponent(row.id_msg);

			for (let k in row)
			{
				if (typeof row[k] == 'string')
					row[k] = escape_html(row[k]);
			}

			if (title == '')
			{
				if (args.id_game)
					title = row.title;
				else if (args.id_msg_kind)
					title = row.message_template;
				else if (args.version)
					title = row.version;
				else if (args.id_platform)
					title = row.platforms;
				else if (args.id_cpu)
					title = row.cpus;
				else if (args.id_gpu)
					title = row.gpus;
			}

			return row;
		});

		const page_title = title == '' ? 'Recent logs' : 'Recent logs - ' + title;

		// "Showing ..." line, the grouped/exact-text links for a kind, and Newest / Older paging.
		const basePath = req.path;
		const keep = {};
		if (args.status)
			keep.status = args.status;
		if (args.text !== undefined)
			keep.text = args.text;
		if (args.min_value)
			keep.min_version = minVersion.title;
		if (args.max_value)
			keep.max_version = maxVersion.title;
		let summary = '';
		let filterForm = '';
		if (total !== null && total !== undefined && total <= messages.length)
			summary = 'Showing all ' + formatNumber(total) + (total == 1 ? ' message.' : ' messages.');
		else if (total !== null && total !== undefined)
			summary = 'Showing the ' + formatNumber(messages.length) + ' newest of ' + formatNumber(total) + ' messages.';
		else if (args.before !== undefined)
			summary = 'Showing ' + formatNumber(messages.length) + ' older messages.';
		else
			summary = 'Showing the ' + formatNumber(messages.length) + ' newest messages.';
		summary += ' One row per game and distinct message text; Hits counts every report of it.';
		if (args.no_crashes)
			summary += ' Crashes are on the <a href="/crashes">Crashes</a> tab.';
		if ((args.min_value || args.max_value) && args.version === undefined)
			summary += ' Only messages reported from ' + versionRangeText(keep.min_version, keep.max_version) +
				'; Version, Latest Report, First Seen and Hits count only those versions.';
		if (minVersion.invalid || maxVersion.invalid)
			summary += ' Ignored a version filter that is not a version like v1.20.4.';
		if (args.id_msg_kind !== undefined)
		{
			const kindPath = '/logs/kind/' + encodeURIComponent(args.id_msg_kind);
			if (args.text !== undefined)
				summary += ' Only messages with exactly this text: <code>' + escape_html(args.text) + '</code>. <a href="' +
					makeLink(kindPath, { status: args.status, min_version: keep.min_version, max_version: keep.max_version }) + '">Show all of this kind</a>.';
			summary += ' <a href="' + makeLink(kindPath + '/grouped', { status: args.status, min_version: keep.min_version, max_version: keep.max_version }) +
				'">Group by message text</a>';
			filterForm = versionForm(kindPath, { status: args.status, text: args.text }, keep.min_version, keep.max_version);
		}

		let paging = [];
		if (args.before !== undefined)
			paging.push('<a href="' + makeLink(basePath, keep) + '">&laquo; Newest</a>');
		if (messages_raw.length >= 100)
			paging.push('<a href="' + makeLink(basePath, Object.assign({}, keep, { before: messages_raw[messages_raw.length - 1].id_msg })) + '">Older &raquo;</a>');
		const html_title = title == '' ? '' : title + ' - ';
		// Always wrapped in a tag: Plates' append() treats a string without HTML as a file path to read.
		map.class('list-summary').append('<span>' + summary + '</span>');
		map.class('paging-holder').append('<span>' + paging.join(' &nbsp; ') + '</span>');
		map.class('filter-holder').append('<span>' + filterForm + '</span>');
		res.end(Plates.bind(String(g_server.getStatic('./pages/logs.html')), {
			messages,
			'title': html_title,
			'page-title': page_title,
		}, map));
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

function logs(req, res)
{
	logs_common({ no_crashes: true }, req, res);
}

function logs_version(req, res)
{
	logs_common({version: req.params.version}, req, res);
}

function logs_game(req, res)
{
	if (!lookups.isValidGameId(req.params.id_game))
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		return notFound(res);
	}
	logs_common({id_game: req.params.id_game}, req, res);
}

function logs_kind(req, res)
{
	logs_common({id_msg_kind: req.params.id_msg_kind}, req, res);
}

function logs_platform(req, res)
{
	logs_common({id_platform: req.params.id_platform}, req, res);
}

function logs_cpu(req, res)
{
	logs_common({id_cpu: req.params.id_cpu}, req, res);
}

function logs_gpu(req, res)
{
	logs_common({id_gpu: req.params.id_gpu}, req, res);
}

async function logs_kind_index(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');

		let args = {};
		if ('status' in req.query)
			args.status = String(req.query.status);
		const minVersion = parseMinVersion(req.query.min_version);
		if (minVersion.value)
			args.min_value = minVersion.value;
		const min_version = minVersion.value ? minVersion.title : undefined;

		let note = '';
		let kinds;
		try
		{
			kinds = await data.getKindList(args);
		}
		catch (err)
		{
			// MAX_EXECUTION_TIME hit: old versions mean scanning most of the reports.
			if (err.errno !== 3024)
				throw err;
			kinds = [];
			note = 'Listing kinds from ' + escape_html(min_version) + ' on took too long. Try a newer version (v1.19 or later).';
		}
		if (min_version && !note)
			note = 'Only kinds reported at least once from ' + escape_html(min_version) + ' or newer (plus blocked kinds); # of games counts ' +
				'games that reported it from those versions.';
		else if (minVersion.invalid)
			note = 'Ignored the version filter: not a version like v1.20.4.';
		let map = Plates.Map();
		map.class('kinds').to('kinds');
		map.class('message-text').to('message');
		map.class('message-text').use('message_uri').as('href');
		map.class('games-text').to('games');
		map.class('kind-id').to('id_msg_kind');
		map.class('kind-id').use('message_uri').as('href');
		map.class('blocked-text').to('blocked_text');
		map.class('status-link').use('status_uri').as('href');
		map.class('status-link').to('status_text');

		kinds = kinds.map(function (src)
		{
			const row = Object.assign({}, src);  // rows may come from a cache
			row.message_uri = makeLink('/logs/kind/' + encodeURIComponent(row.id_msg_kind), { min_version });
			row.id_msg_kind = String(row.id_msg_kind);
			row.games = String(row.games);
			row.blocked_text = row.blocked ? 'blocked' : '';

			for (let k in row)
			{
				if (typeof row[k] == 'string' && k != 'message_uri')
					row[k] = escape_html(row[k]);
			}

			return row;
		});

		const showingAll = args.status === 'any';
		// makeLink() escapes, and Plates inserts attribute values as given.
		const status_uri = makeLink('/logs/kinds', { status: showingAll ? undefined : 'any', min_version });
		const status_text = showingAll ? 'Show only kinds with unresolved messages' : 'Show all kinds, including fully resolved ones';

		const filterForm = '<form method="get" action="/logs/kinds" class="version-filter">' +
			'Only kinds reported from version <input type="text" name="min_version" placeholder="v1.20.4" size="12" value="' +
			escape_html(min_version || '') + '"> or newer ' +
			(args.status ? '<input type="hidden" name="status" value="' + escape_html(args.status) + '">' : '') +
			'<button type="submit">Apply</button>' +
			(min_version ? ' <a href="' + makeLink('/logs/kinds', { status: args.status }) + '">All versions</a>' : '') + '</form>' +
			(note ? '<p>' + note + '</p>' : '');
		map.class('filter-holder').append('<span>' + filterForm + '</span>');
		res.end(Plates.bind(String(g_server.getStatic('./pages/logs_kinds.html')), { kinds, status_uri, status_text }, map));
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

async function logs_kind_grouped(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');

		const id_msg_kind = parseInt(req.params.id_msg_kind, 10);
		if (!(id_msg_kind > 0))
		{
			res.status(404).end(String(g_server.getStatic('./pages/errors/404.html')));
			return;
		}
		const args = { id_msg_kind, page: Math.max(1, Math.min(1000, parseInt(String(req.query.page || '1'), 10) || 1)) };
		if ('status' in req.query)
			args.status = String(req.query.status);
		const minVersion = parseMinVersion(req.query.min_version);
		if (minVersion.value)
			args.min_value = minVersion.value;
		const min_version = minVersion.value ? minVersion.title : undefined;
		const maxVersion = parseMaxVersion(req.query.max_version);
		if (maxVersion.value)
			args.max_value = maxVersion.value;
		const max_version = maxVersion.value ? maxVersion.title : undefined;

		const result = await data.getGroupedKind(args);
		if (result.template === false || result.template === null || result.template === undefined)
		{
			res.status(404).end(String(g_server.getStatic('./pages/errors/404.html')));
			return;
		}

		const kindPath = '/logs/kind/' + id_msg_kind;
		const rows = result.rows.map(function (row)
		{
			return {
				message: escape_html(String(row.message)),
				message_uri: makeLink(kindPath, { status: args.status, min_version, max_version, text: String(row.message) }),
				games: formatNumber(row.games),
				messages: formatNumber(row.messages),
				hits: formatNumber(row.hits),
				latest_report: row.latest_report ? row.latest_report.toISOString().replace(/T.*$/, '') : '',
			};
		});

		const first = (args.page - 1) * data.GROUPED_PAGE_SIZE + 1;
		const versionNote = (min_version || max_version ? ' Counting only reports from ' + versionRangeText(min_version, max_version) + '.' : '') +
			(minVersion.invalid || maxVersion.invalid ? ' Ignored a version filter that is not a version like v1.20.4.' : '');
		let summary = (rows.length == 0 ? 'No messages.' + versionNote + ' ' :
			'Distinct message texts ' + formatNumber(first) + '-' + formatNumber(first + rows.length - 1) + ', most hits first.' + versionNote + ' ' +
			'Games and Rows count where each text was seen; click a text for its games. Refreshed every 10 minutes. ') +
			'<a href="' + makeLink(kindPath, { status: args.status, min_version, max_version }) + '">Back to the list by game</a>';

		const filterForm = versionForm(req.path, { status: args.status }, min_version, max_version);

		let paging = [];
		if (args.page > 1)
			paging.push('<a href="' + makeLink(req.path, { status: args.status, min_version, max_version, page: args.page - 1 }) + '">&laquo; Previous</a>');
		if (result.more)
			paging.push('<a href="' + makeLink(req.path, { status: args.status, min_version, max_version, page: args.page + 1 }) + '">Next &raquo;</a>');

		const map = Plates.Map();
		map.class('groups').to('groups');
		map.class('message-text').to('message');
		map.class('message-text').use('message_uri').as('href');
		map.class('games-text').to('games');
		map.class('messages-text').to('messages');
		map.class('hits-text').to('hits');
		map.class('latest_report-text').to('latest_report');
		map.tag('title').insert('title');
		map.class('page-title').use('page-title');

		// Always wrapped in a tag: Plates' append() treats a string without HTML as a file path to read.
		map.class('list-summary').append('<span>' + summary + '</span>');
		map.class('filter-holder').append('<span>' + filterForm + '</span>');
		map.class('paging-holder').append('<span>' + paging.join(' &nbsp; ') + '</span>');
		const template = escape_html(String(result.template));
		res.end(Plates.bind(String(g_server.getStatic('./pages/logs_grouped.html')), {
			groups: rows,
			title: template + ' - ',
			'page-title': 'Messages by text - ' + template,
		}, map));
	}
	catch (err)
	{
		console.error(err);
		res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
	}
}

// A page from pages/logs_page.html: title plus HTML built here (all values escaped where they're put together).
// tab: the active menu item, 'logs' (default) or 'crashes'.
function renderPage(res, title, html, tab)
{
	const map = Plates.Map();
	map.tag('title').insert('title');
	map.class('page-title').use('page-title');
	// Always wrapped in a tag: Plates' append() treats a string without HTML as a file path to read.
	map.class('content-holder').append('<div>' + html + '</div>');
	let page = String(g_server.getStatic('./pages/logs_page.html'));
	if (tab)
		page = page.replace('<li class="active"><a href="/logs">', '<li><a href="/logs">').replace('<li><a href="/' + tab + '">', '<li class="active"><a href="/' + tab + '">');
	res.end(Plates.bind(page, { title: title + ' - ', 'page-title': title }, map));
}

function fail(res, err)
{
	console.error(err);
	res.status(500).end(String(g_server.getStatic('./pages/errors/500.html')));
}

function notFound(res)
{
	res.status(404).end(String(g_server.getStatic('./pages/errors/404.html')));
}

function e(v)
{
	return v === null || v === undefined ? '' : escape_html(String(v));
}

function fmtTime(d)
{
	return d ? d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, '') : '';
}

// Older builds only send ticks (emulated CPU cycles); at the PSP's default 222 MHz that gives an estimate of the play time.
const { cpuArch } = require('../cpuarch');
const TICKS_PER_SECOND = 222000000;

// Settings compared with PPSSPP's defaults (lib/configdefaults.js).  The tooltip lists everything.
function settingsCell(settings)
{
	const c = configDefaults.classify(settings);
	const changed = Object.keys(c.changed);
	const sections = [];
	if (changed.length)
		sections.push('Changed:\n' + changed.map(k => '  ' + k + ' = ' + c.changed[k].value + '  (default ' + c.changed[k].default + ')').join('\n'));
	const list = (title, o) => Object.keys(o).length ? sections.push(title + '\n' + Object.keys(o).map(k => '  ' + k + ' = ' + o[k]).join('\n')) : 0;
	list('Default depends on the device:', c.device);
	list('No known default:', c.unknown);
	list('At default:', c.unchanged);
	const text = changed.length ? '<b>' + changed.length + ' changed</b>' : (Object.keys(settings).length ? 'defaults' : '');
	return cell(text, sections.join('\n\n') || 'No settings stored', 'settings');
}

// Emulated play time: 3725.4 -> "1h 02m 05s".
function fmtPlayed(sec)
{
	if (sec === null || sec === undefined)
		return '';
	sec = Number(sec);
	if (sec < 60)
		return sec.toFixed(1) + 's';
	const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = Math.floor(sec) % 60;
	const pad = n => String(n).padStart(2, '0');
	return (h ? h + 'h ' + pad(m) + 'm ' : m + 'm ') + pad(s) + 's';
}

function cell(text, title, cls)
{
	return '<td' + (cls ? ' class="' + cls + '"' : '') + (title ? ' title="' + e(title) + '"' : '') + '>' + text + '</td>';
}

function lines(parts)
{
	return parts.filter(p => p !== '' && p !== null && p !== undefined).map(e).join('<br>');
}

// The cells both report tables share.
// disc_db from the app: the disc image's game ID + size compared with PPSSPP's game DB (redump).
const DISC_DB_LABELS = { match: 'disc: original', size_mismatch: 'disc: MODIFIED', unknown_id: 'disc: unknown ID', '': '' };

function reportCells(r)
{
	const played = r.seconds_played !== null ? fmtPlayed(r.seconds_played) : '';
	const playedTitle = (r.seconds_played !== null ? 'Emulated time since boot: ' + Number(r.seconds_played).toFixed(2) + ' s' : 'No seconds_played (older build)') +
		(r.ticks !== null ? '\nCPU ticks: ' + r.ticks + ' (~' + (Number(r.ticks) / TICKS_PER_SECOND).toFixed(1) + ' s at 222 MHz)' : '');
	return [
		cell(lines([r.platform, r.os, r.os_build]), '', 'system'),
		cell(lines([r.device_model]), '', 'device'),
		cell(lines([r.gpu]), r.gpu_desc, 'gpu'),
		cell(e(cpuArch(r.cpu, r.platform) || '?'), r.cpu || '', 'cpu'),
		cell(played || (r.ticks !== null ? '<span class="muted">est. (ticks): ' + e(fmtPlayed(Number(r.ticks) / TICKS_PER_SECOND)) + '</span>' : ''), playedTitle, 'played'),
		cell(lines([
			r.fps !== null || r.vps !== null ? (r.fps !== null ? Number(r.fps).toFixed(1) : '?') + ' / ' + (r.vps !== null ? Number(r.vps).toFixed(1) : '?') : '',
			r.pixel_width ? r.pixel_width + 'x' + r.pixel_height : '',
		]), 'FPS / VPS, then render resolution', 'perf'),
		cell(r.savestate_used === null ? '' : (r.savestate_used ? 'yes' : 'no'), 'A savestate was loaded this session', 'savestate'),
		cell(lines([r.firmware, [r.file_type, r.disc_container].filter(Boolean).join(' / '), DISC_DB_LABELS[r.disc_db] || r.disc_db]),
			'Firmware, then file type / disc container, then the disc size check against the game DB' +
			(r.sdkver !== null ? '\nSDK version: 0x' + Number(r.sdkver).toString(16) : '') +
			(r.module_name ? '\nBoot module: ' + r.module_name : '') +
			(r.module_crc !== null ? ' (CRC ' + Number(r.module_crc).toString(16).padStart(8, '0') + ')' : '') +
			(r.module_ver !== null ? '\nModule version: ' + r.module_ver : '') +
			(r.disc_size !== null ? '\nDisc size: ' + formatNumber(r.disc_size) + ' bytes' : '') +
			(r.crash_manual !== null ? '\nCrash reported ' + (r.crash_manual ? 'by the user (button)' : 'automatically') : ''), 'file'),
		settingsCell(r.settings),
	];
}

// Crash reports from newer builds carry the loaded modules (lib/modules.js): the PC and RA from the crash text as module+offset,
// the module list in the tooltip.  text: the crash text (its first line is enough).
function modulesCell(r, text)
{
	const list = modulesLib.fromColumn(r.modules);
	const adhocLine = adhocState.describe(adhocState.fromColumn(r.adhoc));
	if (!list)
		return cell(adhocLine || '', 'No module list (older build, or not a crash report)', 'modules');
	const addr = modulesLib.crashAddresses(text);
	const parts = [];
	if (addr)
	{
		parts.push('PC ' + modulesLib.format(list, addr.pc));
		if (addr.ra !== null)
			parts.push('RA ' + modulesLib.format(list, addr.ra));
	}
	const title = (addr ? 'PC ' + modulesLib.hex8(addr.pc) + (addr.ra !== null ? ', RA ' + modulesLib.hex8(addr.ra) : '') + '\n\n' : '') +
		'Loaded modules (code):\n' + (list.length ? list.map(moduleLine).join('\n') : '  none');
	if (adhocLine)
		parts.push(adhocLine);
	return cell(lines(parts.length ? parts : [list.length + ' modules']), title, 'modules');
}

function moduleLine(m)
{
	return '  ' + modulesLib.hex8(m.load_address) + '-' + modulesLib.hex8(m.load_address + m.size) + '  ' + m.name + '  (' + formatNumber(m.size) + ' bytes)';
}

// A table of one report's modules, with the crash's PC and RA marked.
function modulesTable(list, text)
{
	const addr = modulesLib.crashAddresses(text);
	const at = (m, a) => a !== null && a !== undefined && a >= m.load_address && a < m.load_address + m.size ? (a - m.load_address).toString(16) : '';
	let html = '<table class="reports-table stats-table"><tr><th>Module</th><th>Code start</th><th>Code end</th><th>Size</th><th>PC at</th><th>RA at</th></tr>';
	for (const m of list)
	{
		html += '<tr>' + cell(e(m.name), '', 'module') + cell(e(modulesLib.hex8(m.load_address)), '', 'address') +
			cell(e(modulesLib.hex8(m.load_address + m.size)), 'End (exclusive)', 'address') + cell(formatNumber(m.size), '', 'size') +
			cell(addr ? e(at(m, addr.pc) && '+' + at(m, addr.pc)) : '', '', 'pc') + cell(addr ? e(at(m, addr.ra) && '+' + at(m, addr.ra)) : '', '', 'ra') + '</tr>';
	}
	return html + '</table>';
}

const REPORT_HEADERS = '<th>System</th><th>Device</th><th>GPU</th><th>CPU</th><th title="Emulated time since the game booted">Played</th>' +
	'<th title="FPS / VPS, render resolution">Perf</th><th title="Savestate loaded">State</th><th title="Firmware, file type / container">Firmware / file</th>' +
	'<th title="Non-default settings; hover for the list">Settings</th>';

const MODULES_HEADER = '<th title="PC and RA as module+offset (newer builds); hover for the loaded modules">Crash at</th>';

async function logs_message(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const id_msg = parseInt(req.params.id_msg, 10);
		if (!(id_msg > 0))
			return notFound(res);
		const before = parseInt(String(req.query.before || ''), 10) || 0;
		const [msg, rows] = await Promise.all([reports.getMessage(id_msg), reports.getMessageReports(id_msg, before > 0 ? before : 0)]);
		if (!msg)
			return notFound(res);

		const kindLink = '/logs/kind/' + encodeURIComponent(msg.id_msg_kind);
		let html = '<p><a href="' + makeLink(kindLink, {}) + '">Kind #' + e(msg.id_msg_kind) + '</a>: <code>' + e(msg.template) + '</code>' +
			(msg.blocked ? ' (blocked)' : '') + '</p>';
		html += '<p>Game: <a href="' + makeLink('/logs/game/' + encodeURIComponent(msg.id_game), {}) + '">' + e(msg.title) + '</a> (' + e(msg.id_game) + ')</p>';
		html += '<pre class="message-full">' + e(msg.message) + '</pre>';
		let status = 'Status: ' + e(msg.status);
		if (msg.resolved_version)
			status += ' at ' + e(msg.resolved_version);
		if (msg.resolve_note)
			status += ' (' + e(msg.resolve_note) + ')';
		const blockId = msgblocks.blockedBy(msg.id_msg_kind, msg.message, msg.id_game);
		if (blockId)
			status += '. Blocked: new reports of this text are dropped (message block #' + blockId + ')';
		html += '<p>' + status + '. ' + formatNumber(msg.hits) + ' hits from ' + e(fmtTime(msg.first_report)) + ' to ' + e(fmtTime(msg.latest_report)) +
			' UTC. Message #' + e(msg.id_msg) + '.</p>';
		html += '<p>Individual reports are stored since 2026-11-12, the newest ' + reports.REPORTS_PER_MESSAGE + ' per message' +
			(Number(msg.stored_reports) ? ' (' + formatNumber(msg.stored_reports) + ' stored for this one)' : '; none for this message yet') +
			'. Older hits only exist as the counters above. Hover a cell for details.</p>';

		if (rows.length)
		{
			const isCrash = crashes.isCrash(msg.message);
			html += '<table id="reporting-logs-table" class="reports-table"><tr><th>Time (UTC)</th><th>Version</th>' + REPORT_HEADERS +
				(isCrash ? MODULES_HEADER : '') + '</tr>';
			for (const r of rows)
			{
				html += '<tr>' + cell(e(fmtTime(r.reported_at)), '', 'latest_report-text') +
					cell('<a href="' + makeLink('/logs/version/' + encodeURIComponent(r.version || ''), {}) + '">' + e(r.version) + '</a>', '', 'version') +
					reportCells(r).join('') + (isCrash ? modulesCell(r, msg.message) : '') + '</tr>';
			}
			html += '</table>';
		}
		if (rows.length >= reports.PAGE_SIZE)
			html += '<p><a href="' + makeLink(req.path, { before: rows[rows.length - 1].id_report }) + '">Older &raquo;</a></p>';
		renderPage(res, 'Message #' + id_msg + ' - ' + String(msg.template).substr(0, 80), html);
	}
	catch (err)
	{
		fail(res, err);
	}
}

async function logs_all(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const before = parseInt(String(req.query.before || ''), 10) || 0;
		const all = req.query.all == '1';
		const minVersion = parseMinVersion(req.query.min_version);
		const maxVersion = parseMaxVersion(req.query.max_version);
		const min_version = minVersion.value ? minVersion.title : undefined;
		const max_version = maxVersion.value ? maxVersion.title : undefined;
		let rows = [];
		let timedOut = false;
		try
		{
			rows = await reports.getRecentReports(before > 0 ? before : 0, all, !all, { min_value: minVersion.value, max_value: maxVersion.value });
		}
		catch (err)
		{
			// MAX_EXECUTION_TIME: a version range with few stored reports can mean scanning most of the table.
			if (err && err.errno == 3024)
				timedOut = true;
			else
				throw err;
		}
		const keep = { all: all ? 1 : undefined, min_version, max_version };

		let html = '<p>Every stored report as it came in, newest first, repeats of known messages too ' +
			'(<a href="/logs">Recent logs</a> only lists messages seen for the first time). Stored since 2026-11-12. ' +
			'Click a message for all its reports. What gets dropped before this is on <a href="/stats">Stats</a>.</p>';
		html += all ?
			'<p>Showing everything, including resolved and ignored messages and kinds blocked later. ' +
				'<a href="' + makeLink(req.path, { min_version, max_version }) + '">Only open messages</a></p>' :
			'<p>Only open (new or reoccurring) messages of kinds that aren\'t blocked, like the other lists, and no crashes (they\'re on the ' +
				'<a href="/crashes">Crashes</a> tab). <a href="' + makeLink(req.path, { all: 1, min_version, max_version }) +
				'">Show everything</a> (resolved, ignored, blocked, crashes).</p>';
		html += versionForm(req.path, { all: all ? 1 : undefined }, min_version, max_version);
		if (min_version || max_version)
			html += '<p>Only reports from ' + versionRangeText(min_version, max_version) + '.</p>';
		if (minVersion.invalid || maxVersion.invalid)
			html += '<p>Ignored a version filter that is not a version like v1.20.4.</p>';
		if (timedOut)
			html += '<p><b>That version range took too long to search</b> (few stored reports match). Try a narrower or newer range.</p>';
		html += '<table id="reporting-logs-table" class="reports-table"><tr><th>Time (UTC)</th><th>Game</th><th>Version</th>' + REPORT_HEADERS +
			'<th>Message</th></tr>';
		for (const r of rows)
		{
			const status = r.status == 'new' ? '' : ' [' + r.status + ']';
			html += '<tr>' + cell(e(fmtTime(r.reported_at)), '', 'latest_report-text') +
				cell('<a href="' + makeLink('/logs/game/' + encodeURIComponent(r.id_game), {}) + '">' + e(r.title) + '</a>', r.id_game, 'game') +
				cell('<a href="' + makeLink('/logs/version/' + encodeURIComponent(r.version || ''), {}) + '">' + e(r.version) + '</a>', '', 'version') +
				reportCells(r).join('') +
				cell('<a href="' + makeLink('/logs/message/' + r.id_msg, {}) + '">' + e(r.message) + e(status) + '</a>', 'Kind #' + r.id_msg_kind, 'message') +
				'</tr>';
		}
		html += '</table>';
		let paging = [];
		if (before > 0)
			paging.push('<a href="' + makeLink(req.path, keep) + '">&laquo; Newest</a>');
		if (rows.length >= reports.PAGE_SIZE)
			paging.push('<a href="' + makeLink(req.path, Object.assign({ before: rows[rows.length - 1].id_report }, keep)) + '">Older &raquo;</a>');
		html += '<p>' + paging.join(' &nbsp; ') + '</p>';
		renderPage(res, 'All recent reports', html);
	}
	catch (err)
	{
		fail(res, err);
	}
}

// "v1.20.4-123-gabc" -> { key: 'v1.20', value } for grouping by release series; null if it isn't a version.
function versionSeries(version)
{
	const m = /^v?(\d+)\.(\d+)/.exec(version);
	if (!m)
		return null;
	return { key: 'v' + Number(m[1]) + '.' + Number(m[2]), value: Number(m[1]) * 10000000 + Number(m[2]) * 100000 };
}

function versionStatsHtml(rows)
{
	const min = Number(settings.value('min_version_value')) || 0;
	const minTitle = min ? 'v' + Math.floor(min / 10000000) + '.' + Math.floor(min / 100000) % 100 + '.' + Math.floor(min / 10000) % 10 : '';
	const total = { message: { d1: 0, d7: 0, d30: 0 }, compat: { d1: 0, d7: 0, d30: 0 } };
	const series = new Map();
	const builds = new Map();
	for (const r of rows)
	{
		if (!total[r.type])
			continue;
		for (const k of ['d1', 'd7', 'd30'])
			total[r.type][k] += r[k];
		const ser = versionSeries(r.version);
		const key = ser ? ser.key : 'other';
		if (!series.has(key))
			series.set(key, { key, value: ser ? ser.value : -1, message: { d1: 0, d7: 0, d30: 0 }, compat: { d1: 0, d7: 0, d30: 0 } });
		const s = series.get(key);
		for (const k of ['d1', 'd7', 'd30'])
			s[r.type][k] += r[k];
		if (r.d7)
		{
			if (!builds.has(r.version))
				builds.set(r.version, { version: r.version, message: 0, compat: 0 });
			builds.get(r.version)[r.type] += r.d7;
		}
	}
	const pct = (n, of) => of ? ' <span class="muted">(' + (100 * n / of).toFixed(1) + '%)</span>' : '';

	let html = '<h3>Incoming reports by PPSSPP version</h3><p>Every incoming report, counted by the version it says it\'s from before ' +
		'anything is dropped. Biased: only from users with reporting turned on, and builds that hit more problems report more. By UTC ' +
		'day; "7 days" includes today. Versions older than ' + e(minTitle || 'the cutoff') + ' are dropped; "other" is reports without a ' +
		'parseable version (custom builds with a bare git hash, homebrew tools...).</p>';
	html += '<table id="reporting-logs-table" class="stats-table"><tr><th>Series</th><th>Messages today</th><th>Messages 7 days</th>' +
		'<th>Messages 30 days</th><th>Compat 7 days</th><th>Compat 30 days</th><th>Stored</th></tr>';
	const list = Array.from(series.values()).sort((a, b) => b.value - a.value);
	for (const s of list)
	{
		const kept = s.value < 0 ? 'no' : (s.value + 99999 < min ? 'no' : (s.value < min ? 'partly' : 'yes'));
		html += '<tr><td>' + e(s.key) + '</td>' +
			'<td class="games-text">' + formatNumber(s.message.d1) + pct(s.message.d1, total.message.d1) + '</td>' +
			'<td class="games-text">' + formatNumber(s.message.d7) + pct(s.message.d7, total.message.d7) + '</td>' +
			'<td class="games-text">' + formatNumber(s.message.d30) + '</td>' +
			'<td class="games-text">' + formatNumber(s.compat.d7) + pct(s.compat.d7, total.compat.d7) + '</td>' +
			'<td class="games-text">' + formatNumber(s.compat.d30) + '</td>' +
			'<td>' + kept + '</td></tr>';
	}
	html += '<tr><td><b>All</b></td><td class="games-text"><b>' + formatNumber(total.message.d1) + '</b></td><td class="games-text"><b>' +
		formatNumber(total.message.d7) + '</b></td><td class="games-text"><b>' + formatNumber(total.message.d30) + '</b></td><td class="games-text"><b>' +
		formatNumber(total.compat.d7) + '</b></td><td class="games-text"><b>' + formatNumber(total.compat.d30) + '</b></td><td></td></tr></table>';

	const top = Array.from(builds.values()).sort((a, b) => (b.message + b.compat) - (a.message + a.compat)).slice(0, 30);
	html += '<h3>Top builds, last 7 days</h3><table id="reporting-logs-table" class="stats-table"><tr><th>Version</th><th>Messages</th>' +
		'<th>Compat</th><th>Stored</th></tr>';
	for (const b of top)
	{
		const kept = !settings.isVersionTooOld(b.version) && !settings.isVersionBlocked(b.version);
		html += '<tr><td>' + e(b.version) + '</td><td class="games-text">' + formatNumber(b.message) + '</td><td class="games-text">' +
			formatNumber(b.compat) + '</td><td>' + (kept ? 'yes' : 'no') + '</td></tr>';
	}
	html += '</table>';
	return html;
}

async function stats_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const { totals, hours } = await stats.getSummary();
		const names = stats.OUTCOMES;
		const order = Object.keys(names);
		const pct = (n, of) => of ? ' <span class="muted">(' + (100 * n / of).toFixed(1) + '%)</span>' : '';

		let html = '<p>What happened to incoming reports: stored, or why they were dropped. Counted since 2026-11-12, per whole UTC ' +
			'hour (so "last 24 hours" is the current hour plus the 24 before it, give or take). Dropped reports are answered as accepted, so ' +
			'the app doesn\'t retry them.</p>';
		for (const type of ['message', 'compat'])
		{
			const rows = totals.filter(t => t.type == type).sort((a, b) =>
				(order.indexOf(a.outcome) + 1 || 99) - (order.indexOf(b.outcome) + 1 || 99));
			const sum = { h1: 0, h24: 0, d7: 0, d30: 0, total: 0 };
			for (const r of rows)
				for (const k in sum)
					sum[k] += r[k];
			html += '<h3>' + (type == 'message' ? 'Log messages (/report/message)' : 'Compatibility reports (/report/compat)') + '</h3>';
			html += '<table id="reporting-logs-table" class="stats-table"><tr><th>Outcome</th><th>This hour</th><th>24 hours</th>' +
				'<th>7 days</th><th>30 days</th><th>All</th></tr>';
			for (const r of rows)
			{
				html += '<tr><td>' + e(names[r.outcome] || r.outcome) + '</td>';
				for (const k of ['h1', 'h24', 'd7', 'd30', 'total'])
					html += '<td class="games-text">' + formatNumber(r[k]) + (k == 'h24' || k == 'd7' ? pct(r[k], sum[k]) : '') + '</td>';
				html += '</tr>';
			}
			html += '<tr><td><b>Received</b></td>';
			for (const k of ['h1', 'h24', 'd7', 'd30', 'total'])
				html += '<td class="games-text"><b>' + formatNumber(sum[k]) + '</b></td>';
			html += '</tr></table>';
		}

		html += '<h3>Per hour, last 48 hours</h3><table id="reporting-logs-table" class="stats-table"><tr><th>Hour (UTC)</th>' +
			'<th>Messages stored / received</th><th>Compat stored / received</th></tr>';
		const byHour = new Map();
		for (const h of hours)
		{
			const key = fmtTime(h.hour).substr(0, 13);
			if (!byHour.has(key))
				byHour.set(key, {});
			byHour.get(key)[h.type] = h;
		}
		for (const [key, t] of Array.from(byHour.entries()).sort().reverse())
		{
			const c = x => x ? formatNumber(x.stored) + ' / ' + formatNumber(x.received) : '';
			html += '<tr><td class="latest_report-text">' + e(key) + ':00</td><td class="games-text">' + c(t.message) + '</td>' +
				'<td class="games-text">' + c(t.compat) + '</td></tr>';
		}
		html += '</table>';
		html += versionStatsHtml(await stats.getVersionSummary());
		renderPage(res, 'Report stats', html);
	}
	catch (err)
	{
		fail(res, err);
	}
}

// ---- Crashes tab: crash groups (lib/crashes.js) ----

const CRASH_PAGE_SIZE = 50;
const CRASH_STATUSES = { open: 'Open (new + reoccurring)', new: 'New', reoccurring: 'Reoccurring', resolved: 'Resolved', ignored: 'Ignored', any: 'Any' };

function fmtDate(d)
{
	return d ? d.toISOString().substr(0, 10) : '';
}

function crashLabel(c)
{
	return String(c.crash_types || c.crash_type).split(',').map(e).join(' / ') + ' @ ' + e(c.location);
}

function hitsCell(c)
{
	const mod = Number(c.hits_modified);
	return cell(formatNumber(c.hits) + (mod ? ' <span class="muted">(' + formatNumber(mod) + ' mod.)</span>' : ''),
		mod ? mod + ' of these came from a disc image that doesn\'t match the game DB (modified)' : '', 'hits');
}

function selectHtml(name, options, value)
{
	return '<select name="' + name + '">' + Object.keys(options).map(k =>
		'<option value="' + e(k) + '"' + (k == value ? ' selected' : '') + '>' + e(options[k]) + '</option>').join('') + '</select>';
}

async function crashes_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const q = req.query;
		const f = {
			status: q.status in CRASH_STATUSES ? q.status : 'open',
			games: q.games == 'all' ? 'all' : 'real',
			discs: q.discs == 'all' ? 'all' : 'unmodified',
			order: q.order == 'hits' ? 'hits' : 'latest',
			min_version: undefined,
			game: q.game ? String(q.game).substr(0, 18) : undefined,
			location: q.location ? String(q.location).substr(0, 128) : undefined,
		};
		const minVersion = parseMinVersion(q.min_version);
		if (minVersion.value)
			f.min_version = minVersion.title;
		const page = Math.max(1, Math.min(1000, parseInt(String(q.page || '1'), 10) || 1));
		// A game or crash point picked from a link shows every game / disc.
		const narrowed = f.game || f.location;
		const result = await crashes.list({
			status: f.status, min_value: minVersion.value, real_ids: !narrowed && f.games == 'real', unmodified: !narrowed && f.discs == 'unmodified',
			game: f.game, location: f.location, order: f.order, limit: CRASH_PAGE_SIZE + 1, offset: (page - 1) * CRASH_PAGE_SIZE,
		});
		const rows = result.rows.slice(0, CRASH_PAGE_SIZE);
		const keep = Object.assign({}, f, {
			status: f.status == 'open' ? undefined : f.status, games: f.games == 'real' ? undefined : f.games,
			discs: f.discs == 'unmodified' ? undefined : f.discs, order: f.order == 'latest' ? undefined : f.order,
		});

		let html = '<p>Crash reports grouped by game and crash point: where it happened (module.section+offset of the top stack frame, ' +
			'or the PC when no frame names a module). Stack texts that differ below the top frame, and crash types that differ at the same ' +
			'point (a bad pointer can give Read Word or Unknown), end up in the same group. ' +
			'Groups are kept since 2026-12-01 (older crash messages were grouped then).</p>';
		html += '<form method="get" action="/crashes" class="version-filter">' +
			selectHtml('status', CRASH_STATUSES, f.status) + ' ' +
			selectHtml('games', { real: 'Real serials only (no mods with made-up IDs)', all: 'All game IDs' }, f.games) + ' ' +
			selectHtml('discs', { unmodified: 'Hide groups only seen with modified disc images', all: 'Modified disc images too' }, f.discs) + ' ' +
			selectHtml('order', { latest: 'Latest report first', hits: 'Most hits first' }, f.order) + ' ' +
			'from version <input type="text" name="min_version" placeholder="v1.20.4" size="10" style="width: 7em" value="' + e(f.min_version || '') + '"> ' +
			(f.game ? '<input type="hidden" name="game" value="' + e(f.game) + '">' : '') +
			(f.location ? '<input type="hidden" name="location" value="' + e(f.location) + '">' : '') +
			'<button type="submit">Apply</button></form>';
		if (minVersion.invalid)
			html += '<p>Ignored the version filter: not a version like v1.20.4.</p>';
		if (narrowed)
			html += '<p>Only ' + (f.game ? 'game <b>' + e(f.game) + '</b>' : '') + (f.game && f.location ? ', ' : '') +
				(f.location ? 'crash point <b>' + e(f.location) + '</b>' : '') +
				' (all game IDs and discs). <a href="' + makeLink('/crashes', Object.assign({}, keep, { game: undefined, location: undefined })) +
				'">Show all</a></p>';

		const first = (page - 1) * CRASH_PAGE_SIZE + 1;
		html += '<p>' + formatNumber(result.total) + ' groups with ' + formatNumber(result.hits) + ' hits' +
			(rows.length ? '; showing ' + formatNumber(first) + '-' + formatNumber(first + rows.length - 1) : '') + '.</p>';
		if (rows.length)
		{
			html += '<table id="reporting-logs-table" class="reports-table"><tr><th>Latest</th><th>Game</th><th>Crash</th><th>Hits</th>' +
				'<th title="Distinct stack texts">Texts</th><th title="Other games that crashed at the same point">Other games</th>' +
				'<th>Latest version</th><th>First seen</th><th>Status</th></tr>';
			for (const c of rows)
			{
				const status = e(c.status) + (c.resolved_version ? ' ' + e(c.resolved_version) : '');
				html += '<tr>' + cell(e(fmtDate(c.latest_report)), fmtTime(c.latest_report) + ' UTC', 'latest_report-text') +
					cell('<a href="' + makeLink('/crashes', Object.assign({}, keep, { game: c.id_game, page: undefined })) + '">' + e(c.game_title || c.id_game) + '</a>',
						c.id_game, 'game') +
					cell('<a href="' + makeLink('/crashes/' + c.id_crash, {}) + '">' + crashLabel(c) + '</a>' +
						(c.user_note ? ' <span class="muted">[note]</span>' : ''), c.user_note ? 'Note: ' + c.user_note : '', 'message') +
					hitsCell(c) +
					cell(formatNumber(c.messages), '', 'messages') +
					cell(Number(c.other_games) ? '<a href="' + makeLink('/crashes', { status: 'any', location: c.location }) + '">' +
						formatNumber(c.other_games) + '</a>' : '', '', 'other') +
					cell(e(c.latest_version), '', 'version') +
					cell(e(fmtDate(c.first_report)), '', 'first') +
					cell(status, c.resolve_note || '', 'status') + '</tr>';
			}
			html += '</table>';
		}
		const paging = [];
		if (page > 1)
			paging.push('<a href="' + makeLink('/crashes', Object.assign({}, keep, { page: page - 1 })) + '">&laquo; Previous</a>');
		if (result.rows.length > CRASH_PAGE_SIZE)
			paging.push('<a href="' + makeLink('/crashes', Object.assign({}, keep, { page: page + 1 })) + '">Next &raquo;</a>');
		html += '<p>' + paging.join(' &nbsp; ') + '</p>';
		html += '<p class="muted">Also as JSON: /api/v1/crashes. Resolve or ignore groups with POST /api/v1/crashes/resolve (API.md).</p>';
		renderPage(res, 'Crashes', html, 'crashes');
	}
	catch (err)
	{
		fail(res, err);
	}
}

async function crash_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const id = parseInt(req.params.id_crash, 10);
		if (!(id > 0))
			return notFound(res);
		const before = parseInt(String(req.query.before || ''), 10) || 0;
		const c = await crashes.get(id);
		if (!c)
			return notFound(res);
		const [msgs, others, rows] = await Promise.all([
			crashes.messages(id, 20),
			crashes.list({ status: 'any', location: c.location, order: 'hits', limit: 21 }),
			reports.getCrashReports(id, before > 0 ? before : 0),
		]);

		let html = '<p>Game: <a href="' + makeLink('/crashes', { game: c.id_game, status: 'any' }) + '">' + e(c.game_title || c.id_game) + '</a> (' +
			e(c.id_game) + ') &middot; <a href="' + makeLink('/logs/game/' + encodeURIComponent(c.id_game), {}) + '">all its log messages</a></p>';
		let status = 'Status: <b>' + e(c.status) + '</b>';
		if (c.resolved_version)
			status += ' at ' + e(c.resolved_version);
		if (c.resolve_note)
			status += ' (' + e(c.resolve_note) + ')';
		html += '<p>' + status + '. ' + formatNumber(c.hits) + ' hits' +
			(Number(c.hits_modified) ? ', ' + formatNumber(c.hits_modified) + ' of them from a modified disc image' : '') +
			', from ' + e(fmtTime(c.first_report)) + ' to ' + e(fmtTime(c.latest_report)) + ' UTC; latest version ' + e(c.latest_version) +
			'. Crash group #' + id + '.</p>';
		if (c.user_note)
			html += '<p>Note for players (since ' + e(fmtTime(c.user_note_at)) + ' UTC): <b>' + e(c.user_note) + '</b></p>';

		const otherRows = others.rows.filter(o => o.id_crash != id);
		if (otherRows.length)
		{
			html += '<h3>Same crash point in other games</h3><table class="reports-table stats-table"><tr><th>Game</th><th>Hits</th><th>Latest</th><th>Status</th></tr>';
			for (const o of otherRows.slice(0, 20))
				html += '<tr>' + cell('<a href="' + makeLink('/crashes/' + o.id_crash, {}) + '">' + e(o.game_title || o.id_game) + '</a>', o.id_game, 'game') +
					hitsCell(o) + cell(e(fmtDate(o.latest_report)), '', 'latest_report-text') + cell(e(o.status), '', 'status') + '</tr>';
			html += '</table>';
			if (others.total - 1 > 20)
				html += '<p><a href="' + makeLink('/crashes', { status: 'any', location: c.location }) + '">All ' +
					formatNumber(others.total - 1) + ' other games</a></p>';
		}

		html += '<h3>Stack texts (' + formatNumber(c.messages) + ')</h3>';
		if (Number(c.messages) > msgs.length)
			html += '<p>The ' + msgs.length + ' with the most hits.</p>';
		for (const m of msgs)
		{
			html += '<p><a href="' + makeLink('/logs/message/' + m.id_msg, {}) + '">Message #' + m.id_msg + '</a>: ' + formatNumber(m.hits || 0) +
				' hits, latest ' + e(fmtTime(m.latest_report)) + (m.status != 'new' ? ' [' + e(m.status) + ']' : '') + '</p>' +
				'<pre class="message-full" style="max-height: 24ex">' + e(m.formatted_message) + '</pre>';
		}

		html += '<h3>Reports</h3><p>Individual reports of all these texts (stored since 2026-11-12, the newest ' + reports.REPORTS_PER_MESSAGE +
			' per text). Hover a cell for details.</p>';
		if (rows.length)
		{
			// The newest report with a module list: its modules in full.
			const withModules = rows.find(r => r.modules);
			if (withModules)
			{
				html += '<p>Loaded modules in the newest report that lists them (' + e(fmtTime(withModules.reported_at)) + ' UTC, ' + e(withModules.version) +
					', <a href="' + makeLink('/logs/message/' + withModules.id_msg, {}) + '">#' + withModules.id_msg + '</a>). Each report\'s PC and RA as ' +
					'module+offset are in the "Crash at" column, its modules in the tooltip.</p>' + modulesTable(modulesLib.fromColumn(withModules.modules) || [], withModules.first_line);
			}
			html += '<table id="reporting-logs-table" class="reports-table"><tr><th>Time (UTC)</th><th>Version</th>' + REPORT_HEADERS + MODULES_HEADER + '<th>Text</th></tr>';
			for (const r of rows)
			{
				html += '<tr>' + cell(e(fmtTime(r.reported_at)), '', 'latest_report-text') +
					cell('<a href="' + makeLink('/logs/version/' + encodeURIComponent(r.version || ''), {}) + '">' + e(r.version) + '</a>', '', 'version') +
					reportCells(r).join('') + modulesCell(r, r.first_line) +
					cell('<a href="' + makeLink('/logs/message/' + r.id_msg, {}) + '">#' + r.id_msg + '</a>', '', 'message') + '</tr>';
			}
			html += '</table>';
		}
		else
			html += '<p>None stored.</p>';
		if (rows.length >= reports.PAGE_SIZE)
			html += '<p><a href="' + makeLink(req.path, { before: rows[rows.length - 1].id_report }) + '">Older &raquo;</a></p>';
		renderPage(res, 'Crash: ' + String(c.crash_types || c.crash_type).split(',').join(' / ') + ' @ ' + c.location + ' - ' + (c.game_title || c.id_game), html, 'crashes');
	}
	catch (err)
	{
		fail(res, err);
	}
}

// ?min_version=1.20.4 or v1.20.4 (dev builds after it, like v1.20.4-605-g..., count as newer).
function parseMinVersion(raw)
{
	if (typeof raw != 'string' || raw.trim() === '')
		return { value: 0, invalid: false };
	let title = raw.trim().substr(0, 32);
	if (!title.startsWith('v'))
		title = 'v' + title;
	const value = lookups.calcVersionValue(title);
	return value ? { value, title } : { value: 0, invalid: true };
}

// ?max_version=v2.0.1: up to that version.  A release without a dev-build suffix also covers its dev builds (v2.0.1-123-g...),
// so min_version = max_version = v2.0.1 means "v2.0.1 and builds made after it".
function parseMaxVersion(raw)
{
	const parsed = parseMinVersion(raw);
	if (parsed.value && !/-\d+/.test(parsed.title))
		parsed.value += 9999;
	return parsed;
}

// HTML text for a version range from parse{Min,Max}Version titles (either may be missing).
function versionRangeText(min_version, max_version)
{
	if (min_version && max_version && min_version == max_version)
		return escape_html(min_version) + ' (and its dev builds)';
	if (min_version && max_version)
		return escape_html(min_version) + ' to ' + escape_html(max_version);
	if (min_version)
		return escape_html(min_version) + ' or newer';
	return escape_html(max_version) + ' or older';
}

// GET form for a version range; hidden carries other filters to keep (status, text).
function versionForm(path, hidden, min_version, max_version)
{
	let html = '<form method="get" action="' + escape_html(path) + '" class="version-filter">Versions from ' +
		'<input type="text" name="min_version" placeholder="v1.20.4" size="12" value="' + escape_html(min_version || '') + '"> to ' +
		'<input type="text" name="max_version" placeholder="newest" size="12" value="' + escape_html(max_version || '') + '"> ';
	for (const k in hidden)
	{
		if (hidden[k] !== undefined && hidden[k] !== null && hidden[k] !== '')
			html += '<input type="hidden" name="' + escape_html(k) + '" value="' + escape_html(String(hidden[k])) + '">';
	}
	html += '<button type="submit">Apply</button>';
	if (min_version || max_version)
		html += ' <a href="' + makeLink(path, hidden) + '">All versions</a>';
	return html + ' <small>(a release like v2.0.1 includes its dev builds; same version in both = just that one)</small></form>';
}

function formatNumber(n)
{
	if (n === null || n === undefined)
		return '';
	return Number(n).toLocaleString('en-US');
}

// path + query string from the non-empty values of params.  The result is HTML-escaped, ready for an href.
function makeLink(path, params)
{
	const parts = [];
	for (const k in params)
	{
		if (params[k] !== undefined && params[k] !== null && params[k] !== '')
			parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
	}
	return escape_html(path + (parts.length ? '?' + parts.join('&') : ''));
}

function escape_html(text)
{
	return text.replace(/&/g, '&amp;').
		replace(/</g, '&lt;').
		replace(/"/g, '&quot;').
		replace(/'/g, '&#039;');
}

const GPU_PAGE_SIZE = 100;
const GPU_SINCE = { any: 'Seen any time', '30': 'Seen in the last 30 days', '90': 'Last 90 days', '365': 'Last year' };
const GPU_ORDERS = {
	last_seen: 'Last seen first', compat: 'Most compat reports', messages: 'Most open message hits', crashes: 'Most open crash groups',
	drivers: 'Most driver versions', model: 'Name',
};

function namedCounts(list, n)
{
	return list.slice(0, n).map(x => e(x.name) + ' <span class="muted">' + formatNumber(x.count) + '</span>').join(', ');
}

function gpuDevices(m, n)
{
	if (m.devices.length)
		return namedCounts(m.devices, n);
	if (m.cpus.length)
		return '<span title="Guessed from the CPU string (device_model is only sent by newer builds)">~ ' + namedCounts(m.cpus, n) + '</span>';
	return '';
}

function gpuStatusLine(st)
{
	return 'Statistics from ' + e(fmtTime(st.built)) + ' UTC (refreshed every 30 minutes)' +
		(st.messages_built ? '; open message counts from ' + e(fmtTime(st.messages_built)) + ' UTC (every 6 hours)' : '; open message counts are still being computed') + '.';
}

async function gpus_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const q = req.query;
		const st = gpus.status();
		if (!st.ready)
		{
			renderPage(res, 'GPUs', '<p>The GPU statistics are being computed (this takes a minute after a restart). Try again shortly.</p>', 'gpus');
			return;
		}
		const facets = gpus.facets();
		const f = {
			vendor: facets.vendors.includes(q.vendor) ? q.vendor : undefined,
			platform: facets.platforms.includes(q.platform) ? q.platform : undefined,
			api: facets.apis.includes(q.api) ? q.api : undefined,
			text: q.text ? String(q.text).substr(0, 64) : undefined,
			since: q.since in GPU_SINCE && q.since != 'any' ? q.since : undefined,
			order: q.order in GPU_ORDERS ? q.order : 'last_seen',
			min_version: undefined,
		};
		const minVersion = parseMinVersion(q.min_version);
		if (minVersion.value)
			f.min_version = minVersion.title;
		const page = Math.max(1, Math.min(1000, parseInt(String(q.page || '1'), 10) || 1));
		const result = gpus.list({
			vendor: f.vendor, platform: f.platform, api: f.api, text: f.text, min_value: minVersion.value, order: f.order,
			since: f.since ? new Date(Date.now() - Number(f.since) * 86400000) : undefined,
			limit: GPU_PAGE_SIZE, offset: (page - 1) * GPU_PAGE_SIZE,
		});
		const keep = Object.assign({}, f, { order: f.order == 'last_seen' ? undefined : f.order });
		const opts = (list, all) => Object.assign({ '': all }, Object.fromEntries(list.map(x => [x, x])));

		let html = '<p>Every GPU model seen in compatibility reports and log messages. The app reports a GPU string per driver build; these are ' +
			'grouped into models (Adreno 506, Mali-G52, GeForce GTX 1050...). Devices come from device_model where newer builds send it, ' +
			'otherwise (marked ~) from the CPU string, which on Android often names the board or SoC.</p>';
		html += '<form method="get" action="/gpus" class="version-filter">' +
			'<input type="text" name="text" placeholder="Name contains" size="14" style="width: 9em" value="' + e(f.text || '') + '"> ' +
			selectHtml('vendor', opts(facets.vendors, 'All vendors'), f.vendor || '') + ' ' +
			selectHtml('platform', opts(facets.platforms, 'All platforms'), f.platform || '') + ' ' +
			selectHtml('api', opts(facets.apis, 'All APIs'), f.api || '') + ' ' +
			selectHtml('since', GPU_SINCE, f.since || 'any') + ' ' +
			selectHtml('order', GPU_ORDERS, f.order) + ' ' +
			'seen from version <input type="text" name="min_version" placeholder="v1.20.0" size="10" style="width: 7em" value="' + e(f.min_version || '') + '"> ' +
			'<button type="submit">Apply</button></form>';
		if (minVersion.invalid)
			html += '<p>Ignored the version filter: not a version like v1.20.4.</p>';

		const first = (page - 1) * GPU_PAGE_SIZE + 1;
		html += '<p>' + formatNumber(result.total) + ' GPU models' +
			(result.rows.length ? '; showing ' + formatNumber(first) + '-' + formatNumber(first + result.rows.length - 1) : '') + '.</p>';
		if (result.rows.length)
		{
			html += '<table id="reporting-logs-table" class="reports-table"><tr><th>GPU</th><th>Vendor</th><th>Platforms</th>' +
				'<th title="Compatibility reports from this GPU">Compat</th><th title="Open log messages reported from this GPU, and their hits">Open messages</th>' +
				'<th title="Open crash groups with a report from this GPU">Crashes</th><th title="Distinct driver versions; hover a number for the most recently seen one">Drivers</th>' +
				'<th>Last seen</th><th>Devices</th><th title="Newest PPSSPP version seen with this GPU">Newest version</th></tr>';
			for (const m of result.rows)
			{
				const d0 = m.drivers[0];
				html += '<tr>' + cell('<a href="' + makeLink('/gpus/' + m.id, {}) + '">' + e(m.model) + '</a>', m.apis.map(a => a.name).join(', '), 'message') +
					cell(e(m.vendor), '', 'vendor') +
					cell(namedCounts(m.platforms, 3), '', 'platform') +
					cell(m.compat ? formatNumber(m.compat) : '', m.compat_last ? 'Latest ' + fmtTime(m.compat_last) + ' UTC' : '', 'compat') +
					cell(m.open_messages === null ? '?' : m.open_messages ? formatNumber(m.open_messages) + ' <span class="muted">(' + formatNumber(m.open_hits) + ' hits)</span>' : '', '', 'messages') +
					cell(m.open_crashes ? formatNumber(m.open_crashes) : '', '', 'crashes') +
					cell(formatNumber(m.driver_count), d0 ? 'Most recently seen: ' + (d0.api ? d0.api + ' ' : '') + d0.driver : '', 'drivers') +
					cell(e(fmtDate(m.last_seen)), fmtTime(m.last_seen) + ' UTC', 'latest_report-text') +
					cell(gpuDevices(m, 3), '', 'devices') +
					cell(e(m.newest_version), '', 'version') + '</tr>';
			}
			html += '</table>';
		}
		const paging = [];
		if (page > 1)
			paging.push('<a href="' + makeLink('/gpus', Object.assign({}, keep, { page: page - 1 })) + '">&laquo; Previous</a>');
		if (first + result.rows.length - 1 < result.total)
			paging.push('<a href="' + makeLink('/gpus', Object.assign({}, keep, { page: page + 1 })) + '">Next &raquo;</a>');
		html += '<p>' + paging.join(' &nbsp; ') + '</p>';
		html += '<p class="muted">' + gpuStatusLine(st) + ' Also as JSON: /api/v1/gpus.</p>';
		renderPage(res, 'GPUs', html, 'gpus');
	}
	catch (err)
	{
		fail(res, err);
	}
}

async function gpu_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const id = parseInt(req.params.id, 10);
		if (!(id > 0))
			return notFound(res);
		const st = gpus.status();
		if (!st.ready)
		{
			renderPage(res, 'GPU', '<p>The GPU statistics are being computed (this takes a minute after a restart). Try again shortly.</p>', 'gpus');
			return;
		}
		const m = gpus.get(id);
		if (!m)
			return notFound(res);
		const exts = await gpus.extensions(id);

		let html = '<p>Vendor <b>' + e(m.vendor) + '</b> &middot; APIs ' + namedCounts(m.apis, 10) + ' &middot; ' + formatNumber(m.gpu_rows) +
			' distinct GPU strings &middot; last seen ' + e(fmtTime(m.last_seen)) + ' UTC &middot; newest PPSSPP version ' + e(m.newest_version || '?') + '</p>';
		html += '<p>Platforms: ' + (namedCounts(m.platforms, 10) || 'none') + (m.os.length ? ' &middot; OS: ' + namedCounts(m.os, 6) : '') + '</p>';

		html += '<h3>Compatibility reports</h3>';
		if (m.compat)
			html += '<p>' + formatNumber(m.compat) + ' reports, ' + e(fmtDate(m.compat_first)) + ' to ' + e(fmtDate(m.compat_last)) + '. Ratings: ' +
				m.ratings.map(r => e(r.name) + ' ' + Math.round(100 * r.count / m.compat) + '%').join(', ') + '</p>';
		else
			html += '<p>None.</p>';

		html += '<h3>Open log messages</h3>';
		if (m.message_kinds === null)
			html += '<p>Still being computed.</p>';
		else if (!m.message_kinds.length)
			html += '<p>None.</p>';
		else
		{
			html += '<p>' + formatNumber(m.open_messages) + ' open messages with ' + formatNumber(m.open_hits) +
				' hits. The kinds with the most hits from this GPU (counts are messages that were reported from it at least once):</p>' +
				'<table class="reports-table stats-table"><tr><th>Kind</th><th>Open messages</th><th>Hits</th></tr>';
			for (const k of m.message_kinds)
				html += '<tr>' + cell('<a href="' + makeLink('/logs/kind/' + k.id_msg_kind, {}) + '">' + e(String(k.message).substr(0, 120)) + '</a>', '', 'message') +
					cell(formatNumber(k.open), '', 'messages') + cell(formatNumber(k.hits), '', 'hits') + '</tr>';
			html += '</table>';
		}

		if (m.crash_ids.length)
		{
			html += '<h3>Open crash groups (' + formatNumber(m.crash_ids.length) + ')</h3><p>' +
				m.crash_ids.slice(0, 100).sort((a, b) => b - a).map(c => '<a href="' + makeLink('/crashes/' + c, {}) + '">#' + c + '</a>').join(' ') + '</p>';
		}

		html += '<h3>Devices</h3>';
		if (m.devices.length)
			html += '<p>From device_model (newer builds): ' + namedCounts(m.devices, 20) + '</p>';
		if (m.cpus.length)
			html += '<p>CPU strings in compat reports (on Android often the board or SoC): ' + namedCounts(m.cpus, 20) + '</p>';
		if (!m.devices.length && !m.cpus.length)
			html += '<p>None known.</p>';

		html += '<h3>Driver versions (' + formatNumber(m.drivers.length) + ')</h3>' +
			'<table class="reports-table stats-table"><tr><th>API</th><th>Driver</th><th>Compat reports</th><th>Last seen</th><th title="Distinct GPU strings">Strings</th></tr>';
		for (const d of m.drivers.slice(0, 200))
			html += '<tr>' + cell(e(d.api || '?'), '', 'api') + cell(e(d.driver), '', 'message') + cell(d.compat ? formatNumber(d.compat) : '', '', 'compat') +
				cell(e(fmtDate(d.last)), '', 'latest_report-text') + cell(formatNumber(d.gpu_rows), '', 'rows') + '</tr>';
		html += '</table>';
		if (m.drivers.length > 200)
			html += '<p>The 200 most recently seen of ' + formatNumber(m.drivers.length) + '.</p>';

		if (exts.length)
		{
			html += '<h3>Extensions</h3>';
			for (const x of exts)
				html += '<details><summary>' + e(x.api) + ' ' + e(x.driver) + ': ' + formatNumber(x.names.length) + ' extensions</summary>' +
					'<pre class="message-full" style="max-height: 40ex">' + e(x.names.join('\n')) + '</pre></details>';
		}
		html += '<p class="muted">' + gpuStatusLine(st) + ' GPU model #' + id + '. Also as JSON: /api/v1/gpus/' + id + '.</p>';
		renderPage(res, m.model + ' (' + m.vendor + ')', html, 'gpus');
	}
	catch (err)
	{
		fail(res, err);
	}
}

// Ad hoc relay server monitor (lib/adhoc.js).  "Ad hoc" in the header menu.
const ADHOC_STATUS = {
	up: ['#3c3', 'Up: both ports answer'],
	partial: ['#db3', 'Partly up: only one of the two ports answers'],
	down: ['#d33', 'Down: no answer (or DNS failed)'],
	unknown: ['#888', 'Not checked yet'],
};

function adhocDot(status)
{
	const [color, title] = ADHOC_STATUS[status] || ADHOC_STATUS.unknown;
	return '<span title="' + e(title) + '" style="color: ' + color + '; font-size: 140%;">&#9679;</span>';
}

// "Up now" when the ad hoc port answered at the latest check, else when it last did, else "never since <oldest check we have>".
function adhocLastUp(srv, short)
{
	if (srv.status == 'unknown')
		return '';
	const when = d => e(short ? fmtTime(d).substr(0, 16) : fmtTime(d) + ' UTC');
	if (srv.adhoc_ms !== null)
		return 'Up now';
	if (srv.last_up)
		return '<span class="muted">' + when(srv.last_up) + '</span>';
	return '<span class="muted">never' + (srv.first_check ? ' (checked since ' + when(srv.first_check) + ')' : '') + '</span>';
}

function fmtMs(ms)
{
	return ms === null || ms === undefined ? '' : Math.round(Number(ms)) + ' ms';
}

function fmtPct(p)
{
	return p === null || p === undefined ? '' : (p >= 99.95 ? '100' : Number(p).toFixed(1)) + '%';
}

function adhocLinks(srv)
{
	const links = [];
	const safeUrl = u => typeof u == 'string' && /^https?:\/\//i.test(u);
	if (safeUrl(srv.discord))
		links.push('<a href="' + e(srv.discord) + '" rel="nofollow noopener">Discord</a>');
	if (safeUrl(srv.web))
		links.push('<a href="' + e(srv.web) + '" rel="nofollow noopener">Web</a>');
	if (safeUrl(srv.status_web) && srv.status_web != srv.web)
		links.push('<a href="' + e(srv.status_web) + '" rel="nofollow noopener">Status</a>');
	return links.join(' &middot; ');
}

async function adhoc_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const st = await adhoc.status();
		const counts = { up: 0, partial: 0, down: 0, unknown: 0 };
		for (const srv of st.servers)
			counts[srv.status]++;
		const lastCheck = st.servers.reduce((m, srv) => srv.checked_at && (!m || srv.checked_at > m) ? srv.checked_at : m, null);
		let html = '<p><b><a href="/adhoc/games">Games being played</a></b> on these servers.</p>' +
			'<p>The relay servers in PPSSPP\'s ad hoc server list (<a href="https://metadata.ppsspp.org/adhoc-servers.json">adhoc-servers.json</a>), ' +
			'checked every ' + (adhoc.CHECK_INTERVAL / 60000) + ' minutes from this server (Sweden): a TCP connect to port ' + adhoc.PORTS.adhoc +
			' (ad hoc server, login) and ' + adhoc.PORTS.relay + ' (relay data). Uptime counts the ' + adhoc.PORTS.adhoc + ' answers. Ping times (from Sweden, so only a rough guide) are on each server\'s page. Players come from each server\'s status file, where it has one.</p>';
		html += '<p>' + st.servers.length + ' servers: ' + [
			adhocDot('up') + ' ' + counts.up + ' up', adhocDot('partial') + ' ' + counts.partial + ' partly up', adhocDot('down') + ' ' + counts.down + ' down',
		].concat(counts.unknown ? [adhocDot('unknown') + ' ' + counts.unknown + ' not checked yet'] : []).join(', ') +
			'. Last check: ' + (lastCheck ? e(fmtTime(lastCheck)) + ' UTC' : 'none yet (the first runs 30 seconds after a restart)') +
			(st.running ? ' (a check is running now)' : '') + '.</p>';
		if (st.error)
			html += '<p><b>Couldn\'t read the server list:</b> ' + e(st.error) + '</p>';
		if (st.lastRun && st.lastRun.error)
			html += '<p><b>The last check failed:</b> ' + e(st.lastRun.error) + '</p>';
		html += '<table id="reporting-logs-table" class="reports-table stats-table"><tr><th></th><th>Server</th><th>Location</th><th>Host</th>' +
			'<th title="From the server\'s status file at the last check">Players</th>' +
			'<th title="Share of checks where port ' + adhoc.PORTS.adhoc + ' answered">24 h</th><th>7 days</th>' +
			'<th title="The last check where port ' + adhoc.PORTS.adhoc + ' answered">Last up</th><th>Links</th><th>Description</th></tr>';
		for (const srv of st.servers)
		{
			const pingTitle = ['Connect time from Sweden:',
				srv.adhoc_ms !== null ? adhoc.PORTS.adhoc + ': ' + fmtMs(srv.adhoc_ms) : adhoc.PORTS.adhoc + ': no answer',
				srv.relay_ms !== null ? adhoc.PORTS.relay + ': ' + fmtMs(srv.relay_ms) : adhoc.PORTS.relay + ': no answer',
				srv.avg_ms_24h !== null ? '24 h average: ' + srv.avg_ms_24h + ' ms' : '',
				srv.error ? 'Error: ' + srv.error : '',
			].filter(Boolean).join('\n');
			const lastUp = adhocLastUp(srv, true);
			html += '<tr>' + cell(adhocDot(srv.status), (srv.checked_at ? 'Checked ' + fmtTime(srv.checked_at) + ' UTC\n' : '') + pingTitle) +
				cell('<a href="/adhoc/' + encodeURIComponent(srv.host) + '">' + e(srv.name) + '</a>', '') +
				cell(e((srv.flag ? srv.flag + ' ' : '') + (srv.location || '')), '') +
				cell(e(srv.host) + (srv.ip && srv.ip != srv.host ? '<br><span class="muted">' + e(srv.ip) + '</span>' : ''), '') +
				cell(srv.players === null ? '' : formatNumber(srv.players), '') +
				cell(fmtPct(srv.uptime_24h), '') +
				cell(fmtPct(srv.uptime_7d), srv.checks_7d + ' checks') +
				cell(lastUp, '') +
				cell(adhocLinks(srv), '') +
				cell(e(srv.description), '') + '</tr>';
		}
		html += '</table>';
		renderPage(res, 'Ad hoc servers', html, 'adhoc');
	}
	catch (err)
	{
		fail(res, err);
	}
}

// IDs of a game group, shortened: "ULUS10391 ULES01213 ULJM05500" (+ "and N more").
function adhocIds(ids, max)
{
	if (!ids || !ids.length)
		return '';
	const shown = ids.slice(0, max || 4).join(' ');
	return e(shown) + (ids.length > (max || 4) ? ' <span class="muted">+' + (ids.length - (max || 4)) + '</span>' : '');
}

function adhocGameLink(g)
{
	return '<a href="/adhoc/games/' + encodeURIComponent(g.key) + '">' + e(g.title) + '</a>';
}

// /adhoc/games: games being played on the ad hoc servers, matched across servers (lib/gamenames.js).  Linked from /adhoc.
async function adhoc_games_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const st = await adhoc.games();
		const nowTotal = st.games.concat(st.unmatched).reduce((n, g) => n + g.players_now, 0);
		let html = '<p><a href="/adhoc">&laquo; Ad hoc servers</a></p>' +
			'<p>Games being played on the servers in PPSSPP\'s ad hoc server list, from each server\'s status file, read every ' +
			(adhoc.CHECK_INTERVAL / 60000) + ' minutes. Servers name games differently (and some only list product IDs), so names and IDs ' +
			'are matched to one game across servers and regions. Peak is the most players at one check in 24 hours; player-hours add up ' +
			'players at each check over 7 days, so short sessions between checks are missed.</p>';
		html += '<p>' + (st.checked_at ? 'Latest check ' + e(fmtTime(st.checked_at)) + ' UTC: ' + formatNumber(nowTotal) + ' players. ' : 'Not checked yet. ') +
			(st.servers_without_data.length ? 'No status file data from ' + st.servers_without_data.length + ' server' +
				(st.servers_without_data.length == 1 ? '' : 's') + ' at that check (no status file, or it didn\'t answer).' : '') + '</p>';
		// Peak and player-hours only once there's a day of data; player-hours say "since" until there's a week.
		const since = st.data_since ? e(fmtTime(st.data_since).substr(0, 16)) + ' UTC' : '';
		const phLabel = st.full_week ? 'Player-hours 7 d' : 'Player-hours since ' + since;
		if (!st.full_day && st.data_since)
			html += '<p class="muted">Collecting since ' + since + ': peak and player-hours show once there are 24 hours of data.</p>';
		html += '<table id="reporting-logs-table" class="reports-table"><tr><th>Game</th><th>Players now</th><th>Servers now</th>' +
			(st.full_day ? '<th title="Most players at one check, last 24 hours">Peak 24 h</th><th title="Players x ' + (adhoc.CHECK_INTERVAL / 60000) +
				' minutes, summed">' + phLabel + '</th>' : '') + '<th>Last seen (UTC)</th><th>IDs</th></tr>';
		for (const g of st.games)
		{
			html += '<tr>' + cell(adhocGameLink(g), '') +
				cell(g.players_now ? formatNumber(g.players_now) : '', '') +
				cell(g.servers_now.map(x => '<a href="/adhoc/' + encodeURIComponent(x.host) + '">' + e(x.server) + '</a> (' + x.players + ')').join(', '), '') +
				(st.full_day ? cell(formatNumber(g.peak_24h), '') + cell(String(g.player_hours_7d), '') : '') +
				cell(g.last_seen ? e(fmtTime(g.last_seen).substr(0, 16)) : '', '') +
				cell(adhocIds(g.ids), (g.ids || []).join(' ')) + '</tr>';
		}
		html += '</table>';
		if (!st.games.length)
			html += '<p>No games seen in the last 7 days yet.</p>';
		if (st.unmatched.length)
		{
			html += '<h3>Names not matched to a game</h3><p>Names a server uses that no game list knows (no product IDs given). ' +
				'They can be mapped in <code>data/adhoc-aliases.json</code>.</p>' +
				'<table class="reports-table"><tr><th>Name</th><th>Players now</th>' + (st.full_day ? '<th>' + phLabel + '</th>' : '') +
				'<th>Last seen (UTC)</th><th>Servers</th></tr>';
			for (const g of st.unmatched)
			{
				html += '<tr>' + cell(adhocGameLink(g), '') + cell(g.players_now ? formatNumber(g.players_now) : '', '') +
					(st.full_day ? cell(String(g.player_hours_7d), '') : '') + cell(g.last_seen ? e(fmtTime(g.last_seen).substr(0, 16)) : '', '') +
					cell(g.names.map(x => e(x.server)).join(', '), '') + '</tr>';
			}
			html += '</table>';
		}
		renderPage(res, 'Ad hoc games', html, 'adhoc');
	}
	catch (err)
	{
		fail(res, err);
	}
}

async function adhoc_game_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const key = String(req.params.key);
		const st = await adhoc.games();
		const g = st.games.concat(st.unmatched).find(x => x.key == key);
		if (!g)
		{
			// Links with another product ID of the game (or a key from before a catalogue change) go to the game's current page.
			const grp = gamenames.groupOf(key);
			if (grp && grp.key !== key && st.games.some(x => x.key == grp.key))
				return res.redirect(301, '/adhoc/games/' + encodeURIComponent(grp.key));
			return notFound(res);
		}
		const history = await adhoc.gameHistory(key);
		const row = (k, v) => '<tr><th style="text-align: left">' + e(k) + '</th><td>' + v + '</td></tr>';
		let html = '<p><a href="/adhoc/games">&laquo; Ad hoc games</a> &middot; <a href="/adhoc">Ad hoc servers</a>' +
			(g.matched && g.ids.length ? ' &middot; <a href="/release/' + encodeURIComponent(g.key) + '">Compatibility reports</a>' : '') + '</p>';
		html += '<table class="reports-table">' +
			row('Players now', formatNumber(g.players_now) + (st.checked_at ? ' <span class="muted">(check at ' + e(fmtTime(st.checked_at)) + ' UTC)</span>' : '')) +
			(st.full_day ? row('Peak, 24 hours', formatNumber(g.peak_24h)) +
				row(st.full_week ? 'Player-hours, 7 days' : 'Player-hours since ' + fmtTime(st.data_since).substr(0, 16) + ' UTC', String(g.player_hours_7d)) :
				row('Peak, player-hours', '<span class="muted">shown once there are 24 hours of data (collecting since ' +
					(st.data_since ? e(fmtTime(st.data_since).substr(0, 16)) + ' UTC' : 'now') + ')</span>')) +
			row('Last seen', g.last_seen ? e(fmtTime(g.last_seen)) + ' UTC' : '') +
			row('Product IDs', g.ids.length ? e(g.ids.join(' ')) : '<span class="muted">none known (matched by name only)</span>') +
			'</table>';
		html += '<h3>Servers now</h3>';
		if (g.servers_now.length)
		{
			html += '<table class="reports-table"><tr><th>Server</th><th>Players</th><th>Rooms</th><th>Listed as</th></tr>';
			for (const x of g.servers_now)
			{
				html += '<tr>' + cell('<a href="/adhoc/' + encodeURIComponent(x.host) + '">' + e(x.server) + '</a>', x.host) +
					cell(formatNumber(x.players), '') + cell(formatNumber(x.rooms), '') + cell(e(x.name), '') + '</tr>';
			}
			html += '</table><p class="muted">Room and player names are on each server\'s page.</p>';
		}
		else
			html += '<p>Not being played at the latest check.</p>';
		html += '<h3>Names used, last 7 days</h3><ul>' +
			g.names.map(x => '<li><a href="/adhoc/' + encodeURIComponent(x.host) + '">' + e(x.server) + '</a>: ' + x.names.map(n => e(n)).join(', ') + '</li>').join('') + '</ul>';
		html += '<h3>Last 24 hours</h3>';
		if (history.length)
		{
			// Compact: peak and low over the checks, players per hour as a small bar chart, and each server's 24-hour peak.
			const byTime = new Map();
			const serverPeak = new Map();
			const nameOf = new Map(g.names.map(x => [x.host, x.server]));
			for (const h of history)
			{
				const t = h.checked_at.getTime();
				byTime.set(t, (byTime.get(t) || 0) + h.players);
				serverPeak.set(h.host, Math.max(serverPeak.get(h.host) || 0, h.players));
			}
			const checks = [...byTime].sort((a, b) => a[0] - b[0]);
			const peak = checks.reduce((m, c) => c[1] > m[1] ? c : m);
			const low = checks.reduce((m, c) => c[1] < m[1] ? c : m);
			const hhmm = t => fmtTime(new Date(t)).substr(11, 5);
			html += '<p>Peak <strong>' + formatNumber(peak[1]) + '</strong> at ' + hhmm(peak[0]) + ' UTC &middot; low ' + formatNumber(low[1]) +
				' at ' + hhmm(low[0]) + ' UTC <span class="muted">(' + checks.length + ' checks with players)</span></p>';
			// Hourly peaks, oldest left; empty hours stay empty.
			const hourMs = 3600000, end = Math.floor(Date.now() / hourMs) * hourMs;
			const hours = [];
			for (let i = 23; i >= 0; i--)
				hours.push({ start: end - i * hourMs, peak: 0 });
			for (const [t, n] of checks)
			{
				const slot = hours.find(x => t >= x.start && t < x.start + hourMs);
				if (slot)
					slot.peak = Math.max(slot.peak, n);
			}
			const W = 12, H = 40, top = Math.max(1, ...hours.map(x => x.peak));
			html += '<svg width="' + (W * 24) + '" height="' + (H + 14) + '" role="img" aria-label="Players per hour, last 24 hours" style="display:block;margin:4px 0 8px">' +
				hours.map((x, i) =>
				{
					const bh = x.peak ? Math.max(2, Math.round(x.peak * H / top)) : 0;
					return '<rect x="' + (i * W + 1) + '" y="' + (H - bh) + '" width="' + (W - 2) + '" height="' + bh + '" fill="#33b5e5"><title>' +
						hhmm(x.start) + ' UTC: ' + (x.peak ? 'peak ' + x.peak : 'nobody') + '</title></rect>';
				}).join('') +
				'<text x="0" y="' + (H + 12) + '" font-size="10" fill="#888">' + hhmm(hours[0].start) + '</text>' +
				'<text x="' + (W * 24) + '" y="' + (H + 12) + '" font-size="10" fill="#888" text-anchor="end">' + hhmm(hours[23].start) + ' UTC</text></svg>';
			const servers = [...serverPeak].sort((a, b) => b[1] - a[1]);
			html += '<p>Busiest servers (24-hour peak): ' + servers.map(([host, n]) =>
				'<a href="/adhoc/' + encodeURIComponent(host) + '">' + e(nameOf.get(host) || host) + '</a> ' + formatNumber(n)).join(' &middot; ') + '</p>';
		}
		else
			html += '<p>Not played in the last 24 hours.</p>';
		renderPage(res, g.title + ' - ad hoc', html, 'adhoc');
	}
	catch (err)
	{
		fail(res, err);
	}
}

async function adhoc_server_page(req, res)
{
	try
	{
		res.setHeader('Content-Type', 'text/html; charset=utf-8');
		const st = await adhoc.status();
		const host = String(req.params.host).toLowerCase();
		const srv = st.servers.find(x => x.host.toLowerCase() == host);
		const listed = adhoc.findServer(host);
		if (!srv || !listed)
			return notFound(res);
		const [status, daily] = await Promise.all([adhoc.getStatus(listed), adhoc.dailyPlayers(srv.host)]);

		let html = '<p><a href="/adhoc">&laquo; All ad hoc servers</a></p>';
		const row = (k, v) => v ? '<tr><th style="text-align: left;">' + k + '</th><td>' + v + '</td></tr>' : '';
		html += '<table class="reports-table stats-table">' +
			row('Status', adhocDot(srv.status) + ' ' + e((ADHOC_STATUS[srv.status] || ADHOC_STATUS.unknown)[1]) +
				(srv.checked_at ? ' <span class="muted">(checked ' + e(fmtTime(srv.checked_at)) + ' UTC)</span>' : '')) +
			row('Host', e(srv.host)) +
			row('IP', e(srv.ip || '') + (srv.listed_ip && srv.listed_ip != srv.ip ? ' <span class="muted">(the list says ' + e(srv.listed_ip) + ')</span>' : '')) +
			row('Location', e((srv.flag ? srv.flag + ' ' : '') + (srv.location || ''))) +
			row('Description', e(srv.description)) +
			row('Mode', e(srv.data_mode)) +
			row('Ping from Sweden', srv.adhoc_ms !== null || srv.relay_ms !== null ?
				'port ' + adhoc.PORTS.adhoc + ': ' + (srv.adhoc_ms !== null ? fmtMs(srv.adhoc_ms) : 'no answer') + ', port ' + adhoc.PORTS.relay + ': ' +
				(srv.relay_ms !== null ? fmtMs(srv.relay_ms) : 'no answer') + (srv.avg_ms_24h !== null ? ' (24 h average ' + srv.avg_ms_24h + ' ms)' : '') : '') +
			row('Last error', e(srv.error)) +
			row('Uptime', srv.uptime_24h !== null ? fmtPct(srv.uptime_24h) + ' (24 h), ' + fmtPct(srv.uptime_7d) + ' (7 days, ' + srv.checks_7d + ' checks)' : '') +
			row('Last up', adhocLastUp(srv, false)) +
			row('Links', adhocLinks(srv)) +
			row('Status file', srv.status_url ? '<a href="' + e(srv.status_url) + '" rel="nofollow noopener">' + e(srv.status_url) + '</a>' : '') +
			'</table>';

		html += '<h3>Players now</h3>';
		if (!status)
			html += '<p class="muted">This server has no status file in the list.</p>';
		else if (status.error)
			html += '<p>Couldn\'t read the status file: ' + e(status.error) + '</p>';
		else
		{
			const peak7 = daily.length ? Math.max(...daily.map(d => d.peak)) : null;
			html += '<p>' + formatNumber(status.players) + ' players in ' + status.games.length + ' games' +
				(peak7 !== null ? ' (7-day peak: ' + formatNumber(peak7) + ')' : '') + ' <span class="muted">(read ' +
				e(fmtTime(status.fetched_at)) + ' UTC; refreshed at most once a minute)</span></p>';
			if (status.games.length)
			{
				html += '<table class="reports-table stats-table"><tr><th>Game</th><th>Players</th><th>Groups (rooms) and players</th></tr>';
				for (const g of status.games)
				{
					const groups = g.groups.map(gr =>
						'<b>' + (gr.name === '' || gr.name == 'Groupless' ? '<span class="muted">(no group)</span>' : e(gr.name)) + '</b> (' + gr.usercount + ')' +
						(gr.users.length ? ': ' + gr.users.map(e).join(', ') : ''));
					html += '<tr>' + cell(e(g.name) + (g.ids.length ? '<br><span class="muted">' + g.ids.map(e).join(' ') + '</span>' : ''), '') +
						cell(formatNumber(g.usercount), '') + cell(groups.join('<br>'), '') + '</tr>';
				}
				html += '</table>';
			}
		}

		if (daily.length)
		{
			const today = new Date().toISOString().slice(0, 10);
			html += '<h3>Players per day</h3><p class="muted">Days in UTC, from the status file read at each check (every ' + (adhoc.CHECK_INTERVAL / 60000) +
				' minutes). Checks where it couldn\'t be read don\'t count. Last 7 days.</p>';
			html += '<table class="reports-table stats-table"><tr><th>Day</th><th>Peak</th><th>Low</th><th title="Checks with a player count">Checks</th></tr>';
			for (const d of daily)
				html += '<tr>' + cell(e(d.day) + (d.day == today ? ' <span class="muted">(so far)</span>' : ''), '') + cell(formatNumber(d.peak), '') +
					cell(formatNumber(d.low), '') + cell(formatNumber(d.checks), '') + '</tr>';
			html += '</table>';
		}

		renderPage(res, srv.name + ' - ad hoc server', html, 'adhoc');
	}
	catch (err)
	{
		fail(res, err);
	}
}
