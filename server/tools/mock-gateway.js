// A pretend PVS6 gateway for trying SunPower Local without real hardware.
//
// It answers the same three requests the poller makes, with made-up numbers
// that follow a sunny-day curve for the current time of day:
//   GET /auth?login                        (basic auth ssm_owner / DEMO1)
//   GET /vars?match=livedata&fmt=obj
//   GET /vars?match=inverter&fmt=obj
//
// Usage:  node tools/mock-gateway.js [port]      (default port 8443, plain http)
// Then set PVS_URL=http://127.0.0.1:8443 and PVS_PASSWORD=DEMO1 in .env,
// or just run `npm run demo`, which does all of this for you.

const http = require('http');

const PORT = Number(process.argv[2] || process.env.MOCK_GATEWAY_PORT || 8443);
const USER = 'ssm_owner';
const PASSWORD = 'DEMO1';
const PANELS = 16;
const PANEL_PEAK_KW = 0.36;
const COOKIE = 'session=demo-' + Math.random().toString(36).slice(2);

// 0 at night, rising to 1 at solar noon (roughly 6:30 am to 7:30 pm).
function sunFactor(date = new Date()) {
  const hours = date.getHours() + date.getMinutes() / 60;
  const x = (hours - 6.5) / 13;
  if (x <= 0 || x >= 1) return 0;
  return Math.pow(Math.sin(Math.PI * x), 1.4);
}

let lifetimeKwh = 18234.5;
let lastTick = Date.now();

function panelOutputs(now) {
  const f = sunFactor(now);
  return Array.from({ length: PANELS }, (_, i) => {
    // A few panels sit in partial shade so the heat map has something to show.
    const shade = i % 7 === 3 ? 0.55 : i % 5 === 1 ? 0.8 : 1;
    const jitter = 0.95 + ((i * 37) % 10) / 100;
    return +(PANEL_PEAK_KW * f * shade * jitter).toFixed(3);
  });
}

function liveData() {
  const now = new Date();
  const outputs = panelOutputs(now);
  const pv = outputs.reduce((a, b) => a + b, 0);
  const hour = now.getHours();
  const load = 0.6 + (hour >= 17 && hour <= 21 ? 1.6 : 0.4) + 0.3 * Math.sin(now.getMinutes() / 9.5);
  lifetimeKwh += (pv * (Date.now() - lastTick)) / 3_600_000;
  lastTick = Date.now();
  return {
    '/sys/livedata/time': String(Math.floor(now.getTime() / 1000)),
    '/sys/livedata/pv_p': pv.toFixed(3),
    '/sys/livedata/site_load_p': load.toFixed(3),
    '/sys/livedata/net_p': (load - pv).toFixed(3),
    '/sys/livedata/pv_en': lifetimeKwh.toFixed(3),
  };
}

function inverterData() {
  const outputs = panelOutputs(new Date());
  const vars = {};
  outputs.forEach((kw, i) => {
    const base = `/sys/devices/inverter/${i}/`;
    vars[base + 'sn'] = 'E00DEMO' + String(100000 + i).padStart(8, '0');
    vars[base + 'pMppt1Kw'] = kw.toFixed(3);
    vars[base + 'ltea3phsumKwh'] = (1100 + i * 13.7).toFixed(3);
    vars[base + 'tHtsnkDegc'] = String(Math.round(22 + kw * 60));
  });
  return vars;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/auth' && url.searchParams.has('login')) {
    const expected = 'basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64');
    if ((req.headers.authorization || '').toLowerCase() !== expected.toLowerCase()) {
      return send(res, 401, { error: 'bad credentials' });
    }
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}; Path=/; HttpOnly` });
  }

  if (url.pathname === '/vars') {
    if (!(req.headers.cookie || '').includes(COOKIE)) return send(res, 401, { error: 'login required' });
    const match = url.searchParams.get('match');
    if (match === 'livedata') return send(res, 200, liveData());
    if (match === 'inverter') return send(res, 200, inverterData());
    return send(res, 200, {});
  }

  send(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-gateway] Pretend PVS6 listening on http://127.0.0.1:${PORT} (password ${PASSWORD})`);
});

module.exports = { sunFactor, PANELS, PANEL_PEAK_KW };
