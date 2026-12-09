'use strict';

const crypto = require('crypto');

// Exact repeats of a message report: the app sometimes posts the very same report twice (same body, same ticks, a second
// apart).  A report is a repeat when every field the app sent is identical to one seen in the last WINDOW_MS.  Only reports
// with ticks count: without them two genuine hits can look the same.  Checked synchronously before anything is awaited,
// so two copies arriving at the same moment can't both get through.  In memory only (a restart forgets).
const WINDOW_MS = 10 * 60 * 1000;

let seen = new Map();
let lastPrune = Date.now();

function keyOf(parameters)
{
	const keys = Object.keys(parameters).sort();
	const h = crypto.createHash('sha1');
	for (const k of keys)
		h.update(k + '\0' + String(parameters[k]) + '\0');
	return h.digest('base64');
}

// True if this exact report was already seen recently; otherwise remembers it and returns false.
module.exports.isRepeat = function (parameters)
{
	if (!/^[1-9]\d*$/.test(String(parameters.ticks || '')))
		return false;

	const now = Date.now();
	if (now - lastPrune > 60 * 1000)
	{
		for (const [k, t] of seen)
			if (now - t > WINDOW_MS)
				seen.delete(k);
		lastPrune = now;
	}

	const key = keyOf(parameters);
	const t = seen.get(key);
	if (t !== undefined && now - t <= WINDOW_MS)
		return true;
	seen.set(key, now);
	return false;
};

// Bursts: one player's game hitting the same message over and over (e.g. an unimplemented function the game calls every frame:
// v1.20.x reports each call, up to 99 per game launch).  Only the first report from an IP for the same game, version and
// message text within BURST_MS is stored; the rest are neither hits nor stored reports.  The window runs from that first report,
// so a long session still gets through once per BURST_MS.  Two players behind one IP with the same game, version and message
// count once, which is fine for error reports.  In memory only.
const BURST_MS = 10 * 60 * 1000;

let bursts = new Map();
let lastBurstPrune = Date.now();

module.exports.isBurst = function (parameters, ip)
{
	if (!ip)
		return false;

	const now = Date.now();
	if (now - lastBurstPrune > 60 * 1000)
	{
		for (const [k, t] of bursts)
			if (now - t > BURST_MS)
				bursts.delete(k);
		lastBurstPrune = now;
	}

	const h = crypto.createHash('sha1');
	for (const v of [ip, parameters.game, parameters.version, parameters.message, parameters.value])
		h.update(String(v) + '\0');
	const key = h.digest('base64');
	const t = bursts.get(key);
	if (t !== undefined && now - t <= BURST_MS)
		return true;
	bursts.set(key, now);
	return false;
};

module.exports.WINDOW_MS = WINDOW_MS;
module.exports.BURST_MS = BURST_MS;
