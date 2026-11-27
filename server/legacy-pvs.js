// Read-only legacy DeviceList adapter. No login guessing, configuration commands,
// or automatic authentication downgrade. Enable explicitly with PVS_API=legacy.
const DEVICE_LIST_PATH = '/cgi-bin/dl_cgi?Command=DeviceList';

function number(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseDeviceList(body, { meterMode = 'auto', timestamp = Math.floor(Date.now() / 1000) } = {}) {
  if (!['auto', 'net', 'total'].includes(meterMode)) throw new Error('Invalid legacy meter mode.');
  let payload;
  try { payload = JSON.parse(body); } catch { throw new Error('Legacy DeviceList did not return JSON.'); }
  if (!payload || !Array.isArray(payload.devices) ||
      (payload.result !== undefined && payload.result !== 'succeed')) {
    throw new Error('Legacy DeviceList did not return a successful devices list.');
  }
  const devices = payload.devices.filter(d => d && typeof d === 'object');
  // PV + grid = load is not sufficient when a storage system is present.
  if (devices.some(d => /\bess\b|battery|energy[ _-]?storage|sunvault/i.test(`${d.DEVICE_TYPE || ''} ${d.MODEL || ''}`))) {
    throw new Error('Legacy home/grid calculation does not yet support battery systems. Use the newer varserver API.');
  }
  const meters = devices.filter(d => d.DEVICE_TYPE === 'Power Meter');
  const production = meters.filter(d => d.TYPE === 'PVS5-METER-P');
  const consumption = meters.filter(d => d.TYPE === 'PVS5-METER-C');
  if (production.length !== 1 || consumption.length !== 1) {
    throw new Error('Legacy mode requires exactly one production meter and one consumption meter; no readings were stored.');
  }
  const prod = production[0];
  const cons = consumption[0];
  if ([prod, cons].some(d => String(d.STATE || '').toLowerCase() !== 'working')) {
    throw new Error('A legacy power meter is not working; refusing to store stale or missing data as zero.');
  }
  const pv = number(prod.p_3phsum_kw);
  const consumptionPower = number(cons.p_3phsum_kw);
  if (pv === null || consumptionPower === null || pv < 0) {
    throw new Error('Legacy power meters have missing or invalid kW readings.');
  }
  let resolvedMode = meterMode;
  if (resolvedMode === 'auto') {
    const subtype = String(cons.subtype || cons.consumption_subtype_enum || '').toUpperCase();
    if (subtype.startsWith('NET_CONSUMPTION')) resolvedMode = 'net';
    else if (/^(TOTAL|GROSS)_CONSUMPTION/.test(subtype)) resolvedMode = 'total';
    else throw new Error('Unknown legacy consumption wiring. Set PVS_LEGACY_METER_MODE=net or total after checking your meter configuration.');
  }
  const grid = resolvedMode === 'net' ? consumptionPower : consumptionPower - pv;
  const home = resolvedMode === 'net' ? consumptionPower + pv : consumptionPower;
  if (home < 0) throw new Error('Legacy readings imply negative home usage. Check meter wiring/mode.');
  const energy = number(prod.net_ltea_3phsum_kwh);
  const reading = { timestamp, pv_p: pv, site_load_p: home, net_p: grid,
    pv_en: energy !== null && energy >= 0 ? energy : null };

  const seenSerials = new Set();
  const inverters = devices.filter(d => d.DEVICE_TYPE === 'Inverter')
    .sort((a, b) => String(a.SERIAL || '').localeCompare(String(b.SERIAL || '')))
    .flatMap((d, inverter_index) => {
      const sn = typeof d.SERIAL === 'string' ? d.SERIAL.trim() : '';
      const power = number(d.p_mppt1_kw ?? d.p_mpptsum_kw ?? d.p_3phsum_kw);
      const lifetime = number(d.ltea_3phsum_kwh);
      if (!sn || seenSerials.has(sn) || String(d.STATE || '').toLowerCase() !== 'working' ||
          power === null || lifetime === null || power < 0 || lifetime < 0) return [];
      seenSerials.add(sn);
      const temperature = number(d.t_htsnk_degc);
      return [{ timestamp, inverter_index, sn, p_mppt1_kw: power, ltea3ph_kwh: lifetime,
        t_htsnk_degc: temperature === null ? null : Math.round(temperature) }];
    });
  return { reading, inverters, meterMode: resolvedMode };
}

async function fetchLegacySnapshot(request, options) {
  const response = await request(DEVICE_LIST_PATH);
  if (response.statusCode !== 200) {
    throw new Error(`Legacy DeviceList returned HTTP ${response.statusCode}. No credentials were guessed and no authentication fallback was attempted.`);
  }
  return parseDeviceList(response.body, options);
}

module.exports = { DEVICE_LIST_PATH, parseDeviceList, fetchLegacySnapshot };
