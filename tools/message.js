'use strict';

// Message blocks: one message text of a kind, in one game or in every game, whose reports are accepted but dropped
// (lib/msgblocks.js has the details).  Run through tools/message, which loads ./config.  See README.server.md.
//
//   tools/message list                                       all blocks
//   tools/message block <message id> [--all-games] [--note "..."] [--dry-run]
//   tools/message unblock <block id>...                      removes the block, reopens the messages it marked ignored

process.env.MSGBLOCKS_NO_AUTOLOAD = '1';
const pool = require('../lib/db');
const msgblocks = require('../lib/msgblocks');

const USAGE = 'usage: tools/message list | block <message id> [--all-games] [--note "..."] [--dry-run] | unblock <block id>...\n' +
	'  The message id is the number in /logs/message/<id>.  Takes effect in the server within a minute.';

function short(s, n)
{
	s = String(s).replace(/\s+/g, ' ');
	return s.length > n ? s.substr(0, n - 3) + '...' : s;
}

async function main()
{
	const argv = process.argv.slice(2);
	const flags = { note: '', allGames: false, dryRun: false };
	const rest = [];
	for (let i = 0; i < argv.length; i++)
	{
		if (argv[i] === '--note')
			flags.note = argv[++i] || '';
		else if (argv[i] === '--all-games')
			flags.allGames = true;
		else if (argv[i] === '--dry-run')
			flags.dryRun = true;
		else
			rest.push(argv[i]);
	}
	const [command, ...args] = rest;
	const ids = args.map(Number);
	if (ids.some(id => !Number.isInteger(id) || id <= 0))
		throw new Error('Ids must be positive numbers.\n' + USAGE);

	if (command === 'list' && ids.length === 0)
	{
		const rows = await msgblocks.list();
		if (!rows.length)
			console.log('No messages are blocked.');
		for (const b of rows)
			console.log(`#${String(b.id_block).padEnd(4)} kind ${String(b.id_msg_kind).padStart(5)}  ${String(b.id_game || 'all games').padEnd(18)}` +
				`  ${String(b.hits).padStart(7)} dropped  (msg ${b.id_msg})  ${short(b.message_text, 80)}${b.note ? '  [' + b.note + ']' : ''}`);
		return;
	}
	if (command === 'block' && ids.length === 1)
	{
		const r = await msgblocks.add({ id_msg: ids[0], allGames: flags.allGames, note: flags.note, dryRun: flags.dryRun });
		console.log(`${r.dry_run ? 'Would block' : r.existed ? 'Already blocked as #' + r.id : 'Block #' + r.id}: kind ${r.kind}, ` +
			`${r.all_games ? 'all games' : r.game}: ${short(r.text, 100)}`);
		console.log(`  covers ${r.covered_messages} stored messages in ${r.games} games (${r.open_messages} open)` +
			(r.ignored_messages !== undefined ? `; marked ${r.ignored_messages} ignored` : ''));
		return;
	}
	if (command === 'unblock' && ids.length > 0)
	{
		for (const id of ids)
		{
			const r = await msgblocks.remove(id);
			console.log(r ? `#${id}: removed, reopened ${r.reopened_messages} messages` : `#${id}: no such block`);
		}
		return;
	}
	console.log(USAGE);
	process.exitCode = 2;
}

main()
	.catch(err => { console.error(err.message); process.exitCode = 1; })
	.finally(() => pool.end());
