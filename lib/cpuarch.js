'use strict';

// The CPU architecture from a PPSSPP CPU summary string (Common/*CPUDetect.cpp Summarize(): "<name>, <n> cores, <features>").
// Only six answers: ARM64, ARM32, x86-64, x86-32, RISC-V, LoongArch; null if the string doesn't say (garbled, empty).
// platform (optional) breaks ties for strings without features: iOS is always ARM64.
function cpuArch(summary, platform)
{
	const s = String(summary || '');
	if (/^rv(32|64)|\bMuldiv\b/i.test(s))
		return 'RISC-V';
	if (/Loongson|LoongArch/i.test(s))
		return 'LoongArch';
	if (/\b(SSE[\d.]*|SSSE3|AVX\d*|GenuineIntel|AuthenticAMD)\b/.test(s))
		return /64-bit support/.test(s) ? 'x86-64' : 'x86-32';
	if (/\b(NEON|VFP\w*|Thumb\w*|Half|SWP|EDSP|FastMult|IDIVa|ASIMD|FRINT|SVE2?)\b/.test(s) || /, 64-bit\b/.test(s))
		return /\b64-bit\b/.test(s) ? 'ARM64' : 'ARM32';
	if (/^iOS\b/i.test(String(platform || '')))
		return 'ARM64';
	return null;
}

module.exports = { cpuArch };
