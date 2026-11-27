// SunPower Local poller.
//
// Authenticates to the SunPower PVS6 varserver API, fetches livedata and
// per-inverter readings, and stores them to SQLite. Runs on an interval
// (default 5 min) or once with --once for testing.
//
// Auth flow:
//   GET https://<ip>/auth?login  with  Authorization: basic <base64 user:pass>
//   -> response sets a session cookie we reuse for data fetches.
// Livedata:
//   GET https://<ip>/vars?match=livedata&fmt=obj
// Inverter data:
//   GET https://<ip>/vars?match=inverter&fmt=obj
//
// The gateway uses a self-signed certificate. A single shared https.Agent with
// rejectUnauthorized: false is created once and reused for ALL PVS6 requests so
// that both pollers share the same TLS configuration.

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const config = require('./config');
const {
  insertReading,
  getLatestReading,
  insertInverterReadings,
} = require('./db');
const log = require('./logger');
const { fetchLegacySnapshot } = require('./legacy-pvs');

const RUN_ONCE = process.argv.includes('--once');

// ─── Shared HTTPS agent ───────────────────────────────────────────────────────
// One instance, reused for every request to the PVS6 gateway. This guarantees
// livedata and inverter pollers use identical TLS settings and can reuse
// keep-alive connections.
const httpsAgent = new https.Agent({
  rejectUnauthorized: false, // PVS6 ships a self-signed cert
  keepAlive: true,
});

// ─── Session state ────────────────────────────────────────────────────────────

let sessionCookie = null;

// ─── Livedata field mapping ───────────────────────────────────────────────────

const FIELD_SUFFIXES = {
  pv_p: 'pv_p',
  site_load_p: 'site_load_p',
  net_p: 'net_p',
  pv_en: 'pv_en',
};

// ─── HTTP helper ─────────────────────────────────────────────────────────────

function buildAuthHeader() {
  const raw = `${config.PVS_USER}:${config.PVS_PASSWORD}`;
  return 'basic ' + Buffer.from(raw).toString('base64');
}

// All requests to the PVS6 go through here and use the shared httpsAgent.
// The gateway address comes from config (PVS_HOST -> https://<host>, or PVS_URL).
const gateway = config.PVS_URL ? new URL(config.PVS_URL) : null;

function request(pathAndQuery, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const isHttps = gateway.protocol === 'https:';
    const options = {
      host: gateway.hostname,
      port: gateway.port || (isHttps ? 443 : 80),
      path: pathAndQuery,
      method: 'GET',
      headers,
      agent: isHttps ? httpsAgent : undefined, // shared; owns rejectUnauthorized: false
      timeout: 20000,
    };

    const req = (isHttps ? https : http).request(options, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        resolve({ statusCode: res.statusCode, headers: res.headers, body });
      });
    });

    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    req.end();
  });
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

async function authenticate() {
  log.info('Authenticating to PVS6 gateway...');
  const res = await request('/auth?login', {
    headers: { Authorization: buildAuthHeader() },
  });

  if (res.statusCode !== 200) {
    throw new Error(`Auth failed: HTTP ${res.statusCode} ${res.body.slice(0, 200)}`);
  }

  const setCookie = res.headers['set-cookie'];
  if (setCookie && setCookie.length) {
    sessionCookie = setCookie.map((c) => c.split(';')[0]).join('; ');
    log.info('Authenticated; session cookie stored.');
  } else {
    sessionCookie = null;
    log.warn('Auth succeeded but no session cookie was returned.');
  }
}

// Ensures we have a valid session cookie, re-authenticating if needed.
// On 401 the caller passes res and we re-auth then retry once.
async function ensureAuth() {
  if (!sessionCookie) await authenticate();
}

// ─── Livedata polling ─────────────────────────────────────────────────────────

function parseLiveData(body) {
  let json;
  try {
    json = JSON.parse(body);
  } catch (e) {
    throw new Error('Could not parse livedata JSON: ' + e.message);
  }

  const values = {};
  if (Array.isArray(json.vars)) {
    for (const v of json.vars) {
      if (v && typeof v.name === 'string') values[v.name] = v.value;
    }
  } else if (json.vars && typeof json.vars === 'object') {
    Object.assign(values, json.vars);
  } else if (json && typeof json === 'object') {
    Object.assign(values, json);
  }

  function pick(suffix) {
    if (suffix in values) return toNum(values[suffix]);
    for (const key of Object.keys(values)) {
      if (key === suffix || key.endsWith('/' + suffix) || key.endsWith(suffix)) {
        return toNum(values[key]);
      }
    }
    return null;
  }

  function toNum(x) {
    if (x === null || x === undefined || x === '') return null;
    const n = Number(x);
    return Number.isFinite(n) ? n : null;
  }

  const reading = {
    pv_p: pick(FIELD_SUFFIXES.pv_p),
    site_load_p: pick(FIELD_SUFFIXES.site_load_p),
    net_p: pick(FIELD_SUFFIXES.net_p),
    pv_en: pick(FIELD_SUFFIXES.pv_en),
  };

  const ts = pick('time') || pick('timestamp') || Math.floor(Date.now() / 1000);
  reading.timestamp = Math.floor(ts);

  return reading;
}

async function fetchLiveData() {
  const headers = {};
  if (sessionCookie) headers.Cookie = sessionCookie;
  return request('/vars?match=livedata&fmt=obj', { headers });
}

async function pollOnce() {
  if (config.PVS_API === 'legacy') {
    const snapshot = await fetchLegacySnapshot(request, { meterMode: config.PVS_LEGACY_METER_MODE });
    insertReading(snapshot.reading);
    if (snapshot.inverters.length) insertInverterReadings(snapshot.inverters);
    log.info(`Stored legacy DeviceList reading; meter mode=${snapshot.meterMode}.`);
    return snapshot.reading;
  }
  await ensureAuth();

  let res = await fetchLiveData();

  if (res.statusCode === 401) {
    log.warn('Got 401 on livedata fetch; re-authenticating.');
    sessionCookie = null;
    await authenticate();
    res = await fetchLiveData();
  }

  if (res.statusCode !== 200) {
    throw new Error(`Livedata fetch failed: HTTP ${res.statusCode} ${res.body.slice(0, 200)}`);
  }

  const reading = parseLiveData(res.body);
  insertReading(reading);

  log.info(
    `Stored reading: pv=${fmt(reading.pv_p)}kW load=${fmt(reading.site_load_p)}kW ` +
      `net=${fmt(reading.net_p)}kW lifetime=${fmt(reading.pv_en)}kWh ts=${reading.timestamp}`
  );

  return reading;
}

async function safePoll() {
  try {
    await pollOnce();
  } catch (err) {
    log.error('Livedata poll cycle failed: ' + err.message);
    sessionCookie = null;
  }
}

// ─── Inverter polling ─────────────────────────────────────────────────────────

// Field name aliases the PVS6 may use for each schema column.
// Matching is case-insensitive against the lowercase key.
const INVERTER_ALIASES = {
  sn: ['sn', 'serial', 'serial_num'],
  p_mppt1_kw: ['p_mppt1', 'p_mppt1_kw'],
  ltea3ph_kwh: ['ltea3ph', 'ltea3ph_kwh'],
  t_htsnk_degc: ['t_htsnk', 't_htsnk_degc'],
};

function extractNum(obj, ...keys) {
  for (const k of keys) {
    if (k in obj) {
      const raw = obj[k];
      if (raw === null || raw === undefined || raw === '') return null;
      const n = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(n)) return null;
      return n;
    }
  }
  return null;
}

function extractStr(obj, ...keys) {
  for (const k of keys) {
    if (k in obj) {
      const raw = obj[k];
      if (raw === null || raw === undefined) return null;
      return String(raw);
    }
  }
  return null;
}

// Parse /vars?match=inverter&fmt=obj response into an array of inverter records.
// The gateway returns a flat object with keys like:
//   "/sys/devices/inverter/0/pMppt1Kw": "0.054"
//   "/sys/devices/inverter/0/sn": "E00100000000000"
// Group entries by inverter index and extract the fields needed by the schema.
function parseInverterData(body, ts) {
  let json;
  try {
    json = JSON.parse(body);
  } catch (e) {
    throw new Error('Could not parse inverter JSON: ' + e.message);
  }

  // Flatten the response so we can find flat gateway keys no matter where the
  // gateway nests them in the JSON payload.
  const vars = {};
  function collect(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }

    if (typeof node.name === 'string' && 'value' in node) {
      vars[node.name] = node.value;
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === 'name' || key === 'value') continue;
      if (key.startsWith('/sys/devices/inverter/')) vars[key] = value;
      if (value && typeof value === 'object') collect(value);
    }
  }
  collect(json);

  if (Object.keys(vars).length === 0) {
    log.warn('parseInverterData: response contained no parseable variables');
    return [];
  }

  // Group variables by inverter index from the flat /sys/devices/inverter/<n>/... keys.
  const groups = new Map();
  const inverterKeyRe = /^\/sys\/devices\/inverter\/(\d+)\//;

  for (const [key, value] of Object.entries(vars)) {
    const match = key.match(inverterKeyRe);
    if (!match) continue;

    const inverterIndex = Number(match[1]);
    const field = key.slice(match[0].length).toLowerCase();
    if (!groups.has(inverterIndex)) groups.set(inverterIndex, {});
    groups.get(inverterIndex)[field] = value;
  }

  if (groups.size === 0) {
    log.warn(
      `parseInverterData: no inverter groups detected. ` +
        `Sample var keys: ${Object.keys(vars).slice(0, 8).join(', ')}`
    );
    return [];
  }

  const readings = [];
  for (const [inverter_index, g] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const sn = extractStr(g, 'sn');
    const p_mppt1_kw = extractNum(g, 'pmppt1kw', 'pmppt1');
    const ltea3ph_kwh = extractNum(g, 'ltea3phsumkwh', 'ltea3phkwh', 'ltea3ph');
    const t_htsnk_raw = extractNum(g, 'thtsnkdegc', 'thtsnk');
    const t_htsnk_degc = t_htsnk_raw !== null ? Math.round(t_htsnk_raw) : null;

    if (sn === null || p_mppt1_kw === null || ltea3ph_kwh === null) {
      log.warn(
        `Inverter idx=${inverter_index}: missing required fields; skipping record`
      );
      continue;
    }

    readings.push({
      timestamp: ts,
      inverter_index,
      sn,
      p_mppt1_kw,
      ltea3ph_kwh,
      t_htsnk_degc,
    });
  }

  return readings;
}

async function fetchInverterData() {
  const headers = {};
  if (sessionCookie) headers.Cookie = sessionCookie;
  return request('/vars?match=inverter&fmt=obj', { headers });
}

async function pollInverters() {
  if (config.PVS_API === 'legacy') return; // DeviceList supplies both in one read.
  await ensureAuth();

  let res = await fetchInverterData();

  if (res.statusCode === 401) {
    log.warn('Got 401 on inverter fetch; re-authenticating.');
    sessionCookie = null;
    await authenticate();
    res = await fetchInverterData();
  }

  if (res.statusCode !== 200) {
    throw new Error(`Inverter fetch failed: HTTP ${res.statusCode} ${res.body.slice(0, 200)}`);
  }

  const ts = Math.floor(Date.now() / 1000);
  const readings = parseInverterData(res.body, ts);

  if (readings.length === 0) {
    log.warn('Inverter poll returned no parseable inverter objects; skipping write.');
    return;
  }

  insertInverterReadings(readings);

  log.info(`Stored ${readings.length} inverter reading(s) ts=${ts}`);
}

// Inverter poll failures must not affect livedata polling.
async function safeInverterPoll() {
  try {
    await pollInverters();
  } catch (err) {
    log.error('Inverter poll cycle failed: ' + err.message);
    // Do NOT clear sessionCookie here — livedata poll owns auth state.
  }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function fmt(x) {
  return x === null || x === undefined ? '—' : x;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  // A request left over from before this start is already satisfied.
  try { fs.unlinkSync(RESTART_REQUEST_FILE); } catch (_) { /* none pending */ }

  if (!gateway || (config.PVS_API !== 'legacy' && !config.PVS_PASSWORD)) {
    log.error(
      'Gateway settings are missing. Copy server/.env.example to server/.env and set ' +
        'PVS_HOST (the gateway IP) and PVS_PASSWORD (last 5 characters of the PVS6 serial).'
    );
    // Stay alive when supervised so the dashboard keeps running; exit for --once.
    if (RUN_ONCE) process.exit(1);
    setInterval(checkRestartRequest, RESTART_CHECK_MS);
    return;
  }

  log.info(
    `SunPower Local poller starting. target=${gateway.host} ` +
      `interval=${config.POLL_INTERVAL_MS}ms once=${RUN_ONCE}`
  );

  if (RUN_ONCE) {
    try {
      const r = await pollOnce();
      log.info('Single livedata poll complete.');
      const latest = getLatestReading();
      log.info('Latest row in DB: ' + JSON.stringify(latest));

      await pollInverters().catch((err) => {
        log.error('Single inverter poll failed: ' + err.message);
      });

      process.exit(0);
    } catch (err) {
      log.error('Single poll failed: ' + err.message);
      process.exit(1);
    }
    return;
  }

  // Run both pollers immediately, then on the shared interval.
  await safePoll();
  safeInverterPoll(); // don't await — runs independently

  setInterval(safePoll, config.POLL_INTERVAL_MS);
  setInterval(safeInverterPoll, config.POLL_INTERVAL_MS);
  setInterval(checkRestartRequest, RESTART_CHECK_MS);
}

// ─── Restart on request ──────────────────────────────────────────────────────
// The server (POST /relay/restart) writes this file when the widget's
// "Restart Poller" button is pressed. The poller exits cleanly here and the
// supervisor (run.js, used by `npm start`) starts a fresh one a moment later.
const RESTART_REQUEST_FILE = path.join(config.DATA_DIR, 'poller-restart.request');
const RESTART_CHECK_MS = 5000;

function checkRestartRequest() {
  if (!fs.existsSync(RESTART_REQUEST_FILE)) return;
  try {
    fs.unlinkSync(RESTART_REQUEST_FILE);
  } catch (err) {
    log.warn('Could not remove restart request file: ' + err.message);
  }
  log.info('Restart requested via /relay/restart; exiting so the supervisor restarts the poller.');
  process.exit(0);
}

main();
