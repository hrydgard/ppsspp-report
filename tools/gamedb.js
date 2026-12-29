'use strict';

// The game catalogue (lib/gamedb.js).  Run through tools/gamedb, which loads ./config.
//
//   tools/gamedb diff               what a rebuild would change (nothing is written)
//   tools/gamedb build              rebuild and store; prints the changes.  Restart the server afterwards (or wait for the 6-hourly
//                                   game names refresh) so the ad hoc pages pick it up.
//   tools/gamedb show <serial|id|text>   a release: serials, kinds, what joined them; text searches titles
//   tools/gamedb summary            counts by kind and by join source
//   tools/gamedb links [write]      recompute links (Wikidata, forum threads); without "write" only counts
//   tools/gamedb features [write]  recompute feature flags from data/game-features.tsv (also after build)
//   tools/gamedb fetch-wikidata     refresh data/wikidata-psp.json from query.wikidata.org (then links write)
//   tools/gamedb categories [write] [--unassigned]   recompute categories (data/game-categories.tsv, genres, Wikidata)
//
// Sources and hand corrections: data/README.md, data/game-overrides.json.

process.env.GAMENAMES_NO_AUTOLOAD = '1';
const pool = require('../lib/db');
const gamedb = require('../lib/gamedb');
const gamelinks = require('../lib/gamelinks');
const gamecategories = require('../lib/gamecategories');
const gamefeatures = require('../lib/gamefeatures');

async function show(arg)
{
	let ids = [];
	if (/^\d+$/.test(arg))
	{
		const [[r]] = await pool.query(`SELECT COALESCE(
			(SELECT id_release FROM game_releases WHERE id_release = :id),
			(SELECT id_release FROM game_release_redirects WHERE id_old = :id)) AS id`, { id: Number(arg) });
		if (r && r.id)
			ids = [r.id];
		if (r && r.id && r.id != arg)
			console.log(`#${arg} was merged into #${r.id}`);
	}
	else if (/^[A-Za-z]{4}\d{5}/.test(arg))
	{
		const [rows] = await pool.query(`SELECT id_release FROM game_release_serials WHERE serial = :s`, { s: arg.substr(0, 9).toUpperCase() });
		ids = rows.map(r => r.id_release);
	}
	else
	{
		const [rows] = await pool.query(`SELECT id_release FROM game_releases WHERE title LIKE CONCAT('%', :t, '%') OR title_orig LIKE CONCAT('%', :t, '%')
			ORDER BY serial_count DESC LIMIT 20`, { t: arg });
		ids = rows.map(r => r.id_release);
	}
	if (!ids.length)
		console.log('Not found.');
	for (const id of ids)
	{
		const [[rel]] = await pool.query(`SELECT * FROM game_releases WHERE id_release = :id`, { id });
		const [sers] = await pool.query(`
			SELECT s.serial, s.kind, s.source, (SELECT MAX(g.title) FROM games AS g WHERE g.id_game LIKE CONCAT(s.serial, '\\_%')) AS reported
			FROM game_release_serials AS s WHERE s.id_release = :id ORDER BY s.serial`, { id });
		console.log(`#${rel.id_release} ${rel.title}${rel.title_orig ? ' / ' + rel.title_orig : ''}  [${rel.kind}]`);
		for (const s of sers)
			console.log(`    ${s.serial}  ${s.kind.padEnd(13)} ${s.source.padEnd(15)} ${s.reported || ''}`);
	}
}

function printLinks(s, written, review)
{
	console.log(`Links: ${s.links} ${written ? 'stored' : 'would be stored'}; by type ${JSON.stringify(s.by_type)}`);
	console.log(`  Wikidata: ${s.wikidata_releases} releases matched one-to-one; ${s.wikidata_review.length} ambiguous (tools/gamedb links --review)`);
	console.log(s.forum_error ? `  Forum threads: not read (${s.forum_error})` : `  Forum threads: ${JSON.stringify(s.forum)}`);
	console.log(`  Manual: ${s.manual}, suppressed: ${s.suppressed}`);
	if (review)
	{
		for (const r of s.wikidata_review)
			console.log(`  review: release #${r.rel.id_release} ${r.rel.title} [${r.rel.serials.map(x => x.serial).join(' ')}] <-> ${r.items.join(' ')}`);
	}
}

function printFeatures(s, written)
{
	console.log(`Features ${written ? 'stored' : '(dry run)'}: ${s.rows} flags from ${s.lines} lines; ${JSON.stringify(s.by_feature)}`);
	for (const e of s.unmatched)
		console.log(`  line ${e.line}: no release has ${e.serials.join(' ')} (${e.feature}, ${e.title})`);
}

function printCategories(s, written, list)
{
	console.log(`Categories ${written ? 'stored' : '(dry run)'}: ${s.total} releases; by source ${JSON.stringify(s.by_source)}`);
	console.log(`  ${JSON.stringify(s.by_category)}`);
	console.log(`  developer known for ${s.with_developer}, publisher for ${s.with_publisher}, engine for ${s.with_engine}`);
	if (list)
	{
		for (const r of s.unassigned)
			console.log(`${r.serials[0] || ''}\t${r.kind}\t${r.title}\t${r.serials.length}`);
	}
}

async function main()
{
	const [command, arg] = process.argv.slice(2);
	const t = Date.now();
	if (command === 'diff' || command === 'build')
	{
		const res = await gamedb.rebuild(pool, command === 'build');
		for (const line of res.lines)
			console.log(line);
		console.log(`${res.stats.serials} serials in ${res.stats.releases} releases; joins: ${JSON.stringify(res.stats.joins)}`);
		console.log(`${command === 'build' ? 'Stored' : 'Would store'}: ${res.created} new releases, ${res.changed} changed, ${res.removed} removed ` +
			`(${((Date.now() - t) / 1000).toFixed(1)}s).`);
		if (command === 'build')
		{
			printLinks(await gamelinks.rebuild(pool, true), true);
			printCategories(await gamecategories.rebuild(pool, true), true);
			printFeatures(await gamefeatures.rebuild(pool, true), true);
		}
		return;
	}
	if (command === 'links')
		return printLinks(await gamelinks.rebuild(pool, arg === 'write'), arg === 'write', process.argv.includes('--review'));
	if (command === 'categories')
		return printCategories(await gamecategories.rebuild(pool, arg === 'write'), arg === 'write', process.argv.includes('--unassigned'));
	if (command === 'features')
		return printFeatures(await gamefeatures.rebuild(pool, arg === 'write'), arg === 'write');
	if (command === 'fetch-wikidata')
	{
		console.log(`${await gamelinks.fetchWikidata()} Wikidata items saved to data/wikidata-psp.json.`);
		return;
	}
	if (command === 'show' && arg)
		return show(process.argv.slice(3).join(' '));
	if (command === 'summary')
	{
		const [kinds] = await pool.query(`SELECT kind, COUNT(*) AS n, SUM(serial_count) AS serials, SUM(serial_count > 1) AS multi
			FROM game_releases GROUP BY kind ORDER BY n DESC`, null);
		for (const k of kinds)
			console.log(`${k.kind.padEnd(14)} ${String(k.n).padStart(5)} releases, ${String(k.serials).padStart(5)} serials, ${k.multi} with several serials`);
		const [src] = await pool.query(`SELECT source, COUNT(*) AS n FROM game_release_serials GROUP BY source ORDER BY n DESC`, null);
		console.log('serials by what joined them: ' + src.map(r => `${r.source} ${r.n}`).join(', '));
		return;
	}
	console.log('Usage: tools/gamedb diff | build | show <serial|id|text> | summary | links [write] [--review] | categories [write] [--unassigned] | features [write] | fetch-wikidata');
	process.exitCode = 1;
}

main().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => pool.end());
