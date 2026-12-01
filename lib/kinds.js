'use strict';

const pool = require('./db');

// Message kinds marked blocked (report_message_kinds.blocked = 1, set with tools/kind) are known noise: incoming
// messages of those kinds are accepted but dropped.  The list is reloaded every minute.
const UPDATE_INTERVAL = 60 * 1000;

let blocked = new Set();
// Crash kinds ("Crash: ..."): /logs and /logs/all leave them out, they have their own tab (/crashes, lib/crashes.js).
let crash = new Set();

refresh();
const intervalID = setInterval(refresh, UPDATE_INTERVAL);
pool.onEnd(() => clearInterval(intervalID));

async function refresh()
{
	try
	{
		const [rows] = await pool.query(`
			SELECT id_msg_kind
			FROM report_message_kinds
			WHERE blocked = 1`, null);
		blocked = new Set(rows.map(row => Number(row.id_msg_kind)));
		const [crashRows] = await pool.query(`
			SELECT id_msg_kind
			FROM report_message_kinds
			WHERE message LIKE 'Crash:%'`, null);
		crash = new Set(crashRows.map(row => Number(row.id_msg_kind)));
	}
	catch (err)
	{
		console.error('Error updating blocked message kinds', err);
	}
}

module.exports.refresh = refresh;

module.exports.isBlocked = function (id_msg_kind)
{
	return blocked.has(Number(id_msg_kind));
};

// SQL condition that leaves out messages of blocked kinds (ids are integers from the DB), or null when none are blocked.
module.exports.notBlockedClause = function (column)
{
	if (blocked.size == 0)
		return null;
	return column + ' NOT IN (' + Array.from(blocked).map(Number).join(', ') + ')';
};

// SQL condition that leaves out crash messages, or null when there are no crash kinds.
module.exports.notCrashClause = function (column)
{
	if (crash.size == 0)
		return null;
	return column + ' NOT IN (' + Array.from(crash).map(Number).join(', ') + ')';
};
