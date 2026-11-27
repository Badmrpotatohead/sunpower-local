// Tiny append-only logger with size-based rotation for the poller.
// Writes to ./logs/poller.log; when the file exceeds MAX_BYTES it is rotated
// to poller.log.1 (keeping up to MAX_FILES historical files). Also echoes to
// the console so it is visible when run interactively or captured by the
// node-windows service wrapper.

const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'poller.log');
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB per file
const MAX_FILES = 5; // poller.log.1 .. poller.log.5

if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function rotateIfNeeded() {
  let size = 0;
  try {
    size = fs.statSync(LOG_FILE).size;
  } catch {
    return; // no file yet
  }
  if (size < MAX_BYTES) return;

  // Shift older files: poller.log.4 -> .5, .3 -> .4, ...
  for (let i = MAX_FILES - 1; i >= 1; i--) {
    const src = `${LOG_FILE}.${i}`;
    const dst = `${LOG_FILE}.${i + 1}`;
    if (fs.existsSync(src)) {
      try {
        fs.renameSync(src, dst);
      } catch {
        /* ignore */
      }
    }
  }
  try {
    fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
  } catch {
    /* ignore */
  }
}

function write(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}\n`;
  try {
    rotateIfNeeded();
    fs.appendFileSync(LOG_FILE, line);
  } catch (e) {
    // Last resort: at least show it on the console.
    console.error('Logger write failed:', e.message);
  }
  const out = level === 'ERROR' ? process.stderr : process.stdout;
  out.write(line);
}

module.exports = {
  info: (m) => write('INFO', m),
  warn: (m) => write('WARN', m),
  error: (m) => write('ERROR', m),
};
