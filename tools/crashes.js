'use strict';

// Crash groups (lib/crashes.js).  Run through tools/crashes, which loads ./config.
//
//   tools/crashes backfill      put the stored crash messages that aren't in a group yet into groups (safe to run again)
//   tools/crashes summary       group counts per status, the biggest open groups

const pool = require('../lib/db');
const crashes = require('../lib/crashes');

async function main()
{
	const command = process.argv[2];
	if (command === 'backfill')
	{
		const t = Date.now();
		const r = await crashes.backfill(msg => console.log(msg));
		console.log(`Done in ${((Date.now() - t) / 1000).toFixed(1)}s: ${r.messages} messages put in ${r.groups} groups, ${r.unparsed} not understood.`);
		return;
	}
	if (command === 'summary')
	{
		const [counts] = await pool.query(`
			SELECT status, COUNT(*) AS n, SUM(hits) AS hits
			FROM report_crash_groups
			GROUP BY status`, null);
		for (const c of counts)
			console.log(`${c.status.padEnd(12)} ${String(c.n).padStart(7)} groups ${String(c.hits).padStart(9)} hits`);
		const [top] = await pool.query(`
			SELECT c.id_crash, c.id_game, g.title, c.crash_type, c.location, c.hits, c.latest_version,
				(SELECT COUNT(*) FROM report_crash_messages AS cm WHERE cm.id_crash = c.id_crash) AS messages
			FROM report_crash_groups AS c
			LEFT JOIN games AS g ON g.id_game = c.id_game
			WHERE c.status IN ('new', 'reoccurring')
			ORDER BY c.hits DESC
			LIMIT 25`, null);
		console.log('Biggest open groups:');
		for (const c of top)
			console.log(`#${String(c.id_crash).padEnd(6)} ${String(c.hits).padStart(6)} hits ${String(c.messages).padStart(4)} msgs  ${c.id_game.padEnd(18)} ` +
				`${(c.crash_type + ' @ ' + c.location).padEnd(42)} ${String(c.title || '').substr(0, 30)}  (${c.latest_version})`);
		return;
	}
	console.log('usage: tools/crashes backfill | summary');
	process.exitCode = 2;
}

main()
	.catch(err => { console.error(err.message); process.exitCode = 1; })
	.finally(() => pool.end());
