'use strict';

const jpeg = require('jpeg-js');

// All-black screenshots (games that render nothing, or a screenshot taken during a fade) are useless on the game page.
// "Black" is strict, because some real scenes are very dark (fades, night levels): the average of each pixel's brightest
// channel must be under 2 (of 255) and 99.9% of pixels at most 8, which leaves room for JPEG noise only.
// A black JPEG compresses to almost nothing, so bigger files are not decoded at all (cheap for the backfill tool).
const MAX_BYTES = 64 * 1024;

module.exports.MAX_BYTES = MAX_BYTES;

// buf: JPEG file contents.  Returns true for black, false otherwise (including undecodable files).
module.exports.isBlackJpeg = function (buf)
{
	if (!buf || buf.length > MAX_BYTES)
		return false;
	let img;
	try
	{
		img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 16, maxMemoryUsageInMB: 128 });
	}
	catch (err)
	{
		return false;
	}
	const d = img.data;
	const n = img.width * img.height;
	if (!n)
		return false;
	let sum = 0, bright = 0;
	for (let i = 0; i < d.length; i += 4)
	{
		const m = Math.max(d[i], d[i + 1], d[i + 2]);
		sum += m;
		if (m > 8)
			bright++;
	}
	return sum / n < 2 && bright <= n * 0.001;
};
