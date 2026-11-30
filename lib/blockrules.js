'use strict';

const pool = require('./db');

// Block rules (table report_block_rules, managed with tools/block or POST /api/v1/block-rules): reports from games that match
// a rule are accepted but dropped (outcome blocked_game).  Meant for modified games (eFootball/PES patches with made-up IDs and
// titles), the XMB, firmware updaters and so on.  The rules are reloaded every minute; hits are counted in memory and added to
// the table at the same time.
//
// match:
//   game         exact game ID as stored (e.g. ULUS10537_1.00), case-insensitive
//   game_prefix  game ID starts with this (e.g. VSHM00000_, BETEGAMING)
//   title        JavaScript regular expression on the game title, case-insensitive (e.g. \befootball\b)
//   module       module name: the boot module the app reports (module_name), or a module in a crash's stack trace
//                ([pes2010_psp.text+...]), case-insensitive
// scope:
//   all          messages and compat reports
//   messages     all messages (no compat reports)
//   crashes      only crash messages (kinds starting with "Crash:")
// keep_real_ids: don't block games with a real PSP serial (ULUS10597, NPJH50001...), e.g. the original PES games that eFootball
//   mods are built from, unless the report says the disc image doesn't match the game DB (disc_db size_mismatch, a modified copy).
const UPDATE_INTERVAL = 60 * 1000;

const MATCH_TYPES = ['game', 'game_prefix', 'title', 'module'];
const SCOPES = ['all', 'messages', 'crashes'];
const REAL_ID = /^(UL|UC|NP)[A-Z]{2}\d{5}(_|$)/i;
module.exports.MATCH_TYPES = MATCH_TYPES;
module.exports.SCOPES = SCOPES;

let rules = [];
let pendingHits = new Map();

// tools/block only manages the table; it doesn't need the rules loaded (or a timer keeping it alive).
if (!process.env.BLOCKRULES_NO_AUTOLOAD)
{
	refresh();
	const intervalID = setInterval(refresh, UPDATE_INTERVAL);
	pool.onEnd(() => clearInterval(intervalID));
}

function escapeRegExp(s)
{
	return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Throws on a bad pattern (invalid regex, empty).
function compile(row)
{
	const pattern = String(row.pattern);
	if (pattern === '')
		throw new Error('Empty pattern');
	const rule = { id: Number(row.id_rule), match: row.match_type, pattern, scope: row.scope, keepRealIds: !!Number(row.keep_real_ids || 0) };
	switch (row.match_type)
	{
	case 'game':
		rule.value = pattern.toUpperCase();
		break;
	case 'game_prefix':
		rule.value = pattern.toUpperCase();
		break;
	case 'title':
		rule.regex = new RegExp(pattern, 'iu');
		break;
	case 'module':
		rule.value = pattern.toLowerCase();
		// Stack frames look like: z_un_0886f1d4 [pes2010_psp.text+6b1d4] (some names are quoted: ["ARKMENU".text+df8f8]).
		rule.regex = new RegExp('\\["?' + escapeRegExp(pattern) + '"?\\.(text|data)\\+', 'i');
		break;
	default:
		throw new Error('Unknown match type ' + row.match_type);
	}
	return rule;
}
module.exports.compile = compile;

async function flushHits()
{
	if (pendingHits.size == 0)
		return;
	const hits = pendingHits;
	pendingHits = new Map();
	for (const [id, n] of hits)
	{
		await pool.query(`
			UPDATE report_block_rules
			SET hits = hits + ?, last_hit = NOW()
			WHERE id_rule = ?`, [n, id]);
	}
}

async function refresh()
{
	try
	{
		await flushHits();
		const [rows] = await pool.query(`
			SELECT id_rule, match_type, pattern, scope, keep_real_ids
			FROM report_block_rules`, null);
		const compiled = [];
		for (const row of rows)
		{
			try
			{
				compiled.push(compile(row));
			}
			catch (err)
			{
				console.error('Skipping block rule', row.id_rule, err.message);
			}
		}
		rules = compiled;
	}
	catch (err)
	{
		console.error('Error updating block rules', err);
	}
}

module.exports.refresh = refresh;
module.exports.flush = flushHits;

function isCrash(message)
{
	return String(message || '').startsWith('Crash:');
}
module.exports.isCrash = isCrash;

function isRealId(game)
{
	return REAL_ID.test(String(game || ''));
}
module.exports.isRealId = isRealId;

// Does one rule match a report?  type is 'message' or 'compat'; r has game, game_title, module_name, and for messages message
// (the template) and value (the formatted text).
function ruleMatches(rule, type, r)
{
	if (type == 'compat' && rule.scope != 'all')
		return false;
	if (type == 'message' && rule.scope == 'crashes' && !isCrash(r.message))
		return false;
	const game = String(r.game || '').toUpperCase();
	if (rule.keepRealIds && isRealId(game) && r.disc_db !== 'size_mismatch')
		return false;
	switch (rule.match)
	{
	case 'game':
		return game === rule.value;
	case 'game_prefix':
		return game.startsWith(rule.value);
	case 'title':
		return rule.regex.test(String(r.game_title || ''));
	case 'module':
		if (String(r.module_name || '').toLowerCase() === rule.value)
			return true;
		return type == 'message' && isCrash(r.message) && rule.regex.test(String(r.value || ''));
	}
	return false;
}
module.exports.ruleMatches = ruleMatches;

// The first rule that blocks this report (its hit is counted), or null.
module.exports.match = function (type, r)
{
	for (const rule of rules)
	{
		if (ruleMatches(rule, type, r))
		{
			pendingHits.set(rule.id, (pendingHits.get(rule.id) || 0) + 1);
			return rule;
		}
	}
	return null;
};

// Validates and normalizes a new rule; throws Error with a readable message.
module.exports.validate = function (match_type, pattern, scope, keep_real_ids)
{
	match_type = String(match_type || '');
	pattern = String(pattern === undefined ? '' : pattern).trim();
	scope = String(scope || 'all');
	if (!MATCH_TYPES.includes(match_type))
		throw new Error('match must be one of ' + MATCH_TYPES.join(', '));
	if (!SCOPES.includes(scope))
		throw new Error('scope must be one of ' + SCOPES.join(', '));
	if (pattern.length == 0 || pattern.length > 255)
		throw new Error('pattern must be 1-255 characters');
	if (match_type == 'game_prefix' && pattern.length < 3)
		throw new Error('A game_prefix must be at least 3 characters');
	try
	{
		compile({ id_rule: 0, match_type, pattern, scope });
	}
	catch (err)
	{
		throw new Error('Bad pattern: ' + err.message);
	}
	return { match_type, pattern, scope, keep_real_ids: keep_real_ids ? 1 : 0 };
};

// Games (from the games table) a rule would match, with their open/total message counts.  For module rules this only sees the
// boot module the game was first reported with (games.module_name) and crash stacks of stored crash messages.
module.exports.matchingGames = async function (rule, limit)
{
	let where, params = {};
	switch (rule.match)
	{
	case 'game':
		where = 'g.id_game = :value';
		params.value = rule.value;
		break;
	case 'game_prefix':
		where = 'g.id_game LIKE :like';
		params.like = rule.value.replace(/[\\%_]/g, '\\$&') + '%';
		break;
	case 'title':
		// MySQL regex syntax differs a bit from JS; filter in JS instead.
		where = '1';
		break;
	case 'module':
		where = `(g.module_name = :value OR g.id_game IN (
			SELECT DISTINCT m.id_game FROM report_messages AS m INNER JOIN report_message_kinds AS mk USING (id_msg_kind)
			WHERE mk.message LIKE 'Crash:%' AND m.formatted_message REGEXP :re))`;
		params.value = rule.value;
		params.re = '\\["?' + rule.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"?\\.(text|data)\\+';
		break;
	}
	const [games] = await pool.query(`
		SELECT g.id_game, g.title, g.module_name
		FROM games AS g
		WHERE ${where}`, params);
	let matched = rule.match == 'title' ? games.filter(g => rule.regex.test(String(g.title || ''))) : games;
	if (rule.keepRealIds)
		matched = matched.filter(g => !isRealId(g.id_game));
	if (matched.length == 0)
		return { games: [], total: 0, messages: 0, open: 0 };
	const ids = matched.map(g => g.id_game);
	const crashOnly = rule.scope == 'crashes' ? `AND m.id_msg_kind IN (SELECT id_msg_kind FROM report_message_kinds WHERE message LIKE 'Crash:%')` : '';
	const [counts] = await pool.query(`
		SELECT m.id_game, COUNT(*) AS messages, SUM(m.status IN ('new', 'reoccurring')) AS open
		FROM report_messages AS m
		WHERE m.id_game IN (:ids) ${crashOnly}
		GROUP BY m.id_game`, { ids });
	const byGame = new Map(counts.map(c => [c.id_game, c]));
	const list = matched.map(g => ({
		id_game: g.id_game, title: g.title, module_name: g.module_name,
		messages: Number((byGame.get(g.id_game) || {}).messages || 0), open: Number((byGame.get(g.id_game) || {}).open || 0),
	})).sort((a, b) => b.messages - a.messages || (a.id_game < b.id_game ? -1 : 1));
	return {
		games: list.slice(0, limit || 50),
		total: list.length,
		messages: list.reduce((s, g) => s + g.messages, 0),
		open: list.reduce((s, g) => s + g.open, 0),
		ids,
	};
};

// Marks the open messages of the given games ignored (with a note naming the rule), so they leave the default lists.  With
// scope crashes, only crash messages.
module.exports.ignoreExisting = async function (ids, rule, note)
{
	if (!ids || ids.length == 0)
		return 0;
	const crashOnly = rule.scope == 'crashes' ? `AND id_msg_kind IN (SELECT id_msg_kind FROM report_message_kinds WHERE message LIKE 'Crash:%')` : '';
	const [result] = await pool.query(`
		UPDATE report_messages
		SET status = 'ignored', resolve_note = :note, resolved_at = NOW(), resolved_version = '', resolved_version_value = 0
		WHERE id_game IN (:ids) AND status IN ('new', 'reoccurring') ${crashOnly}`, { ids, note: String(note).substr(0, 1024) });
	return result.affectedRows;
};

module.exports.list = async function ()
{
	const [rows] = await pool.query(`
		SELECT id_rule, match_type, pattern, scope, keep_real_ids, note, created_at, hits, last_hit
		FROM report_block_rules
		ORDER BY id_rule`, null);
	return rows;
};

// Adds a rule (or, with dryRun, only says what it would match).  With ignoreExisting, the open messages of the matching games
// (crash messages only, for scope crashes) are marked ignored, so they leave the default lists.
module.exports.add = async function ({ match, pattern, scope, keepRealIds, note, ignoreExisting, dryRun })
{
	const v = module.exports.validate(match, pattern, scope, keepRealIds);
	note = String(note || '').substr(0, 255);
	const rule = compile({ id_rule: 0, match_type: v.match_type, pattern: v.pattern, scope: v.scope, keep_real_ids: v.keep_real_ids });
	const found = await module.exports.matchingGames(rule, 50);
	const out = {
		match: v.match_type, pattern: v.pattern, scope: v.scope, keep_real_ids: !!v.keep_real_ids, note,
		matching_games: found.total, stored_messages: found.messages, open_messages: found.open, games: found.games,
		dry_run: !!dryRun,
	};
	if (dryRun)
		return out;
	const [result] = await pool.query(`
		INSERT INTO report_block_rules (match_type, pattern, scope, keep_real_ids, note, created_at)
		VALUES (:match_type, :pattern, :scope, :keep_real_ids, :note, NOW())`, Object.assign({ note }, v));
	out.id = result.insertId;
	if (ignoreExisting)
		out.ignored_messages = await module.exports.ignoreExisting(found.ids, rule, 'Blocked game (block rule #' + out.id + ')');
	await refresh();
	return out;
};

module.exports.remove = async function (id)
{
	const [result] = await pool.query(`
		DELETE FROM report_block_rules
		WHERE id_rule = ?`, [Number(id)]);
	await refresh();
	return result.affectedRows;
};
