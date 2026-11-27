// Read-only compatibility probe. Prints no serial numbers, passwords, cookies,
// gateway addresses or raw payload. Never sends a configuration/firmware command.
const http = require('node:http');
const https = require('node:https');
const config = require('../config');
const { DEVICE_LIST_PATH, parseDeviceList } = require('../legacy-pvs');

if (!config.PVS_URL) {
  console.error('Set PVS_HOST or PVS_URL in .env first.');
  process.exitCode = 1;
} else {
  const url = new URL(config.PVS_URL);
  const transport = url.protocol === 'https:' ? https : http;
  const request = transport.get({ hostname: url.hostname, port: url.port || undefined,
    path: DEVICE_LIST_PATH, rejectUnauthorized: false, timeout: 20000 }, response => {
    let body = '';
    response.setEncoding('utf8');
    response.on('data', chunk => { body += chunk; });
    response.on('end', () => {
      try {
        if (response.statusCode !== 200) throw new Error(`DeviceList returned HTTP ${response.statusCode}; no alternate credentials were attempted.`);
        const payload = JSON.parse(body);
        const devices = Array.isArray(payload?.devices) ? payload.devices : [];
        const summary = { deviceCounts: {}, consumptionSubtypes: [], compatible: false };
        for (const d of devices) {
          if (!d || typeof d !== 'object') continue;
          const type = ['Power Meter', 'Inverter', 'PVS'].includes(d.DEVICE_TYPE) ? d.DEVICE_TYPE : 'Other';
          summary.deviceCounts[type] = (summary.deviceCounts[type] || 0) + 1;
          if (d.TYPE === 'PVS5-METER-C') {
            const subtype = String(d.subtype || d.consumption_subtype_enum || 'not reported');
            // Only known public enum values; avoid echoing arbitrary device data.
            summary.consumptionSubtypes.push(/^(NET|TOTAL|GROSS)_CONSUMPTION_[A-Z_]+$/.test(subtype) ? subtype : 'unknown/not reported');
          }
        }
        try { parseDeviceList(body, {meterMode:config.PVS_LEGACY_METER_MODE}); summary.compatible=true; }
        catch (error) { summary.reason=error.message; process.exitCode=1; }
        console.log(JSON.stringify(summary,null,2));
      } catch (error) {
        console.error(error instanceof SyntaxError ? 'DeviceList did not return JSON.' : error.message);
        process.exitCode=1;
      }
    });
  });
  request.on('timeout', () => request.destroy(new Error('DeviceList request timed out.')));
  request.on('error', () => { console.error('Could not reach DeviceList. Check the configured gateway address and LAN1 connection.'); process.exitCode=1; });
}
