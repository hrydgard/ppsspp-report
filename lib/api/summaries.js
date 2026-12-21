'use strict';

// Summary endpoints for agents (lib/api/index.js routes them): answer "how often, on which versions, since when, on what" in one
// call instead of paging through message and report lists.  All counting happens here in JS over a few indexed queries.
//
//   kindStats      GET /api/v1/kinds/:id/stats
//   gameSummary    GET /api/v1/games/:id/summary
//   crashSummary   the "summary" part of GET /api/v1/crashes/:id/reports
//
// Version filters are { min, max } version values (lookups.calcVersionValue; max already includes dev builds when the caller
// wants that).  Hit counts come from report_message_versions (every report); the report summaries ("what platforms, which CPU
// core, how long into the game") come from the stored individual reports (report_message_reports: since 2026-11-12, newest 100
// per message), so they are a sample, and say how many reports they looked at.

const pool = require('../db');
const crashes = require('../crashes');
const gamenames = require('../gamenames');
const reports = require('../logs/reports');
const modulesLib = require('../modules');
const configDefaults = require('../configdefaults');
const adhocState = require('../adhocstate');

const HINT = '/*+ MAX_EXECUTION_TIME(10000) */';
const SAMPLE = 1000;
const CHUNK = 5000;
// PPSSPP's CPUCore enum (Core/ConfigValues.h), as reported in the setting CPUCPUCore ([CPU] CPUCore).
const CPU_CORES = { 0: 'Interpreter', 1: 'JIT', 2: 'IR Interpreter', 3: 'JIT using IR' };

// --- versions (small table, cached) ---

let versionCache = null;
let versionCacheAt = 0;

async function loadVersions(force)
{
	if (!force && versionCache && Date.now() - versionCacheAt < 10 * 60 * 1000)
		return versionCache;
	const [rows] = await pool.query('SELECT id_version, title, value FROM versions', null);
	const byId = new Map();
	const titleOf = new Map();
	for (const r of rows)
	{
		const value = Number(r.value);
		byId.set(r.id_version, { title: r.title, value });
		// For a value, prefer the shortest title (the release itself, not a variant spelling).
		if (!titleOf.has(value) || r.title.length < titleOf.get(value).length)
			titleOf.set(value, r.title);
	}
	versionCache = { byId, titleOf };
	versionCacheAt = Date.now();
	return versionCache;
}

// The versions table entry for an id; reloads once when the id is newer than the cache.
async function versionGetter()
{
	let v = await loadVersions();
	let reloaded = false;
	return async function (id)
	{
		if (!v.byId.has(id) && !reloaded)
		{
			reloaded = true;
			v = await loadVersions(true);
		}
		return v.byId.get(id) || { title: '?', value: 0 };
	};
}

function inRange(value, range)
{
	return (!range.min || value >= range.min) && (!range.max || value <= range.max);
}

// Version ids in the range, or null when there's no range (= all).
async function rangeIds(range)
{
	if (!range.min && !range.max)
		return null;
	const v = await loadVersions(true);
	return [...v.byId].filter(([, x]) => inRange(x.value, range)).map(([id]) => id);
}

function versionTitle(value)
{
	if (!value || !versionCache)
		return null;
	return versionCache.titleOf.get(value) || null;
}

function chunks(list)
{
	const out = [];
	for (let i = 0; i < list.length; i += CHUNK)
		out.push(list.slice(i, i + CHUNK));
	return out;
}

// Per message: hits in range, hits in compare range, hits below range.min, first/latest version value (all versions).
async function messageVersionStats(ids, range, compare)
{
	const stats = new Map();
	const getVersion = await versionGetter();
	for (const part of chunks(ids))
	{
		const [rows] = await pool.query(`
			SELECT ${HINT} id_msg, id_version, hits, latest_report
			FROM report_message_versions
			WHERE id_msg IN (?)`, [part]);
		for (const r of rows)
		{
			const v = await getVersion(r.id_version);
			let s = stats.get(r.id_msg);
			if (!s)
				stats.set(r.id_msg, s = { hits: 0, hits_compare: 0, hits_before: 0, hits_all: 0, first: 0, latest: 0, latest_report: null, versions: new Map() });
			const hits = Number(r.hits);
			s.hits_all += hits;
			if (v.value && (!s.first || v.value < s.first))
				s.first = v.value;
			if (v.value > s.latest)
				s.latest = v.value;
			if (inRange(v.value, range))
			{
				s.hits += hits;
				s.versions.set(v.title, (s.versions.get(v.title) || 0) + hits);
				if (!s.latest_report || r.latest_report > s.latest_report)
					s.latest_report = r.latest_report;
			}
			if (compare && v.value >= compare.min && v.value <= compare.max)
				s.hits_compare += hits;
			if (range.min && v.value && v.value < range.min)
				s.hits_before += hits;
		}
	}
	return stats;
}

// --- stored-report summaries ---

function countTop(values, n)
{
	const c = new Map();
	for (const v of values)
	{
		if (v === null || v === undefined || v === '')
			continue;
		c.set(v, (c.get(v) || 0) + 1);
	}
	return [...c].sort((a, b) => b[1] - a[1]).slice(0, n || 10).map(([value, count]) => ({ value, count }));
}

function spread(values)
{
	const s = values.filter(v => v !== null && v !== undefined && !isNaN(v)).map(Number).sort((a, b) => a - b);
	if (!s.length)
		return null;
	const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
	return { n: s.length, min: s[0], median: at(0.5), p90: at(0.9), max: s[s.length - 1] };
}

function yesNo(values)
{
	const out = { yes: 0, no: 0, unknown: 0 };
	for (const v of values)
		out[v === null || v === undefined ? 'unknown' : (v ? 'yes' : 'no')]++;
	return out;
}

// rows: stored reports with settings (reports.addConfigs) and, for crashes, the message's first line as first_line.
function summarizeReports(rows)
{
	const cores = rows.map(r =>
	{
		const raw = r.settings ? r.settings.CPUCPUCore : undefined;
		return raw === undefined ? null : (CPU_CORES[raw] || 'value ' + raw);
	});
	const changed = [];
	for (const r of rows)
		changed.push(...Object.keys(configDefaults.classify(r.settings || {}).changed));
	const crashPcs = [];
	for (const r of rows)
	{
		const list = modulesLib.fromColumn(r.modules);
		const addr = r.first_line ? modulesLib.crashAddresses(r.first_line) : null;
		if (list && addr)
			crashPcs.push(modulesLib.format(list, addr.pc));
	}
	const out = {
		reports: rows.length,
		sample_limit: SAMPLE,
		oldest: rows.length ? rows[rows.length - 1].reported_at.toISOString() : null,
		newest: rows.length ? rows[0].reported_at.toISOString() : null,
		versions: countTop(rows.map(r => r.version), 15),
		platforms: countTop(rows.map(r => r.platform)),
		os: countTop(rows.map(r => r.os)),
		device_models: countTop(rows.map(r => r.device_model)),
		gpus: countTop(rows.map(r => r.gpu)),
		cpu_core: countTop(cores),
		seconds_played: spread(rows.map(r => r.seconds_played)),
		savestate_used: yesNo(rows.map(r => r.savestate_used === null ? null : !!r.savestate_used)),
		crash_manual: yesNo(rows.map(r => r.crash_manual === null ? null : !!r.crash_manual)),
		file_type: countTop(rows.map(r => r.file_type)),
		disc_db: countTop(rows.map(r => r.disc_db)),
		module_sets: countTop(rows.map(r =>
		{
			const list = modulesLib.fromColumn(r.modules);
			return list ? list.map(m => m.name).join(', ') : null;
		})),
		settings_changed: countTop(changed, 20),
	};
	if (crashPcs.length)
		out.crash_pc = countTop(crashPcs, 15);
	// Ad hoc state at the crash (2.0.2+ crash reports): how many were in multiplayer, and how.
	const states = rows.map(r => adhocState.fromColumn(r.adhoc)).filter(Boolean);
	out.adhoc = {
		reports_with_state: states.length,
		active: states.filter(st => adhocState.active(st)).length,
		relay: states.filter(st => adhocState.active(st) && st.relay).length,
		game_mode: states.filter(st => st.game_mode).length,
		ctl_state: countTop(states.map(st => st.ctl_state === undefined ? null : (adhocState.CTL_STATES[st.ctl_state] || String(st.ctl_state)))),
		pdp_sockets: spread(states.map(st => st.pdp_sockets)),
		ptp_sockets: spread(states.map(st => st.ptp_sockets)),
	};
	return out;
}

// The newest stored reports matching `where` (over r = report_message_reports, m = report_messages), with settings.
async function sampleReports(where, params, range)
{
	const ids = await rangeIds(range);
	if (ids && ids.length == 0)
		return [];
	const conds = [where];
	const p = params.slice();
	if (ids)
	{
		conds.push('r.id_version IN (?)');
		p.push(ids);
	}
	p.push(SAMPLE);
	const [rows] = await pool.query(`
		SELECT ${reports.SELECT_REPORT}, SUBSTRING_INDEX(m.formatted_message, '\n', 1) AS first_line
		FROM (
			SELECT ${HINT} r.*
			FROM report_message_reports AS r
				INNER JOIN report_messages AS m ON m.id_msg = r.id_msg
			WHERE ${conds.join(' AND ')}
			ORDER BY r.id_report DESC
			LIMIT ?
		) AS r
			INNER JOIN report_messages AS m ON m.id_msg = r.id_msg ${reports.JOIN_NAMES}
		ORDER BY r.id_report DESC`, p);
	return reports.addConfigs(rows);
}

function statusSql(status, column)
{
	if (!status || status == 'any')
		return '';
	if (status == 'open')
		return ` AND ${column} IN ('new', 'reoccurring')`;
	return ` AND ${column} = ${pool.escape(status)}`;
}

function hexKey(buf)
{
	return Buffer.isBuffer(buf) ? buf.toString('hex') : String(buf);
}

async function gameTitles(ids)
{
	const out = new Map();
	if (!ids.length)
		return out;
	const [rows] = await pool.query('SELECT id_game, title FROM games WHERE id_game IN (?)', [ids]);
	for (const r of rows)
		out.set(r.id_game, r.title);
	return out;
}

async function texts(ids, firstLineOnly)
{
	const out = new Map();
	if (!ids.length)
		return out;
	const [rows] = await pool.query(`
		SELECT id_msg, ${firstLineOnly ? "SUBSTRING_INDEX(formatted_message, '\n', 1)" : 'LEFT(formatted_message, 500)'} AS text
		FROM report_messages
		WHERE id_msg IN (?)`, [ids]);
	for (const r of rows)
		out.set(r.id_msg, r.text);
	return out;
}

// --- GET /api/v1/kinds/:id/stats ---

module.exports.kindStats = async function ({ kind, status, range })
{
	const ids = await rangeIds(range);
	if (ids && ids.length == 0)
		return { totals: { messages: 0, hits: 0, games: 0, texts: 0 }, versions: [], games: [], texts: [], reports: summarizeReports([]) };
	const [rows] = await pool.query(`
		SELECT ${HINT} m.id_msg, m.id_game, m.formatted_hash, m.status
		FROM report_messages AS m
		WHERE m.id_msg_kind = ?${statusSql(status, 'm.status')}`, [kind]);
	const stats = await messageVersionStats(rows.map(r => r.id_msg), range, null);

	const perVersion = new Map();
	const games = new Map();
	const groups = new Map();
	let hits = 0, messages = 0, newMessages = 0, newHits = 0;
	for (const r of rows)
	{
		const s = stats.get(r.id_msg);
		if (!s || s.hits == 0)
			continue;
		messages++;
		hits += s.hits;
		const isNew = range.min ? s.hits_before == 0 : null;
		if (isNew)
		{
			newMessages++;
			newHits += s.hits;
		}
		for (const [title, h] of s.versions)
		{
			const pv = perVersion.get(title) || { hits: 0, messages: 0 };
			pv.hits += h;
			pv.messages++;
			perVersion.set(title, pv);
		}
		const g = games.get(r.id_game) || { messages: 0, hits: 0, first: 0 };
		g.messages++;
		g.hits += s.hits;
		if (s.first && (!g.first || s.first < g.first))
			g.first = s.first;
		games.set(r.id_game, g);
		const key = hexKey(r.formatted_hash);
		const t = groups.get(key) || { games: new Set(), messages: 0, hits: 0, first: 0, latest: 0, best: null, bestHits: -1, isNew: true };
		t.games.add(r.id_game);
		t.messages++;
		t.hits += s.hits;
		if (s.first && (!t.first || s.first < t.first))
			t.first = s.first;
		if (s.latest > t.latest)
			t.latest = s.latest;
		if (s.hits > t.bestHits)
		{
			t.best = r.id_msg;
			t.bestHits = s.hits;
		}
		if (!isNew)
			t.isNew = false;
		groups.set(key, t);
	}

	const versionRows = [];
	const v = await loadVersions();
	const valueOfTitle = new Map([...v.byId.values()].map(x => [x.title, x.value]));
	for (const [title, pv] of perVersion)
		versionRows.push({ version: title, value: valueOfTitle.get(title) || 0, hits: pv.hits, messages: pv.messages });
	versionRows.sort((a, b) => b.value - a.value);
	// Per release: the release plus its dev builds (v1.20.4-605-g... counts under v1.20.4).
	const releases = new Map();
	for (const x of versionRows)
	{
		const base = x.value - x.value % 10000;
		const r = releases.get(base) || { hits: 0, dev_build_hits: 0, value: base };
		r.hits += x.hits;
		if (x.value != base)
			r.dev_build_hits += x.hits;
		releases.set(base, r);
	}

	const topGames = [...games].sort((a, b) => b[1].hits - a[1].hits).slice(0, 25);
	const titles = await gameTitles(topGames.map(([id]) => id));
	const topTexts = [...groups.values()].sort((a, b) => b.hits - a.hits).slice(0, 25);
	const textOf = await texts(topTexts.map(t => t.best), false);
	const sample = await sampleReports('m.id_msg_kind = ?' + statusSql(status, 'm.status'), [kind], range);

	return {
		totals: { messages, hits, games: games.size, texts: groups.size },
		new_in_range: range.min ? { messages: newMessages, hits: newHits } : null,
		releases: [...releases.values()].sort((a, b) => b.value - a.value).map(r => ({
			release: versionTitle(r.value) || 'v' + Math.floor(r.value / 10000000) + '.' + Math.floor(r.value / 100000) % 100 + '.' + Math.floor(r.value / 10000) % 10,
			hits: r.hits, dev_build_hits: r.dev_build_hits,
		})),
		versions_total: versionRows.length,
		versions: versionRows.slice(0, 50).map(x => ({ version: x.version, hits: x.hits, messages: x.messages })),
		games: topGames.map(([id, g]) => ({
			id, title: titles.get(id) || null, messages: g.messages, hits: g.hits, first_version: versionTitle(g.first),
			html: '/logs/game/' + encodeURIComponent(id),
		})),
		texts: topTexts.map(t => ({
			text: textOf.get(t.best) || null, games: t.games.size, messages: t.messages, hits: t.hits,
			first_version: versionTitle(t.first), latest_version: versionTitle(t.latest), new_in_range: range.min ? t.isNew : null,
			example_message: t.best, url: '/api/v1/messages/' + t.best,
		})),
		reports: summarizeReports(sample),
	};
};

// --- GET /api/v1/games/:id/summary ---

const SERIAL = /^[A-Z]{4}[0-9]{5}$/;

// id: a serial (ULJM05800) or a full game id (ULJM05800_1.02).  group: include the game's other regions/editions
// (lib/gamenames.js: aemu crosslinks + redump same-title groups).
module.exports.gameSummary = async function ({ id, group, status, range, compare })
{
	const raw = String(id || '').trim();
	const serial = raw.substr(0, 9).toUpperCase();
	if (!SERIAL.test(serial))
		return { error: 'game must be a serial like ULJM05800 (or a game id like ULJM05800_1.02)' };
	const exact = raw.length > 9 && !group ? raw : null;
	if (group)
	{
		try
		{
			await gamenames.ready();
		}
		catch (err)
		{
			console.error('Game names not loaded for a game summary', err.message);
		}
	}
	const grp = group ? gamenames.groupOf(serial) : null;
	const serials = grp ? Array.from(new Set([serial].concat(grp.ids))) : [serial];

	let gameRows;
	if (exact)
		[gameRows] = await pool.query('SELECT id_game, title FROM games WHERE id_game = ?', [exact]);
	else
	{
		[gameRows] = await pool.query(`
			SELECT id_game, title
			FROM games
			WHERE ${serials.map(() => 'id_game LIKE ?').join(' OR ')}`, serials.map(s => s + '\\_%'));
	}
	const gameIds = gameRows.map(g => g.id_game);
	const titles = new Map(gameRows.map(g => [g.id_game, g.title]));
	const out = {
		game: {
			requested: raw, serials, group: grp ? { key: grp.key, title: grp.title } : null,
			ids: gameRows.map(g => ({ id: g.id_game, title: g.title })),
		},
	};
	if (!gameIds.length)
		return Object.assign(out, { totals: null, kinds: [], messages: [], crash_groups: [], crash_reports: summarizeReports([]) });

	const [msgs] = await pool.query(`
		SELECT ${HINT} m.id_msg, m.id_game, m.id_msg_kind, m.status, mk.message AS template
		FROM report_messages AS m
			INNER JOIN report_message_kinds AS mk ON mk.id_msg_kind = m.id_msg_kind
		WHERE m.id_game IN (?)${statusSql(status, 'm.status')}`, [gameIds]);
	await loadVersions(true);
	const stats = await messageVersionStats(msgs.map(m => m.id_msg), range, compare);

	const isNew = (s) => range.min ? s.hits_before == 0 : null;
	const kindsMap = new Map();
	const plain = [];
	const crashMsgs = [];
	let hits = 0, inRangeCount = 0, newCount = 0;
	for (const m of msgs)
	{
		const s = stats.get(m.id_msg);
		if (!s || s.hits == 0)
			continue;
		inRangeCount++;
		hits += s.hits;
		if (isNew(s))
			newCount++;
		if (crashes.isCrash(m.template))
		{
			crashMsgs.push(m);
			continue;
		}
		plain.push(m);
		const k = kindsMap.get(m.id_msg_kind) || { template: m.template, messages: 0, hits: 0, hits_compare: 0, new_messages: 0, new_hits: 0 };
		k.messages++;
		k.hits += s.hits;
		k.hits_compare += s.hits_compare;
		if (isNew(s))
		{
			k.new_messages++;
			k.new_hits += s.hits;
		}
		kindsMap.set(m.id_msg_kind, k);
	}

	plain.sort((a, b) => stats.get(b.id_msg).hits - stats.get(a.id_msg).hits);
	const topPlain = plain.slice(0, 100);

	// Crash groups of the crash messages with hits in range.
	const groupsOut = [];
	if (crashMsgs.length)
	{
		const [map] = await pool.query(`
			SELECT id_msg, id_crash
			FROM report_crash_messages
			WHERE id_msg IN (?)`, [crashMsgs.map(m => m.id_msg)]);
		const byCrash = new Map();
		for (const r of map)
		{
			if (!byCrash.has(r.id_crash))
				byCrash.set(r.id_crash, []);
			byCrash.get(r.id_crash).push(r.id_msg);
		}
		if (byCrash.size)
		{
			const [groups] = await pool.query(`
				SELECT id_crash, id_game, crash_type, crash_types, location, status, resolved_version, hits, latest_version, user_note
				FROM report_crash_groups
				WHERE id_crash IN (?)`, [[...byCrash.keys()]]);
			const top = new Map();
			for (const g of groups)
			{
				const ids = byCrash.get(g.id_crash);
				let gh = 0, gc = 0, first = 0, latest = 0, best = null, bestHits = -1, anyOld = false;
				for (const id of ids)
				{
					const s = stats.get(id);
					gh += s.hits;
					gc += s.hits_compare;
					if (s.first && (!first || s.first < first))
						first = s.first;
					if (s.latest > latest)
						latest = s.latest;
					if (s.hits_before)
						anyOld = true;
					if (s.hits > bestHits)
					{
						best = id;
						bestHits = s.hits;
					}
				}
				top.set(g.id_crash, best);
				groupsOut.push({
					id: g.id_crash, url: '/api/v1/crashes/' + g.id_crash, reports_url: '/api/v1/crashes/' + g.id_crash + '/reports',
					html: '/crashes/' + g.id_crash, game: g.id_game, type: g.crash_type, types: String(g.crash_types || g.crash_type).split(','),
					location: g.location, status: g.status, fixed_version: g.resolved_version || null, user_note: g.user_note || null,
					hits_in_range: gh, hits_compare: compare ? gc : null, hits_all: Number(g.hits),
					messages_in_range: ids.length, first_version: versionTitle(first), latest_version: g.latest_version || versionTitle(latest),
					new_in_range: range.min ? !anyOld : null, example_message: best,
				});
			}
			groupsOut.sort((a, b) => b.hits_in_range - a.hits_in_range);
			groupsOut.splice(100);
			const firstLines = await texts(groupsOut.map(g => g.example_message), true);
			for (const g of groupsOut)
				g.text = firstLines.get(g.example_message) || null;
		}
	}

	const textOf = await texts(topPlain.map(m => m.id_msg), false);
	const crashSample = crashMsgs.length
		? await sampleReports('r.id_msg IN (?)', [crashMsgs.map(m => m.id_msg)], range)
		: [];

	return Object.assign(out, {
		totals: {
			messages_in_range: inRangeCount, hits_in_range: hits, new_messages: range.min ? newCount : null,
			crash_messages: crashMsgs.length, crash_groups: groupsOut.length,
		},
		kinds: [...kindsMap].sort((a, b) => b[1].hits - a[1].hits).slice(0, 50).map(([kid, k]) => ({
			id: kid, url: '/api/v1/kinds/' + kid, template: k.template, messages: k.messages, hits: k.hits,
			hits_compare: compare ? k.hits_compare : null,
			new_messages: range.min ? k.new_messages : null, new_hits: range.min ? k.new_hits : null,
		})),
		messages: topPlain.map(m =>
		{
			const s = stats.get(m.id_msg);
			return {
				id: m.id_msg, url: '/api/v1/messages/' + m.id_msg, kind: m.id_msg_kind, game: m.id_game, game_title: titles.get(m.id_game) || null,
				status: m.status, hits_in_range: s.hits, hits_compare: compare ? s.hits_compare : null, hits_all: s.hits_all,
				first_version: versionTitle(s.first), latest_version: versionTitle(s.latest), new_in_range: isNew(s),
				text: textOf.get(m.id_msg) || null,
			};
		}),
		crash_groups: groupsOut,
		crash_reports: summarizeReports(crashSample),
	});
};

// --- GET /api/v1/crashes/:id/reports (summary part) ---

module.exports.crashSummary = async function (id_crash, range)
{
	const rows = await sampleReports('r.id_msg IN (SELECT id_msg FROM report_crash_messages WHERE id_crash = ?)', [id_crash], range);
	return summarizeReports(rows);
};

module.exports.summarizeReports = summarizeReports;
module.exports.loadVersions = loadVersions;
