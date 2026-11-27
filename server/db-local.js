// Read-side helpers for the dashboard server, backed by ./data/solar.db,
// which the poller writes on every poll.

const fs = require('fs');

let dbReady = false;
let dbError = 'Database not initialized';
let local = null;

const OFFLINE_THRESHOLD_S = 15 * 60;

// Returns true when an inverter's last reading is older than 15 minutes.
function isOffline(timestampUnix) {
  return Math.floor(Date.now() / 1000) - timestampUnix > OFFLINE_THRESHOLD_S;
}

async function initDb() {
  try {
    local = require('./db');
    if (!fs.existsSync(local.DB_PATH)) throw new Error(`SQLite database not found at ${local.DB_PATH}`);
    dbReady = true;
    dbError = null;
    console.log('[db-local] Reading from ' + local.DB_PATH);
  } catch (err) {
    dbReady = false;
    dbError = err.message || String(err);
    console.error('[db-local] ' + dbError);
  }
}

function requireLocal() {
  if (!local) throw new Error(dbError || 'Database not initialized');
  return local;
}

async function getLatestSolarReading() {
  return requireLocal().getLatestReading() || null;
}

async function getTodayPeakReading() {
  return requireLocal().getTodayPeakReading();
}

async function getSolarHistory(days) {
  return requireLocal().getDailyHistory(days);
}

async function getLatestInverterReadings() {
  return requireLocal().getLatestInverterReadings().map((row) => ({
    ...row,
    index: Number(row.inverter_index),
  }));
}

async function getInverterHistory(days) {
  return requireLocal().getInverterHistory(days).map((r) => ({
    date: r.date,
    index: Number(r.inverter_index),
    avg_p_mppt1_kw: r.avg_p_mppt1_kw !== null ? Math.round(Number(r.avg_p_mppt1_kw) * 100) / 100 : null,
  }));
}

module.exports = {
  initDb,
  isOffline,
  getDbReady: () => dbReady,
  getDbError: () => dbError,
  getLatestSolarReading,
  getTodayPeakReading,
  getSolarHistory,
  getLatestInverterReadings,
  getInverterHistory,
};
