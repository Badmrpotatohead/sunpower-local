// `npm run demo`: try SunPower Local with no gateway and no settings.
//
// Starts the pretend gateway (tools/mock-gateway.js), fills a separate demo
// database (server/data-demo) with 60 days of made-up history the first time,
// then runs the normal server + poller against the pretend gateway.
// Your real data in server/data is never touched. Stop with Ctrl+C.

const path = require('path');
const { spawn } = require('child_process');

const MOCK_PORT = Number(process.env.MOCK_GATEWAY_PORT || 8443);

process.env.DATA_DIR = path.join(__dirname, '..', 'data-demo');
process.env.PVS_URL = `http://127.0.0.1:${MOCK_PORT}`;
process.env.PVS_USER = 'ssm_owner';
process.env.PVS_PASSWORD = 'DEMO1';
process.env.POLL_INTERVAL_MINUTES = '1';

const { sunFactor, PANELS, PANEL_PEAK_KW } = require('./mock-gateway');
const { db } = require('../db');

function seedHistory() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM readings').get().n;
  if (count > 0) return;
  console.log('[demo] Filling the demo database with 60 days of made-up history...');
  const insert = db.prepare(
    'INSERT INTO readings (timestamp, pv_p, site_load_p, net_p, pv_en) VALUES (?, ?, ?, ?, ?)'
  );
  const step = 15 * 60;
  const now = Math.floor(Date.now() / 1000);
  const start = now - 60 * 86400;
  let lifetime = 17000;
  db.transaction(() => {
    for (let t = start; t < now - step; t += step) {
      const d = new Date(t * 1000);
      const dayNoise = 0.7 + 0.3 * Math.abs(Math.sin(Math.floor(t / 86400) * 1.7));
      const pv = PANELS * PANEL_PEAK_KW * 0.92 * sunFactor(d) * dayNoise;
      const h = d.getHours();
      const load = 0.6 + (h >= 17 && h <= 21 ? 1.6 : 0.4) + 0.3 * Math.sin(t / 3000);
      lifetime += (pv * step) / 3600;
      insert.run(t, +pv.toFixed(3), +load.toFixed(3), +(load - pv).toFixed(3), +lifetime.toFixed(3));
    }
  })();
}

seedHistory();
db.close();

const child = spawn(process.execPath, [path.join(__dirname, '..', 'run.js')], {
  stdio: 'inherit',
  env: process.env,
});
child.on('exit', (code) => process.exit(code || 0));
process.on('SIGINT', () => child.kill('SIGINT'));
