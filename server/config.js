// Settings for the SunPower Local server.
//
// Nothing personal lives in this file. Every value comes from a `.env` file
// next to it (copy `.env.example` to `.env` and fill it in) or from real
// environment variables. See `.env.example` for what each setting means.

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

function num(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function str(name, fallback) {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === '' ? fallback : raw.trim();
}

// Where the PVS6 gateway lives. PVS_HOST is the usual setting (an IP address
// such as 192.168.1.50). PVS_URL overrides it entirely, which is how the
// bundled demo gateway (tools/mock-gateway.js) is reached over plain http.
const PVS_HOST = str('PVS_HOST', null);
const PVS_URL = str('PVS_URL', PVS_HOST ? `https://${PVS_HOST}` : null);
if (PVS_URL && !['http:', 'https:'].includes(new URL(PVS_URL).protocol)) {
  throw new Error('PVS_URL must use http or https.');
}
const PVS_API = str('PVS_API', 'varserver').toLowerCase();
const PVS_LEGACY_METER_MODE = str('PVS_LEGACY_METER_MODE', 'auto').toLowerCase();
if (!['varserver', 'legacy'].includes(PVS_API)) throw new Error('PVS_API must be varserver or legacy.');
if (!['auto', 'net', 'total'].includes(PVS_LEGACY_METER_MODE)) throw new Error('PVS_LEGACY_METER_MODE must be auto, net or total.');

const systemTimeZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (_) {
    return 'UTC';
  }
})();

module.exports = {
  PVS_URL,
  PVS_API,
  PVS_LEGACY_METER_MODE,
  PVS_USER: str('PVS_USER', 'ssm_owner'),
  PVS_PASSWORD: str('PVS_PASSWORD', null),
  PORT: num('PORT', 3457),
  HOST: str('HOST', '0.0.0.0'),
  POLL_INTERVAL_MS: Math.max(1, num('POLL_INTERVAL_MINUTES', 5)) * 60 * 1000,
  // Optional: your approximate location, used only to ask Open-Meteo
  // (free, no account) for the weather and today's sunrise/sunset.
  LATITUDE: num('LATITUDE', null),
  LONGITUDE: num('LONGITUDE', null),
  TIMEZONE: str('TIMEZONE', systemTimeZone),
  // Folder for the SQLite database (default: server/data).
  DATA_DIR: path.resolve(__dirname, str('DATA_DIR', 'data')),
};
