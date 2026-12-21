'use strict';

// Crash reports from PPSSPP 2.0.2+ send "adhoc": the ad hoc networking state at the time of the crash, as JSON
//   {"inited":bool,"ctl_inited":bool,"matching_inited":bool,"game_mode":bool,"ctl_state":int,"relay":bool,"pdp_sockets":int,"ptp_sockets":int}
// ctl_state is adhocctlState (Core/HLE/proAdhoc.h ADHOCCTL_STATE_*).  relay = the aemu postoffice relay is in use.
// Stored per report (report_message_reports.adhoc) with only the known keys, typed; NULL when not sent.

const BOOLS = ['inited', 'ctl_inited', 'matching_inited', 'game_mode', 'relay'];
const INTS = ['ctl_state', 'pdp_sockets', 'ptp_sockets'];
const CTL_STATES = { 0: 'disconnected', 1: 'connected', 2: 'scanning', 3: 'game mode', 4: 'discover', 5: 'wol' };

function parse(raw)
{
	if (raw === undefined || raw === null || raw === '')
		return null;
	let obj = raw;
	if (typeof raw == 'string')
	{
		if (raw.length > 1024)
			return null;
		try
		{
			obj = JSON.parse(raw);
		}
		catch (err)
		{
			return null;
		}
	}
	if (!obj || typeof obj != 'object' || Array.isArray(obj))
		return null;
	const out = {};
	for (const k of BOOLS)
	{
		const v = obj[k];
		if (v === true || v === false)
			out[k] = v;
		else if (v === 1 || v === 0 || v === '1' || v === '0' || v === 'true' || v === 'false')
			out[k] = v === 1 || v === '1' || v === 'true';
	}
	for (const k of INTS)
	{
		const n = Number(obj[k]);
		if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '' && Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)
			out[k] = n;
	}
	return Object.keys(out).length ? out : null;
}

module.exports.parse = parse;

module.exports.toColumn = function (raw)
{
	const state = parse(raw);
	return state ? JSON.stringify(state) : null;
};

module.exports.fromColumn = function (value)
{
	if (value === null || value === undefined || value === '')
		return null;
	try
	{
		const obj = JSON.parse(String(value));
		return obj && typeof obj == 'object' ? obj : null;
	}
	catch (err)
	{
		return null;
	}
};

// Was ad hoc in use: true when the library or adhocctl was initialized or sockets were open, false when the state says none of
// that, null when unknown.
module.exports.active = function (state)
{
	if (!state)
		return null;
	return !!(state.inited || state.ctl_inited || state.matching_inited || state.game_mode || state.pdp_sockets > 0 || state.ptp_sockets > 0);
};

// One line for pages: "ad hoc: connected, relay, 2 PDP / 0 PTP sockets" or "ad hoc: not in use".
module.exports.describe = function (state)
{
	if (!state)
		return null;
	if (!module.exports.active(state))
		return 'ad hoc: not in use';
	const parts = [];
	if (state.ctl_state !== undefined)
		parts.push(CTL_STATES[state.ctl_state] || 'state ' + state.ctl_state);
	if (state.game_mode)
		parts.push('game mode');
	if (state.matching_inited)
		parts.push('matching');
	if (state.relay !== undefined)
		parts.push(state.relay ? 'relay' : 'no relay');
	parts.push((state.pdp_sockets || 0) + ' PDP / ' + (state.ptp_sockets || 0) + ' PTP sockets');
	return 'ad hoc: ' + parts.join(', ');
};

module.exports.CTL_STATES = CTL_STATES;
