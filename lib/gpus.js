'use strict';

const pool = require('./db');
const gpumodels = require('./gpumodels');
const kinds = require('./kinds');

// GPU models (/gpus, /api/v1/gpus).  The gpus table has one row per distinct GPU string (every driver build is a new row, 130k+
// rows), so rows are mapped to models (lib/gpumodels.js) in report_gpu_info / report_gpu_models.  New gpus rows are mapped by the
// refresh below; `tools/gpus rebuild` remaps everything after a parser change.
//
// Statistics per model are computed in the background and kept in memory:
// - every 30 minutes: compat reports (count, dates, platforms, ratings, CPUs, newest version), the last message report per GPU,
//   recent message reports (device_model, platform, version), crash groups;
// - every 6 hours: open messages per model and kind (a ~25 s scan of report_message_gpus for the 1.3M open messages).
const LIGHT_INTERVAL = 30 * 60 * 1000;
const HEAVY_INTERVAL = 6 * 60 * 60 * 1000;
const START_DELAY = 60 * 1000;
const INFO_BATCH = 2000;

let state = null;          // { models: Map(id -> model), built, heavyBuilt }
let heavy = null;          // { byModel: Map(id -> { open, hits, kinds: [] }), built }
let running = false;

if (!process.env.GPUS_NO_AUTOLOAD)
{
	const t1 = setTimeout(() => refreshLight().then(refreshHeavy), START_DELAY);
	const i1 = setInterval(refreshLight, LIGHT_INTERVAL);
	const i2 = setInterval(refreshHeavy, HEAVY_INTERVAL);
	pool.onEnd(() => { clearTimeout(t1); clearInterval(i1); clearInterval(i2); });
}

// Maps gpus rows that have no report_gpu_info row yet (all of them with rebuild).  Returns the number mapped.
async function mapNewGpus(log)
{
	let mapped = 0;
	const [[{ last }]] = await pool.query(`SELECT COALESCE(MAX(id_gpu), 0) AS last FROM report_gpu_info`, null);
	let after = Number(last);
	const modelIds = new Map();
	for (;;)
	{
		const [rows] = await pool.query(`
			SELECT id_gpu, short_desc, nickname, LEFT(long_desc, 1000) AS long_desc
			FROM gpus
			WHERE id_gpu > :after
			ORDER BY id_gpu
			LIMIT ${INFO_BATCH}`, { after });
		if (rows.length == 0)
			break;
		const parsed = rows.map(r => Object.assign({ id_gpu: r.id_gpu }, gpumodels.parse(r.short_desc, r.long_desc, r.nickname)));
		for (const p of parsed)
		{
			const key = p.vendor + '\n' + p.model;
			if (modelIds.has(key))
				continue;
			modelIds.set(key, await modelId(p.vendor, p.model).catch(err =>
			{
				// One odd string mustn't stop the mapping (it would fail again at every refresh).
				console.error('GPU model insert failed for id_gpu', p.id_gpu, err.message);
				return modelId('Unknown', 'Unknown');
			}));
		}
		const values = parsed.map(p => [p.id_gpu, modelIds.get(p.vendor + '\n' + p.model), p.api, p.driver]);
		await pool.query(`INSERT IGNORE INTO report_gpu_info (id_gpu, id_gpu_model, api, driver) VALUES ?`, [values]);
		mapped += rows.length;
		after = rows[rows.length - 1].id_gpu;
		if (log)
			log('mapped up to id_gpu ' + after + ' (' + mapped + ')');
	}
	return mapped;
}
module.exports.mapNewGpus = mapNewGpus;

async function modelId(vendor, model)
{
	// LAST_INSERT_ID(id) makes insertId the existing row's id on a duplicate.
	const [res] = await pool.query(`
		INSERT INTO report_gpu_models (vendor, model) VALUES (:vendor, :model)
		ON DUPLICATE KEY UPDATE id_gpu_model = LAST_INSERT_ID(id_gpu_model)`, { vendor, model });
	return res.insertId;
}

module.exports.rebuild = async function (log)
{
	await pool.query(`DELETE FROM report_gpu_info`, null);
	await pool.query(`DELETE FROM report_gpu_models`, null);
	await pool.query(`ALTER TABLE report_gpu_models AUTO_INCREMENT = 1`, null);
	return mapNewGpus(log);
};

function bump(map, key, n)
{
	if (key === '' || key === null || key === undefined)
		return;
	map.set(key, (map.get(key) || 0) + Number(n || 1));
}

function top(map, n)
{
	return [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
}

function maxDate(a, b)
{
	if (!a) return b || null;
	if (!b) return a;
	return a > b ? a : b;
}

// "Samsung A04S EUR OPEN REV03C boa, 8 cores, NEON, 64-bit" -> "Samsung A04S EUR OPEN REV03C boa"; Android CPU strings often name
// the board or SoC.  "Unknown" is dropped.
function cpuName(summary)
{
	const name = String(summary || '').replace(/, \d+ cores?.*$/, '').replace(/\s+/g, ' ').trim();
	return /^(unknown)?$/i.test(name) ? '' : name;
}

async function refreshLight()
{
	if (running)
		return;
	running = true;
	const started = Date.now();
	try
	{
		await mapNewGpus();
		const q = async (sql) => (await pool.query('SELECT /*+ MAX_EXECUTION_TIME(120000) */ ' + sql, null))[0];
		const [models, info, platforms, versions, cpus, ratings, compat, compatCpus, compatRatings, msgLast, recent, crashRows] = await Promise.all([
			q(`id_gpu_model, vendor, model FROM report_gpu_models`),
			q(`id_gpu, id_gpu_model, api, driver FROM report_gpu_info`),
			q(`id_platform, title FROM platforms`),
			q(`id_version, title, value FROM versions`),
			q(`id_cpu, summary FROM cpus`),
			q(`id_compat_rating, identifier FROM compat_ratings`),
			q(`id_gpu, id_platform, COUNT(*) AS n, MIN(latest_report) AS first, MAX(latest_report) AS last, MAX(v.value) AS max_value
				FROM report_compatibility INNER JOIN versions AS v USING (id_version)
				GROUP BY id_gpu, id_platform`),
			q(`id_gpu, id_cpu, COUNT(*) AS n FROM report_compatibility GROUP BY id_gpu, id_cpu`),
			q(`id_gpu, id_compat_rating, COUNT(*) AS n FROM report_compatibility GROUP BY id_gpu, id_compat_rating`),
			// Loose index scan on (id_gpu, latest_report): ~3 s for 22M rows.
			q(`id_gpu, MAX(latest_report) AS last FROM report_message_gpus GROUP BY id_gpu`),
			q(`r.id_gpu, r.id_platform, r.device_model, r.os, COUNT(*) AS n, MAX(r.reported_at) AS last, MAX(v.value) AS max_value
				FROM report_message_reports AS r INNER JOIN versions AS v USING (id_version)
				GROUP BY r.id_gpu, r.id_platform, r.device_model, r.os`),
			q(`DISTINCT cm.id_crash, mg.id_gpu
				FROM report_crash_groups AS c
					INNER JOIN report_crash_messages AS cm USING (id_crash)
					INNER JOIN report_message_gpus AS mg USING (id_msg)
				WHERE c.status IN ('new', 'reoccurring')`),
		]);

		const platformName = new Map(platforms.map(p => [p.id_platform, p.title]));
		const versionTitle = new Map(versions.map(v => [Number(v.value), v.title]));
		const cpuSummary = new Map(cpus.map(c => [c.id_cpu, c.summary]));
		const ratingName = new Map(ratings.map(r => [r.id_compat_rating, r.identifier]));
		const gpuInfo = new Map(info.map(i => [i.id_gpu, i]));

		const byId = new Map();
		for (const m of models)
		{
			byId.set(m.id_gpu_model, {
				id: m.id_gpu_model, vendor: m.vendor, model: m.model, gpu_rows: 0, apis: new Map(),
				compat: 0, compat_first: null, compat_last: null, ratings: new Map(),
				msg_last: null, recent_reports: 0, platforms: new Map(), devices: new Map(), cpus: new Map(), os: new Map(),
				max_value: 0, crashes: new Set(), drivers: new Map(),
			});
		}
		const driverOf = (m, i) =>
		{
			const key = i.api + ' ' + i.driver;
			let d = m.drivers.get(key);
			if (!d)
				m.drivers.set(key, d = { api: i.api, driver: i.driver, gpu_rows: 0, compat: 0, last: null });
			return d;
		};
		const modelOf = (id_gpu) =>
		{
			const i = gpuInfo.get(id_gpu);
			return i ? [byId.get(i.id_gpu_model), i] : [null, null];
		};
		for (const i of info)
		{
			const m = byId.get(i.id_gpu_model);
			if (!m)
				continue;
			m.gpu_rows++;
			bump(m.apis, i.api || '?', 1);
			driverOf(m, i).gpu_rows++;
		}
		for (const r of compat)
		{
			const [m, i] = modelOf(r.id_gpu);
			if (!m)
				continue;
			m.compat += Number(r.n);
			m.compat_first = m.compat_first && m.compat_first < r.first ? m.compat_first : r.first;
			m.compat_last = maxDate(m.compat_last, r.last);
			bump(m.platforms, platformName.get(r.id_platform) || '?', r.n);
			m.max_value = Math.max(m.max_value, Number(r.max_value) || 0);
			const d = driverOf(m, i);
			d.compat += Number(r.n);
			d.last = maxDate(d.last, r.last);
		}
		for (const r of compatCpus)
		{
			const [m] = modelOf(r.id_gpu);
			if (m)
				bump(m.cpus, cpuName(cpuSummary.get(r.id_cpu)), r.n);
		}
		for (const r of compatRatings)
		{
			const [m] = modelOf(r.id_gpu);
			if (m)
				bump(m.ratings, ratingName.get(r.id_compat_rating) || String(r.id_compat_rating), r.n);
		}
		for (const r of msgLast)
		{
			const [m, i] = modelOf(r.id_gpu);
			if (!m)
				continue;
			m.msg_last = maxDate(m.msg_last, r.last);
			const d = driverOf(m, i);
			d.last = maxDate(d.last, r.last);
		}
		for (const r of recent)
		{
			const [m] = modelOf(r.id_gpu);
			if (!m)
				continue;
			m.recent_reports += Number(r.n);
			bump(m.platforms, platformName.get(r.id_platform) || '?', r.n);
			bump(m.devices, r.device_model, r.n);
			bump(m.os, r.os, r.n);
			m.max_value = Math.max(m.max_value, Number(r.max_value) || 0);
		}
		for (const r of crashRows)
		{
			const [m] = modelOf(r.id_gpu);
			if (m)
				m.crashes.add(r.id_crash);
		}

		const out = new Map();
		for (const m of byId.values())
		{
			const last = maxDate(m.compat_last, m.msg_last);
			if (!last && m.compat == 0)
				continue;   // never seen in a stored report (e.g. only in pruned data)
			const drivers = [...m.drivers.values()].sort((a, b) => (b.last || 0) - (a.last || 0) || b.compat - a.compat);
			out.set(m.id, {
				id: m.id, vendor: m.vendor, model: m.model, gpu_rows: m.gpu_rows,
				apis: top(m.apis, 10), platforms: top(m.platforms, 10),
				compat: m.compat, compat_first: m.compat_first, compat_last: m.compat_last, ratings: top(m.ratings, 10),
				msg_last: m.msg_last, last_seen: last, recent_reports: m.recent_reports,
				devices: top(m.devices, 20), devices_exact: m.devices.size > 0, cpus: top(m.cpus, 20), os: top(m.os, 10),
				newest_version: versionTitle.get(m.max_value) || '', newest_version_value: m.max_value,
				open_crashes: m.crashes.size, crash_ids: [...m.crashes],
				driver_count: drivers.length, drivers,
				search: (m.vendor + ' ' + m.model).toLowerCase(),
			});
		}
		state = { models: out, built: new Date(), seconds: (Date.now() - started) / 1000 };
	}
	catch (err)
	{
		console.error('Error refreshing GPU statistics', err);
	}
	finally
	{
		running = false;
	}
}

async function refreshHeavy()
{
	const started = Date.now();
	try
	{
		const notBlocked = kinds.notBlockedClause('m.id_msg_kind');
		const [rows] = await pool.query(`
			SELECT /*+ MAX_EXECUTION_TIME(600000) */ gi.id_gpu_model, m.id_msg_kind, COUNT(DISTINCT m.id_msg) AS msgs, SUM(mg.hits) AS hits
			FROM report_messages AS m
				INNER JOIN report_message_gpus AS mg USING (id_msg)
				INNER JOIN report_gpu_info AS gi USING (id_gpu)
			WHERE m.status IN ('new', 'reoccurring') ${notBlocked ? 'AND ' + notBlocked : ''}
			GROUP BY gi.id_gpu_model, m.id_msg_kind`, null);
		const [kindRows] = await pool.query(`SELECT id_msg_kind, message FROM report_message_kinds`, null);
		const kindText = new Map(kindRows.map(k => [k.id_msg_kind, k.message]));
		const byModel = new Map();
		for (const r of rows)
		{
			let m = byModel.get(r.id_gpu_model);
			if (!m)
				byModel.set(r.id_gpu_model, m = { open: 0, hits: 0, kinds: [] });
			m.open += Number(r.msgs);
			m.hits += Number(r.hits);
			m.kinds.push({ id_msg_kind: r.id_msg_kind, message: kindText.get(r.id_msg_kind) || '', open: Number(r.msgs), hits: Number(r.hits) });
		}
		for (const m of byModel.values())
			m.kinds = m.kinds.sort((a, b) => b.hits - a.hits).slice(0, 25);
		heavy = { byModel, built: new Date(), seconds: (Date.now() - started) / 1000 };
	}
	catch (err)
	{
		console.error('Error refreshing GPU message statistics', err);
	}
}

module.exports.refreshLight = refreshLight;
module.exports.refreshHeavy = refreshHeavy;

module.exports.status = function ()
{
	return {
		ready: !!state, built: state ? state.built : null, seconds: state ? state.seconds : null,
		messages_built: heavy ? heavy.built : null, messages_seconds: heavy ? heavy.seconds : null,
		models: state ? state.models.size : 0,
	};
};

function withMessages(m)
{
	const h = heavy ? heavy.byModel.get(m.id) : null;
	return Object.assign({}, m, { open_messages: h ? h.open : (heavy ? 0 : null), open_hits: h ? h.hits : (heavy ? 0 : null) });
}

const ORDERS = {
	last_seen: (a, b) => (b.last_seen || 0) - (a.last_seen || 0),
	compat: (a, b) => b.compat - a.compat,
	messages: (a, b) => (b.open_hits || 0) - (a.open_hits || 0),
	crashes: (a, b) => b.open_crashes - a.open_crashes,
	drivers: (a, b) => b.driver_count - a.driver_count,
	model: (a, b) => a.model.localeCompare(b.model),
};
module.exports.ORDERS = Object.keys(ORDERS);

// filters: vendor, platform, api, text (part of the name), since (Date), min_value (newest PPSSPP version seen >= this), order,
// limit, offset.  Returns { rows, total, ready }.
module.exports.list = function (f)
{
	if (!state)
		return { rows: [], total: 0, ready: false };
	const text = f.text ? String(f.text).toLowerCase() : '';
	let rows = [];
	for (const m of state.models.values())
	{
		if (f.vendor && m.vendor != f.vendor)
			continue;
		if (f.platform && !m.platforms.some(p => p.name == f.platform))
			continue;
		if (f.api && !m.apis.some(a => a.name == f.api))
			continue;
		if (text && !m.search.includes(text))
			continue;
		if (f.since && !(m.last_seen && m.last_seen >= f.since))
			continue;
		if (f.min_value && !(m.newest_version_value >= f.min_value))
			continue;
		rows.push(withMessages(m));
	}
	const cmp = ORDERS[f.order] || ORDERS.last_seen;
	rows.sort((a, b) => cmp(a, b) || (b.last_seen || 0) - (a.last_seen || 0) || a.model.localeCompare(b.model));
	const total = rows.length;
	rows = rows.slice(f.offset || 0, (f.offset || 0) + (f.limit || 100));
	return { rows, total, ready: true };
};

module.exports.get = function (id)
{
	if (!state)
		return null;
	const m = state.models.get(Number(id));
	if (!m)
		return null;
	const out = withMessages(m);
	out.message_kinds = heavy && heavy.byModel.get(m.id) ? heavy.byModel.get(m.id).kinds : (heavy ? [] : null);
	return out;
};

// Choices for the filter menus.
module.exports.facets = function ()
{
	if (!state)
		return { vendors: [], platforms: [], apis: [] };
	const vendors = new Map(), platforms = new Map(), apis = new Map();
	for (const m of state.models.values())
	{
		bump(vendors, m.vendor, 1);
		for (const p of m.platforms)
			bump(platforms, p.name, 1);
		for (const a of m.apis)
			bump(apis, a.name, 1);
	}
	return { vendors: top(vendors, 40).map(x => x.name), platforms: top(platforms, 40).map(x => x.name), apis: top(apis, 10).map(x => x.name) };
};

// Extensions reported by the newest driver row of a model, per API.  Read on demand (small: one gpus row per API).
module.exports.extensions = async function (id)
{
	const [rows] = await pool.query(`
		SELECT x.api, x.driver, e.name
		FROM (
			SELECT gi.api, gi.driver, MAX(gi.id_gpu) AS id_gpu
			FROM report_gpu_info AS gi
			WHERE gi.id_gpu_model = :id AND gi.api <> ''
			GROUP BY gi.api, gi.driver
		) AS x
			INNER JOIN gpu_extension_map AS em USING (id_gpu)
			INNER JOIN gpu_extensions AS e USING (id_gpu_ext)
		ORDER BY x.id_gpu DESC`, { id: Number(id) });
	// Keep only the newest driver per API.
	const byApi = new Map();
	for (const r of rows)
	{
		let a = byApi.get(r.api);
		if (!a)
			byApi.set(r.api, a = { api: r.api, driver: r.driver, names: [] });
		if (a.driver == r.driver)
			a.names.push(r.name);
	}
	return [...byApi.values()].map(a => Object.assign(a, { names: a.names.sort() }));
};
