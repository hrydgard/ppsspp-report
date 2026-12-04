'use strict';

// GPU models (lib/gpus.js).  Run through tools/gpus, which loads ./config.
//
//   tools/gpus map        map gpus rows that have no model yet (the server also does this every 30 minutes)
//   tools/gpus rebuild    remap every gpus row (after changing lib/gpumodels.js); model ids change, so restart the server after
//   tools/gpus summary    model counts and the most common models

process.env.GPUS_NO_AUTOLOAD = '1';
const pool = require('../lib/db');
const gpus = require('../lib/gpus');

async function main()
{
	const command = process.argv[2];
	const t = Date.now();
	if (command === 'map' || command === 'rebuild')
	{
		const n = command === 'map' ? await gpus.mapNewGpus(msg => console.log(msg)) : await gpus.rebuild(msg => console.log(msg));
		console.log(`Done in ${((Date.now() - t) / 1000).toFixed(1)}s: ${n} GPU strings mapped.`);
		return;
	}
	if (command === 'summary')
	{
		const [[c]] = await pool.query(`
			SELECT (SELECT COUNT(*) FROM report_gpu_models) AS models, (SELECT COUNT(*) FROM report_gpu_info) AS mapped,
				(SELECT COUNT(*) FROM gpus) AS gpu_rows`, null);
		console.log(`${c.gpu_rows} GPU strings, ${c.mapped} mapped to ${c.models} models.`);
		const [rows] = await pool.query(`
			SELECT m.id_gpu_model, m.vendor, m.model, COUNT(*) AS n
			FROM report_gpu_models AS m INNER JOIN report_gpu_info AS gi USING (id_gpu_model)
			GROUP BY m.id_gpu_model
			ORDER BY n DESC
			LIMIT 30`, null);
		for (const r of rows)
			console.log(`#${String(r.id_gpu_model).padEnd(6)} ${String(r.n).padStart(6)}  ${r.vendor} | ${r.model}`);
		return;
	}
	console.log('Usage: tools/gpus map | rebuild | summary');
	process.exitCode = 1;
}

main().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => pool.end());
