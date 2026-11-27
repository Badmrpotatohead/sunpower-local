const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDeviceList, fetchLegacySnapshot, DEVICE_LIST_PATH } = require('../legacy-pvs');
const devices = () => [
  { DEVICE_TYPE: 'Power Meter', TYPE: 'PVS5-METER-P', STATE: 'working', p_3phsum_kw: '4.5', net_ltea_3phsum_kwh: '500' },
  { DEVICE_TYPE: 'Power Meter', TYPE: 'PVS5-METER-C', STATE: 'working', subtype: 'NET_CONSUMPTION_LOADSIDE', p_3phsum_kw: '-3' },
  { DEVICE_TYPE: 'Inverter', STATE: 'working', SERIAL: 'SYNTHETIC-A', p_mppt1_kw: '0.3', ltea_3phsum_kwh: '20', t_htsnk_degc: '25.5' }
];
function parse(items, options) { return parseDeviceList(JSON.stringify({ result: 'succeed', devices: items }), { timestamp: 123, ...options }); }

test('net-wired export retains kW, kWh, sign and derives home use', () => {
  const { reading, inverters } = parse(devices());
  assert.deepEqual(reading, { timestamp: 123, pv_p: 4.5, site_load_p: 1.5, net_p: -3, pv_en: 500 });
  assert.equal(inverters[0].p_mppt1_kw, 0.3);
  assert.equal(inverters[0].t_htsnk_degc, 26);
});
test('net-wired import and zero production at night', () => {
  const d=devices(); d[0].p_3phsum_kw='0'; d[1].p_3phsum_kw='2.8';
  assert.equal(parse(d).reading.site_load_p, 2.8);
  assert.equal(parse(d).reading.net_p, 2.8);
});
test('total consumption wiring derives grid instead of double-counting solar', () => {
  const d=devices(); d[1].subtype='GROSS_CONSUMPTION_LOADSIDE'; d[1].p_3phsum_kw='1.5';
  assert.equal(parse(d).reading.net_p, -3);
  assert.equal(parse(d).reading.site_load_p, 1.5);
});
test('unknown wiring requires explicit configuration', () => {
  const d=devices(); delete d[1].subtype;
  assert.throws(() => parse(d), /Unknown legacy consumption wiring/);
  assert.equal(parse(d, { meterMode: 'net' }).reading.site_load_p, 1.5);
  assert.throws(() => parse(d, { meterMode:'invalid' }), /Invalid legacy meter/);
});
test('missing, failed and ambiguous meters never turn into zeros', () => {
  assert.throws(() => parse([]), /exactly one/);
  let d=devices(); d[0].STATE='error'; assert.throws(() => parse(d), /not working/);
  d=devices(); delete d[0].p_3phsum_kw; assert.throws(() => parse(d), /invalid kW/);
  d=devices(); d[1].p_3phsum_kw=''; assert.throws(() => parse(d), /invalid kW/);
  d=devices(); d.push({...d[0]}); assert.throws(() => parse(d), /exactly one/);
  d=devices(); d[1].p_3phsum_kw='-8'; assert.throws(() => parse(d), /negative home/);
});
test('battery topology rejected rather than guessed', () => {
  assert.throws(() => parse([...devices(), {DEVICE_TYPE:'Battery'}]), /battery systems/);
});
test('invalid JSON, denied result and malformed payload are rejected', () => {
  for (const text of ['<html>error</html>', 'null', '{}', '{"result":"failed","devices":[]}'])
    assert.throws(() => parseDeviceList(text));
});
test('unavailable or duplicate inverters are skipped with stable serial ordering', () => {
  const d=devices(); d.push({...d[2], SERIAL:'SYNTHETIC-0'}); d.push({...d[2]});
  const rows=parse(d).inverters;
  assert.deepEqual(rows.map(x=>x.sn), ['SYNTHETIC-0','SYNTHETIC-A']);
  d[2].STATE='error'; assert.equal(parse(d).inverters.length, 2);
});
test('legacy transport sends exactly one read-only request with no credentials', async () => {
  const requests=[];
  const result=await fetchLegacySnapshot(async (...args)=> {requests.push(args); return {statusCode:200,body:JSON.stringify({devices:devices()})};});
  assert.deepEqual(requests, [[DEVICE_LIST_PATH]]);
  assert.equal(result.reading.net_p,-3);
});
test('401/403/404 propagate without credential guesses or other endpoints', async () => {
  for (const statusCode of [401,403,404]) {
    let calls=0;
    await assert.rejects(fetchLegacySnapshot(async()=> {calls++;return {statusCode};}), new RegExp(`HTTP ${statusCode}`));
    assert.equal(calls,1);
  }
});
