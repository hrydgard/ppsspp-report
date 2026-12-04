'use strict';

// Turns the GPU strings the app reports (gpus.short_desc + gpus.long_desc) into a GPU model, a graphics API and a driver version.
// gpus.nickname isn't usable as a model: it often includes the driver ("Adreno™ 506 ES 3.2 V@331.0 (GIT@...)") or is only a vendor
// ("ARM", "Qualcomm", "ATI Technologies Inc.").
//
// long_desc shapes, by backend:
//   OpenGL / GLES  <GL_VERSION> (<GL_VENDOR> <GL_RENDERER>), <GLSL version> (extensions: ...)     GL_VENDOR = short_desc
//                  "4.6.0 NVIDIA 466.27 (NVIDIA Corporation NVIDIA GeForce GTX 970/PCIe/SSE2), 4.60 NVIDIA (extensions: ..."
//                  "OpenGL ES 3.2 V@331.0 (GIT@80febf1) (Date:01/15/21) (Qualcomm Adreno (TM) 506), OpenGL ES GLSL ES 3.20"
//   Vulkan         "v00404138 driver v91908000 (NVIDIA GeForce GTX 1050), vendorID=4318, deviceID=7299 (features: ..."
//   Direct3D 11    "NVIDIA GeForce RTX 5090 - 32.0.16.2114 - Feature Level 12.1"
//   Direct3D 9     "Intel(R) HD Graphics 4000 - 8.15.10.2752 - PS: 0067 VS: 0000"
//   Metal          "Apple A20 Pro GPU -  - MSL 2.3"

const VK_VENDORS = { 4098: 'AMD', 4318: 'NVIDIA', 32902: 'Intel', 5045: 'ARM', 20803: 'Qualcomm', 4112: 'Imagination', 4203: 'Apple', 5197: 'Samsung' };

// Vulkan driverVersion encodings differ per vendor.
function vulkanDriver(hex, vendorID)
{
	const v = parseInt(hex, 16) >>> 0;
	if (!Number.isFinite(v))
		return hex;
	if (vendorID == 4318)
		return [(v >>> 22) & 0x3ff, (v >>> 14) & 0xff, (v >>> 6) & 0xff].join('.');
	if (vendorID == 32902)
		return [v >>> 14, v & 0x3fff].join('.');
	return [(v >>> 22) & 0x3ff, (v >>> 12) & 0x3ff, v & 0xfff].join('.');
}

// Old builds URL-encoded the strings ("2.1.0%20-%20Build...").
function decode(s)
{
	s = String(s || '');
	if (/%[0-9A-F]{2}/i.test(s))
	{
		try
		{
			return decodeURIComponent(s);
		}
		catch (err)
		{
			return s.replace(/%20/g, ' ');
		}
	}
	return s;
}

function clean(s)
{
	return String(s || '')
		.replace(/\((TM|R|C)\)|™|®|©/gi, ' ')
		.replace(/\/(PCIe?|AGP)\/.*$/i, '')       // GeForce GTX 970/PCIe/SSE2
		.replace(/\/SSE2.*$/i, '')
		.replace(/\s+/g, ' ')
		.trim();
}

// One name per GPU model, whichever API reported it.
function normalizeModel(name)
{
	let m = clean(name);
	// ANGLE wraps the real GPU: "ANGLE (NVIDIA GeForce GT 240 Direct3D9Ex vs_3_0 ps_3_0)", newer "ANGLE (NVIDIA, NVIDIA GeForce ... Direct3D11 ..., D3D11)".
	let angle = m.match(/^ANGLE \((.*)\)$/);
	if (angle)
	{
		m = angle[1].replace(/^[^,]+, /, '').replace(/,[^,]*$/, '').replace(/ (Direct3D|OpenGL|Vulkan|Metal).*$/i, '').trim();
	}
	m = m.replace(/^Mesa DRI /, '').replace(/^Mesa /, '');
	m = m.replace(/ \((LLVM|DRM|SNB|IVB|HSW|BDW|SKL|KBL|CML|ADL|TGL|RPL|MTL|[A-Z]{2,4} GT\d)[^)]*\)/g, '');
	m = m.replace(/^Gallium [\d.]+ on /, '');
	m = m.replace(/ \(Microsoft Corporation.*$/, '');   // Intel(R) G41 Express Chipset (Microsoft Corporation - WDDM 1.1)
	m = m.replace(/ \/ Chainfire3D$/, '');
	m = m.replace(/^(GeForce|Quadro|TITAN|Tegra) /, 'NVIDIA $1 ');
	m = m.replace(/^Adreno /, 'Adreno ').replace(/^Adreno\s*(\d)/, 'Adreno $1');
	// Mali core counts (Mali-G52 MC2, Mali-400 MP) are configurations of one model; some drivers leave them out.
	m = m.replace(/^(Mali-[A-Z]?\d+)\s+(MC|MP)\d*$/i, '$1');
	m = m.replace(/\s+/g, ' ').trim();
	return m;
}

function vendorOf(model, fallback)
{
	const m = model.toLowerCase();
	if (/nvidia|geforce|quadro|tegra|^nvs |^ion$|^(gtx?|rtx) ?\d|^\d{3}m$|^nv[0-9a-f]{2,3}$/.test(m) || /nouveau/i.test(fallback)) return 'NVIDIA';
	if (/maleoon|mali|hisilicon|immersion/.test(m) && /maleoon|hisilicon/.test(m + String(fallback).toLowerCase())) return 'Huawei';
	if (/adreno|qualcomm/.test(m)) return 'Qualcomm';
	if (/mali|immortalis/.test(m)) return 'ARM';
	if (/powervr|sgx|rogue|img /.test(m)) return 'Imagination';
	if (/radeon|^amd|ati |firepro|^asus (eah|r\d)|^[0-9a-f]{4}:[0-9a-f]{2}$/.test(m) || /^ATI Technologies/i.test(fallback)) return 'AMD';
	if (/^via |unichrome|chrome9/.test(m)) return 'VIA';
	if (/^sis /.test(m)) return 'SiS';
	if (/intel|iris|uhd graphics|hd graphics|express chipset|gma/.test(m)) return 'Intel';
	if (/apple|^m\d/.test(m)) return 'Apple';
	if (/xclipse|samsung/.test(m)) return 'Samsung';
	if (/videocore|broadcom|v3d/.test(m)) return 'Broadcom';
	if (/vivante|gc\d{3,4}/.test(m)) return 'Vivante';
	if (/llvmpipe|softpipe|swiftshader|basic render|software|lavapipe/.test(m)) return 'Software';
	if (/microsoft/.test(m)) return 'Microsoft';
	if (/vmware|virtualbox|svga|virgl|parallels/.test(m)) return 'Virtual';
	return clean(fallback).substr(0, 32) || 'Unknown';
}

// Drops build hashes so builds of one driver release group together: Mali "v1.r16p0-01rel0.db5f..." -> "r16p0-01rel0",
// Adreno "V@145.0 (GIT@I0dff492862) (Date:01/15/21)" -> "V@145.0".
function shortDriver(d)
{
	return String(d || '')
		.replace(/^v1\.(r\d+p\d+)/, '$1')
		.replace(/\.[0-9a-f]{32}\b/g, '')
		.replace(/\s*\((GIT|Date|CL)[@:][^)]*\)/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

// Returns { model, vendor, api, driver }.  api is one of GL, GLES, Vulkan, D3D11, D3D9, Metal, '' (unknown).
module.exports.parse = function (short_desc, long_desc, nickname)
{
	let short = decode(short_desc).trim();
	// Some old builds sent the vendor several times ("ARM,ARM").
	const doubled = short.match(/^([^,]+)(,\1)+$/);
	if (doubled)
		short = doubled[1];
	const long = decode(long_desc).replace(/ \(extensions:.*$/s, '');
	let model = '', api = '', driver = '';

	let m;
	if ((m = long.match(/^v[0-9a-f]{6,8} driver v([0-9a-f]+) \((.+?)\), vendorID=(\d+)/)))
	{
		api = 'Vulkan';
		model = m[2];
		driver = vulkanDriver(m[1], Number(m[3]));
	}
	else if ((m = long.match(/^(.*?) - (.*?) - (Feature Level [\d_.]+|PS: |MSL |HLSL )/)))
	{
		model = m[1];
		driver = m[2].trim();
		api = m[3].startsWith('MSL') ? 'Metal' : m[3].startsWith('PS') ? 'D3D9' : 'D3D11';
	}
	else if ((m = long.match(/^(.*?) - ([\d.]+)$/)))
	{
		// Old Direct3D 9 builds: "Intel(R) HD Graphics - 10.18.10.4276".
		model = m[1];
		driver = m[2];
		api = 'D3D9';
	}
	else
	{
		// OpenGL: find "(<vendor> " - the last one, since the version part can contain parentheses too.
		const idx = short ? long.lastIndexOf('(' + short + ' ') : -1;
		if (idx > 0)
		{
			const version = long.slice(0, idx).trim();
			let rest = long.slice(idx + short.length + 2);
			const close = rest.lastIndexOf(')');
			rest = close >= 0 ? rest.slice(0, close) : rest;
			model = rest;
			api = /^OpenGL ES/.test(version) ? 'GLES' : 'GL';
			// GL: the whole GL_VERSION ("4.6.0 NVIDIA 466.27"); GLES: without the "OpenGL ES 3.2" prefix ("V@331.0 (GIT@80febf1)").
			driver = api == 'GLES' ? (version.replace(/^OpenGL ES [\d.]+\s*/, '') || version) : version;
		}
	}
	if (!model)
		model = short || nickname || '';
	// Memory garbage and form-data leaks (old app bugs).
	if (/[\x00-\x1f\ufffd]|%[0-9A-F]{2}|Content-Disposition|^[a-z]{40,}$|^N\/A$/i.test(model + short) || /^\d*$/.test(model))
	{
		model = '';
		short = '';
	}
	model = normalizeModel(model);
	// Some drivers only report a vendor as the renderer; the nickname can be better then.
	if (!model || /^(ARM|Qualcomm|Intel|AMD|NVIDIA Corporation|ATI Technologies Inc\.|Imagination Technologies)$/i.test(model))
		model = normalizeModel(nickname || short) || model;
	return { model: model.substr(0, 128) || 'Unknown', vendor: vendorOf(model, short), api, driver: shortDriver(driver).substr(0, 128) };
};

module.exports.normalizeModel = normalizeModel;
