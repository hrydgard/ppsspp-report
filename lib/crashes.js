'use strict';

const pool = require('./db');
const lookups = require('./lookups');
const limits = require('./limits');

// Crash groups (table report_crash_groups): every crash message ("Crash: ..." kinds) of a game is put in a group by its crash
// point, so one bug is one row however its stack text varies.  The key is game + location:
//   location      where it crashed, as module.section+offset of the first stack frame that names a module, e.g.
//                 "pes2010_psp.text+6b1f4" (frame "z_un_0886f1d4 [pes2010_psp.text+6b1d4] (0886f1d4+020, ...)" = function
//                 offset + offset in the function).  That doesn't change when the game is loaded at another address.  For a
//                 jump to a bad address the first frame is the caller (RA).  Without such a frame: "pc:0886f1f4" (the PC from
//                 the first line; for jumps "ra:" + RA, since the PC is the bad target).
// The crash type (the first line without addresses: "Read Word", "Unknown", "CPU Jump", "break instruction"...) isn't part of
// the key: one bad pointer at one instruction can come out as "Read Word" or "Unknown" depending on its value.  crash_type is
// the latest one, crash_types every one seen (comma-separated).
// user_note: a note for players about this crash (known issue, workaround, "fixed in v1.20.5, please update"), set with
// POST /api/v1/crashes/:id/note.  record() returns it, so the reply to the app can carry it later.
// report_crash_messages maps each stored crash message (one per distinct text) to its group.
//
// Status works like report_messages: new, resolved (at a version; reopened as reoccurring when reported from that version or
// newer), ignored.

const FIRST_LINE = /^Crash: (.+?) (?:at|to) [0-9a-f]{8} \(PC ([0-9a-f]{8})(?:, RA ([0-9a-f]{8}))?\)/;
const BREAK_LINE = /^Crash: (break instruction) \(PC ([0-9a-f]{8})\)/;
// z_un_0886f1d4 [pes2010_psp.text+6b1d4] (0886f1d4+020, pc: 0886f1f4 sp: 09fdd680)   (module names can be quoted: ["ARKMENU".text+df8f8])
const FRAME = /\[("?)([^\]"\n]+?)\1\.([A-Za-z0-9_]+)\+([0-9a-f]+)\] \([0-9a-f]{8}\+([0-9a-f]+),/;

const TYPE_LENGTH = 48;
// crash_types plus the new report's type, if it isn't listed yet (types have no commas).
const ADD_TYPE = `IF(FIND_IN_SET(n.crash_type, report_crash_groups.crash_types), report_crash_groups.crash_types,
	LEFT(CONCAT(report_crash_groups.crash_types, ',', n.crash_type), 255))`;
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
// Returns { id_crash, user_note } (user_note '' when none), or null for a text that isn't a crash we understand.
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
			(id_game, crash_type, crash_types, location, first_report, latest_report, hits, hits_modified, latest_version, latest_version_value, id_msg_latest)
		VALUES (:id_game, :type, :type, :location, NOW(), NOW(), 1, :modified, :version, :version_value, :id_msg) AS n
		ON DUPLICATE KEY UPDATE
			id_crash = LAST_INSERT_ID(report_crash_groups.id_crash),
			crash_type = n.crash_type,
			crash_types = ${ADD_TYPE},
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
	const [notes] = await pool.query(`
		SELECT user_note
		FROM report_crash_groups
		WHERE id_crash = ?`, [id_crash]);
	return { id_crash, user_note: notes.length ? notes[0].user_note : '' };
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
		// Modified disc images: only known from the individual reports (newest 100 per message, disc_db sent by newer builds).
		const [mods] = await pool.query(`
			SELECT id_msg, COUNT(*) AS n
			FROM report_message_reports
			WHERE id_msg IN (:ids) AND disc_db = 'size_mismatch'
			GROUP BY id_msg`, { ids });
		const modByMsg = new Map(mods.map(m => [m.id_msg, Number(m.n)]));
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
				id_game: r.id_game, type: sig.type, location: sig.location, id_msg: r.id_msg, modified: modByMsg.get(r.id_msg) || 0,
				hits: Number(s.hits), first_report: s.first_report, latest_report: s.latest_report,
				version: String(s.latest_version || '').substr(0, limits.VERSION_TITLE_LENGTH), version_value: Number(s.latest_version_value || 0),
				status: open ? 'new' : r.status, resolved_version: r.resolved_version || '', resolved_version_value: Number(r.resolved_version_value || 0),
			};
			// Status of an existing group: open wins; else resolved wins over ignored, at the higher fixed version.
			const [result] = await pool.query(`
				INSERT INTO report_crash_groups
					(id_game, crash_type, crash_types, location, status, resolved_version, resolved_version_value, first_report, latest_report, hits,
					hits_modified, latest_version, latest_version_value, id_msg_latest)
				VALUES (:id_game, :type, :type, :location, :status, :resolved_version, :resolved_version_value, :first_report, :latest_report, :hits,
					:modified, :version, :version_value, :id_msg) AS n
				ON DUPLICATE KEY UPDATE
					id_crash = LAST_INSERT_ID(report_crash_groups.id_crash),
					crash_type = IF(n.latest_report > report_crash_groups.latest_report, n.crash_type, report_crash_groups.crash_type),
					crash_types = ${ADD_TYPE},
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
					hits_modified = report_crash_groups.hits_modified + n.hits_modified,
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

// ---- Reading and changing groups (the /crashes pages and /api/v1/crashes) ----

const REAL_ID_SQL = "c.id_game REGEXP '^(UL|UC|NP)[A-Z]{2}[0-9]{5}'";
const COLUMNS = `c.id_crash, c.id_game, g.title AS game_title, c.crash_type, c.crash_types, c.location, c.status, c.resolved_version, c.resolved_version_value,
	c.resolve_note, c.resolved_at, c.user_note, c.user_note_at, c.hits, c.hits_modified, c.first_report, c.latest_report, c.latest_version, c.latest_version_value, c.id_msg_latest`;
const OPEN = "('new', 'reoccurring')";
// The oldest PPSSPP version any of the group's messages was reported from.
const FIRST_VERSION = `(SELECT v.title
		FROM report_crash_messages AS fm
			INNER JOIN report_message_versions AS fv ON fv.id_msg = fm.id_msg
			INNER JOIN versions AS v ON v.id_version = fv.id_version
		WHERE fm.id_crash = c.id_crash
		ORDER BY v.value, fv.first_report
		LIMIT 1) AS first_version`;

// args: status (open = default, new, resolved, reoccurring, ignored, any), min_value (latest report from that version or newer),
// real_ids (only real PSP serials), unmodified (leave out groups whose every report came from a modified disc image), game,
// location (one crash point in every game), order (latest | hits), limit, offset.  Returns { rows, total, hits }.
module.exports.list = async function (args)
{
	const where = [];
	const params = {};
	const status = args.status || 'open';
	if (status == 'open')
		where.push('c.status IN ' + OPEN);
	else if (status != 'any')
	{
		where.push('c.status = :status');
		params.status = status;
	}
	if (args.min_value)
	{
		where.push('c.latest_version_value >= :min_value');
		params.min_value = args.min_value;
	}
	if (args.real_ids)
		where.push(REAL_ID_SQL);
	if (args.unmodified)
		where.push('c.hits_modified < c.hits');
	if (args.game)
	{
		// An ID that can't be stored (lookups.isValidGameId) matches nothing; comparing it would be a MySQL error.
		where.push(lookups.isValidGameId(String(args.game)) ? 'c.id_game = :game' : 'FALSE');
		params.game = String(args.game);
	}
	if (args.location)
	{
		where.push('c.location = :location');
		params.location = String(args.location);
	}
	const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
	const order = args.order == 'hits' ? 'c.hits DESC, c.id_crash DESC' : 'c.latest_report DESC, c.id_crash DESC';
	params.limit = args.limit || 50;
	params.offset = args.offset || 0;
	const [[rows], [totals]] = await Promise.all([
		pool.query(`
			SELECT ${COLUMNS}, ${FIRST_VERSION},
				(SELECT COUNT(*) FROM report_crash_messages AS cm WHERE cm.id_crash = c.id_crash) AS messages,
				(SELECT COUNT(*) FROM report_crash_groups AS o WHERE o.location = c.location AND o.id_crash <> c.id_crash) AS other_games
			FROM report_crash_groups AS c
				LEFT JOIN games AS g ON g.id_game = c.id_game
			${whereSql}
			ORDER BY ${order}
			LIMIT :limit OFFSET :offset`, params),
		pool.query(`
			SELECT COUNT(*) AS total, COALESCE(SUM(c.hits), 0) AS hits
			FROM report_crash_groups AS c
			${whereSql}`, params),
	]);
	return { rows, total: Number(totals[0].total), hits: Number(totals[0].hits) };
};

module.exports.get = async function (id_crash)
{
	const [rows] = await pool.query(`
		SELECT ${COLUMNS}, ${FIRST_VERSION},
			(SELECT COUNT(*) FROM report_crash_messages AS cm WHERE cm.id_crash = c.id_crash) AS messages
		FROM report_crash_groups AS c
			LEFT JOIN games AS g ON g.id_game = c.id_game
		WHERE c.id_crash = ?`, [id_crash]);
	return rows[0] || null;
};

// The group's messages (distinct stack texts), most hits first.
module.exports.messages = async function (id_crash, limit)
{
	const [rows] = await pool.query(`
		SELECT m.id_msg, m.status, m.formatted_message,
			(SELECT SUM(mv.hits) FROM report_message_versions AS mv WHERE mv.id_msg = m.id_msg) AS hits,
			(SELECT MAX(mv.latest_report) FROM report_message_versions AS mv WHERE mv.id_msg = m.id_msg) AS latest_report
		FROM report_crash_messages AS cm
			INNER JOIN report_messages AS m USING (id_msg)
		WHERE cm.id_crash = ?
		ORDER BY hits DESC, m.id_msg DESC
		LIMIT ?`, [id_crash, limit || 100]);
	return rows;
};

// Changes the status of groups, and the same for their messages so the /logs lists agree.  action resolve (needs version: fixed
// in), ignore (version optional: "as of"), reopen.  A group already reported from that version or newer is skipped (the fix
// can't be in it) unless force.  Returns one result per id.
module.exports.setStatus = async function ({ ids, action, version, version_value, note, force, dry_run })
{
	const newStatus = { resolve: 'resolved', ignore: 'ignored', reopen: 'new' }[action];
	const done = { resolve: 'resolved', ignore: 'ignored', reopen: 'reopened' }[action];
	const [rows] = await pool.query(`
		SELECT id_crash, status, resolved_version, resolved_version_value, resolve_note, latest_version, latest_version_value
		FROM report_crash_groups
		WHERE id_crash IN (?)`, [ids]);
	const byId = new Map(rows.map(r => [r.id_crash, r]));
	const results = [];
	const change = [];
	for (const id of ids)
	{
		const c = byId.get(id);
		if (!c)
		{
			results.push({ id, result: 'not_found' });
			continue;
		}
		const result = { id, status_before: c.status };
		const same = c.status == newStatus && (action == 'reopen' ||
			(Number(c.resolved_version_value) == version_value && c.resolved_version == version && c.resolve_note == note));
		if (same)
			result.result = 'unchanged';
		else if (version_value > 0 && !force && Number(c.latest_version_value) >= version_value)
		{
			result.result = 'skipped_seen_in_version';
			result.seen_version = c.latest_version;
		}
		else
		{
			result.result = dry_run ? 'would_be_' + done : done;
			change.push(id);
		}
		results.push(result);
	}
	let messages = 0;
	if (!dry_run && change.length)
	{
		const params = { change, new_status: newStatus, version: version || '', version_value: version_value || 0, note: note || '' };
		const set = (t) => action == 'reopen' ?
			`${t}.status = 'new', ${t}.resolved_version_value = 0, ${t}.resolved_version = '', ${t}.resolve_note = :note, ${t}.resolved_at = NULL` :
			`${t}.status = :new_status, ${t}.resolved_version_value = :version_value, ${t}.resolved_version = :version, ${t}.resolve_note = :note, ${t}.resolved_at = NOW()`;
		await pool.query(`UPDATE report_crash_groups AS c SET ${set('c')} WHERE c.id_crash IN (:change)`, params);
		// Messages: resolve/ignore the open ones; reopen the ones that were closed.
		const [r] = await pool.query(`
			UPDATE report_messages AS m
				INNER JOIN report_crash_messages AS cm ON cm.id_msg = m.id_msg
			SET ${set('m')}
			WHERE cm.id_crash IN (:change) AND m.status ${action == 'reopen' ? 'NOT IN' : 'IN'} ${OPEN}`, params);
		messages = r.affectedRows;
	}
	return { results, changed_groups: dry_run ? 0 : change.length, changed_messages: messages };
};

// Sets (or with '' clears) the note for players on a group.  Returns false if there's no such group.
module.exports.setUserNote = async function (id_crash, note)
{
	const [result] = await pool.query(`
		UPDATE report_crash_groups
		SET user_note = ?, user_note_at = IF(? = '', NULL, NOW())
		WHERE id_crash = ?`, [note, note, id_crash]);
	return result.affectedRows > 0;
};
