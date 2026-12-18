'use strict';

const pool = require('./db');
const limits = require('./limits');

// Message blocks (table report_message_blocks, managed with tools/message or the API): one message text of one kind, in one game
// or in every game, that is known noise.  Incoming reports of it are accepted but dropped (outcome blocked_message); blocking marks
// the matching stored messages ignored, unblocking reopens them.  Finer than blocking a whole kind (lib/kinds.js).  The blocks are
// reloaded every minute; hits are counted in memory and added to the table at the same time.
const UPDATE_INTERVAL = 60 * 1000;

// kind id -> Map(text -> { any: block id or 0, games: Map(id_game -> block id) })
let byKind = new Map();
let pendingHits = new Map();

// tools/message only manages the table; it doesn't need the blocks loaded (or a timer keeping it alive).
if (!process.env.MSGBLOCKS_NO_AUTOLOAD)
{
	refresh();
	const intervalID = setInterval(refresh, UPDATE_INTERVAL);
	pool.onEnd(() => clearInterval(intervalID));
}

// The text as the server stores it (lookups.getMessageId).
function storedText(value)
{
	return String(value === undefined ? '' : value).substr(0, limits.FORMATTED_MESSAGE_LENGTH);
}
module.exports.storedText = storedText;

async function flushHits()
{
	if (pendingHits.size == 0)
		return;
	const hits = pendingHits;
	pendingHits = new Map();
	for (const [id, n] of hits)
	{
		await pool.query(`
			UPDATE report_message_blocks
			SET hits = hits + ?, last_hit = NOW()
			WHERE id_block = ?`, [n, id]);
	}
}

async function refresh()
{
	try
	{
		await flushHits();
		const [rows] = await pool.query(`
			SELECT id_block, id_msg_kind, message_text, id_game
			FROM report_message_blocks`, null);
		const next = new Map();
		for (const row of rows)
		{
			const kind = Number(row.id_msg_kind);
			if (!next.has(kind))
				next.set(kind, new Map());
			const texts = next.get(kind);
			if (!texts.has(row.message_text))
				texts.set(row.message_text, { any: 0, games: new Map() });
			const entry = texts.get(row.message_text);
			if (row.id_game === null)
				entry.any = Number(row.id_block);
			else
				entry.games.set(String(row.id_game).toUpperCase(), Number(row.id_block));
		}
		byKind = next;
	}
	catch (err)
	{
		console.error('Error updating message blocks', err);
	}
}

module.exports.refresh = refresh;
module.exports.flush = flushHits;

// Cheap pre-check at ingest: is any block on this kind + text?  (Only then is the game id worth looking up.)
module.exports.mayMatch = function (id_msg_kind, value)
{
	const texts = byKind.get(Number(id_msg_kind));
	return !!texts && texts.has(storedText(value));
};

// The id of the block covering this message (all-games blocks first), or 0.  Counts a hit when count is set.
function find(id_msg_kind, value, id_game, count)
{
	const texts = byKind.get(Number(id_msg_kind));
	const entry = texts && texts.get(storedText(value));
	if (!entry)
		return 0;
	const id = entry.any || entry.games.get(String(id_game || '').toUpperCase()) || 0;
	if (id && count)
		pendingHits.set(id, (pendingHits.get(id) || 0) + 1);
	return id;
}
module.exports.match = (id_msg_kind, value, id_game) => find(id_msg_kind, value, id_game, true);
module.exports.blockedBy = (id_msg_kind, value, id_game) => find(id_msg_kind, value, id_game, false);

function noteFor(id_block)
{
	return 'Blocked (message block #' + id_block + ')';
}

// Stored messages a block covers.  Uses the (id_msg_kind, status, formatted_hash, id_game) index.
function coveredClause(allGames)
{
	return `m.id_msg_kind = :id_msg_kind AND m.formatted_hash = UNHEX(SHA1(:text)) AND m.formatted_message = :text` +
		(allGames ? '' : ' AND m.id_game = :id_game');
}

module.exports.list = async function ()
{
	const [rows] = await pool.query(`
		SELECT b.id_block, b.id_msg_kind, b.message_text, b.id_game, b.id_msg, b.note, b.created_at, b.hits, b.last_hit, mk.message AS template
		FROM report_message_blocks AS b
			LEFT JOIN report_message_kinds AS mk ON mk.id_msg_kind = b.id_msg_kind
		ORDER BY b.id_block`, null);
	return rows;
};

// Blocks the text of message id_msg, in its game or (allGames) in every game.  Marks the covered open messages ignored.  With
// dryRun, only says what it would cover.  Throws if the message doesn't exist; an existing identical block is returned as is.
module.exports.add = async function ({ id_msg, allGames, note, dryRun })
{
	const [msgs] = await pool.query(`
		SELECT id_msg, id_msg_kind, id_game, formatted_message
		FROM report_messages
		WHERE id_msg = ?`, [Number(id_msg)]);
	if (!msgs.length)
		throw new Error('No such message');
	const m = msgs[0];
	const args = { id_msg_kind: m.id_msg_kind, text: m.formatted_message, id_game: m.id_game };
	const [counts] = await pool.query(`
		SELECT COUNT(*) AS messages, SUM(m.status IN ('new', 'reoccurring')) AS open, COUNT(DISTINCT m.id_game) AS games
		FROM report_messages AS m
		WHERE ${coveredClause(allGames)}`, args);
	const out = {
		message: Number(m.id_msg), kind: Number(m.id_msg_kind), text: m.formatted_message, game: allGames ? null : m.id_game,
		all_games: !!allGames, note: String(note || '').substr(0, 255),
		covered_messages: Number(counts[0].messages), open_messages: Number(counts[0].open || 0), games: Number(counts[0].games),
		dry_run: !!dryRun,
	};
	if (dryRun)
		return out;

	const [existing] = await pool.query(`
		SELECT id_block
		FROM report_message_blocks
		WHERE id_msg_kind = :id_msg_kind AND text_hash = UNHEX(SHA1(:text)) AND message_text = :text AND id_game <=> :game`,
	Object.assign({ game: out.game }, args));
	if (existing.length)
	{
		out.id = Number(existing[0].id_block);
		out.existed = true;
		return out;
	}
	const [result] = await pool.query(`
		INSERT INTO report_message_blocks (id_msg_kind, message_text, text_hash, id_game, id_msg, note, created_at)
		VALUES (:id_msg_kind, :text, UNHEX(SHA1(:text)), :game, :id_msg, :note, NOW())`,
	Object.assign({ game: out.game, id_msg: out.message, note: out.note }, args));
	out.id = result.insertId;
	const [ignored] = await pool.query(`
		UPDATE report_messages AS m
		SET m.status = 'ignored', m.resolve_note = :rnote, m.resolved_at = NOW(), m.resolved_version = '', m.resolved_version_value = 0
		WHERE ${coveredClause(allGames)} AND m.status IN ('new', 'reoccurring')`, Object.assign({ rnote: noteFor(out.id) }, args));
	out.ignored_messages = ignored.affectedRows;
	await refresh();
	return out;
};

// Removes a block and reopens (as new) the messages it marked ignored.  Returns null if there's no such block.
module.exports.remove = async function (id_block)
{
	const [rows] = await pool.query(`
		SELECT id_block, id_msg_kind, message_text, id_game
		FROM report_message_blocks
		WHERE id_block = ?`, [Number(id_block)]);
	if (!rows.length)
		return null;
	const b = rows[0];
	await pool.query(`
		DELETE FROM report_message_blocks
		WHERE id_block = ?`, [b.id_block]);
	const [reopened] = await pool.query(`
		UPDATE report_messages AS m
		SET m.status = 'new', m.resolve_note = '', m.resolved_at = NULL, m.resolved_version = '', m.resolved_version_value = 0
		WHERE ${coveredClause(b.id_game === null)} AND m.status = 'ignored' AND m.resolve_note = :rnote`,
	{ id_msg_kind: b.id_msg_kind, text: b.message_text, id_game: b.id_game, rnote: noteFor(b.id_block) });
	await refresh();
	return { id: Number(b.id_block), removed: true, reopened_messages: reopened.affectedRows };
};
