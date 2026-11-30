'use strict';

// Block rules: reports from games matching a rule are accepted but dropped (lib/blockrules.js has the details).
// Run through tools/block, which loads ./config.  See README.server.md.
//
//   tools/block list
//   tools/block test <match> <pattern> [scope] [--keep-real-ids]   what a rule would match (games, stored messages); changes nothing
//   tools/block add <match> <pattern> [scope] [--keep-real-ids] [--note "..."] [--ignore-existing]
//   tools/block remove <id>...
//
// match: game | game_prefix | title | module      scope: all (default) | messages | crashes
// --ignore-existing marks the matching games' open messages ignored, so they leave the /logs lists.
// --keep-real-ids skips games with a real PSP serial (ULUS10597...) unless the report says the disc image is modified.

process.env.BLOCKRULES_NO_AUTOLOAD = '1';
const pool = require('../lib/db');
const blockrules = require('../lib/blockrules');

const USAGE = 'usage: tools/block list | test <match> <pattern> [scope] | add <match> <pattern> [scope] [--keep-real-ids] [--note "..."] [--ignore-existing] | remove <id>...\n' +
	'  match: ' + blockrules.MATCH_TYPES.join(' | ') + '    scope: ' + blockrules.SCOPES.join(' | ') + ' (default all)';

function printResult(r)
{
	console.log(`${r.dry_run ? 'Would match' : 'Rule #' + r.id + ' matches'}: ${r.matching_games} games with ${r.stored_messages} stored messages (${r.open_messages} open)` +
		(r.ignored_messages !== undefined ? `; marked ${r.ignored_messages} open messages ignored` : ''));
	for (const g of r.games)
		console.log(`  ${String(g.messages).padStart(6)} msgs ${String(g.open).padStart(6)} open  ${g.id_game.padEnd(18)} ${String(g.title).substr(0, 50)}  [${g.module_name || ''}]`);
	if (r.matching_games > r.games.length)
		console.log(`  ... and ${r.matching_games - r.games.length} more`);
}

async function main()
{
	const argv = process.argv.slice(2);
	const flags = { note: '', ignoreExisting: false, keepRealIds: false };
	const rest = [];
	for (let i = 0; i < argv.length; i++)
	{
		if (argv[i] === '--note')
			flags.note = argv[++i] || '';
		else if (argv[i] === '--ignore-existing')
			flags.ignoreExisting = true;
		else if (argv[i] === '--keep-real-ids')
			flags.keepRealIds = true;
		else
			rest.push(argv[i]);
	}
	const [command, ...args] = rest;

	if (command === 'list')
	{
		const rows = await blockrules.list();
		if (rows.length === 0)
			console.log('No block rules.');
		for (const r of rows)
			console.log(`#${String(r.id_rule).padEnd(4)} ${r.match_type.padEnd(11)} ${r.scope.padEnd(8)} ${String(r.hits).padStart(7)} hits  ` +
				`${JSON.stringify(r.pattern)}${r.keep_real_ids ? ' keep-real-ids' : ''}${r.note ? '  (' + r.note + ')' : ''}${r.last_hit ? '  last ' + r.last_hit.toISOString().substr(0, 16) : ''}`);
		return;
	}
	if ((command === 'test' || command === 'add') && (args.length === 2 || args.length === 3))
	{
		printResult(await blockrules.add({ match: args[0], pattern: args[1], scope: args[2], keepRealIds: flags.keepRealIds, note: flags.note,
			ignoreExisting: flags.ignoreExisting, dryRun: command === 'test' }));
		if (command === 'add')
			console.log('Takes effect in the server within a minute.');
		return;
	}
	if (command === 'remove' && args.length)
	{
		for (const id of args)
			console.log(`#${id}: ${await blockrules.remove(id) ? 'removed' : 'no such rule'}`);
		console.log('Takes effect in the server within a minute. Messages marked ignored stay ignored.');
		return;
	}
	console.log(USAGE);
	process.exitCode = 2;
}

main()
	.catch(err => { console.error(err.message); process.exitCode = 1; })
	.finally(() => pool.end());
