var vows = require('vows');
var assert = require('assert');
var modules = require('../lib/modules');

var RAW = '[{"name":"mpeg","load_address":143000000,"size":4096},{"name":"MyGame","load_address":142622720,"size":1234567},' +
	'{"name":"bad","load_address":-1,"size":1},{"name":"Two\\u0001x","load_address":4294967040,"size":256}]';

vows.describe('Crash report modules').addBatch({
	'Parsing': {
		topic: modules.parse(RAW),

		'keeps valid entries, sorted by address': function (list) {
			assert.deepEqual(list.map(m => m.name), ['MyGame', 'mpeg', 'Two x']);
		},
		'missing or garbage is null': function () {
			assert.isNull(modules.parse(undefined));
			assert.isNull(modules.parse(''));
			assert.isNull(modules.parse('{"a":1}'));
			assert.isNull(modules.parse('[{'));
		},
		'round trips through the column': function (list) {
			assert.deepEqual(modules.fromColumn(modules.toColumn(RAW)), list);
		},
	},
	'Locating': {
		topic: modules.parse(RAW),

		'address in a module': function (list) {
			assert.equal(modules.format(list, 142622720 + 0x1b4), 'MyGame+1b4');
		},
		'end is exclusive': function (list) {
			assert.equal(modules.format(list, 142622720 + 1234567), modules.hex8(142622720 + 1234567));
		},
		'PC and RA from the crash text': function () {
			assert.deepEqual(modules.crashAddresses('Crash: Read Word at 00000000 (PC 0880a1b4, RA 08812340)\nstack'), { pc: 0x0880a1b4, ra: 0x08812340 });
			assert.deepEqual(modules.crashAddresses('Crash: break instruction (PC 0880a1b4)'), { pc: 0x0880a1b4, ra: null });
			assert.isNull(modules.crashAddresses('Something else'));
		},
	},
}).export(module);
