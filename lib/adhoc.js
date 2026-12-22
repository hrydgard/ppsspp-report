'use strict';

const dns = require('dns').promises;
const fs = require('fs/promises');
const net = require('net');
const pool = require('./db');
const gamenames = require('./gamenames');

// Ad hoc relay server monitor (/adhoc, "Ad hoc" in the header menu).  Every 15 minutes, every server in PPSSPP's server list (the same
// adhoc-servers.json the app downloads) is checked from here: DNS lookup (IPv4, like the app), then a TCP connect to the ad hoc
// server port (27312, where players log in) and the relay port (27313, AemuPostoffice game data), closed right away.  No login
// is sent, so no phantom player shows up on the server.  The connect time is one round trip, so it stands in for a ping (from
// main, in Sweden).  Results go to report_adhoc_checks (kept 30 days) for uptime figures.
const CHECK_INTERVAL = 15 * 60 * 1000;
const START_DELAY = 30 * 1000;
const CONNECT_TIMEOUT = 5000;
const KEEP_DAYS = 30;
const PORTS = { adhoc: 27312, relay: 27313 };
const LIST_FILE = process.env.ADHOC_SERVERS_FILE || '/srv/www/ppsspp.org/metadata/adhoc-servers.json';
const LIST_URL = 'https://metadata.ppsspp.org/adhoc-servers.json';
module.exports.PORTS = PORTS;
module.exports.CHECK_INTERVAL = CHECK_INTERVAL;

let servers = [];          // the list as last read
let rawList = null;        // the whole JSON as last read (for the API, which passes it through)
let listSource = null;     // { from: file | url, at: Date, error }
let lastRun = null;        // { started, finished, checked, error }
let running = false;
const statusCache = new Map();   // host -> { at, result }
const STATUS_CACHE_MS = 60 * 1000;
const STATUS_TIMEOUT = 5000;
const STATUS_MAX_BYTES = 2 * 1024 * 1024;

if (!process.env.ADHOC_NO_AUTOLOAD)
{
	const t1 = setTimeout(runChecks, START_DELAY);
	const i1 = setInterval(runChecks, CHECK_INTERVAL);
	pool.onEnd(() => { clearTimeout(t1); clearInterval(i1); });
}

// The server list: the local copy of metadata.ppsspp.org (same machine), else the URL.  Entries without a host are skipped.
async function loadList()
{
	let text;
	try
	{
		text = await fs.readFile(LIST_FILE, 'utf8');
		listSource = { from: LIST_FILE, at: new Date() };
	}
	catch (err)
	{
		const res = await fetch(LIST_URL, { signal: AbortSignal.timeout(10000) });
		if (!res.ok)
			throw new Error('Server list: ' + LIST_URL + ' answered ' + res.status);
		text = await res.text();
		listSource = { from: LIST_URL, at: new Date() };
	}
	const parsed = JSON.parse(text);
	const list = parsed.servers;
	if (!Array.isArray(list))
		throw new Error('Server list has no "servers" array');
	rawList = parsed;
	servers = list.filter(s => s && typeof s.host == 'string' && s.host.trim() !== '').map(s => Object.assign({}, s, { host: s.host.trim() }));
	return servers;
}

// Milliseconds for a TCP connect to ip:port, or an error code (timeout, ECONNREFUSED, ...).
function connectTime(ip, port)
{
	return new Promise(resolve =>
	{
		const start = process.hrtime.bigint();
		const socket = net.connect({ host: ip, port, family: 4 });
		let done = false;
		const finish = (result) =>
		{
			if (done)
				return;
			done = true;
			socket.destroy();
			resolve(result);
		};
		socket.setTimeout(CONNECT_TIMEOUT, () => finish({ error: 'timeout' }));
		socket.once('connect', () => finish({ ms: Number(process.hrtime.bigint() - start) / 1e6 }));
		socket.once('error', err => finish({ error: err.code || err.message }));
	});
}

// The server's status file from the list (status_data_json / status_data_json_2 = JSON, status_xml = the older XML; both list
// games > groups > users), or null when it has none.
function statusUrl(server)
{
	for (const [field, format] of [['status_data_json', 'json'], ['status_data_json_2', 'json'], ['status_xml', 'xml']])
	{
		const url = server[field];
		if (typeof url == 'string' && /^https?:\/\//i.test(url))
			return { url, format };
	}
	return null;
}
module.exports.statusUrl = statusUrl;

function decodeEntities(s)
{
	return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, ent) =>
	{
		const e = ent.toLowerCase();
		if (e[0] == '#')
		{
			const code = e[1] == 'x' ? parseInt(e.substr(2), 16) : parseInt(e.substr(1), 10);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
		}
		return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e];
	});
}

function attrs(text)
{
	const out = {};
	for (const m of String(text).matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g))
		out[m[1]] = decodeEntities(m[3] !== undefined ? m[3] : m[4]);
	return out;
}

// <prometheus usercount="N"><game name usercount><group name usercount><user>name</user>...  (the aemu server's status.xml)
function parseStatusXml(text)
{
	const games = [];
	let total = null, game = null, group = null, user = null;
	for (const m of String(text).matchAll(/<(\/?)(prometheus|game|group|user)\b([^>]*?)(\/?)>|([^<]+)/g))
	{
		if (m[5] !== undefined)
		{
			if (user !== null)
				user += m[5];
			continue;
		}
		const [, close, tag, rest, selfClose] = m;
		if (close)
		{
			if (tag == 'user' && user !== null && group)
				group.users.push(decodeEntities(user).trim());
			if (tag == 'user')
				user = null;
			else if (tag == 'group')
				group = null;
			else if (tag == 'game')
				game = null;
			continue;
		}
		const a = attrs(rest);
		if (tag == 'prometheus')
			total = a.usercount !== undefined ? Number(a.usercount) : null;
		else if (tag == 'game')
		{
			game = { name: a.name || '', ids: [], usercount: Number(a.usercount) || 0, groups: [] };
			games.push(game);
		}
		else if (tag == 'group' && game)
		{
			group = { name: a.name || '', usercount: Number(a.usercount) || 0, users: [] };
			game.groups.push(group);
		}
		else if (tag == 'user' && !selfClose)
			user = '';
		if (selfClose && tag == 'group')
			group = null;
		if (selfClose && tag == 'game')
			game = null;
	}
	return { total, games };
}

// {"games":[{"name","usercount","groups":[{"name","usercount","users":[{"name",...}]}],"game_ids":[...]}]}
function parseStatusJson(text)
{
	const data = JSON.parse(text);
	const list = Array.isArray(data && data.games) ? data.games : [];
	return {
		total: null,
		games: list.map(g => ({
			name: String(g.name || ''),
			ids: Array.isArray(g.game_ids) ? g.game_ids.map(String) : [],
			usercount: Number(g.usercount) || 0,
			groups: (Array.isArray(g.groups) ? g.groups : []).map(gr => ({
				name: String(gr.name || ''),
				usercount: Number(gr.usercount) || 0,
				users: (Array.isArray(gr.users) ? gr.users : []).map(u => String(u && typeof u == 'object' ? u.name || '' : u)),
			})),
		})),
	};
}

// Fetches and normalizes a server's status file: { url, format, players, games: [{ name, ids, usercount, groups: [{ name,
// usercount, users }] }] } sorted by players, or { url, error }.  null when the server has no status file.
async function fetchStatus(server)
{
	const src = statusUrl(server);
	if (!src)
		return null;
	try
	{
		const res = await fetch(src.url, { signal: AbortSignal.timeout(STATUS_TIMEOUT), redirect: 'follow',
			headers: { 'User-Agent': 'PPSSPP report server (ad hoc server monitor)' } });
		if (!res.ok)
			return { url: src.url, format: src.format, error: 'HTTP ' + res.status };
		const buf = Buffer.from(await res.arrayBuffer());
		if (buf.length > STATUS_MAX_BYTES)
			return { url: src.url, format: src.format, error: 'Too large (' + buf.length + ' bytes)' };
		const parsed = src.format == 'xml' ? parseStatusXml(buf.toString('utf8')) : parseStatusJson(buf.toString('utf8'));
		parsed.games.sort((a, b) => b.usercount - a.usercount || a.name.localeCompare(b.name));
		const players = parsed.total !== null && !isNaN(parsed.total) ? parsed.total : parsed.games.reduce((n, g) => n + g.usercount, 0);
		return { url: src.url, format: src.format, players, games: parsed.games };
	}
	catch (err)
	{
		return { url: src.url, format: src.format, error: err.name == 'TimeoutError' ? 'timeout' : (err.cause && err.cause.code) || err.message };
	}
}

// fetchStatus with a one-minute cache (for the server page).
module.exports.getStatus = async function (server)
{
	const key = server.host.toLowerCase();
	const hit = statusCache.get(key);
	if (hit && Date.now() - hit.at < STATUS_CACHE_MS)
		return hit.result;
	const result = await fetchStatus(server);
	if (result)
		result.fetched_at = new Date();
	statusCache.set(key, { at: Date.now(), result });
	return result;
};

async function checkServer(server)
{
	const out = { host: server.host, ip: null, adhoc_ms: null, relay_ms: null, players: null, games: null, error: null };
	const status = fetchStatus(server).then(st =>
	{
		out.players = st && st.error === undefined ? st.players : null;
		out.games = st && st.error === undefined ? st.games : null;
	}, () => {});
	try
	{
		const addr = await dns.lookup(server.host, { family: 4 });
		out.ip = addr.address;
	}
	catch (err)
	{
		out.error = 'DNS: ' + (err.code || err.message);
		await status;
		return out;
	}
	const [adhoc, relay] = await Promise.all([connectTime(out.ip, PORTS.adhoc), connectTime(out.ip, PORTS.relay)]);
	out.adhoc_ms = adhoc.ms === undefined ? null : Math.round(adhoc.ms * 10) / 10;
	out.relay_ms = relay.ms === undefined ? null : Math.round(relay.ms * 10) / 10;
	const errors = [];
	if (adhoc.error)
		errors.push(PORTS.adhoc + ': ' + adhoc.error);
	if (relay.error)
		errors.push(PORTS.relay + ': ' + relay.error);
	out.error = errors.length ? errors.join(', ') : null;
	await status;
	return out;
}

async function runChecks()
{
	if (running)
		return;
	running = true;
	const run = { started: new Date(), finished: null, checked: 0, error: null };
	try
	{
		await loadList();
		// One check per host, all at once (a couple of dozen sockets, at most CONNECT_TIMEOUT).
		const hosts = [...new Map(servers.map(s => [s.host.toLowerCase(), s])).values()];
		const results = await Promise.all(hosts.map(checkServer));
		for (const r of results)
		{
			await pool.query(`
				INSERT INTO report_adhoc_checks (checked_at, host, ip, adhoc_ms, relay_ms, players, error)
				VALUES (:at, :host, :ip, :adhoc_ms, :relay_ms, :players, :error)`,
			Object.assign({ at: run.started }, r, { host: r.host.substr(0, 255), error: (r.error || '').substr(0, 128) }));
		}
		// Games being played (from the status files): one row per server and game with players.  Stored raw (the server's
		// name + IDs) and matched to games when read (lib/gamenames.js), so better matching also applies to old rows.
		for (const r of results)
		{
			for (const g of r.games || [])
			{
				if (!(g.usercount > 0))
					continue;
				await pool.query(`
					INSERT INTO report_adhoc_game_checks (checked_at, host, name, ids, players, rooms)
					VALUES (:at, :host, :name, :ids, :players, :rooms)`, {
					at: run.started, host: r.host.substr(0, 255), name: String(g.name || '').substr(0, 128),
					ids: g.ids.filter(i => /^[A-Za-z0-9]{1,16}$/.test(i)).join(' ').substr(0, 255),
					players: Math.min(g.usercount, 65535), rooms: Math.min(g.groups.length, 65535),
				});
			}
		}
		run.checked = results.length;
		gamesCache = null;
		await pool.query(`
			DELETE FROM report_adhoc_checks
			WHERE checked_at < NOW() - INTERVAL ${KEEP_DAYS} DAY`, null);
		await pool.query(`
			DELETE FROM report_adhoc_game_checks
			WHERE checked_at < NOW() - INTERVAL ${KEEP_DAYS} DAY`, null);
	}
	catch (err)
	{
		run.error = err.message;
		console.error('Ad hoc server check failed', err);
	}
	finally
	{
		run.finished = new Date();
		lastRun = run;
		running = false;
	}
	return run;
}
module.exports.runChecks = runChecks;

// The servers in list order, each with its latest check and uptime (share of checks where the ad hoc port answered) over 24 h
// and 7 days, average connect time over 24 h, and when it last answered.
module.exports.status = async function ()
{
	if (servers.length == 0)
	{
		try
		{
			await loadList();
		}
		catch (err)
		{
			return { servers: [], listSource, lastRun, error: err.message };
		}
	}
	const [latest] = await pool.query(`
		SELECT c.host, c.checked_at, c.ip, c.adhoc_ms, c.relay_ms, c.players, c.error
		FROM report_adhoc_checks AS c
			INNER JOIN (SELECT host, MAX(checked_at) AS at FROM report_adhoc_checks GROUP BY host) AS l
				ON l.host = c.host AND l.at = c.checked_at`, null);
	const [agg] = await pool.query(`
		SELECT host,
			SUM(checked_at >= NOW() - INTERVAL 1 DAY) AS checks_24h,
			SUM(checked_at >= NOW() - INTERVAL 1 DAY AND adhoc_ms IS NOT NULL) AS up_24h,
			COUNT(*) AS checks_7d,
			SUM(adhoc_ms IS NOT NULL) AS up_7d,
			AVG(IF(checked_at >= NOW() - INTERVAL 1 DAY, adhoc_ms, NULL)) AS avg_ms_24h,
			MIN(checked_at) AS first_check
		FROM report_adhoc_checks
		WHERE checked_at >= NOW() - INTERVAL 7 DAY
		GROUP BY host`, null);
	const [lastUp] = await pool.query(`
		SELECT host, MAX(IF(adhoc_ms IS NOT NULL, checked_at, NULL)) AS at, MIN(checked_at) AS first_check
		FROM report_adhoc_checks
		GROUP BY host`, null);
	const key = h => String(h).toLowerCase();
	const byHost = (rows) => new Map(rows.map(r => [key(r.host), r]));
	const L = byHost(latest), A = byHost(agg), U = byHost(lastUp);
	const pct = (up, n) => Number(n) ? Math.round(1000 * Number(up) / Number(n)) / 10 : null;
	return {
		listSource,
		lastRun,
		running,
		servers: demoteDown(servers.map(s =>
		{
			const l = L.get(key(s.host)), a = A.get(key(s.host)), u = U.get(key(s.host));
			const adhocUp = !!l && l.adhoc_ms !== null, relayUp = !!l && l.relay_ms !== null;
			return {
				name: s.name || s.host,
				host: s.host,
				listed_ip: s.ip || null,
				location: s.location || null,
				flag: s['location-emoji'] || null,
				description: s.description || null,
				discord: s.discord || null,
				web: s.web || null,
				data_mode: s.data_mode || null,
				status_url: (statusUrl(s) || {}).url || null,
				status_web: s.status_web || null,
				// up = both ports answer, partial = one does, down = neither (or DNS failed), unknown = not checked yet.
				status: !l ? 'unknown' : adhocUp && relayUp ? 'up' : adhocUp || relayUp ? 'partial' : 'down',
				checked_at: l ? l.checked_at : null,
				ip: l ? l.ip : null,
				adhoc_ms: l ? l.adhoc_ms : null,
				relay_ms: l ? l.relay_ms : null,
				error: l ? l.error : null,
				players: l && l.players !== null ? Number(l.players) : null,
				uptime_24h: a ? pct(a.up_24h, a.checks_24h) : null,
				uptime_7d: a ? pct(a.up_7d, a.checks_7d) : null,
				checks_7d: a ? Number(a.checks_7d) : 0,
				avg_ms_24h: a && a.avg_ms_24h !== null ? Math.round(Number(a.avg_ms_24h)) : null,
				last_up: u ? u.at : null,
				// The oldest check we still have (history is kept 30 days), for "never up since ...".
				first_check: u ? u.first_check : null,
			};
		}), srv => srv.status),
	};
};

// Servers that were down at the latest check go last; otherwise the listed order is kept (a stable partition).  Partly up
// (one port answers) and not yet checked servers stay in place.
function demoteDown(list, statusOf)
{
	return list.filter(x => statusOf(x) != 'down').concat(list.filter(x => statusOf(x) == 'down'));
}

// One listed server by host (case-insensitive), or null.
module.exports.findServer = function (host)
{
	const h = String(host).toLowerCase();
	return servers.find(s => s.host.toLowerCase() == h) || null;
};

// The last checks of one host, newest first.
module.exports.history = async function (host, limit)
{
	const [rows] = await pool.query(`
		SELECT checked_at, ip, adhoc_ms, relay_ms, players, error
		FROM report_adhoc_checks
		WHERE host = :host
		ORDER BY checked_at DESC
		LIMIT :limit`, { host, limit: limit || 96 });
	return rows;
};

// Player counts per UTC day for one host (newest first; the last `days` UTC days incl. today, default 7): peak and low over the checks
// that read the status file. Checks where the server or its status file didn't answer have players NULL and don't count.
module.exports.dailyPlayers = async function (host, days)
{
	const from = new Date(Date.now() - ((days || 7) - 1) * 86400000).toISOString().slice(0, 10) + ' 00:00:00';
	const [rows] = await pool.query(`
		SELECT DATE_FORMAT(checked_at, '%Y-%m-%d') AS day, MAX(players) AS peak, MIN(players) AS low, COUNT(*) AS checks
		FROM report_adhoc_checks
		WHERE host = :host AND players IS NOT NULL AND checked_at >= :from
		GROUP BY day
		ORDER BY day DESC`, { host, from });
	return rows.map(r => ({ day: r.day, peak: Number(r.peak), low: Number(r.low), checks: Number(r.checks) }));
};

// For the app (GET /api/v1/adhoc-servers): adhoc-servers.json exactly as listed (every field kept, so the app's parser still works),
// plus a "monitor" object per server with the latest check and uptime, and a top-level "monitor" describing the checks.
module.exports.augmentedList = async function ()
{
	const st = await module.exports.status();
	if (!rawList)
		throw new Error(st.error || 'Server list not loaded');
	const byHost = new Map(st.servers.map(x => [x.host.toLowerCase(), x]));
	const iso = d => d instanceof Date && !isNaN(d) ? d.toISOString() : null;
	const round = v => v === null || v === undefined ? null : Math.round(Number(v));
	const out = Object.assign({}, rawList);
	out.servers = rawList.servers.map(orig =>
	{
		const x = orig && typeof orig.host == 'string' ? byHost.get(orig.host.trim().toLowerCase()) : null;
		if (!x)
			return orig;
		return Object.assign({}, orig, {
			monitor: {
				status: x.status,
				checked_at: iso(x.checked_at),
				ping_ms: round(x.adhoc_ms !== null ? x.adhoc_ms : x.relay_ms),
				adhoc_port_ms: round(x.adhoc_ms),
				relay_port_ms: round(x.relay_ms),
				avg_ping_ms_24h: x.avg_ms_24h,
				players: x.players,
				uptime_24h: x.uptime_24h,
				uptime_7d: x.uptime_7d,
				last_up: iso(x.last_up),
				monitored_since: iso(x.first_check),
			},
		});
	});
	out.servers = demoteDown(out.servers, srv => srv && srv.monitor && srv.monitor.status);
	out.monitor = {
		checked_from: 'Sweden',
		order: 'as listed, except that servers that were down at the latest check come last (both groups keep the listed order)',
		interval_minutes: CHECK_INTERVAL / 60000,
		ports: PORTS,
		statuses: { up: 'both ports answer', partial: 'only one port answers', down: 'no answer or DNS failed', unknown: 'not checked yet' },
		ping: 'TCP connect time (one round trip) from the checking server in Sweden, not from the player; null when the port did not answer',
		uptime: 'percent of checks where the ad hoc port answered',
		generated_at: new Date().toISOString(),
	};
	return out;
};

// Games being played on the ad hoc servers, from the status files read at each check (report_adhoc_game_checks), matched to
// games across servers by lib/gamenames.js.  { checked_at (latest check), servers_without_data, games, unmatched }: per game the
// players and servers at the latest check, the peak total players at one check in 24 h, player-hours over 7 days (players x
// check interval), and when last seen.  Cached for a minute (and dropped after each check).
let gamesCache = null;
const GAMES_CACHE_MS = 60 * 1000;
module.exports.games = async function ()
{
	if (gamesCache && Date.now() - gamesCache.at < GAMES_CACHE_MS)
		return gamesCache.value;
	await gamenames.ready();
	if (servers.length == 0)
		await loadList().catch(() => {});
	const [[latestRow]] = await pool.query(`
		SELECT MAX(checked_at) AS at
		FROM report_adhoc_checks`, null);
	const latest = latestRow && latestRow.at ? latestRow.at : null;
	const [rows] = await pool.query(`
		SELECT checked_at, host, name, ids, players, rooms
		FROM report_adhoc_game_checks
		WHERE checked_at >= NOW() - INTERVAL 7 DAY`, null);
	// How far back the game data goes: peak and player-hours are only meaningful once there's a day of it.
	const [[sinceRow]] = await pool.query(`
		SELECT MIN(checked_at) AS at
		FROM report_adhoc_game_checks`, null);
	const dataSince = sinceRow && sinceRow.at ? sinceRow.at : null;
	const fullDay = !!dataSince && Date.now() - dataSince.getTime() >= 24 * 3600 * 1000;
	const fullWeek = !!dataSince && Date.now() - dataSince.getTime() >= 7 * 24 * 3600 * 1000;
	const [noData] = latest ? await pool.query(`
		SELECT host
		FROM report_adhoc_checks
		WHERE checked_at = :at AND players IS NULL`, { at: latest }) : [[]];
	const serverName = new Map(servers.map(s => [s.host.toLowerCase(), s.name || s.host]));
	const hours = CHECK_INTERVAL / 3600000;
	const dayAgo = Date.now() - 24 * 3600 * 1000;
	const latestMs = latest ? latest.getTime() : 0;
	const byKey = new Map();
	for (const r of rows)
	{
		const m = gamenames.resolve(r.name, r.ids ? r.ids.split(' ') : []);
		if (!byKey.has(m.key))
			byKey.set(m.key, { key: m.key, title: m.title, ids: m.ids, matched: m.matched_by !== null, players_now: 0, servers_now: [],
				per_check: new Map(), player_hours_7d: 0, last_seen: null, names: new Map() });
		const g = byKey.get(m.key);
		const at = r.checked_at.getTime();
		g.player_hours_7d += r.players * hours;
		if (!g.last_seen || at > g.last_seen.getTime())
			g.last_seen = r.checked_at;
		if (at >= dayAgo)
			g.per_check.set(at, (g.per_check.get(at) || 0) + r.players);
		const host = r.host.toLowerCase();
		if (!g.names.has(host))
			g.names.set(host, new Set());
		g.names.get(host).add(r.name || '(no name)');
		if (at == latestMs)
		{
			g.players_now += r.players;
			g.servers_now.push({ host: r.host, server: serverName.get(host) || r.host, name: r.name, players: r.players, rooms: r.rooms });
		}
	}
	const games = [...byKey.values()].map(g => ({
		key: g.key, title: g.title, ids: g.ids, matched: g.matched,
		players_now: g.players_now,
		servers_now: g.servers_now.sort((a, b) => b.players - a.players),
		peak_24h: !fullDay ? null : g.per_check.size ? Math.max(...g.per_check.values()) : 0,
		player_hours_7d: !fullDay ? null : Math.round(g.player_hours_7d * 10) / 10,
		last_seen: g.last_seen,
		names: [...g.names.entries()].map(([host, set]) => ({ host, server: serverName.get(host) || host, names: [...set] })),
	})).sort((a, b) => b.players_now - a.players_now || (b.player_hours_7d || 0) - (a.player_hours_7d || 0) || a.title.localeCompare(b.title));
	const value = {
		checked_at: latest,
		// Oldest stored game row; peak_24h and player_hours_7d are null until it's a day old, and player-hours cover less than
		// 7 days until it's a week old.
		data_since: dataSince,
		full_day: fullDay,
		full_week: fullWeek,
		servers_without_data: noData.map(r => r.host),
		games: games.filter(g => g.matched),
		unmatched: games.filter(g => !g.matched),
	};
	gamesCache = { at: Date.now(), value };
	return value;
};

// One game's last 24 hours, per check and server: [{ checked_at, host, name, players, rooms }], newest first.
module.exports.gameHistory = async function (key)
{
	await gamenames.ready();
	const [rows] = await pool.query(`
		SELECT checked_at, host, name, ids, players, rooms
		FROM report_adhoc_game_checks
		WHERE checked_at >= NOW() - INTERVAL 1 DAY
		ORDER BY checked_at DESC, players DESC`, null);
	return rows.filter(r => gamenames.resolve(r.name, r.ids ? r.ids.split(' ') : []).key == key)
		.map(r => ({ checked_at: r.checked_at, host: r.host, name: r.name, players: r.players, rooms: r.rooms }));
};
