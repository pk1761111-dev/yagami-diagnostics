const assert = require('assert');
const { cleanReport, productsFromCsv } = require('./index.js');
const r = cleanReport({ device: 'd1', brand: 'TVS', model: 'Apache', vin: 'MD634KE48N2A12345', battery: '11.8V',
  codes: [{ code: 'p0501', kind: 'Stored', ecu: 'Engine ECU (7E8)' }, { code: 'bad', kind: 'x' }, { code: 'C0035', kind: 'Pending' }] });
assert.strictEqual(r.vin_tail, 'A12345');
assert.deepStrictEqual(r.codes.map(c => c.code), ['P0501', 'C0035']);
const p = productsFromCsv('Name,Price,Bikes\n"Harness, main",₹1450,Pulsar\nEXAMPLE - ye line hata dein,₹0,All\n');
assert.strictEqual(p.length, 1); assert.strictEqual(p[0].name, 'Harness, main');
console.log('server tests ok');
