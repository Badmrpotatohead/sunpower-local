// Shared SQLite layer for SunPower Local.
// Uses better-sqlite3 (synchronous) for simplicity. Both the poller and the
// dashboard server open the same file at ./data/solar.db.

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { DATA_DIR } = require('./config');

const DB_PATH = path.join(DATA_DIR, 'solar.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS readings (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp    INTEGER NOT NULL,
    pv_p         REAL,
    site_load_p  REAL,
    net_p        REAL,
    pv_en        REAL
  );
  CREATE INDEX IF NOT EXISTS idx_readings_timestamp ON readings(timestamp);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS inverter_readings (
    id              INTEGER PRIMARY KEY,
    timestamp       BIGINT NOT NULL,
    inverter_index  INTEGER NOT NULL,
    sn              TEXT,
    p_mppt1_kw      REAL,
    ltea3ph_kwh     REAL,
    t_htsnk_degc    INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS uq_inverter_ts_idx
    ON inverter_readings(timestamp, inverter_index);
  -- Serves "latest reading per inverter" without scanning every row.
  CREATE INDEX IF NOT EXISTS idx_inverter_index_ts
    ON inverter_readings(inverter_index, timestamp);
`);

const insertReadingStmt = db.prepare(`
  INSERT INTO readings (timestamp, pv_p, site_load_p, net_p, pv_en)
  VALUES (@timestamp, @pv_p, @site_load_p, @net_p, @pv_en)
`);

function insertReading(reading) {
  return insertReadingStmt.run({
    timestamp: reading.timestamp,
    pv_p: reading.pv_p ?? null,
    site_load_p: reading.site_load_p ?? null,
    net_p: reading.net_p ?? null,
    pv_en: reading.pv_en ?? null,
  });
}

function getLatestReading() {
  return db
    .prepare('SELECT * FROM readings ORDER BY timestamp DESC LIMIT 1')
    .get();
}

// Daily summaries derived from the raw 5-minute samples.
//
//  NOTE ON UNITS: the PVS6 varserver reports the *_p fields in kilowatts (kW)
//  and the *_en fields in kilowatt-hours (kWh) — confirmed against the live
//  gateway (e.g. pv_p "0.29", site_load_p "2.69", and pv + grid = load). We
//  store those values verbatim, so power columns here are kW.
//
//  - solar_kwh / home_kwh / grid_kwh are integrated from instantaneous power
//    samples. Each sample's power (kW) is multiplied by the gap to the next
//    sample (hours) and summed, giving kWh directly. This is robust to missed
//    polls (a long gap still integrates correctly, capped so a multi-hour
//    outage doesn't blow up the total).
//  - grid_kwh counts only energy drawn FROM the grid (net_p > 0).
//  - peak_solar_kw is the highest instantaneous pv_p (already kW) over the day.
//
// Timestamps are converted to the server's local day via SQLite's 'localtime'.
function getDailyHistory(days) {
  const n = Math.max(1, Math.min(parseInt(days, 10) || 30, 3650));
  const cutoff = Math.floor(Date.now() / 1000) - n * 24 * 60 * 60;

  const rows = db
    .prepare(
      `SELECT timestamp, pv_p, site_load_p, net_p
         FROM readings
        WHERE timestamp >= ?
        ORDER BY timestamp ASC`
    )
    .all(cutoff);

  // Cap the integration gap so a long poller outage doesn't inflate energy.
  // Normal cadence is 5 min; allow up to 15 min before we stop trusting a gap.
  const MAX_GAP_S = 15 * 60;

  const byDay = new Map();

  function dayKey(unixSeconds) {
    const d = new Date(unixSeconds * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  for (let i = 0; i < rows.length; i++) {
    const cur = rows[i];
    const next = rows[i + 1];
    // Left-Riemann integration: each sample's power applies over the interval
    // until the next sample, capped so a poller outage can't inflate the total.
    // The final sample has no "next", so it contributes no energy yet — the
    // running total simply lags by at most one poll cycle and self-corrects on
    // the next reading. (Extrapolating it would over-count "today".)
    let gapS = 0;
    if (next) {
      gapS = Math.min(next.timestamp - cur.timestamp, MAX_GAP_S);
      if (gapS < 0) gapS = 0;
    }
    const gapH = gapS / 3600;

    const key = dayKey(cur.timestamp);
    let bucket = byDay.get(key);
    if (!bucket) {
      bucket = {
        date: key,
        solar_kwh: 0,
        home_kwh: 0,
        grid_kwh: 0,
        peak_solar_kw: 0,
      };
      byDay.set(key, bucket);
    }

    const pv = cur.pv_p || 0;
    const load = cur.site_load_p || 0;
    const net = cur.net_p || 0;

    bucket.solar_kwh += pv * gapH;
    bucket.home_kwh += load * gapH;
    if (net > 0) bucket.grid_kwh += net * gapH;

    if (pv > bucket.peak_solar_kw) bucket.peak_solar_kw = pv;
  }

  return Array.from(byDay.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((b) => ({
      date: b.date,
      solar_kwh: round2(b.solar_kwh),
      home_kwh: round2(b.home_kwh),
      grid_kwh: round2(b.grid_kwh),
      peak_solar_kw: round2(b.peak_solar_kw),
    }));
}

function round2(x) {
  return Math.round(x * 100) / 100;
}

// ─── Inverter readings ────────────────────────────────────────────────────────

const insertInverterReadingStmt = db.prepare(`
  INSERT OR IGNORE INTO inverter_readings
    (timestamp, inverter_index, sn, p_mppt1_kw, ltea3ph_kwh, t_htsnk_degc)
  VALUES
    (@timestamp, @inverter_index, @sn, @p_mppt1_kw, @ltea3ph_kwh, @t_htsnk_degc)
`);

const insertInverterBatch = db.transaction((rows) => {
  const ids = [];
  for (const r of rows) {
    const result = insertInverterReadingStmt.run({
      timestamp: r.timestamp,
      inverter_index: r.inverter_index,
      sn: r.sn ?? null,
      p_mppt1_kw: r.p_mppt1_kw ?? null,
      ltea3ph_kwh: r.ltea3ph_kwh ?? null,
      t_htsnk_degc: r.t_htsnk_degc ?? null,
    });
    if (result.lastInsertRowid) ids.push(result.lastInsertRowid);
  }
  return ids;
});

function insertInverterReadings(rows) {
  if (!rows || rows.length === 0) return [];
  return insertInverterBatch(rows);
}

// ─── Dashboard reads ──────────────────────────────────────────────────
// Highest pv_p since local midnight today.
function getTodayPeakReading() {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const startOfToday = Math.floor(midnight.getTime() / 1000);
  return db
    .prepare('SELECT timestamp, pv_p FROM readings WHERE timestamp > ? ORDER BY pv_p DESC LIMIT 1')
    .get(startOfToday) || null;
}

// Latest reading for each inverter index.
function getLatestInverterReadings() {
  return db
    .prepare(
      `SELECT r.id, r.timestamp, r.inverter_index, r.sn, r.p_mppt1_kw, r.ltea3ph_kwh,
              r.t_htsnk_degc
         FROM inverter_readings r
         JOIN (SELECT inverter_index, MAX(timestamp) AS ts
                 FROM inverter_readings
                GROUP BY inverter_index) latest
           ON latest.inverter_index = r.inverter_index AND latest.ts = r.timestamp
        ORDER BY r.inverter_index`
    )
    .all();
}

// Daily average p_mppt1_kw per inverter for the last N days (local dates).
function getInverterHistory(days) {
  const n = Math.max(1, Math.min(parseInt(days, 10) || 30, 3650));
  const cutoff = Math.floor(Date.now() / 1000) - n * 24 * 60 * 60;
  return db
    .prepare(
      `SELECT strftime('%Y-%m-%d', timestamp, 'unixepoch', 'localtime') AS date,
              inverter_index,
              AVG(p_mppt1_kw) AS avg_p_mppt1_kw
         FROM inverter_readings
        WHERE timestamp >= ?
        GROUP BY date, inverter_index
        ORDER BY date ASC, inverter_index ASC`
    )
    .all(cutoff);
}

module.exports = {
  db,
  DB_PATH,
  insertReading,
  getLatestReading,
  getDailyHistory,
  insertInverterReadings,
  getTodayPeakReading,
  getLatestInverterReadings,
  getInverterHistory,
};
