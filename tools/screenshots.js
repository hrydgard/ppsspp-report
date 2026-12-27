'use strict';

// All-black compatibility screenshots (lib/compat/blackshot.js) in uploads/<game>/compat-<id>.jpg.
//   tools/screenshots scan [game ...]                 list them (all games, or the given id_game folders)
//   tools/screenshots move <dir> [game ...]           move them to <dir>/<game>/ (outside uploads/, so not served; delete later)
// New uploads are checked when they arrive, so this is only needed for screenshots stored before that.
const fs = require('fs');
const path = require('path');
const blackshot = require('../lib/compat/blackshot');

const UPLOADS = path.join(__dirname, '..', 'uploads');

function main()
{
	const [command, ...rest] = process.argv.slice(2);
	let dest = null;
	if (command === 'move')
	{
		dest = rest.shift();
		if (!dest)
			return usage();
		dest = path.resolve(dest);
		if (dest.startsWith(path.resolve(UPLOADS) + path.sep))
		{
			console.error('The target must be outside uploads/ (files there are served).');
			process.exit(1);
		}
	}
	else if (command !== 'scan')
		return usage();

	const games = rest.length ? rest : fs.readdirSync(UPLOADS, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
	let files = 0, decoded = 0, black = 0, bytes = 0;
	const t = Date.now();
	for (const game of games)
	{
		const dir = path.join(UPLOADS, game);
		let names;
		try
		{
			names = fs.readdirSync(dir).filter(f => /^compat-\d+\.jpg$/.test(f));
		}
		catch (err)
		{
			continue;
		}
		for (const name of names)
		{
			files++;
			const file = path.join(dir, name);
			const size = fs.statSync(file).size;
			if (size > blackshot.MAX_BYTES)
				continue;
			decoded++;
			if (!blackshot.isBlackJpeg(fs.readFileSync(file)))
				continue;
			black++;
			bytes += size;
			if (dest)
			{
				fs.mkdirSync(path.join(dest, game), { recursive: true });
				fs.renameSync(file, path.join(dest, game, name));
			}
			else
				console.log(game + '/' + name);
		}
	}
	console.error(`${files} screenshots, ${decoded} small enough to check, ${black} black (${(bytes / 1048576).toFixed(1)} MB)` +
		`${dest ? ' moved to ' + dest : ''}; ${((Date.now() - t) / 1000).toFixed(0)} s.`);
}

function usage()
{
	console.log('Usage: tools/screenshots scan [game ...] | move <dir outside uploads/> [game ...]');
	process.exit(1);
}

main();
