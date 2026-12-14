'use strict';

// The "modules" field of crash reports (PPSSPP 2.0+, sent with crash_manual): the game's loaded modules, a JSON array sorted by
// load_address: [{"name":"MyGame","load_address":142622720,"size":1234567}, ...].  load_address/size cover the module's code
// (text segment), so an address A is in it when load_address <= A < load_address + size.  An array, since two modules can share
// a name.  HLE modules have no code in memory and aren't listed.  Stored per report (report_message_reports.modules) as the
// cleaned-up JSON from parse().

const MAX_MODULES = 256;
const NAME_LENGTH = 32;
// The column is TEXT (64 KiB); MAX_MODULES short entries stay well below that.
const MAX_JSON = 60000;
const U32 = 4294967295;

function u32(v)
{
	return Number.isInteger(v) && v >= 0 && v <= U32 ? v : null;
}

// The cleaned-up list from the raw field: [{ name, load_address, size }] sorted by load_address, or null when missing or not
// understood.  Entries that aren't valid are left out; names lose control characters and characters the utf8mb3 connection
// can't store.
function parse(raw)
{
	if (raw === undefined || raw === null || raw === '')
		return null;
	let list;
	try
	{
		list = JSON.parse(String(raw).substr(0, 1024 * 1024));
	}
	catch (err)
	{
		return null;
	}
	if (!Array.isArray(list))
		return null;
	const out = [];
	for (const m of list.slice(0, MAX_MODULES))
	{
		if (!m || typeof m != 'object')
			continue;
		const load_address = u32(m.load_address), size = u32(m.size);
		if (load_address === null || size === null)
			continue;
		const name = Array.from(String(m.name === undefined || m.name === null ? '' : m.name)
			.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/[\u{10000}-\u{10FFFF}]/gu, '?').replace(/[\uD800-\uDFFF]/g, '?').trim())
			.slice(0, NAME_LENGTH).join('');
		out.push({ name, load_address, size });
	}
	out.sort((a, b) => a.load_address - b.load_address);
	return out;
}
module.exports.parse = parse;

// parse() as the string to store, or null.
module.exports.toColumn = function (raw)
{
	const list = parse(raw);
	if (list === null)
		return null;
	const json = JSON.stringify(list);
	return json.length <= MAX_JSON ? json : null;
};

// The stored column back as a list (null when the report has none).
module.exports.fromColumn = function (value)
{
	if (value === null || value === undefined || value === '')
		return null;
	try
	{
		const list = JSON.parse(String(value));
		return Array.isArray(list) ? list : null;
	}
	catch (err)
	{
		return null;
	}
};

function hex8(n)
{
	return Number(n).toString(16).padStart(8, '0');
}
module.exports.hex8 = hex8;

// { name, offset } for an address in one of the modules, or null.
function locate(list, address)
{
	if (!list || address === null || address === undefined)
		return null;
	for (const m of list)
	{
		if (address >= m.load_address && address < m.load_address + m.size)
			return { name: m.name, offset: address - m.load_address };
	}
	return null;
}
module.exports.locate = locate;

// "MyGame+1b4" (or the plain hex address when it's in no module).
module.exports.format = function (list, address)
{
	const l = locate(list, address);
	return l ? l.name + '+' + l.offset.toString(16) : hex8(address);
};

// The PC and RA from a crash text's first line: "Crash: ... (PC 0880a1b4, RA 08812340)" or "Crash: break instruction (PC ...)".
// { pc, ra } as numbers; ra is null when the line has none.  null when it isn't such a line.
module.exports.crashAddresses = function (text)
{
	const first = String(text || '').split('\n', 1)[0];
	const m = first.match(/\(PC ([0-9a-fA-F]{8})(?:, RA ([0-9a-fA-F]{8}))?\)/);
	if (!m)
		return null;
	return { pc: parseInt(m[1], 16), ra: m[2] ? parseInt(m[2], 16) : null };
};
