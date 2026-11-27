// `npm start` entry point: runs the dashboard server and the poller side by
// side and restarts either one if it stops (a crash, or the widget's
// "Restart Server" / "Restart Poller" buttons). Stop everything with Ctrl+C.

const { spawn } = require('child_process');
const path = require('path');

const children = new Map();
let shuttingDown = false;

function start(name, script) {
  const child = spawn(process.execPath, [path.join(__dirname, script)], {
    cwd: __dirname,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, SUNPOWER_LOCAL_SUPERVISED: '1' },
  });
  const startedAt = Date.now();
  children.set(name, child);

  child.on('exit', (code, signal) => {
    children.delete(name);
    if (shuttingDown) return;
    // Quick restart after a clean exit (a requested restart); back off a little
    // when a process keeps failing right after it starts.
    const ranFor = Date.now() - startedAt;
    const delay = code === 0 ? 1000 : ranFor < 10_000 ? 15_000 : 3000;
    console.log(`[run] ${name} stopped (${signal || 'exit ' + code}); restarting in ${delay / 1000}s`);
    setTimeout(() => start(name, script), delay);
  });
}

function stopAll() {
  shuttingDown = true;
  for (const child of children.values()) child.kill();
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

start('server', 'server.js');
start('poller', 'poller.js');
