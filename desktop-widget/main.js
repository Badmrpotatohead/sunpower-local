'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  screen,
  shell,
} = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-software-rasterizer');
app.setAppUserModelId('com.sivants.sunpowerlocal');
app.setName('SunPower Local');

// Default server address. 127.0.0.1 (not "localhost"): Node resolves
// "localhost" to IPv6 ::1 first, but the server listens on IPv4, so
// "localhost" gives ECONNREFUSED. Change it in settings.json (tray menu ->
// Settings...) or with the SUNPOWER_LOCAL_URL environment variable.
const DEFAULT_SERVER_URL = 'http://127.0.0.1:3457';
const LIVE_POLL_MS = 60_000;
const HISTORY_POLL_MS = 5 * 60_000;
const WEATHER_POLL_MS = 15 * 60_000;
const CONNECT_RETRY_INITIAL_MS = 5_000;
const CONNECT_RETRY_MS = 15_000;
const POPUP_W = 340;
const POPUP_H = 220;
const POPUP_MARGIN = 10;
const TRAY_ICON = path.join(__dirname, 'assets', 'tray-icon.ico');
const LAUNCHER_VBS = path.join(__dirname, 'launcher.vbs');

const userData = app.getPath('userData');
const errorLog = path.join(userData, 'error.log');
const settingsFile = path.join(userData, 'settings.json');
const DEFAULT_SETTINGS = { serverUrl: DEFAULT_SERVER_URL, startWithWindows: false };
let settings = loadSettings();
let API_BASE = resolveServerUrl();
const localAdminToken = crypto.randomBytes(24).toString('hex');

let tray = null;
let appQuitting = false;
let popupWindow = null;
let liveTimer = null;
let historyTimer = null;
let weatherTimer = null;
let connState = 'connecting';
let connectRetryCount = 0;
let lastTrayClickAt = 0;

const state = {
  status: 'connecting',
  live: null,
  history: null,
  weather: null,
  updatedAt: null,
};

function logError(msg) {
  try {
    fs.appendFileSync(errorLog, `[${new Date().toISOString()}] ${msg}\n`);
  } catch (_) {
    // never crash the logger
  }
}

function loadSettings() {
  try {
    if (!fs.existsSync(settingsFile)) {
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(settingsFile, JSON.stringify(DEFAULT_SETTINGS, null, 2) + '\n');
      return { ...DEFAULT_SETTINGS };
    }
    return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
  } catch (e) {
    logError(`loadSettings: ${e.message}`);
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  } catch (e) {
    logError(`saveSettings: ${e.message}`);
  }
}

function resolveServerUrl() {
  const raw = process.env.SUNPOWER_LOCAL_URL || settings.serverUrl || DEFAULT_SERVER_URL;
  try {
    const url = new URL(raw);
    return url.origin;
  } catch (_) {
    logError(`Invalid serverUrl "${raw}"; using ${DEFAULT_SERVER_URL}`);
    return DEFAULT_SERVER_URL;
  }
}

// Pick up edits to settings.json without a restart.
function watchSettings() {
  fs.watchFile(settingsFile, { interval: 2000 }, () => {
    settings = loadSettings();
    const next = resolveServerUrl();
    if (next !== API_BASE) {
      API_BASE = next;
      connState = 'connecting';
      connectRetryCount = 0;
      triggerRefresh();
      pollHistory();
      pollWeather();
    }
    applyAutostart();
    if (tray) tray.setContextMenu(buildTrayMenu());
  });
}

function fetchJSON(apiPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${API_BASE}${apiPath}`, { timeout: 8000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (_) {
          reject(new Error('Malformed JSON'));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

function postAdmin(apiPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${API_BASE}${apiPath}`, {
      method: 'POST',
      timeout: 10_000,
      headers: {
        'Content-Length': '0',
        'X-Sunpath-Local-Process': 'SolarWidget',
        'X-Sunpath-Admin-Token': localAdminToken,
      },
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ ok: true, status: res.statusCode, body });
        } else {
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
    req.end();
  });
}

function normalizeLiveData(data) {
  const solar = numberFrom(data, ['solar', 'pv_p', 'pv', 'solar_kw']);
  const home = numberFrom(data, ['home', 'site_load_p', 'load_p', 'load', 'home_kw']);
  const grid = numberFrom(data, ['grid', 'net_p', 'grid_p', 'grid_kw']);
  return { solar, home, grid };
}

function numberFrom(source, keys) {
  if (!source || typeof source !== 'object') return null;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value);
      if (isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function formatKW(value, digits = 1) {
  if (typeof value !== 'number' || !isFinite(value)) return '--';
  return `${Math.abs(value).toFixed(digits)} kW`;
}

function tooltipForState() {
  if (state.status === 'offline') return 'Sunpath — Offline';

  const live = normalizeLiveData(state.live);
  if (live.solar === null || live.home === null) {
    return 'Sunpath — Connecting';
  }

  if (live.solar === 0) {
    return `🌙 Solar offline · 🏠 ${formatKW(live.home)} · Grid powered`;
  }

  const netSolar = live.solar - live.home;
  const flowDelta = Math.abs(netSolar) > 0.05 || typeof live.grid !== 'number'
    ? netSolar
    : -live.grid;
  const flow = flowDelta >= 0
    ? `${formatKW(flowDelta)} Exporting`
    : `${formatKW(flowDelta)} Importing`;

  return `☀️ ${formatKW(live.solar)} Solar · 🏠 ${formatKW(live.home)} Home · ${flow}`;
}

function updateTrayTooltip() {
  if (tray) tray.setToolTip(tooltipForState());
}

function publishState() {
  state.status = connState;
  state.updatedAt = new Date().toISOString();
  updateTrayTooltip();
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.webContents.send('solar:state', state);
  }
}

function scheduleLive(ms) {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(pollLive, ms);
}

function scheduleHistory(ms) {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(pollHistory, ms);
}

function scheduleWeather(ms) {
  clearTimeout(weatherTimer);
  weatherTimer = setTimeout(pollWeather, ms);
}

async function pollLive() {
  liveTimer = null;
  try {
    state.live = await fetchJSON('/api/live');
    connState = 'live';
    connectRetryCount = 0;
    publishState();
    scheduleLive(LIVE_POLL_MS);
  } catch (e) {
    logError(`pollLive: ${e.message}`);
    if (connState !== 'live') {
      connState = 'connecting';
      publishState();
      scheduleLive(connectRetryCount === 0 ? CONNECT_RETRY_INITIAL_MS : CONNECT_RETRY_MS);
      connectRetryCount += 1;
      return;
    }
    connState = 'offline';
    publishState();
    scheduleLive(CONNECT_RETRY_MS);
  }
}

async function pollHistory() {
  historyTimer = null;
  try {
    state.history = await fetchJSON('/api/history?days=1');
    publishState();
  } catch (e) {
    logError(`pollHistory: ${e.message}`);
  }
  scheduleHistory(HISTORY_POLL_MS);
}

async function pollWeather() {
  weatherTimer = null;
  try {
    state.weather = await fetchJSON('/api/weather');
    publishState();
  } catch (e) {
    logError(`pollWeather: ${e.message}`);
  }
  scheduleWeather(WEATHER_POLL_MS);
}

function triggerRefresh() {
  clearTimeout(liveTimer);
  liveTimer = null;
  pollLive();
}

function createFallbackTrayImage() {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">',
    '<circle cx="16" cy="16" r="6" fill="#F5A623"/>',
    '<g stroke="#F5A623" stroke-width="3" stroke-linecap="round">',
    '<path d="M16 3v5M16 24v5M3 16h5M24 16h5"/>',
    '<path d="M7 7l4 4M21 21l4 4M25 7l-4 4M11 21l-4 4"/>',
    '</g></svg>',
  ].join('');
  return nativeImage.createFromDataURL(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
}

function createTrayImage() {
  if (fs.existsSync(TRAY_ICON)) {
    return nativeImage.createFromPath(TRAY_ICON);
  }
  return createFallbackTrayImage();
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: 'Open Dashboard',
      click: () => shell.openExternal(API_BASE),
    },
    {
      label: 'Restart Server',
      click: () => runAdminAction('server').catch((e) => logError(`restartServer: ${e.message}`)),
    },
    {
      label: 'Restart Poller',
      click: () => runAdminAction('poller').catch((e) => logError(`restartPoller: ${e.message}`)),
    },
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: !!settings.startWithWindows,
      click: (item) => {
        settings.startWithWindows = item.checked;
        saveSettings();
        applyAutostart();
      },
    },
    {
      label: 'Settings (server address)...',
      click: () => shell.openPath(settingsFile),
    },
    { type: 'separator' },
    {
      label: 'Quit Sunpath',
      click: () => quitByUser(),
    },
  ]);
}

function createTray() {
  tray = new Tray(createTrayImage());
  tray.setToolTip(tooltipForState());
  tray.setContextMenu(buildTrayMenu());
  // The widget is always on screen now; the tray click just toggles it in case
  // you want it out of the way temporarily.
  tray.on('click', () => {
    lastTrayClickAt = Date.now();
    if (!popupWindow || popupWindow.isDestroyed()) {
      createPopupWindow();
      return;
    }
    if (popupWindow.isVisible()) {
      popupWindow.hide();
    } else {
      popupWindow.showInactive();
    }
  });
}

function popupPosition() {
  // Persistent desktop widget: park it in the bottom-right corner of the
  // primary display's work area (just above the taskbar), not near the tray.
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const x = Math.round(wa.x + wa.width - POPUP_W - POPUP_MARGIN);
  const y = Math.round(wa.y + wa.height - POPUP_H - POPUP_MARGIN);
  return { x, y };
}

function createPopupWindow() {
  const { x, y } = popupPosition();
  popupWindow = new BrowserWindow({
    width: POPUP_W,
    height: POPUP_H,
    x,
    y,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    // skipTaskbar alone is forgotten whenever Explorer restarts (driver
    // installs, shell crashes), and the widget then shows up on the taskbar as
    // "Electron". A Windows tool window never gets a taskbar button or an
    // Alt+Tab entry, and that survives Explorer restarts.
    ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
    // Desktop-level widget: NOT always-on-top and NOT focusable, so it sits in
    // the corner, never steals focus, and is covered by whatever window you're
    // actually using — visible at a glance, never in the way.
    alwaysOnTop: false,
    focusable: false,
    show: false,
    transparent: false,
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  popupWindow.loadFile('index.html');
  // Show without activating (keeps it at its resting Z-order behind active
  // windows) and push the current state in once the renderer is ready.
  popupWindow.once('ready-to-show', () => {
    if (popupWindow && !popupWindow.isDestroyed()) popupWindow.showInactive();
  });
  popupWindow.webContents.on('did-finish-load', () => {
    if (popupWindow && !popupWindow.isDestroyed()) {
      popupWindow.webContents.send('solar:state', state);
    }
  });
  // This is a desktop widget, not a document window: anything that tries to
  // close it (a stray taskbar button, Alt+F4) just leaves it in place. Only
  // Quit (popup button or tray menu) ends the app.
  popupWindow.on('close', (event) => {
    if (!appQuitting) event.preventDefault();
  });
  // Never hold up Windows shutdown or sign-out.
  popupWindow.on('session-end', () => {
    appQuitting = true;
  });
  popupWindow.on('closed', () => {
    popupWindow = null;
  });
}

function showPopup() {
  if (!popupWindow || popupWindow.isDestroyed()) {
    createPopupWindow();
  }
  const { x, y } = popupPosition();
  popupWindow.setPosition(x, y, false);
  popupWindow.show();
  popupWindow.focus();
  popupWindow.webContents.once('did-finish-load', () => {
    if (popupWindow && !popupWindow.isDestroyed()) {
      popupWindow.webContents.send('solar:state', state);
    }
  });
  if (!popupWindow.webContents.isLoading()) {
    popupWindow.webContents.send('solar:state', state);
  }
}

function hidePopup() {
  if (popupWindow && !popupWindow.isDestroyed()) popupWindow.hide();
}

function ensureLocalPopupEvent(event) {
  const senderUrl = event.senderFrame && event.senderFrame.url;
  if (!senderUrl || !senderUrl.startsWith('file://') || !senderUrl.endsWith('/index.html')) {
    throw new Error('Unauthorized renderer');
  }
}

async function runAdminAction(kind) {
  const apiPath = kind === 'poller' ? '/relay/restart' : '/restart';
  const result = await postAdmin(apiPath);
  if (kind === 'poller') triggerRefresh();
  return result;
}

// "Start with Windows" puts a shortcut in the Startup folder (a shortcut keeps
// the program path and its arguments separate, so paths with spaces are safe).
// Turning it off removes the shortcut.
function applyAutostart() {
  if (process.platform !== 'win32') return;
  const startup = path.join(
    app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup',
  );
  const lnk = path.join(startup, 'SunPower Local Widget.lnk');
  try {
    if (!settings.startWithWindows) {
      if (fs.existsSync(lnk)) fs.unlinkSync(lnk);
      return;
    }
    const { execFileSync } = require('child_process');
    // Packaged (installer) builds run their own exe; `npm start` runs electron.exe + this folder.
    const args = app.isPackaged ? '' : '"' + __dirname + '"';
    const ps = [
      '$s = (New-Object -ComObject WScript.Shell).CreateShortcut(' + JSON.stringify(lnk) + ');',
      '$s.TargetPath = ' + JSON.stringify(process.execPath) + ';',
      '$s.Arguments = ' + JSON.stringify(args) + ';',
      '$s.WorkingDirectory = ' + JSON.stringify(__dirname) + ';',
      '$s.WindowStyle = 7; $s.Save()',
    ].join(' ');
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { windowsHide: true, stdio: 'ignore' },
    );
  } catch (e) {
    logError(`applyAutostart: ${e.message}`);
  }
}

ipcMain.handle('solar:get-state', (event) => {
  ensureLocalPopupEvent(event);
  return state;
});

ipcMain.handle('solar:restart-server', async (event) => {
  ensureLocalPopupEvent(event);
  return runAdminAction('server');
});

ipcMain.handle('solar:restart-poller', async (event) => {
  ensureLocalPopupEvent(event);
  return runAdminAction('poller');
});

ipcMain.on('solar:hide-popup', (event) => {
  ensureLocalPopupEvent(event);
  hidePopup();
});

ipcMain.on('solar:open-dashboard', (event) => {
  ensureLocalPopupEvent(event);
  shell.openExternal(API_BASE);
});

ipcMain.on('solar:quit', (event) => {
  ensureLocalPopupEvent(event);
  quitByUser();
});

function quitByUser() {
  app.quit();
}

// One widget at a time. exit() rather than quit() so this copy never reaches
// whenReady. Launching it again just brings the widget back into view.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}
app.on('second-instance', () => {
  if (popupWindow && !popupWindow.isDestroyed()) popupWindow.showInactive();
});

app.whenReady().then(() => {
  setTimeout(() => {
    createTray();
    createPopupWindow(); // persistent desktop-corner widget, shown at startup
  }, 500);
  applyAutostart();
  watchSettings();
  pollLive();
  pollHistory();
  pollWeather();
});

app.on('before-quit', () => {
  appQuitting = true;
});

app.on('window-all-closed', (event) => {
  event.preventDefault();
});
