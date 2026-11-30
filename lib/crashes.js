'use strict';

const pool = require('./db');
const lookups = require('./lookups');
const limits = require('./limits');

// Crash groups (table report_crash_groups): every crash message ("Crash: ..." kinds) of a game is put in a group by its crash
// point, so one bug is one row however its stack text varies.  The signature is
//   crash type    the first line without addresses: "Read Word", "Unknown", "CPU Jump", "break instruction"...
//   location      where it crashed, as module.section+offset of the first stack frame that names a module, e.g.
//                 "pes2010_psp.text+6b1f4" (frame "z_un_0886f1d4 [pes2010_psp.text+6b1d4] (0886f1d4+020, ...)" = function
//                 offset + offset in the function).  That doesn't change when the game is loaded at another address.  For a
//                 jump to a bad address the first frame is the caller (RA).  Without such a frame: "pc:0886f1f4" (the PC from
//                 the first line; for jumps "ra:" + RA, since the PC is the bad target).
// report_crash_messages maps each stored crash message (one per distinct text) to its group.
//
// Status works like report_messages: new, resolved (at a version; reopened as reoccurring when reported from that version or
// newer), ignored.

const FIRST_LINE = /^Crash: (.+?) (?:at|to) [0-9a-f]{8} \(PC ([0-9a-f]{8})(?:, RA ([0-9a-f]{8}))?\)/;
const BREAK_LINE = /^Crash: (break instruction) \(PC ([0-9a-f]{8})\)/;
// z_un_0886f1d4 [pes2010_psp.text+6b1d4] (0886f1d4+020, pc: 0886f1f4 sp: 09fdd680)   (module names can be quoted: ["ARKMENU".text+df8f8])
const FRAME = /\[("?)([^\]"\n]+?)\1\.([A-Za-z0-9_]+)\+([0-9a-f]+)\] \([0-9a-f]{8}\+([0-9a-f]+),/;

const TYPE_LENGTH = 48;
const LOCATION_LENGTH = 128;

function isCrash(message)
{
	return String(message || '').startsWith('Crash:');
}
module.exports.isCrash = isCrash;

// { type, location } for a crash message text, or null if it isn't one we understand.
function signature(text)
{
	text = String(text || '');
	const first = text.split('\n', 1)[0];
	let m = first.match(FIRST_LINE);
	let pc, ra;
	let type;
	if (m)
	{
		type = m[1];
		pc = m[2];
		ra = m[3];
	}
	else
	{
		m = first.match(BREAK_LINE);
		if (!m)
			return null;
		type = m[1];
		pc = m[2];
	}

	let location = null;
	for (const line of text.split('\n').slice(1))
	{
		const f = line.match(FRAME);
		if (f)
		{
			const offset = parseInt(f[4], 16) + parseInt(f[5], 16);
			location = f[2] + '.' + f[3] + '+' + offset.toString(16);
			break;
		}
	}
	if (location === null)
		location = ra ? 'ra:' + ra : 'pc:' + pc;
	return { type: type.substr(0, TYPE_LENGTH), location: location.substr(0, LOCATION_LENGTH) };
}
module.exports.signature = signature;

// Adds one incoming crash report to its group (creating it).  ids: from addMessage (id_msg, id_game); parameters: the report.
module.exports.record = async function (ids, parameters)
{
	const sig = signature(parameters.value);
	if (!sig)
		return null;
	const version = String(parameters.version || '').substr(0, limits.VERSION_TITLE_LENGTH);
	const args = {
		id_game: ids.id_game, type: sig.type, location: sig.location, id_msg: ids.id_msg,
		version, version_value: lookups.calcVersionValue(version) || 0,
		modified: parameters.disc_db === 'size_mismatch' ? 1 : 0,
	};
	// LAST_INSERT_ID(id_crash) makes insertId the existing group's id on an update.
	const [result] = await pool.query(`
		INSERT INTO report_crash_groups
			(id_game, crash_type, location, first_report, latest_report, hits, hits_modified, latest_version, latest_version_value, id_msg_latest)
		VALUES (:id_game, :type, :location, NOW(), NOW(), 1, :modified, :version, :version_value, :id_msg) AS n
		ON DUPLICATE KEY UPDATE
			id_crash = LAST_INSERT_ID(report_crash_groups.id_crash),
			status = IF(report_crash_groups.status = 'resolved' AND n.latest_version_value >= report_crash_groups.resolved_version_value,
				'reoccurring', report_crash_groups.status),
			hits = report_crash_groups.hits + 1,
			hits_modified = report_crash_groups.hits_modified + n.hits_modified,
			latest_report = NOW(),
			id_msg_latest = n.id_msg_latest,
			latest_version = IF(n.latest_version_value >= report_crash_groups.latest_version_value, n.latest_version, report_crash_groups.latest_version),
			latest_version_value = GREATEST(report_crash_groups.latest_version_value, n.latest_version_value)`, args);
	const id_crash = result.insertId;
	await pool.query(`
		INSERT IGNORE INTO report_crash_messages (id_msg, id_crash)
		VALUES (?, ?)`, [ids.id_msg, id_crash]);
	return id_crash;
};

// Builds the groups from the crash messages already stored (tools/crashes backfill).  Messages already in a group are skipped,
// so it can be run again.  Hits, first/latest report and the latest version come from report_message_versions; a new group
// is open if any of its messages is open, else ignored if all are ignored, else resolved (at the highest fixed version).
module.exports.backfill = async function (log)
{
	const [kindRows] = await pool.query(`
		SELECT id_msg_kind
		FROM report_message_kinds
		WHERE message LIKE 'Crash:%'`, null);
	const kindIds = kindRows.map(r => r.id_msg_kind);
	if (kindIds.length == 0)
		return { messages: 0, groups: 0 };

	let after = 0, messages = 0, unparsed = 0;
	const touched = new Set();
	for (;;)
	{
		const [rows] = await pool.query(`
			SELECT m.id_msg, m.id_game, m.formatted_message, m.status, m.resolved_version, m.resolved_version_value
			FROM report_messages AS m
			LEFT JOIN report_crash_messages AS cm USING (id_msg)
			WHERE m.id_msg_kind IN (:kinds) AND m.id_msg > :after AND cm.id_msg IS NULL
			ORDER BY m.id_msg
			LIMIT 1000`, { kinds: kindIds, after });
		if (rows.length == 0)
			break;
		after = rows[rows.length - 1].id_msg;
		const ids = rows.map(r => r.id_msg);
		const [stats] = await pool.query(`
			SELECT mv.id_msg, SUM(mv.hits) AS hits, MIN(mv.first_report) AS first_report, MAX(mv.latest_report) AS latest_report,
				SUBSTRING_INDEX(GROUP_CONCAT(v.title ORDER BY v.value DESC, mv.latest_report DESC SEPARATOR '\\n'), '\\n', 1) AS latest_version,
				MAX(v.value) AS latest_version_value
			FROM report_message_versions AS mv
			INNER JOIN versions AS v USING (id_version)
			WHERE mv.id_msg IN (:ids)
			GROUP BY mv.id_msg`, { ids });
		const byMsg = new Map(stats.map(s => [s.id_msg, s]));
		for (const r of rows)
		{
			const sig = signature(r.formatted_message);
			const s = byMsg.get(r.id_msg);
			if (!sig || !s)
			{
				unparsed++;
				continue;
			}
			const open = r.status == 'new' || r.status == 'reoccurring';
			const args = {
				id_game: r.id_game, type: sig.type, location: sig.location, id_msg: r.id_msg,
				hits: Number(s.hits), first_report: s.first_report, latest_report: s.latest_report,
				version: String(s.latest_version || '').substr(0, limits.VERSION_TITLE_LENGTH), version_value: Number(s.latest_version_value || 0),
				status: open ? 'new' : r.status, resolved_version: r.resolved_version || '', resolved_version_value: Number(r.resolved_version_value || 0),
			};
			// Status of an existing group: open wins; else resolved wins over ignored, at the higher fixed version.
			const [result] = await pool.query(`
				INSERT INTO report_crash_groups
					(id_game, crash_type, location, status, resolved_version, resolved_version_value, first_report, latest_report, hits,
					latest_version, latest_version_value, id_msg_latest)
				VALUES (:id_game, :type, :location, :status, :resolved_version, :resolved_version_value, :first_report, :latest_report, :hits,
					:version, :version_value, :id_msg) AS n
				ON DUPLICATE KEY UPDATE
					id_crash = LAST_INSERT_ID(report_crash_groups.id_crash),
					status = CASE
						WHEN report_crash_groups.status IN ('new', 'reoccurring') OR n.status = 'new' THEN 'new'
						WHEN report_crash_groups.status = 'resolved' OR n.status = 'resolved' THEN 'resolved'
						ELSE 'ignored' END,
					resolved_version = IF(n.resolved_version_value > report_crash_groups.resolved_version_value, n.resolved_version, report_crash_groups.resolved_version),
					resolved_version_value = GREATEST(report_crash_groups.resolved_version_value, n.resolved_version_value),
					first_report = LEAST(report_crash_groups.first_report, n.first_report),
					id_msg_latest = IF(n.latest_report > report_crash_groups.latest_report, n.id_msg_latest, report_crash_groups.id_msg_latest),
					latest_report = GREATEST(report_crash_groups.latest_report, n.latest_report),
					hits = report_crash_groups.hits + n.hits,
					latest_version = IF(n.latest_version_value > report_crash_groups.latest_version_value, n.latest_version, report_crash_groups.latest_version),
					latest_version_value = GREATEST(report_crash_groups.latest_version_value, n.latest_version_value)`, args);
			await pool.query(`
				INSERT IGNORE INTO report_crash_messages (id_msg, id_crash)
				VALUES (?, ?)`, [r.id_msg, result.insertId]);
			touched.add(result.insertId);
			messages++;
		}
		if (log)
			log(`... id_msg ${after}: ${messages} messages in ${touched.size} groups, ${unparsed} not understood`);
	}
	return { messages, groups: touched.size, unparsed };
};
