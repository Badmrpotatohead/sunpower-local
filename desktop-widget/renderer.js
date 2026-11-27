'use strict';

const els = {
  statusPill: document.getElementById('status-pill'),
  solarValue: document.getElementById('solar-value'),
  homeValue: document.getElementById('home-value'),
  gridValue: document.getElementById('grid-value'),
  gridLabel: document.getElementById('grid-label'),
  weatherValue: document.getElementById('weather-value'),
  updatedValue: document.getElementById('updated-value'),
  dashboardBtn: document.getElementById('open-dashboard'),
  restartServerBtn: document.getElementById('restart-server'),
  restartPollerBtn: document.getElementById('restart-poller'),
  quitBtn: document.getElementById('quit'),
};

const flowEls = [document.getElementById('flow-sh'), document.getElementById('flow-hg')];
const FLOW_THRESHOLD_KW = 0.05;
const PULSE_MS = 450;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let pulseTimer = null;
let pulseStep = 0;

let quitArmed = false;
let quitTimer = null;
let renderedValues = null;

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

function normalizeLiveData(data) {
  return {
    solar: numberFrom(data, ['solar', 'pv_p', 'pv', 'solar_kw']),
    // The server's /api/live sends site_load_p (home) and net_p (grid,
    // positive = importing). Without these, Home and Grid always showed "--".
    home: numberFrom(data, ['home', 'site_load_p', 'load_p', 'load', 'home_kw']),
    grid: numberFrom(data, ['grid', 'net_p', 'grid_p', 'grid_kw']),
  };
}

function formatKW(value) {
  if (typeof value !== 'number' || !isFinite(value)) return '--';
  return `${Math.abs(value).toFixed(1)} kW`;
}

function formatUpdated(value) {
  if (!value) return 'Waiting for update';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Waiting for update';
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Grid flow in kW, positive = importing. Prefer the meter's net_p; fall back
// to home - solar when the server doesn't send it.
function gridFlow(live) {
  if (typeof live.grid === 'number') return live.grid;
  if (typeof live.solar === 'number' && typeof live.home === 'number') return live.home - live.solar;
  return null;
}

function gridLabel(live) {
  return formatKW(gridFlow(live));
}

// The direction lives in the column label so the value stays short enough to
// fit beside the flow arrows ("2.8 kW export" was cut off).
function gridDirectionLabel(live) {
  const flow = gridFlow(live);
  if (typeof flow !== 'number' || Math.abs(flow) <= FLOW_THRESHOLD_KW) return 'Grid';
  return flow < 0 ? 'To grid' : 'From grid';
}

function weatherLabel(weather) {
  if (!weather || typeof weather !== 'object') return '--';
  const condition = weather.condition ? String(weather.condition) : '--';
  // The server sends temp_f; `temp` is the older field name.
  const tempValue = typeof weather.temp_f === 'number' ? weather.temp_f : weather.temp;
  const parts = [condition];
  if (typeof tempValue === 'number') parts.push(`${Math.round(tempValue)}°F`);
  if (typeof weather.humidity === 'number') parts.push(`${Math.round(weather.humidity)}% humidity`);
  return parts.join(' · ');
}

// Flow arrows: Solar -> Home points right while the panels produce; Home <-> Grid
// points right when exporting and left when importing. The pulse is a cheap
// class toggle on a timer (a running CSS animation kept the compositor busy),
// and it stops entirely when nothing is flowing or the window is hidden.
function flowDirections(live) {
  const sh = typeof live.solar === 'number' && live.solar > FLOW_THRESHOLD_KW ? 'right' : 'idle';
  const grid = gridFlow(live);
  let hg = 'idle';
  if (typeof grid === 'number') {
    if (grid < -FLOW_THRESHOLD_KW) hg = 'right';
    else if (grid > FLOW_THRESHOLD_KW) hg = 'left';
  }
  return { sh, hg };
}

function renderPulse() {
  for (const el of flowEls) {
    if (!el) continue;
    const chevs = el.children;
    const dir = el.dataset.flow;
    for (let i = 0; i < chevs.length; i++) {
      const lit = dir === 'right'
        ? i === pulseStep
        : dir === 'left'
          ? i === chevs.length - 1 - pulseStep
          : false;
      chevs[i].classList.toggle('lit', lit);
    }
  }
}

function tickPulse() {
  pulseStep = (pulseStep + 1) % 3;
  renderPulse();
}

function updatePulseTimer() {
  const flowing = flowEls.some((el) => el && el.dataset.flow !== 'idle');
  const shouldRun = flowing && !reducedMotion && !document.hidden;
  if (shouldRun && !pulseTimer) pulseTimer = setInterval(tickPulse, PULSE_MS);
  if (!shouldRun && pulseTimer) {
    clearInterval(pulseTimer);
    pulseTimer = null;
  }
}

function applyFlow(dirs) {
  if (flowEls[0]) flowEls[0].dataset.flow = dirs.sh;
  if (flowEls[1]) flowEls[1].dataset.flow = dirs.hg;
  renderPulse();
  updatePulseTimer();
}

document.addEventListener('visibilitychange', updatePulseTimer);

function applyState(state) {
  const status = state && state.status ? state.status : 'connecting';
  const live = normalizeLiveData(state && state.live);
  const values = {
    status,
    statusLabel: status.toUpperCase(),
    solar: formatKW(live.solar),
    home: formatKW(live.home),
    grid: gridLabel(live),
    gridDir: gridDirectionLabel(live),
    weather: weatherLabel(state && state.weather),
    updated: formatUpdated(state && state.updatedAt),
  };
  const flow = status === 'offline' ? { sh: 'idle', hg: 'idle' } : flowDirections(live);
  values.flow = `${flow.sh}|${flow.hg}`;

  if (!renderedValues || renderedValues.status !== values.status) {
    document.body.dataset.status = values.status;
  }
  if (!renderedValues || renderedValues.statusLabel !== values.statusLabel) {
    els.statusPill.textContent = values.statusLabel;
  }
  if (!renderedValues || renderedValues.solar !== values.solar) {
    els.solarValue.textContent = values.solar;
  }
  if (!renderedValues || renderedValues.home !== values.home) {
    els.homeValue.textContent = values.home;
  }
  if (!renderedValues || renderedValues.grid !== values.grid) {
    els.gridValue.textContent = values.grid;
  }
  if (!renderedValues || renderedValues.gridDir !== values.gridDir) {
    els.gridLabel.textContent = values.gridDir;
  }
  if (!renderedValues || renderedValues.weather !== values.weather) {
    els.weatherValue.textContent = values.weather;
  }
  if (!renderedValues || renderedValues.updated !== values.updated) {
    els.updatedValue.textContent = values.updated;
  }
  if (!renderedValues || renderedValues.flow !== values.flow) {
    applyFlow(flow);
  }
  renderedValues = values;
}

function setActionState(button, state, label) {
  button.dataset.actionState = state;
  button.textContent = label;
}

async function runRestart(button, normalLabel, action) {
  setActionState(button, 'loading', 'Working...');
  button.disabled = true;
  try {
    await action();
    setActionState(button, 'success', 'Restarted');
  } catch (error) {
    setActionState(button, 'error', 'Failed');
  } finally {
    setTimeout(() => {
      button.disabled = false;
      setActionState(button, 'idle', normalLabel);
    }, 1800);
  }
}

function armQuit() {
  quitArmed = true;
  els.quitBtn.dataset.actionState = 'confirm';
  els.quitBtn.textContent = 'Are you sure?';
  clearTimeout(quitTimer);
  quitTimer = setTimeout(() => {
    quitArmed = false;
    els.quitBtn.dataset.actionState = 'idle';
    els.quitBtn.textContent = 'Quit';
  }, 3500);
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.solarAPI.hidePopup();
});

els.dashboardBtn.addEventListener('click', () => window.solarAPI.openDashboard());
els.restartServerBtn.addEventListener('click', () => {
  runRestart(els.restartServerBtn, 'Restart Server', window.solarAPI.restartServer);
});
els.restartPollerBtn.addEventListener('click', () => {
  runRestart(els.restartPollerBtn, 'Restart Poller', window.solarAPI.restartPoller);
});
els.quitBtn.addEventListener('click', () => {
  if (!quitArmed) {
    armQuit();
    return;
  }
  window.solarAPI.quit();
});

if (window.solarAPI) {
  window.solarAPI.onState(applyState);
  window.solarAPI.getState().then(applyState).catch(() => applyState({ status: 'offline' }));
} else {
  applyState({ status: 'offline' });
}
