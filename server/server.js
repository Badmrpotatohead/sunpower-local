// SunPower Local dashboard server.
//
// Serves the static dashboard and a JSON API that reads from the local SQLite
// database the poller writes (./data/solar.db). Binds to 0.0.0.0 by default so
// it is reachable from a phone on the LAN. Returns 503 for /api/* routes when
// the database is not available.

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const express = require('express');
const config = require('./config');
const db = require('./db-local');
const Database = require('better-sqlite3');

const SQLITE_DB_PATH = path.join(config.DATA_DIR, 'solar.db');
let sqliteDb = null;

// Weather cache: { data: { condition, temp_f, humidity, sunrise, sunset }, timestamp }
let weatherCache = null;
const WEATHER_CACHE_TTL = 15 * 60 * 1000;

const app = express();

// CORS — defaults to * but respects a comma-separated ALLOWED_ORIGINS env var.
app.use((req, res, next) => {
  const allowedOrigins = process.env.ALLOWED_ORIGINS;
  if (!allowedOrigins) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else {
    const origins = allowedOrigins.split(',').map((o) => o.trim());
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// Guard /api/* routes when the database is not ready.
function requireDb(req, res, next) {
  if (!db.getDbReady()) {
    return res.status(503).json({
      ok: false,
      error: db.getDbError() || 'Database not configured',
    });
  }
  next();
}

// Sanitize a `days` query param to a positive integer in [1, 3650].
function sanitizeDays(raw, defaultVal) {
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 1) return defaultVal;
  return Math.min(n, 3650);
}

function mapWeatherCode(code) {
  if (code === 0) return 'Sunny';
  if (code === 1 || code === 2) return 'Partly Cloudy';
  if (code === 3) return 'Cloudy';
  if (code === 45 || code === 48) return 'Foggy';
  if (code >= 51 && code <= 65) return 'Rainy';
  if (code >= 80 && code <= 82) return 'Showers';
  if (code === 95 || code === 96 || code === 99) return 'Thunderstorms';
  return null;
}

function formatWeatherTime(value, timeZone) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

const EMPTY_WEATHER = { condition: null, temp_f: null, humidity: null, sunrise: null, sunset: null };
const TZ = config.TIMEZONE;
const weatherEnabled = config.LATITUDE !== null && config.LONGITUDE !== null;

// Weather from Open-Meteo (free, no account) with a 15-min in-memory cache.
// Only runs when LATITUDE and LONGITUDE are set in .env.
app.get('/api/weather', async (req, res) => {
  if (!weatherEnabled) return res.json({ ...EMPTY_WEATHER, enabled: false });
  const now = Date.now();
  if (weatherCache && (now - weatherCache.timestamp < WEATHER_CACHE_TTL)) {
    return res.json(weatherCache.data);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  let openMeteoStatus = null;

  try {
    const tz = TZ;
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(config.LATITUDE) +
      '&longitude=' + encodeURIComponent(config.LONGITUDE) +
      '&current=temperature_2m,relative_humidity_2m,weathercode,windspeed_10m&daily=sunrise,sunset&forecast_days=1&temperature_unit=fahrenheit&timezone=' + encodeURIComponent(tz);
    const response = await fetch(url, { signal: controller.signal });
    openMeteoStatus = response.status;

    if (!response.ok) throw new Error(`Open-Meteo error: ${response.status}`);
    const json = await response.json();

    const code = json.current && json.current.weathercode != null ? json.current.weathercode : json.current && json.current.weather_code;
    const condition = mapWeatherCode(Number(code)) || null;

    const data = {
      condition,
      temp_f: Math.round(json.current.temperature_2m),
      humidity: json.current.relative_humidity_2m != null ? Math.round(json.current.relative_humidity_2m) : null,
      sunrise: formatWeatherTime(json.daily && json.daily.sunrise && json.daily.sunrise[0], tz),
      sunset: formatWeatherTime(json.daily && json.daily.sunset && json.daily.sunset[0], tz),
    };

    weatherCache = { data, timestamp: now };
    clearTimeout(timeout);
    console.log('[weather] Fetched: condition=' + data.condition + ' temp=' + data.temp_f + ' humidity=' + data.humidity);
    res.json(data);
  } catch (err) {
    clearTimeout(timeout);
    const status = openMeteoStatus != null ? openMeteoStatus : err && err.status != null ? err.status : err && err.response && err.response.status != null ? err.response.status : null;
    console.warn('[weather] Fetch failed:', err && err.message ? err.message : err, status != null ? '(status=' + status + ')' : '');
    res.status(200).json(EMPTY_WEATHER);
  }
});

function parseTimeStringToMinutes(timeStr) {
  if (!timeStr) return null;
  const match = timeStr.match(/^(\d+):(\d+)\s*(AM|PM)$/i);
  if (!match) return null;
  let hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  const ampm = match[3].toUpperCase();
  if (ampm === 'PM' && hours < 12) hours += 12;
  if (ampm === 'AM' && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

// Most recent solar reading.
app.get('/api/live', async (req, res) => {
  try {
    const reading = await getLatestReadingWithFallback();
    if (!reading) return res.json({ ok: true, reading: null });

    let pv_p = Number(reading.pv_p) || 0;
    let net_p = Number(reading.net_p) || 0;
    const site_load_p = Number(reading.site_load_p) || 0;

    let isNight = false;
    if (weatherCache && weatherCache.data && weatherCache.data.sunrise && weatherCache.data.sunset) {
      const sunriseMin = parseTimeStringToMinutes(weatherCache.data.sunrise);
      const sunsetMin = parseTimeStringToMinutes(weatherCache.data.sunset);
      const tz = TZ;
      const currentFormatted = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(new Date());
      const currentMin = parseTimeStringToMinutes(currentFormatted);

      if (sunriseMin !== null && sunsetMin !== null && currentMin !== null) {
        if (currentMin < sunriseMin || currentMin > sunsetMin) {
          isNight = true;
        }
      } else {
        if (pv_p < 0.05) {
          isNight = true;
        }
      }
    } else {
      if (pv_p < 0.05) {
        isNight = true;
      }
    }

    if (isNight) {
      pv_p = 0;
      net_p = site_load_p;
    }

    const payload = {
      timestamp: reading.timestamp,
      pv_p: pv_p,
      site_load_p: site_load_p,
      net_p: net_p,
      pv_en: reading.pv_en,
    };
    res.json({ ok: true, ...payload, reading: payload });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Lifetime production (pv_en) from the most recent reading.
app.get('/api/lifetime', async (req, res) => {
  try {
    const reading = await getLatestReadingWithFallback();
    res.json({
      ok: true,
      lifetime_kwh: reading ? reading.pv_en : null,
      timestamp: reading ? reading.timestamp : null,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Today's peak solar reading.
app.get('/api/peak', async (req, res) => {
  try {
    const peak = await getTodayPeakReadingWithFallback();
    res.json({
      ok: true,
      peak_kw: peak ? round2(Number(peak.pv_p)) : null,
      peak_time: peak ? formatLocalTime(peak.timestamp) : null,
      is_today: !!peak,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Aggregated daily summaries for the last N days.
app.get('/api/history', requireDb, async (req, res) => {
  try {
    const days = sanitizeDays(req.query.days, 30);
    const history = await db.getSolarHistory(days);
    res.json({ ok: true, days, history });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Latest reading per inverter with offline status.
app.get('/api/inverters', requireDb, async (req, res) => {
  try {
    const inverters = await db.getLatestInverterReadings();
    const result = inverters.map((inv) => ({
      ...inv,
      is_offline: db.isOffline(Number(inv.timestamp)),
    }));
    res.json({ ok: true, inverters: result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Daily average p_mppt1_kw per inverter index for the last N days.
app.get('/api/inverters/history', requireDb, async (req, res) => {
  try {
    const days = sanitizeDays(req.query.days, 30);
    const history = await db.getInverterHistory(days);
    res.json({ ok: true, days, history });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, now: Math.floor(Date.now() / 1000), db_ready: db.getDbReady() });
});

// Admin endpoints, localhost-only
app.use('/admin', (req, res, next) => {
  const ip = req.ip || req.socket.remoteAddress || '';
  const cleanIp = ip.replace(/^::ffff:/, '');
  if (cleanIp !== '127.0.0.1' && cleanIp !== '::1') {
    return res.status(403).json({ ok: false, error: 'Forbidden: Admin endpoints are restricted to localhost' });
  }
  next();
});

// Restart this server. Under the supervisor (`npm start` -> run.js) we simply
// exit and run.js starts a fresh copy. When server.js was started on its own,
// hand off to a detached helper that relaunches it once the port is free.
// `/restart` is the path the desktop widget's "Restart Server" button posts to.
function isLocalRequest(req) {
  const ip = (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1';
}

function restartSelf(req, res) {
  if (!isLocalRequest(req)) {
    return res.status(403).json({ ok: false, error: 'Forbidden: restart is restricted to localhost' });
  }
  if (process.env.SUNPOWER_LOCAL_SUPERVISED === '1') {
    res.json({ ok: true, message: 'Server restarting...' });
    console.log('[admin] Restart requested; exiting so the supervisor restarts the server');
    setTimeout(() => process.exit(0), 300);
    return;
  }
  try {
    const relaunch = [
      "const { spawn } = require('child_process');",
      'setTimeout(() => {',
      '  spawn(process.execPath, [' + JSON.stringify(path.join(__dirname, 'server.js')) + '], {',
      '    cwd: ' + JSON.stringify(__dirname) + ', detached: true, stdio: "ignore", windowsHide: true,',
      '  }).unref();',
      '}, 2000);',
    ].join('\n');
    spawn(process.execPath, ['-e', relaunch], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
  res.json({ ok: true, message: 'Server restarting...' });
  console.log('[admin] Restart requested; exiting so the relaunched server can bind the port');
  setTimeout(() => process.exit(0), 300);
}

app.post('/admin/restart-server', restartSelf);
app.post('/restart', restartSelf);

// Restart the poller: drop a request file the poller watches for; the poller
// exits cleanly and the supervisor (run.js) starts a fresh one.
// `/relay/restart` is the path the desktop widget's "Restart Poller" button posts to.
const POLLER_RESTART_REQUEST = path.join(config.DATA_DIR, 'poller-restart.request');

function requestPollerRestart(req, res) {
  if (!isLocalRequest(req)) {
    return res.status(403).json({ ok: false, error: 'Forbidden: restart is restricted to localhost' });
  }
  try {
    fs.writeFileSync(POLLER_RESTART_REQUEST, new Date().toISOString());
    console.log('[admin] Poller restart requested');
    res.json({ ok: true, message: 'Poller restarting...' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

app.post('/admin/restart-poller', requestPollerRestart);
app.post('/relay/restart', requestPollerRestart);

// Initialize db connection (non-blocking — server starts even if db is down).
db.initDb().catch((err) => console.error('[db] Startup error:', err.message));

const PORT = config.PORT;
app.listen(PORT, config.HOST, () => {
  console.log(`SunPower Local dashboard: http://localhost:${PORT}  (listening on ${config.HOST}:${PORT})`);
  if (!weatherEnabled) console.log('[weather] LATITUDE/LONGITUDE not set; weather is off.');
});

async function getLatestReadingWithFallback() {
  try {
    const latest = await db.getLatestSolarReading();
    if (latest) return latest;
    console.warn('[server] Latest reading query returned no rows; trying the read-only fallback.');
  } catch (err) {
    console.warn('[server] Latest reading query failed; trying the read-only fallback: ' + err.message);
  }

  return getLatestSQLiteReading();
}

function getSQLiteDb() {
  if (sqliteDb) return sqliteDb;

  try {
    if (!fs.existsSync(SQLITE_DB_PATH)) return null;
    sqliteDb = new Database(SQLITE_DB_PATH, {
      readonly: true,
      fileMustExist: true,
    });
    return sqliteDb;
  } catch (err) {
    console.warn('[server] SQLite fallback unavailable: ' + err.message);
    sqliteDb = null;
    return null;
  }
}

function getLatestSQLiteReading() {
  const dbInstance = getSQLiteDb();
  if (!dbInstance) return null;

  try {
    return dbInstance.prepare('SELECT * FROM readings ORDER BY timestamp DESC LIMIT 1').get() || null;
  } catch (err) {
    console.warn('[server] SQLite latest reading query failed: ' + err.message);
    return null;
  }
}

async function getTodayPeakReadingWithFallback() {
  try {
    const peak = await db.getTodayPeakReading();
    if (peak) return peak;
    console.warn('[server] Peak reading query returned no rows; trying the read-only fallback.');
  } catch (err) {
    console.warn('[server] Peak reading query failed; trying the read-only fallback: ' + err.message);
  }

  return getTodayPeakSQLiteReading();
}

function getTodayPeakSQLiteReading() {
  const dbInstance = getSQLiteDb();
  if (!dbInstance) return null;

  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const startOfToday = Math.floor(midnight.getTime() / 1000);

  try {
    return dbInstance
      .prepare(
        'SELECT timestamp, pv_p FROM readings WHERE timestamp > ? ORDER BY pv_p DESC LIMIT 1'
      )
      .get(startOfToday) || null;
  } catch (err) {
    console.warn('[server] SQLite peak reading query failed: ' + err.message);
    return null;
  }
}

function round2(x) {
  return Math.round(x * 100) / 100;
}

function formatLocalTime(timestampUnix) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(Number(timestampUnix) * 1000));
}
