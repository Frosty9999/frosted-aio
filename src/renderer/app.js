// Renderer for Frosted-AIO. Talks to the main process only through window.kanali (see preload.js).
// When opened in a plain browser (no Electron), a small mock stands in so the UI can be previewed.

const api = window.kanali || createMock();
const $ = (id) => document.getElementById(id);

// Overlay items and layout come from ../overlay.js (window.Overlay), the same code that builds the cooler's screen.
const OVERLAY_ITEMS = Overlay.ITEM_ORDER;
const SWATCHES = ['#dcdcdc', '#ffffff', '#7dd3c0', '#8ab4ff', '#f0a46b', '#ff7aa2', '#c9a7ff'];
const CURVES = {
  quiet: [[0, 10], [10, 15], [30, 20], [50, 30], [65, 45], [80, 65], [90, 100], [100, 100]],
  balanced: [[0, 10], [10, 20], [30, 30], [50, 40], [65, 55], [80, 70], [90, 100], [100, 100]],
  performance: [[0, 10], [10, 20], [30, 50], [40, 70], [55, 85], [70, 90], [90, 100], [100, 100]]
};

let s = null; // settings
let lastStats = null;
let media = [];
const history = { cpu: [], gpu: [] };

// ---------- helpers ----------

const fmtTemp = (c) => (s?.unit === 'Fahrenheit' ? Math.round(c * 1.8 + 32) : Math.round(c));
const unitSym = () => (s?.unit === 'Fahrenheit' ? '°F' : '°C');
const fileUrl = (p) => 'file:///' + encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23');
const prettyName = (f) => f.replace(/\.h264_\d+x\d+$/, '').replace(/\.(mp4|mov|gif|png|jpg)$/i, '');
// The name you gave a video (Settings: mediaNames), else its file name.
const mediaName = (f) => (f && s?.mediaNames?.[f]) || prettyName(f || '');

async function save(section, patch) {
  s = await api.setSettings(section, patch);
  render();
}

function seg(el, value, onPick) {
  el.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === value);
    b.onclick = () => onPick(b.dataset.v);
  });
}

// ---------- navigation ----------

$('rail').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  document.querySelectorAll('.rail button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${b.dataset.view}`));
  if (b.dataset.view === 'cooling') drawCurve();
  if (b.dataset.view === 'screen') api.listMedia().then(setMedia);
  if (b.dataset.view === 'history') loadHistory();
});

// ---------- connection status ----------

function showStatus({ status, detail, device }) {
  $('conn').dataset.state = status;
  $('connText').textContent =
    status === 'connected' ? 'Cooler connected' :
    status === 'blocked' ? 'KANALI is running' :
    status === 'error' ? 'Not connected' : 'Connecting…';
  const problem = status === 'blocked' || status === 'error';
  $('banner').hidden = !problem;
  $('bannerText').textContent = detail || '';
  $('devName').textContent = device ? `Panorama ${device.productName === 'PASE' ? 'SE' : device.productName}` : '--';
}
$('retry').onclick = () => api.retry();
api.onStatus(showStatus);

// ---------- overview ----------

function spark(canvas, data) {
  const ctx = canvas.getContext('2d');
  const w = (canvas.width = canvas.clientWidth * devicePixelRatio);
  const h = (canvas.height = canvas.clientHeight * devicePixelRatio);
  ctx.clearRect(0, 0, w, h);
  if (data.length < 2) return;
  const lo = Math.min(...data) - 3;
  const hi = Math.max(Math.max(...data) + 3, lo + 10);
  const x = (i) => (i / 59) * w;
  const y = (v) => h - ((v - lo) / (hi - lo)) * (h - 6) - 3;
  const off = 60 - data.length;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(125,211,192,0.22)');
  grad.addColorStop(1, 'rgba(125,211,192,0)');
  ctx.beginPath();
  data.forEach((v, i) => (i ? ctx.lineTo(x(i + off), y(v)) : ctx.moveTo(x(i + off), y(v))));
  ctx.lineTo(x(59), h);
  ctx.lineTo(x(off), h);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.beginPath();
  data.forEach((v, i) => (i ? ctx.lineTo(x(i + off), y(v)) : ctx.moveTo(x(i + off), y(v))));
  ctx.strokeStyle = '#7dd3c0';
  ctx.lineWidth = 1.5 * devicePixelRatio;
  ctx.stroke();
}

function heat(el, c) {
  el.classList.toggle('warm', c >= 70 && c < 85);
  el.classList.toggle('hot', c >= 85);
}

api.onStats((st) => {
  lastStats = st;
  history.cpu = [...history.cpu, st.cpu.temperature].slice(-60);
  history.gpu = [...history.gpu, st.gpu.temperature].slice(-60);

  $('cpuTemp').textContent = fmtTemp(st.cpu.temperature);
  $('gpuTemp').textContent = fmtTemp(st.gpu.temperature);
  heat($('cpuTemp').parentElement, st.cpu.temperature);
  heat($('gpuTemp').parentElement, st.gpu.temperature);
  $('cpuLoad').textContent = `${st.cpu.load}%`;
  $('cpuClock').textContent = `${(st.cpu.frequency / 1000).toFixed(2)} GHz`;
  $('cpuPower').textContent = `${st.cpu.power} W`;
  $('gpuLoad').textContent = `${st.gpu.load}%`;
  $('gpuClock').textContent = `${st.gpu.frequency} MHz`;
  $('gpuPower').textContent = `${st.gpu.power} W`;
  $('memLoad').textContent = `${st.memory.load}%`;
  $('pumpRpm').textContent = st.cooler.pumpSpeed ? `${st.cooler.pumpSpeed} rpm` : '--';
  $('fanRpm').textContent = st.cooler.fansSpeed ? `${st.cooler.fansSpeed} rpm` : '--';
  spark($('cpuSpark'), history.cpu);
  spark($('gpuSpark'), history.gpu);
  if ($('view-cooling').classList.contains('active')) drawCurve();
  if ($('view-screen').classList.contains('active')) {
    renderOverlayPreview();
    showTrack();
  }
  showNight(st.night);
  showAlerts(st);
  if (s) showMicState(st);
  if (s) showLiveExtras(st);
  if (s) showLuminaState(st);
  if (s && !$('streamCell').hidden) showStreamHint(st);
  if (s && (st.page ?? 0) !== livePage) {
    livePage = st.page ?? 0;
    renderPages();
  }
  if (s) $('fpsHint').textContent = st.fpsError ? `FPS counter: ${st.fpsError}` : st.fps ? `Measuring ${st.fps.app}: ${Math.round(st.fps.fps)} FPS.` : 'The frame rate of the game or program in front, measured with Intel PresentMon. Shows -- until a game is running.';
});
let livePage = 0;

// ---------- automatic fan-curve tuning ----------

function showFanTune(t) {
  const running = !!t && ['idle', 'step'].includes(t.phase);
  $('tuneStart').hidden = running;
  $('tuneStop').hidden = !running;
  $('tuneTarget').disabled = running;
  $('tuneMin').disabled = running;
  $('tuneRun').hidden = !running;
  $('tuneErr').hidden = true;
  if (!t) {
    $('tuneResults').hidden = true;
    $('tuneDone').hidden = true;
    return;
  }
  if (running) {
    const stepNo = t.phase === 'idle' ? 0 : t.step + 1;
    $('tuneMsg').textContent = t.phase === 'idle' ? t.message : `Step ${stepNo} of ${t.steps.length}: ${t.message}`;
    const mins = Math.floor((t.elapsed || 0) / 60);
    $('tuneNow').textContent = `${t.temp ? `CPU ${Math.round(t.temp)} °C · ` : ''}${mins}:${String((t.elapsed || 0) % 60).padStart(2, '0')}`;
    const done = t.phase === 'idle' ? 0 : (t.step + (t.progress || 0)) / t.steps.length;
    $('tuneBar').style.width = `${Math.round(done * 100)}%`;
  }
  $('tuneResults').hidden = !t.results?.length;
  $('tuneResults').replaceChildren(...(t.results || []).map((r) => {
    const el = document.createElement('span');
    el.textContent = `${r.fan}% → ${r.hot ? '≥ ' : ''}${Math.round(r.temp)} °C`;
    el.className = r.hot || r.temp > t.target - 2 ? 'hot' : 'ok';
    return el;
  }));
  const finished = t.phase === 'done' && t.curve;
  $('tuneDone').hidden = !finished && t.phase !== 'aborted';
  $('tuneApply').hidden = !finished;
  if (finished) {
    const fan = t.curve.workFan;
    $('tuneSummary').textContent = fan >= 100
      ? `Even 100% doesn't keep a full load under ${t.target} °C. The curve runs the fans at full speed from ${t.target - 3} °C. ${t.message}`
      : `Full load stays under ${t.target} °C with the fans at about ${fan}%. The new curve is quiet up to ${t.curve.points[1][0]} °C, reaches ${fan}% at ${t.target - 3} °C and 100% at ${t.curve.points[6][0]} °C. ${t.message}`;
  } else if (t.phase === 'aborted') $('tuneSummary').textContent = `${t.message} Your own fan curve is back in control.`;
}
$('tuneStart').onclick = async () => {
  try {
    showFanTune(await api.startFanTune({ target: Number($('tuneTarget').value), minFan: Number($('tuneMin').value) }));
  } catch (e) {
    $('tuneErr').hidden = false;
    $('tuneErr').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
};
$('tuneStop').onclick = () => api.stopFanTune();
$('tuneApply').onclick = async () => {
  s = await api.applyFanTune();
  render();
  $('tuneApply').hidden = true;
  $('tuneSummary').textContent = 'Saved as your fan curve (Curve mode). You can still drag the points.';
};
api.onFanTune?.(showFanTune);
api.fanTuneState?.().then(showFanTune);

// ---------- night mode ----------

function showNight(n) {
  const el = $('nightStatus');
  if (!n) return;
  el.classList.toggle('on', n.active);
  el.textContent = n.active
    ? `${n.brightness === 0 ? 'Screen off' : `Dimmed to ${n.brightness}%`} (${n.reasons.map((r) => ({ idle: 'PC idle', manual: 'turned on by you' })[r] || 'schedule').join(' + ')})`
    : n.overridden ? 'Turned off by you for now' : 'Not active';
}

function renderNight() {
  const n = s.night;
  $('nightSchedule').checked = n.schedule;
  $('nightStart').value = n.start;
  $('nightEnd').value = n.end;
  $('nightBrightness').value = n.brightness;
  $('nightBrightnessVal').textContent = n.brightness ? `${n.brightness}%` : 'Off';
  $('nightIdle').checked = n.idle;
  $('nightIdleMinutes').value = String(n.idleMinutes);
  $('nightIdleBrightness').value = n.idleBrightness;
  $('nightIdleBrightnessVal').textContent = n.idleBrightness ? `${n.idleBrightness}%` : 'Off';
  $('nightSchedule').closest('.night-rule').classList.toggle('off', !n.schedule);
  $('nightIdle').closest('.night-rule').classList.toggle('off', !n.idle);
  const l = s.lock || { enabled: false, clockOnly: true, brightness: 20 };
  $('lockOn').checked = l.enabled;
  $('lockClock').checked = l.clockOnly;
  $('lockBrightness').value = l.brightness;
  $('lockBrightnessVal').textContent = l.brightness ? `${l.brightness}%` : 'Off';
  $('lockOn').closest('.night-rule').classList.toggle('off', !l.enabled);
  if (!n.schedule && !n.idle) showNight({ active: false });
}

const saveNight = (patch) => save('night', { night: { ...s.night, ...patch } });
$('nightSchedule').onchange = (e) => saveNight({ schedule: e.target.checked });
$('nightIdle').onchange = (e) => saveNight({ idle: e.target.checked });
$('nightStart').onchange = (e) => e.target.value && saveNight({ start: e.target.value });
$('nightEnd').onchange = (e) => e.target.value && saveNight({ end: e.target.value });
$('nightIdleMinutes').onchange = (e) => saveNight({ idleMinutes: Number(e.target.value) });
for (const [id, key] of [['nightBrightness', 'brightness'], ['nightIdleBrightness', 'idleBrightness']]) {
  let t;
  $(id).oninput = (e) => {
    const v = Number(e.target.value);
    $(`${id}Val`).textContent = v ? `${v}%` : 'Off';
    clearTimeout(t);
    t = setTimeout(() => saveNight({ [key]: v }), 250);
  };
}

const saveLock = (patch) => save('lock', { lock: { ...s.lock, ...patch } });
$('lockOn').onchange = (e) => saveLock({ enabled: e.target.checked });
$('lockClock').onchange = (e) => saveLock({ clockOnly: e.target.checked });
{
  let t;
  $('lockBrightness').oninput = (e) => {
    const v = Number(e.target.value);
    $('lockBrightnessVal').textContent = v ? `${v}%` : 'Off';
    clearTimeout(t);
    t = setTimeout(() => saveLock({ brightness: v }), 250);
  };
}

// ---------- history ----------

const HIST_METRICS = [
  { key: 'cpu_temp_c', label: 'CPU temp', unit: '°C', color: '#7dd3c0', on: true },
  { key: 'gpu_temp_c', label: 'GPU temp', unit: '°C', color: '#8ab4ff', on: true },
  { key: 'cpu_load_pct', label: 'CPU load', unit: '%', color: '#f0a46b' },
  { key: 'gpu_load_pct', label: 'GPU load', unit: '%', color: '#ff7aa2' },
  { key: 'cpu_power_w', label: 'CPU power', unit: 'W', color: '#ffd166' },
  { key: 'gpu_power_w', label: 'GPU power', unit: 'W', color: '#c9a7ff' },
  { key: 'ram_load_pct', label: 'RAM', unit: '%', color: '#a3e635' },
  { key: 'fan_power_pct', label: 'Fan', unit: '%', color: '#94a3b8' },
  { key: 'net_down_kbps', label: 'Download', unit: 'KB/s', color: '#38bdf8' }
];
let histData = null;
let histOn = new Set(HIST_METRICS.filter((m) => m.on).map((m) => m.key));

async function loadHistory(day) {
  const { dir, days } = await api.historyDays();
  $('histPath').textContent = `Saved as one CSV file per day in ${dir}.`;
  const sel = $('histDay');
  const today = new Date().toISOString().slice(0, 10);
  const list = days.length ? days : [today];
  const pick = day || sel.value || list[0];
  sel.replaceChildren(
    ...list.map((d) => {
      const o = document.createElement('option');
      o.value = d;
      o.textContent = d === list[0] && days.length ? `${d} (latest)` : d;
      return o;
    })
  );
  sel.value = list.includes(pick) ? pick : list[0];
  histData = await api.historyRead(sel.value);
  drawHistory();
  loadGames();
}
$('histDay').onchange = (e) => loadHistory(e.target.value);

// ---------- game sessions ----------
let games = [];
async function loadGames() {
  games = (await api.gamesList?.()) || [];
  renderGames();
}
api.onGames?.((g) => {
  games = g || [];
  renderGames();
});
function renderGames() {
  const gs = s.gameSummary || {};
  $('gsEnabled').checked = !!gs.enabled;
  $('gsSeconds').value = String(gs.seconds || 30);
  $('gsSeconds').disabled = !gs.enabled;
  const deg = s.unit === 'Fahrenheit' ? (c) => Math.floor(c * 1.8 + 32) + '°F' : (c) => Math.round(c) + '°C';
  const played = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m` : `${Math.round(m)} min`);
  const cell = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const head = document.createElement('tr');
  head.append(...['When', 'Game', 'Played', 'Avg FPS', '1% low', 'CPU peak', 'GPU peak'].map((t) => cell('th', t)));
  const rows = games.slice(0, 50).map((g) => {
    const tr = document.createElement('tr');
    tr.append(cell('td', g.ended), cell('td', g.game), cell('td', played(g.minutes || 0)),
      cell('td', g.avgFps != null ? Math.round(g.avgFps) : '--'), cell('td', g.lowFps != null ? Math.round(g.lowFps) : '--'),
      cell('td', g.cpuMax != null ? deg(g.cpuMax) : '--'), cell('td', g.gpuMax != null ? deg(g.gpuMax) : '--'));
    return tr;
  });
  $('gamesTable').replaceChildren(...(rows.length ? [head, ...rows] : []));
  $('gamesEmpty').hidden = rows.length > 0;
}
const saveGs = (patch) => save('gameSummary', { gameSummary: { ...s.gameSummary, ...patch } });
$('gsEnabled').onchange = (e) => saveGs({ enabled: e.target.checked });
$('gsSeconds').onchange = (e) => saveGs({ seconds: Number(e.target.value) });
$('gsSample').onclick = () => api.gamesSample?.();
$('histOpen').onclick = () => api.historyOpen();

function renderHistoryControls() {
  $('histMetrics').replaceChildren(
    ...HIST_METRICS.map((m) => {
      const b = document.createElement('button');
      const i = document.createElement('i');
      i.style.background = m.color;
      b.append(i, m.label);
      b.className = histOn.has(m.key) ? 'on' : '';
      b.onclick = () => {
        histOn.has(m.key) ? histOn.delete(m.key) : histOn.add(m.key);
        renderHistoryControls();
        drawHistory();
      };
      return b;
    })
  );
  renderGames();
  $('histEnabled').checked = s.history.enabled;
  $('histInterval').value = String(s.history.interval);
  $('histKeep').value = String(s.history.keepDays);
}
$('histEnabled').onchange = (e) => save('history', { history: { ...s.history, enabled: e.target.checked } });
$('histInterval').onchange = (e) => save('history', { history: { ...s.history, interval: Number(e.target.value) } });
$('histKeep').onchange = (e) => {
  const keepDays = Number(e.target.value);
  if (keepDays && !confirm(`Delete history files older than ${keepDays} days from your Documents folder, now and from now on?`)) {
    e.target.value = String(s.history.keepDays);
    return;
  }
  save('history', { history: { ...s.history, keepDays } });
};

let histGeom = null;
function drawHistory() {
  const canvas = $('histCanvas');
  const ctx = canvas.getContext('2d');
  const dpr = devicePixelRatio;
  const w = (canvas.width = canvas.clientWidth * dpr);
  const h = (canvas.height = canvas.clientHeight * dpr);
  ctx.clearRect(0, 0, w, h);
  const pts = histData?.points || [];
  $('histEmpty').hidden = pts.length > 1;
  renderHistorySummary();
  if (pts.length < 2) return (histGeom = null);
  const cols = histData.columns.map((c) => c[0]);
  const metrics = HIST_METRICS.filter((m) => histOn.has(m.key));
  // Temperatures, %, W and KB/s share one axis, scaled to the largest visible value.
  let hi = 0;
  for (const m of metrics) {
    const c = cols.indexOf(m.key);
    for (const p of pts) if (p[c] != null) hi = Math.max(hi, p[c]);
  }
  hi = Math.max(10, Math.ceil((hi * 1.08) / 10) * 10);
  const pad = { l: 44 * dpr, r: 10 * dpr, t: 10 * dpr, b: 24 * dpr };
  const t0 = pts[0][0];
  const t1 = pts[pts.length - 1][0];
  const X = (t) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (w - pad.l - pad.r);
  const Y = (v) => h - pad.b - (v / hi) * (h - pad.t - pad.b);
  ctx.font = `${11 * dpr}px Segoe UI, sans-serif`;
  ctx.fillStyle = '#5b606a';
  ctx.strokeStyle = '#23262e';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const v = (hi / 4) * i;
    ctx.beginPath();
    ctx.moveTo(pad.l, Y(v));
    ctx.lineTo(w - pad.r, Y(v));
    ctx.stroke();
    ctx.fillText(String(Math.round(v)), 6 * dpr, Y(v) + 4 * dpr);
  }
  const hours = Math.max(1, Math.round((t1 - t0) / 36e5 / 6));
  for (let t = Math.ceil(t0 / (hours * 36e5)) * hours * 36e5; t <= t1; t += hours * 36e5) {
    const d = new Date(t);
    ctx.fillText(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), X(t) - 16 * dpr, h - 6 * dpr);
  }
  for (const m of metrics) {
    const c = cols.indexOf(m.key);
    ctx.beginPath();
    let started = false;
    for (const p of pts) {
      if (p[c] == null) {
        started = false;
        continue;
      }
      started ? ctx.lineTo(X(p[0]), Y(p[c])) : ctx.moveTo(X(p[0]), Y(p[c]));
      started = true;
    }
    ctx.strokeStyle = m.color;
    ctx.lineWidth = 1.5 * dpr;
    ctx.stroke();
  }
  histGeom = { X, t0, t1, pad, w, dpr, cols, metrics, pts };
}

function renderHistorySummary() {
  const sum = histData?.summary || {};
  $('histSummary').replaceChildren(
    ...HIST_METRICS.filter((m) => histOn.has(m.key) && sum[m.key]).map((m) => {
      const v = sum[m.key];
      const d = document.createElement('div');
      d.innerHTML = '<span><i></i></span><b></b><small></small>';
      d.querySelector('i').style.background = m.color;
      d.querySelector('span').append(m.label);
      d.querySelector('b').textContent = `${Math.round(v.avg)} ${m.unit} avg`;
      d.querySelector('small').textContent = `min ${Math.round(v.min)} · max ${Math.round(v.max)}`;
      return d;
    })
  );
}

$('histCanvas').onmousemove = (e) => {
  const g = histGeom;
  const tip = $('histTip');
  if (!g) return (tip.hidden = true);
  const r = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - r.left) * g.dpr;
  const t = g.t0 + ((x - g.pad.l) / (g.w - g.pad.l - g.pad.r)) * (g.t1 - g.t0);
  let best = g.pts[0];
  for (const p of g.pts) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
  tip.replaceChildren();
  const head = document.createElement('b');
  head.textContent = new Date(best[0]).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  tip.append(head);
  for (const m of g.metrics) {
    const v = best[g.cols.indexOf(m.key)];
    if (v == null) continue;
    const row = document.createElement('div');
    const sw = document.createElement('i');
    sw.style.background = m.color;
    row.append(sw, `${m.label}: ${Math.round(v)} ${m.unit}`);
    tip.append(row);
  }
  tip.hidden = false;
  const left = Math.min(e.clientX - r.left + 14, r.width - tip.offsetWidth - 4);
  tip.style.left = `${left + 10}px`;
  tip.style.top = `${e.clientY - r.top + 10}px`;
};
$('histCanvas').onmouseleave = () => ($('histTip').hidden = true);
window.addEventListener('resize', () => $('view-history').classList.contains('active') && drawHistory());

// ---------- screen ----------

$('screenOn').onchange = (e) => save('screen', { screenOn: e.target.checked });

let brightTimer;
$('brightness').oninput = (e) => {
  $('brightnessVal').textContent = `${e.target.value}%`;
  clearTimeout(brightTimer);
  brightTimer = setTimeout(() => save('screen', { brightness: Number(e.target.value) }), 150);
};

function setMedia(list) {
  media = list || [];
  renderMedia();
  if (s) renderScreenOpts();
}

// ---------- pump screen options: orientation, boot / standby / idle videos ----------

const DEFAULT_POWERON = 'default_poweron.mp4.h264_2240x1080';
const DEFAULT_STANDBY = 'default_standby.mp4.h264_2240x1080';
function mediaOptions(sel, current, first) {
  const full = media.filter((m) => !m.half);
  const opts = [first];
  for (const m of full) opts.push(opt(m.fileName, m.readOnly && !s.mediaNames?.[m.fileName] ? `${mediaName(m.fileName)} (built in)` : mediaName(m.fileName)));
  if (current && !opts.some((o) => o.value === current)) opts.push(opt(current, mediaName(current)));
  sel.replaceChildren(...opts);
  sel.value = current || first.value;
}
function renderScreenOpts() {
  const d = s.display || {};
  $('dispFlip').checked = !!d.flip;
  mediaOptions($('bootMedia'), s.poweronMedia === DEFAULT_POWERON ? '' : s.poweronMedia, opt('', 'TRYX default'));
  mediaOptions($('standbyMedia'), s.standbyMedia === DEFAULT_STANDBY ? '' : s.standbyMedia, opt('', 'TRYX default'));
  const v = s.idleVideo || { enabled: false, minutes: 10, media: '' };
  $('idleOn').checked = v.enabled;
  $('idleMinutes').value = String(v.minutes);
  mediaOptions($('idleMedia'), v.media, opt('', 'Choose a video…'));
  $('idleOn').closest('.idle-row').classList.toggle('off', !v.enabled);
}
$('dispFlip').onchange = (e) => save('display', { display: { ...s.display, flip: e.target.checked } });
$('bootMedia').onchange = (e) => save('screen', { poweronMedia: e.target.value || DEFAULT_POWERON });
$('standbyMedia').onchange = (e) => save('screen', { standbyMedia: e.target.value || DEFAULT_STANDBY });
const saveIdle = (patch) => save('idleVideo', { idleVideo: { ...s.idleVideo, ...patch } });
$('idleOn').onchange = (e) => {
  // Turning it on without a video picks the first one, so it does something.
  const first = media.find((m) => !m.half && m.fileName !== s.media)?.fileName || '';
  saveIdle({ enabled: e.target.checked, media: s.idleVideo?.media || first });
};
$('idleMinutes').onchange = (e) => saveIdle({ minutes: Number(e.target.value) });
$('idleMedia').onchange = (e) => saveIdle({ media: e.target.value, enabled: !!e.target.value && s.idleVideo?.enabled });
api.onMedia(setMedia);

let activeSide = 'left';
const isStill = (p) => /\.(png|jpe?g|bmp|webp|gif)$/i.test(p);

// A still preview: the cached thumbnail, or the file itself for small images. Never a live video,
// so nothing keeps decoding in the background.
function stillEl(m) {
  const src = m.thumb || (m.preview && isStill(m.preview) && !/\.gif$/i.test(m.preview) ? m.preview : null);
  if (!src) return null;
  const img = document.createElement('img');
  img.className = 'fill';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = fileUrl(src);
  return img;
}

// Play the real clip only while the pointer is over the tile, then throw the player away.
function hoverPlay(tile, m) {
  if (!m.preview || (isStill(m.preview) && !/\.gif$/i.test(m.preview))) return;
  let el = null;
  tile.onmouseenter = () => {
    if (el) return;
    if (/\.gif$/i.test(m.preview)) {
      el = document.createElement('img');
      el.src = fileUrl(m.preview);
    } else {
      el = document.createElement('video');
      Object.assign(el, { src: fileUrl(m.preview), muted: true, loop: true, autoplay: true, playsInline: true, preload: 'auto' });
    }
    el.className = 'fill live';
    tile.prepend(el);
  };
  tile.onmouseleave = () => {
    if (!el) return;
    if (el.tagName === 'VIDEO') {
      el.pause();
      el.removeAttribute('src');
      el.load(); // release the decoder
    }
    el.remove();
    el = null;
  };
}

async function deleteItem(m) {
  const inUse = [s.media, s.splitLeft, s.splitRight].includes(m.fileName);
  const msg =
    `Delete "${mediaName(m.fileName)}" from your cooler?\n\nThis permanently removes it from the cooler and can't be undone.` +
    (inUse ? '\nIt is on screen now, so the screen will switch to another item.' : '');
  if (!confirm(msg)) return;
  try {
    s = await api.deleteMedia(m.fileName);
    render();
  } catch (err) {
    alert(err.message || err);
  }
}

function tileFor(m, { selected, onPick, badge }) {
  const t = document.createElement('div');
  t.className = 'tile' + (selected ? ' on' : '');
  const still = stillEl(m);
  if (still) {
    t.append(still);
  } else {
    const ph = document.createElement('div');
    ph.className = 'ph';
    ph.textContent = m.readOnly ? 'Built-in' : m.preview ? 'Making preview…' : 'No preview';
    t.append(ph);
  }
  hoverPlay(t, m);
  if (badge) {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = badge;
    t.append(b);
  }
  const name = document.createElement('div');
  name.className = 'name';
  const label = document.createElement('span');
  label.className = 'rename';
  label.textContent = mediaName(m.fileName);
  label.title = 'Click to rename';
  label.onclick = (e) => {
    e.stopPropagation();
    startRename(m, name);
  };
  name.append(label);
  t.append(name);
  if (!m.readOnly) {
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.title = 'Delete from cooler';
    x.onclick = (e) => {
      e.stopPropagation();
      deleteItem(m);
    };
    t.append(x);
  }
  t.onclick = onPick;
  return t;
}

// Click a video's name to rename it. Names live in Frosted-AIO (the file on the cooler keeps its own
// name); an empty name goes back to the file name.
let renaming = null;
function startRename(m, box) {
  renaming = m.fileName;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'rename-in';
  input.maxLength = 60;
  input.spellcheck = false;
  input.value = mediaName(m.fileName);
  input.placeholder = prettyName(m.fileName);
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    renaming = null;
    const names = { ...(s.mediaNames || {}) };
    const v = input.value.replace(/\s+/g, ' ').trim();
    if (keep && v !== mediaName(m.fileName)) {
      if (!v || v === prettyName(m.fileName)) delete names[m.fileName];
      else names[m.fileName] = v;
      save('mediaNames', { mediaNames: names });
    } else {
      lastMediaKey = '';
      renderMedia();
    }
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
  input.onclick = (e) => e.stopPropagation();
  box.replaceChildren(input);
  box.classList.add('editing');
  input.focus();
  input.select();
}

function emptyHint(text) {
  const p = document.createElement('p');
  p.className = 'hint';
  p.textContent = $('conn').dataset.state === 'connected' ? text : 'Waiting for the cooler…';
  return p;
}

function renderSlot(side) {
  const slot = document.querySelector(`.side[data-side="${side}"] .slot`);
  const file = side === 'left' ? s.splitLeft : s.splitRight;
  const m = media.find((x) => x.fileName === file);
  const still = m && stillEl(m);
  if (still) slot.replaceChildren(still);
  else slot.textContent = file ? mediaName(file) : 'Empty';
}

// Rebuild the grids only when something they show has changed.
let lastMediaKey = '';
function renderMedia() {
  const key = JSON.stringify([
    media.map((m) => [m.fileName, m.thumb, m.preview, m.readOnly]),
    s.layout, s.kaleidoSource, s.media, s.splitLeft, s.splitRight, activeSide, $('conn').dataset.state === 'connected', s.mediaNames
  ]);
  if (key === lastMediaKey || renaming) return;
  lastMediaKey = key;
  drawMedia();
}

function drawMedia() {
  const dual = s.layout === 'dual';
  $('fullBlock').hidden = dual;
  $('splitBlock').hidden = !dual;
  $('kaleidoRow').hidden = s.layout !== 'kaleido';
  seg($('kaleidoSource'), s.kaleidoSource || 'left', (v) => save('screen', { kaleidoSource: v }));

  const full = media.filter((m) => !m.half);
  $('media').replaceChildren(
    ...(full.length
      ? full.map((m) => tileFor(m, { selected: s.media === m.fileName, onPick: () => save('screen', { media: m.fileName }) }))
      : [emptyHint('No videos found on the cooler.')])
  );

  document.querySelectorAll('.side').forEach((el) => el.classList.toggle('active', el.dataset.side === activeSide));
  renderSlot('left');
  renderSlot('right');
  const half = media.filter((m) => m.half);
  $('halfMedia').replaceChildren(
    ...(half.length
      ? half.map((m) => {
          const where = [m.fileName === s.splitLeft && 'L', m.fileName === s.splitRight && 'R'].filter(Boolean).join(' ');
          return tileFor(m, {
            selected: !!where,
            badge: where,
            onPick: () => save('screen', activeSide === 'left' ? { splitLeft: m.fileName } : { splitRight: m.fileName })
          });
        })
      : [emptyHint('No split-screen items yet. Upload one for each side.')])
  );
}

document.querySelectorAll('.side').forEach((el) => {
  el.onclick = () => {
    activeSide = el.dataset.side;
    renderMedia();
  };
});

// Slot badge for the i-th picked item, depending on the layout preset.
function slotTag(i, preset) {
  if (preset === 'columns') return i < 4 ? `L${i + 1}` : `R${i - 3}`;
  if (preset === 'left') return `L${i + 1}`;
  if (preset === 'right') return `R${i + 1}`;
  if (preset === 'free') return `${i + 1}`;
  return `${i + 1}`;
}
const PRESET_HINTS = {
  columns: 'Fill any slot you like; empty ones stay blank on the screen. Click a stat’s L/R tag to swap it to the other column, and the arrows move it up or down a slot.',
  left: 'Up to 4 stats in the left column. Fill any slot you like; empty ones stay blank.',
  right: 'Up to 4 stats in the right column. Fill any slot you like; empty ones stay blank.',
  row: 'Up to 4 stats across the bottom, left to right.',
  free: 'Up to 16 stats. Drag them on the preview to put them anywhere; guides appear when one lines up with another (hold Alt to move freely). Click a stat to give it its own colour and size, and nudge it with the arrow keys.'
};

// Stat pages: page 0 is s.overlay, the rest are s.overlayPages.pages. editPage is the one being edited.
let editPage = 0;
const pagesOpt = () => Overlay.pagesOptions(s.overlayPages);
const pageItems = (i) => (i === 0 ? s.overlay : pagesOpt().pages[i - 1] || []);
// The Free-layout style (positions, each stat's colour/size) of the page being edited.
const editStyle = () => Overlay.style(Overlay.pageStyle(s, editPage));
// The settings change that gives the page being edited these Free-layout values ({ positions } / { slotStyle }).
function freePatch(patch) {
  if (editPage === 0) return { overlayStyle: { ...Overlay.style(s.overlayStyle), ...patch } };
  const p = pagesOpt();
  const free = p.free.map((f) => (f ? { ...f } : null));
  free[editPage - 1] = { positions: [], slotStyle: [], ...(free[editPage - 1] || {}), ...patch };
  return { overlayPages: { ...p, free } };
}
const saveFree = (patch) => save('overlay', freePatch(patch));
function savePage(i, items) {
  if (i === 0) return save('overlay', { overlay: items });
  const p = pagesOpt();
  const pages = p.pages.map((x, k) => (k === i - 1 ? items : x));
  return save('overlay', { overlayPages: { ...p, pages } });
}
// Smart items count as both of their stats.
const usedAnywhere = (...names) => Overlay.allPages(s).some((pg) => names.some((n) => Overlay.usedNames(pg, s.smartItems).has(n)));

function renderPages() {
  const p = pagesOpt();
  if (editPage > p.pages.length) editPage = 0;
  $('pagesOn').checked = p.enabled;
  $('pagesEvery').hidden = !p.enabled;
  $('pagesSeconds').value = String(p.seconds);
  const live = lastStats?.page ?? 0;
  const showLive = p.enabled || lastStats?.peeking;
  const tabs = !p.enabled && !p.pages.length && !s.hotkeys?.peek ? [] : [...Array(1 + p.pages.length).keys()].map((i) => {
    const b = document.createElement('button');
    b.className = 'page-tab' + (i === editPage ? ' on' : '');
    b.title = i === live ? 'On the pump screen now' : '';
    if (showLive && i === live && p.pages.length) {
      const dot = document.createElement('span');
      dot.className = 'live';
      b.append(dot);
    }
    b.append(`Page ${i + 1}`);
    if (i > 0) {
      const x = document.createElement('span');
      x.className = 'x';
      x.textContent = '×';
      x.title = 'Remove this page';
      x.onclick = (e) => {
        e.stopPropagation();
        if (editPage >= i) editPage = Math.max(0, editPage - 1);
        save('overlay', { overlayPages: { ...p, pages: p.pages.filter((_, k) => k !== i - 1), free: p.free.filter((_, k) => k !== i - 1) } });
      };
      b.append(x);
    }
    b.onclick = () => {
      editPage = i;
      selSlot = null;
      renderOverlay();
    };
    return b;
  });
  if ((p.enabled || p.pages.length || s.hotkeys?.peek) && p.pages.length < 4) {
    const add = document.createElement('button');
    add.className = 'page-tab';
    add.textContent = '+ Add page';
    add.onclick = () => {
      editPage = p.pages.length + 1;
      save('overlay', { overlayPages: { ...p, pages: [...p.pages, ['GPU Temperature', 'GPU Usage', 'FPS', 'Frame Time']] } });
    };
    tabs.push(add);
  }
  $('pageTabs').replaceChildren(...tabs);
  $('pickerTitle').textContent = tabs.length ? `Stats on page ${editPage + 1}` : 'Stats to show';
}
$('pagesOn').onchange = (e) => {
  const p = pagesOpt();
  // Turning pages on for the first time adds a second page to fill in.
  const pages = e.target.checked && !p.pages.length ? [['GPU Temperature', 'GPU Usage', 'FPS', 'Frame Time']] : p.pages;
  if (e.target.checked && !p.pages.length) editPage = 1;
  save('overlay', { overlayPages: { ...p, enabled: e.target.checked, pages } });
};
$('pagesSeconds').onchange = (e) => save('overlay', { overlayPages: { ...pagesOpt(), seconds: Number(e.target.value) } });

// Temperature colours: cool / warm / hot and the two limits (°C).
function renderTempColors() {
  const o = Overlay.tempOptions(s.tempColors);
  $('tcOn').checked = o.enabled;
  $('tcScale').classList.toggle('off', !o.enabled);
  for (const k of ['cool', 'warm', 'hot']) {
    const id = 'tc' + k[0].toUpperCase() + k.slice(1);
    $(id).value = o[k];
    $(id).parentElement.style.background = o[k];
  }
  $('tcBar').style.background = `linear-gradient(90deg, ${o.cool}, ${o.warm})`;
  $('tcBar2').style.background = `linear-gradient(90deg, ${o.warm}, ${o.hot})`;
  if (document.activeElement !== $('tcLow')) $('tcLow').value = o.low;
  if (document.activeElement !== $('tcHigh')) $('tcHigh').value = o.high;
}
const saveTc = (patch) => save('overlay', { tempColors: { ...Overlay.tempOptions(s.tempColors), ...patch } });
$('tcOn').onchange = (e) => saveTc({ enabled: e.target.checked });
for (const k of ['cool', 'warm', 'hot']) $('tc' + k[0].toUpperCase() + k.slice(1)).onchange = (e) => saveTc({ [k]: e.target.value.toLowerCase() });
$('tcLow').onchange = (e) => {
  const o = Overlay.tempOptions(s.tempColors);
  const v = Math.max(20, Math.min(Number(o.high) - 5, Math.round(Number(e.target.value) || o.low)));
  saveTc({ low: v });
};
$('tcHigh').onchange = (e) => {
  const o = Overlay.tempOptions(s.tempColors);
  const v = Math.max(Number(o.low) + 5, Math.min(110, Math.round(Number(e.target.value) || o.high)));
  saveTc({ high: v });
};

// Battery device picker (Bluetooth devices Windows reports a battery level for).
let batteryList = [];
async function loadBatteries() {
  batteryList = (await api.batteryList?.()) || [];
  renderBattery();
}
function renderBattery() {
  const cur = s.battery?.device || '';
  const opts = [opt('', 'Lowest battery')];
  for (const b of batteryList) opts.push(opt(b.name, `${b.name} (${b.level}%)`));
  if (cur && !batteryList.some((b) => b.name === cur)) opts.push(opt(cur, `${cur} (not connected)`));
  $('batteryDevice').replaceChildren(...opts);
  $('batteryDevice').value = cur;
  $('batteryHint').textContent = batteryList.length ? '' : 'No connected Bluetooth device reports a battery level.';
}
$('batteryDevice').onchange = (e) => save('battery', { battery: { device: e.target.value } });

// "Sensor 1-8": pick any sensor from LibreHardwareMonitor's list and give it a label.
let sensorList = null;
async function loadSensorList() {
  sensorList = (await api.sensorList?.()) || [];
  renderSensorCells();
}
const sensorText = (x) => `${x.name} (${x.hw})`;
function renderSensorCells() {
  const used = Array.from({ length: Overlay.SENSOR_COUNT }, (_, i) => i).filter((i) => usedAnywhere(`Sensor ${i + 1}`));
  $('sensorCard').hidden = !used.length;
  if (!used.length) return;
  if (sensorList === null) {
    sensorList = [];
    loadSensorList();
  }
  const rows = used.map((i) => {
    const it = s.sensorItems?.[i] || {};
    const row = document.createElement('div');
    row.className = 'sensor-row';
    const tag = document.createElement('span');
    tag.className = 'sensor-tag';
    tag.textContent = `Sensor ${i + 1}`;
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', `Sensor ${i + 1}`);
    sel.append(opt('', sensorList.length ? 'Choose a sensor…' : 'Loading sensors…'));
    const groups = new Map();
    for (const x of sensorList) {
      if (!groups.has(x.hw)) {
        const g = document.createElement('optgroup');
        g.label = x.hw;
        groups.set(x.hw, g);
      }
      groups.get(x.hw).append(opt(x.id, `${x.name} · ${x.type} · ${x.value === null ? '--' : Math.round(x.value * 10) / 10}`));
    }
    sel.append(...groups.values());
    if (it.id && !sensorList.some((x) => x.id === it.id)) sel.append(opt(it.id, it.label || it.id));
    sel.value = it.id || '';
    sel.onchange = () => {
      const x = sensorList.find((y) => y.id === sel.value);
      const items = (s.sensorItems || []).map((y) => ({ ...y }));
      items[i] = x ? { id: x.id, type: x.type, label: (it.label && it.id ? it.label : x.name).slice(0, 22) } : { id: '', label: '', type: '' };
      save('overlay', { sensorItems: items });
    };
    const label = document.createElement('input');
    label.type = 'text';
    label.className = 'text-in';
    label.maxLength = 22;
    label.placeholder = 'Label on screen';
    label.setAttribute('aria-label', `Sensor ${i + 1} label`);
    label.value = it.label || '';
    let t;
    label.oninput = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const items = (s.sensorItems || []).map((y) => ({ ...y }));
        items[i] = { ...items[i], label: label.value.slice(0, 22) };
        save('overlay', { sensorItems: items });
      }, 500);
    };
    row.append(tag, sel, label);
    return row;
  });
  const focused = document.activeElement;
  if (focused && $('sensorCells').contains(focused) && focused.tagName === 'INPUT') return; // don't rebuild while typing
  $('sensorCells').replaceChildren(...rows);
}
$('sensorRefresh').onclick = () => loadSensorList();

// Clock and Date formats.
function renderClockCell() {
  const used = usedAnywhere('Clock', 'Date');
  $('clockCell').hidden = !used;
  if (!used) return;
  const o = Overlay.clockOptions(s.clockFormat);
  const now = new Date();
  const styles = ['short', 'dayfirst', 'mdy', 'dmy', 'iso'];
  if ($('clkDate').options.length !== styles.length) $('clkDate').replaceChildren(...styles.map((v) => opt(v, Overlay.fmtDate(now, { date: v }, false))));
  $('clkHours').value = o.hours;
  $('clkSeconds').checked = o.seconds;
  $('clkDate').value = o.date;
}
const saveClock = (patch) => save('overlay', { clockFormat: { ...Overlay.clockOptions(s.clockFormat), ...patch } });
$('clkHours').onchange = (e) => saveClock({ hours: e.target.value });
$('clkSeconds').onchange = (e) => saveClock({ seconds: e.target.checked });
$('clkDate').onchange = (e) => saveClock({ date: e.target.value });

// Smart 1-4: "Show A while <condition>, otherwise B".
function renderSmartCells() {
  const used = Overlay.SMART_NAMES.map((n, i) => i).filter((i) => Overlay.allPages(s).some((pg) => pg.includes(Overlay.SMART_NAMES[i])));
  $('smartCard').hidden = !used.length;
  if (!used.length) return;
  const focused = document.activeElement;
  if (focused && $('smartCells').contains(focused) && focused.tagName === 'SELECT') return;
  const statSelect = (value, label, onPick) => {
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', label);
    for (const [group, names] of Overlay.ITEM_GROUPS) {
      const list = names.filter((n) => Overlay.ITEMS[n] && !Overlay.SMART_NAMES.includes(n));
      if (!list.length) continue;
      const g = document.createElement('optgroup');
      g.label = group;
      g.append(...list.map((n) => opt(n, Overlay.ITEMS[n].short)));
      sel.append(g);
    }
    sel.value = value;
    sel.onchange = () => onPick(sel.value);
    return sel;
  };
  const text = (t) => Object.assign(document.createElement('span'), { className: 'hint inline', textContent: t });
  const saveSmart = (i, patch) => {
    const items = Array.from({ length: Overlay.SMART_COUNT }, (_, k) => ({ ...Overlay.SMART_DEFAULT, ...(s.smartItems?.[k] || {}) }));
    items[i] = { ...items[i], ...patch };
    save('overlay', { smartItems: items });
  };
  $('smartCells').replaceChildren(...used.map((i) => {
    const sm = { ...Overlay.SMART_DEFAULT, ...(s.smartItems?.[i] || {}) };
    const row = document.createElement('div');
    row.className = 'smart-row';
    const tag = Object.assign(document.createElement('span'), { className: 'sensor-tag', textContent: `Smart ${i + 1}` });
    const when = document.createElement('select');
    when.setAttribute('aria-label', `Smart ${i + 1}: when`);
    when.append(...Object.entries(Overlay.SMART_WHEN).map(([k, w]) => opt(k, w.name)));
    when.value = sm.when;
    when.onchange = () => saveSmart(i, { when: when.value });
    row.append(tag, text('Show'), statSelect(sm.a, `Smart ${i + 1}: show`, (v) => saveSmart(i, { a: v })), text('while'), when,
      text('otherwise'), statSelect(sm.b, `Smart ${i + 1}: otherwise`, (v) => saveSmart(i, { b: v })));
    return row;
  }));
}

// Streaming: platform, channel and (YouTube only) the user's own API key.
function renderStream() {
  const used = usedAnywhere('Viewers', 'Followers');
  $('streamCell').hidden = !used;
  if (!used) return;
  const st = s.stream || { platform: 'twitch', channel: '', youtubeKey: '' };
  $('streamPlatform').value = st.platform;
  if (document.activeElement !== $('streamChannel')) $('streamChannel').value = st.channel || '';
  $('streamChannel').placeholder = st.platform === 'youtube' ? '@handle or channel ID' : 'Twitch channel name';
  $('streamKey').hidden = st.platform !== 'youtube';
  if (document.activeElement !== $('streamKey')) $('streamKey').value = st.youtubeKey || '';
  showStreamHint(lastStats);
}
function showStreamHint(st) {
  const t = st?.stream;
  const p = s?.stream?.platform;
  const el = $('streamHint');
  if (!s?.stream?.channel) el.textContent = p === 'youtube' ? 'Shows subscribers. Needs your own free API key from Google Cloud (YouTube Data API v3).' : 'Live viewers and followers, from decapi.me (it only gets the channel name).';
  else if (!t) el.textContent = 'Checking…';
  else if (t.error) el.textContent = t.error;
  else if (t.platform === 'youtube') el.textContent = `${(t.followers ?? 0).toLocaleString()} subscribers. Live viewer counts aren't available with a free key.`;
  else el.textContent = t.live ? `Live for ${t.uptime || 'a while'}: ${t.viewers.toLocaleString()} viewers` : `Offline · ${(t.followers ?? 0).toLocaleString()} followers`;
}
const saveStream = (patch) => save('stream', { stream: { ...s.stream, ...patch } });
$('streamPlatform').onchange = (e) => saveStream({ platform: e.target.value });
{
  let t;
  for (const [id, key] of [['streamChannel', 'channel'], ['streamKey', 'youtubeKey']]) {
    $(id).oninput = (e) => {
      clearTimeout(t);
      t = setTimeout(() => saveStream({ [key]: e.target.value.trim() }), 700);
    };
  }
}

function renderMic() {
  const m = s.mic || { banner: false, placement: 'center' };
  $('micBanner').checked = m.banner;
  $('micPlacement').hidden = !m.banner;
  seg($('micPlacement'), m.placement, (v) => save('mic', { mic: { ...s.mic, placement: v } }));
  showMicState(lastStats);
}
function showMicState(st) {
  const el = $('micState');
  const on = s?.mic?.banner;
  el.classList.toggle('on-air', st?.micMuted === true);
  el.textContent = !on ? '' : st?.micMuted === true ? 'Muted now' : st?.micMuted === false ? 'Microphone on' : '';
}
$('micBanner').onchange = (e) => save('mic', { mic: { ...s.mic, banner: e.target.checked } });

// Editing the stats on the page being edited. Column layouts work on fixed slots (any slot can be filled
// or empty); the bottom row is a plain list.
const slotted = (st) => !!Overlay.PRESETS[st.preset].slotted;
const editSlots = (st) => Overlay.slots(pageItems(editPage), Overlay.PRESETS[st.preset].max);
const saveSlots = (list) => savePage(editPage, Overlay.trimSlots(list));
function addStat(name, st, slotIdx) {
  const items = pageItems(editPage);
  if (!slotted(st)) return savePage(editPage, [...items.filter((n) => Overlay.ITEMS[n]).slice(0, Overlay.PRESETS[st.preset].max), name]);
  const list = editSlots(st);
  list[slotIdx] = name;
  return saveSlots(list);
}
function removeStat(name, st) {
  if (!slotted(st)) return savePage(editPage, pageItems(editPage).filter((n) => Overlay.ITEMS[n] && n !== name));
  return saveSlots(editSlots(st).map((n) => (n === name ? '' : n)));
}
// Moves a stat one slot up or down: in a column layout into the next slot (empty or not, swapping places),
// in the bottom row one place along.
function nudgeStat(name, st, dir) {
  if (!slotted(st)) {
    const list = pageItems(editPage).filter((n) => Overlay.ITEMS[n]);
    const i = list.indexOf(name);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    return savePage(editPage, list);
  }
  const list = editSlots(st);
  const i = list.indexOf(name);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length || Math.floor(i / 4) !== Math.floor(j / 4)) return;
  [list[i], list[j]] = [list[j], list[i]];
  return saveSlots(list);
}
// "Two columns": moves a stat to the same row of the other column (swapping with what's there).
function moveStat(name, st) {
  const list = editSlots(st);
  const i = list.indexOf(name);
  if (i < 0) return;
  const j = i < 4 ? i + 4 : i - 4;
  [list[i], list[j]] = [list[j], list[i]];
  return saveSlots(list);
}

// The "+ Add stat" dropdown, grouped, without the stats already on this page.
function addSelect(used, onPick) {
  const sel = document.createElement('select');
  sel.className = 'add-stat';
  sel.setAttribute('aria-label', 'Add a stat');
  sel.append(opt('', '+ Add stat'));
  const listed = new Set();
  for (const [group, names] of Overlay.ITEM_GROUPS) {
    const g = document.createElement('optgroup');
    g.label = group;
    for (const n of names) {
      if (!Overlay.ITEMS[n]) continue;
      listed.add(n);
      const o = opt(n, Overlay.ITEMS[n].short);
      o.disabled = used.includes(n);
      g.append(o);
    }
    sel.append(g);
  }
  for (const n of Overlay.ITEM_ORDER) if (!listed.has(n)) sel.append(Object.assign(opt(n, Overlay.ITEMS[n].short), { disabled: used.includes(n) }));
  sel.onchange = () => sel.value && onPick(sel.value);
  return sel;
}
function renderOverlay() {
  const st = Overlay.style(s.overlayStyle);
  const max = Overlay.PRESETS[st.preset].max;
  renderPages();
  const placedNow = Overlay.placed(pageItems(editPage), st);
  const shown = placedNow.map((p) => p.name);
  const tag = (idx) => {
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = slotTag(idx, st.preset);
    return n;
  };
  // A placed stat. idx: its slot (column layouts) or place; first/last hide the up/down arrows.
  const chip = (name, idx, first, last) => {
    const d = document.createElement('div');
    d.className = 'chip-stat';
    d.dataset.stat = name;
    const n = tag(idx);
    if (st.preset === 'columns') {
      n.classList.add('movable');
      n.title = `Move to the ${idx < 4 ? 'right' : 'left'} column`;
      n.onclick = () => moveStat(name, st);
    }
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = Overlay.ITEMS[name].short;
    label.title = name;
    const btn = (text, title, fn, hide) => {
      const b = document.createElement('button');
      if (text !== '×') b.className = 'arrow';
      b.textContent = text;
      b.title = title;
      b.onclick = fn;
      if (hide) b.style.visibility = 'hidden';
      return b;
    };
    d.append(n, label,
      btn('↑', 'Move up', () => nudgeStat(name, st, -1), first),
      btn('↓', 'Move down', () => nudgeStat(name, st, 1), last),
      btn('×', 'Remove', () => removeStat(name, st)));
    return d;
  };
  // An empty slot in a column layout: its tag and a dropdown to fill it.
  const emptySlot = (idx) => {
    const d = document.createElement('div');
    d.className = 'slot-empty';
    d.dataset.slot = idx;
    const sel = addSelect(shown, (name) => addStat(name, st, idx));
    sel.setAttribute('aria-label', `Add a stat to ${slotTag(idx, st.preset)}`);
    d.append(tag(idx), sel);
    return d;
  };
  const column = (title) => {
    const col = document.createElement('div');
    col.className = 'slot-col';
    if (title) col.append(Object.assign(document.createElement('h5'), { textContent: title }));
    return col;
  };
  const slotColumn = (title, list, base) => {
    const col = column(title);
    list.forEach((name, k) => col.append(name ? chip(name, base + k, k === 0, k === list.length - 1) : emptySlot(base + k)));
    return col;
  };
  const box = $('overlay');
  box.classList.toggle('one', st.preset !== 'columns');
  if (st.preset === 'free') {
    // Free: order doesn't matter (each stat sits where it was dragged), so just the stats and one dropdown.
    // Stats 9-16 fold away under "Show more" so the list stays short.
    const list = editSlots(st);
    const col = column('');
    const freeChip = (name, k) => {
      const c = chip(name, k, true, true);
      c.querySelectorAll('button.arrow').forEach((b) => b.remove());
      return c;
    };
    list.slice(0, 8).forEach((name, k) => name && col.append(freeChip(name, k)));
    const extra = list.slice(8).map((name, k) => [name, k + 8]).filter(([name]) => name);
    if (extra.length) {
      const more = document.createElement('button');
      more.className = 'more-stats';
      more.textContent = freeMore ? 'Show fewer ▴' : `Show ${extra.length} more ▾`;
      more.onclick = () => {
        freeMore = !freeMore;
        renderOverlay();
      };
      col.append(more);
      if (freeMore) for (const [name, k] of extra) col.append(freeChip(name, k));
    }
    const free = list.indexOf('');
    if (free >= 0) {
      col.append(addSelect(shown, (name) => {
        if (free >= 8) freeMore = true; // show the stat just added
        addStat(name, st, free);
      }));
    }
    box.replaceChildren(col);
  } else if (slotted(st)) {
    const list = editSlots(st);
    if (st.preset === 'columns') box.replaceChildren(slotColumn('Left', list.slice(0, 4), 0), slotColumn('Right', list.slice(4, 8), 4));
    else box.replaceChildren(slotColumn('', list, 0));
  } else {
    const col = column('');
    shown.forEach((name, k) => col.append(chip(name, k, k === 0, k === shown.length - 1)));
    if (shown.length < max) col.append(addSelect(shown, (name) => addStat(name, st)));
    box.replaceChildren(col);
  }
  $('overlayCount').textContent = `${shown.length} / ${max}`;
  $('overlayHint').textContent = PRESET_HINTS[st.preset];
  $('customTextCell').hidden = !usedAnywhere('Custom Text');
  const wasHidden = $('batteryCell').hidden;
  $('batteryCell').hidden = !usedAnywhere('Battery');
  if (wasHidden && !$('batteryCell').hidden) loadBatteries();
  else renderBattery();
  $('fpsCell').hidden = !usedAnywhere('FPS', 'Frame Time');
  renderSensorCells();
  renderSmartCells();
  renderClockCell();
  renderFileText();
  renderRules();
  renderFormats();
  renderNotify();
  renderDownloads();
  renderSelBar(st);
  renderStream();
  renderMic();
  renderTempColors();
  renderBadgeToggles();
  renderNowPlayingPanel();
  renderOverlayStyle(st);
  renderOverlayPreview();
}

function renderOverlayStyle(st) {
  seg($('ovPreset'), st.preset, (v) => {
    // Switching to a 4-item layout keeps the first 4 picks.
    const max = Overlay.PRESETS[v].max;
    const p = pagesOpt();
    // Changing layout drops the empty slots; the stats keep their order (left column first).
    const sameSlots = v === st.preset || (['columns', 'free'].includes(v) && ['columns', 'free', 'left'].includes(st.preset));
    // (Free has 16 slots; going back to 8 keeps the first 8.)
    const fit = (list) => (sameSlots ? Overlay.trimSlots(list.slice(0, max)) : Overlay.compact(list).slice(0, max));
    save('overlay', { overlayStyle: { ...st, preset: v }, overlay: fit(s.overlay), overlayPages: { ...p, pages: p.pages.map(fit) } });
  });
  renderFontPicker(st);
  $('ovSize').value = st.size;
  $('ovSizeVal').textContent = `${st.size}%`;
  $('ovTitles').checked = st.titles;
  seg($('ovEffect'), st.effect, (v) => save('overlay', { overlayStyle: { ...Overlay.style(s.overlayStyle), effect: v } }));
  $('ovResetPos').hidden = st.preset !== 'free' || !editStyle().positions.some(Boolean);
  if (document.activeElement !== $('customText')) $('customText').value = s.customText || '';
}

// Font: family, weight and italic dropdowns. Only combinations the cooler has can be picked.
const opt = (value, text, css) => {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  if (css) Object.assign(o.style, css);
  return o;
};

function renderFontPicker(st) {
  const cur = Overlay.FONTS[st.font];
  const fam = Overlay.FAMILIES[cur.family];
  $('ovFamily').replaceChildren(...Object.entries(Overlay.FAMILIES).map(([id, f]) => opt(id, f.name, Overlay.FONTS[Overlay.fontId(id, 'regular', false)].css)));
  $('ovFamily').value = cur.family;
  Object.assign($('ovFamily').style, Overlay.FONTS[Overlay.fontId(cur.family, 'regular', false)].css);
  $('ovWeight').replaceChildren(...fam.weights.map((w) => opt(w, Overlay.WEIGHTS[w].name, Overlay.FONTS[Overlay.fontId(cur.family, w, false)].css)));
  $('ovWeight').value = cur.weight;
  $('ovWeight').disabled = fam.weights.length < 2;
  const canItalic = fam.italic.includes(cur.weight);
  $('ovItalic').checked = cur.italic;
  $('ovItalic').disabled = !canItalic;
  $('ovItalicWrap').classList.toggle('disabled', !canItalic);
  $('ovItalicWrap').title = canItalic ? '' : fam.italic.length ? `Italic is available in ${fam.italic.map((w) => Overlay.WEIGHTS[w].name).join(' and ')}` : `${fam.name} has no italic on the cooler`;
}

// Picks the closest font the cooler has: keep the weight if the family has it, else Regular; drop italic if missing.
function pickFont(family, weight, italic) {
  const fam = Overlay.FAMILIES[family];
  const w = fam.weights.includes(weight) ? weight : 'regular';
  const font = Overlay.fontId(family, w, italic && fam.italic.includes(w));
  save('overlay', { overlayStyle: { ...Overlay.style(s.overlayStyle), font } });
}
const curFont = () => Overlay.FONTS[Overlay.style(s.overlayStyle).font];
$('ovFamily').onchange = (e) => pickFont(e.target.value, curFont().weight, curFont().italic);
$('ovWeight').onchange = (e) => pickFont(curFont().family, e.target.value, curFont().italic);
$('ovItalic').onchange = (e) => pickFont(curFont().family, curFont().weight, e.target.checked);

let sizeTimer;
$('ovSize').oninput = (e) => {
  const size = Number(e.target.value);
  $('ovSizeVal').textContent = `${size}%`;
  s.overlayStyle = { ...Overlay.style(s.overlayStyle), size };
  renderOverlayPreview();
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => save('overlay', { overlayStyle: s.overlayStyle }), 250);
};
$('ovResetPos').onclick = () => saveFree({ positions: [] });
$('ovTitles').onchange = (e) => save('overlay', { overlayStyle: { ...Overlay.style(s.overlayStyle), titles: e.target.checked } });
let textTimer;
$('customText').oninput = (e) => {
  s.customText = e.target.value;
  renderOverlayPreview();
  clearTimeout(textTimer);
  textTimer = setTimeout(() => save('overlay', { customText: s.customText }), 400);
};

// Sample numbers for the preview before the first real reading arrives.
const PREVIEW_STATS = {
  cpu: { temperature: 55, load: 26, frequency: 4620, power: 64 },
  gpu: { temperature: 63, load: 35, frequency: 1850, power: 142 },
  memory: { load: 41, frequency: 6000 },
  network: { down: 3.4 * 1024 * 1024, up: 180 * 1024 },
  disk: { load: 63 },
  cooler: { fansSpeed: 0, pumpSpeed: 0 },
  fanPower: 38,
  fps: { fps: 144, frameTime: 6.9, app: 'cs2' }
};

// ---------- CPU / GPU badges ----------

let hw = { cpu: '', gpu: '' };
// Same brand colors the cooler uses (24-bit RGB values from KANALI).
const BRAND = {
  intel: [26805, 5664152],
  amd: [11087660, 13328950],
  nvidia: [6461952, 7973713]
};
const toHex = (n) => '#' + n.toString(16).padStart(6, '0');
function brandColors(name) {
  const n = name.toLowerCase();
  const key = n.includes('intel') ? 'intel' : /nvidia|geforce/.test(n) ? 'nvidia' : /amd|radeon|ryzen/.test(n) ? 'amd' : null;
  return key ? BRAND[key].map(toHex) : ['#2b2f36', '#4a505a'];
}

function badgePills(b = s.badges || {}) {
  const pills = [];
  for (const [kind, side] of [['cpu', 'l'], ['gpu', 'r']]) {
    if (!b[kind] || !hw[kind]) continue;
    const [from, to] = brandColors(hw[kind]);
    const p = document.createElement('div');
    p.className = `badge-pill ${side}`;
    p.textContent = `  ${hw[kind]}  `;
    p.style.background = `linear-gradient(90deg, ${from}, ${to})`;
    pills.push(p);
  }
  return pills;
}

function renderBadgeToggles() {
  const b = s.badges || {};
  for (const [kind, id] of [['cpu', 'badgeCpu'], ['gpu', 'badgeGpu']]) {
    const btn = $(id);
    btn.classList.toggle('on', !!b[kind]);
    btn.disabled = !hw[kind];
    btn.title = hw[kind] || `No ${kind.toUpperCase()} name found`;
    $(`${id}Name`).textContent = hw[kind] ? shortHw(hw[kind]) : `${kind.toUpperCase()} badge`;
    btn.onclick = () => save('overlay', { badges: { ...b, [kind]: !b[kind] } });
  }
}
// "Intel(R) Core(TM) Ultra 7 270K Plus" -> "Core Ultra 7 270K Plus" for the button label only.
const shortHw = (n) => n.replace(/\((R|TM)\)/gi, '').replace(/^(Intel|AMD|NVIDIA)\s+/i, '').replace(/\s+/g, ' ').trim();

api.getHardwareNames?.().then((n) => {
  hw = n || hw;
  if (s) render();
});
api.onHardwareNames?.((n) => {
  hw = n;
  if (s) render();
});

// ---------- Now Playing ----------

// Shown in the preview when nothing is playing, so the placement can still be set up.
const SAMPLE_TRACK = { playing: true, status: 'Playing', app: 'Spotify.exe', title: 'Midnight City', artist: 'M83', position: 102, duration: 243, sample: true };
const currentTrack = () => lastStats?.nowPlaying || { playing: false, status: 'None' };

function previewTrack() {
  const t = currentTrack();
  return Overlay.npVisible(s, t) ? t : SAMPLE_TRACK;
}

function renderNowPlayingPanel() {
  const o = Overlay.npOptions(s.nowPlaying);
  $('npEnabled').checked = o.enabled;
  document.querySelector('.np-card').classList.toggle('off', !o.enabled);
  seg($('npPlacement'), o.placement, (v) => saveNp({ placement: v }));
  $('npArtist').checked = o.artist;
  $('npTime').checked = o.time;
  $('npHide').checked = o.hideWhenPaused;
  $('npScroll').checked = o.scroll;
  showTrack();
}

function showTrack() {
  const t = currentTrack();
  if (t.title) {
    const app = Overlay.appName(t.app);
    $('npTitle').textContent = t.title;
    $('npSub').textContent = [t.artist, app, t.status === 'Paused' ? 'paused' : ''].filter(Boolean).join(' · ');
  } else {
    $('npTitle').textContent = 'Nothing playing';
    $('npSub').textContent = t.status === 'Error' ? "Couldn't read Windows media controls." : 'The preview shows a sample.';
  }
}

const saveNp = (patch) => save('nowPlaying', { nowPlaying: { ...Overlay.npOptions(s.nowPlaying), ...patch } });
$('npEnabled').onchange = (e) => saveNp({ enabled: e.target.checked });
$('npArtist').onchange = (e) => saveNp({ artist: e.target.checked });
$('npTime').onchange = (e) => saveNp({ time: e.target.checked });
$('npHide').onchange = (e) => saveNp({ hideWhenPaused: e.target.checked });
$('npScroll').onchange = (e) => saveNp({ scroll: e.target.checked });
document.querySelectorAll('[data-media]').forEach((b) => (b.onclick = () => api.mediaControl?.(b.dataset.media)));

// Draws exactly the label groups the cooler gets (Overlay.groups), scaled from 2240x1080 to the preview.
let previewDrag = null; // a stat being dragged on the preview (Free layout)
let selSlot = null; // the stat picked on the preview (Free layout): its own colour/size, arrow keys move it
let freeMore = false; // Free layout: stats 9-16 shown in the list
// The text colour on the screen: matched to the video when that's on.
const shownTextColor = () => (s.textColorAuto && lastStats?.autoTextColor) || s.textColor;
function renderOverlayPreview(color = shownTextColor()) {
  if (previewDrag) return; // don't redraw under the pointer
  const box = $('overlayPreview');
  const st = Overlay.style(s.overlayStyle);
  box.className = 'overlay-preview';
  Object.assign(box.style, Overlay.FONTS[st.font].css);
  box.style.color = color;
  const stats = lastStats ? { ...PREVIEW_STATS, ...lastStats } : PREVIEW_STATS;
  const shownSettings = { ...Overlay.withPage({ ...s, overlayPages: { ...pagesOpt(), enabled: true } }, editPage), textColor: color };
  if (lastStats?.alerts?.length && s.alerts?.redText) Object.assign(shownSettings, { tempColors: { enabled: false }, colorRules: [] });
  const battery = lastStats ? lastStats.battery : { name: 'Xbox Wireless Controller', level: 64 };
  const groups = Overlay.groups(shownSettings, stats, { unit: s.unit, customText: s.customText, now: new Date(), nowPlaying: previewTrack(), battery, tempSteps: lastStats?.tempSteps, micMuted: lastStats?.micMuted, banners: lastStats?.banners || [], download: lastStats?.downloads?.[0] || null, summary: lastStats?.summary || null, clock: s.clockFormat, smart: s.smartItems,
    formats: s.numberFormats, fileText: lastStats ? lastStats.fileText : { title: 'notes', text: 'First line of the file' }, ruleColors: lastStats?.ruleColors });
  const free = st.preset === 'free' && !lastStats?.summary;
  box.classList.toggle('free', free);
  box.replaceChildren(...badgePills(), ...groupNodes(groups, { free, selSlot }));
}

// Label groups as elements in a box that has the cooler's proportions (sizes are in cqw, so any width works).
// free: stat slots can be dragged (the editor's preview). Used by the preview, the gallery and the screenshot.
function groupNodes(groups, { free = false, selSlot: sel = null } = {}) {
  const pct = (px, total) => `${(px / total) * 100}%`;
  const cq = (px) => `${(px / Overlay.W) * 100}cqw`;
  const paint = (el, l) => {
    el.style.color = hexOf(l.textColor);
    if (l.background === 'BackGround_Color' || /Gardient|Gradient/.test(l.background || '')) {
      el.style.background = /Gardient|Gradient/.test(l.background) ? `linear-gradient(90deg, ${hexOf(l.backgroundColor)}, ${hexOf(l.gradientColor)})` : hexOf(l.backgroundColor);
      el.style.borderRadius = '0.3em';
    }
  };
  return groups.map((g) => {
    const d = document.createElement('div');
    d.className = 'ov-group';
    d.style.left = pct(g.groupX, Overlay.W);
    d.style.top = pct(g.groupY, Overlay.H);
    d.style.width = pct(g.groupWidth, Overlay.W);
    d.style.textAlign = g.textAlign.toLowerCase();
    // Stat slots: groups 100-103 (1-4), 200-203 (5-8), 900-907 (9-16); shadows are +1000.
    const base = g.groupId >= 1000 ? g.groupId - 1000 : g.groupId;
    const slotOf = base >= 100 && base <= 103 ? base - 100 : base >= 200 && base <= 203 ? base - 200 + 4 : base >= 900 && base <= 907 ? base - 900 + 8 : -1;
    if (free && slotOf >= 0) {
      d.dataset.slot = slotOf;
      if (g.groupId < 1000) d.classList.add('ov-drag');
      if (g.groupId < 1000 && Number(d.dataset.slot) === sel) d.classList.add('selected');
    }
    const byLine = (line) => g.labels.filter((l) => (l.line ?? 0) === line);
    for (const l of byLine(1)) {
      const t = document.createElement('div');
      t.className = 'ov-title';
      t.style.fontSize = cq(l.textSize);
      const inner = document.createElement('span');
      inner.textContent = l.text;
      paint(inner, l);
      t.append(inner);
      d.append(t);
    }
    byLine(0).forEach((l, k) => {
      const span = document.createElement('span');
      span.className = k ? 'ov-unit' : 'ov-value';
      span.style.fontSize = cq(l.textSize);
      span.textContent = l.text;
      paint(span, l);
      d.append(span);
    });
    return d;
  });
}

const hexOf = (n) => '#' + (Number(n) >>> 0).toString(16).padStart(6, '0').slice(-6);

// Free layout: drag a stat on the preview. On release its new spot is saved as an anchor: the left edge,
// centre or right edge of its text (by which third of the screen its middle is in), snapped to 10 px.
(() => {
  const box = $('overlayPreview');
  const GRID = 10;
  box.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.ov-drag');
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const slotIdx = Number(el.dataset.slot);
    const moving = [...box.querySelectorAll(`[data-slot="${slotIdx}"]`)];
    // Edges to line up with: the other stats and the middle of the screen (preview pixels, box-relative).
    const r = box.getBoundingClientRect();
    const textBox = (g) => {
      let L = Infinity, R = -Infinity, T = Infinity, B = -Infinity;
      for (const t of g.querySelectorAll('span')) {
        const b = t.getBoundingClientRect();
        if (!b.width) continue;
        L = Math.min(L, b.left - r.left);
        R = Math.max(R, b.right - r.left);
        T = Math.min(T, b.top - r.top);
        B = Math.max(B, b.bottom - r.top);
      }
      return Number.isFinite(L) ? { L, R, M: (L + R) / 2, T, B, C: (T + B) / 2 } : null;
    };
    const me = textBox(el);
    const others = [...box.querySelectorAll('.ov-drag')].filter((g) => g !== el).map(textBox).filter(Boolean);
    const xs = [r.width / 2, ...others.flatMap((o) => [o.L, o.R, o.M])];
    const ys = [r.height / 2, ...others.flatMap((o) => [o.T, o.B, o.C])];
    previewDrag = { el, slotIdx, moving, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, me, xs, ys, snapX: false, snapY: false };
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  });
  box.addEventListener('pointermove', (e) => {
    const d = previewDrag;
    if (!d) return;
    d.dx = e.clientX - d.x0;
    d.dy = e.clientY - d.y0;
    // Snap guides: within 6 px of another stat's edge/middle (or the screen's middle), line up exactly.
    // Hold Alt to move freely.
    const NEAR = 6;
    const best = (mine, targets) => {
      let hit = null;
      for (const m of mine) for (const t of targets) if (Math.abs(t - m) <= NEAR && (!hit || Math.abs(t - m) < Math.abs(hit.d))) hit = { d: t - m, at: t };
      return hit;
    };
    const guides = [];
    d.snapX = d.snapY = false;
    if (d.me && !e.altKey) {
      const hx = best([d.me.L + d.dx, d.me.R + d.dx, d.me.M + d.dx], d.xs);
      if (hx) (d.dx += hx.d), (d.snapX = true), guides.push(['v', hx.at]);
      const hy = best([d.me.T + d.dy, d.me.B + d.dy, d.me.C + d.dy], d.ys);
      if (hy) (d.dy += hy.d), (d.snapY = true), guides.push(['h', hy.at]);
    }
    box.querySelectorAll('.ov-guide').forEach((g) => g.remove());
    for (const [dir, at] of guides) {
      const g = document.createElement('div');
      g.className = `ov-guide ${dir}`;
      g.style[dir === 'v' ? 'left' : 'top'] = `${at}px`;
      box.append(g);
    }
    for (const m of d.moving) m.style.transform = `translate(${d.dx}px, ${d.dy}px)`;
  });
  const drop = () => {
    const d = previewDrag;
    if (!d) return;
    d.el.classList.remove('dragging');
    const r = box.getBoundingClientRect();
    const sx = Overlay.W / r.width;
    const sy = Overlay.H / r.height;
    // Where the text itself is now, in cooler pixels.
    let left = Infinity, right = -Infinity, top = Infinity;
    for (const t of d.el.querySelectorAll('span')) {
      const b = t.getBoundingClientRect();
      if (!b.width) continue;
      left = Math.min(left, b.left);
      right = Math.max(right, b.right);
      top = Math.min(top, b.top);
    }
    previewDrag = null;
    box.querySelectorAll('.ov-guide').forEach((g) => g.remove());
    if (!Number.isFinite(left) || (Math.abs(d.dx) < 2 && Math.abs(d.dy) < 2)) {
      // A click: pick this stat (its own colour and size; arrow keys move it).
      selSlot = d.slotIdx;
      renderSelBar(Overlay.style(s.overlayStyle));
      return renderOverlayPreview();
    }
    selSlot = d.slotIdx;
    const L = (left - r.left) * sx;
    const R = (right - r.left) * sx;
    const mid = (L + R) / 2;
    const align = mid < Overlay.W / 3 ? 'Left' : mid > (Overlay.W * 2) / 3 ? 'Right' : 'Center';
    // Lined up with a guide: keep it exact; otherwise snap to the grid.
    const snapX = (v) => (d.snapX ? Math.round(v) : Math.round(v / GRID) * GRID);
    const snapY = (v) => (d.snapY ? Math.round(v) : Math.round(v / GRID) * GRID);
    const x = snapX(align === 'Left' ? L : align === 'Right' ? R : mid);
    const st = editStyle();
    const y = snapY(Overlay.anchorOf(d.slotIdx, st).y + d.dy * sy);
    const positions = st.positions.map((p, i) => p || Overlay.anchorOf(i, st));
    positions[d.slotIdx] = { x: Math.max(0, Math.min(Overlay.W, x)), y: Math.max(0, Math.min(Overlay.H - 60, y)), align };
    saveFree({ positions });
  };
  box.addEventListener('pointerup', drop);
  box.addEventListener('pointercancel', drop);
  // Arrow keys move the picked stat (1 px, Shift 10 px); Esc lets go of it.
  let nudgeTimer = null;
  document.addEventListener('keydown', (e) => {
    if (selSlot === null || Overlay.style(s.overlayStyle).preset !== 'free') return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName) && document.activeElement.type !== 'range' && document.activeElement.type !== 'color') return;
    if (!$('view-screen').classList.contains('active') || !$('cropBack').hidden) return;
    if (e.key === 'Escape') {
      selSlot = null;
      renderSelBar(Overlay.style(s.overlayStyle));
      return renderOverlayPreview();
    }
    const step = e.shiftKey ? 10 : 1;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!move) return;
    e.preventDefault();
    const st = editStyle();
    const positions = st.positions.map((p, i) => p || Overlay.anchorOf(i, st));
    const p = positions[selSlot];
    positions[selSlot] = { ...p, x: Math.max(0, Math.min(Overlay.W, p.x + move[0])), y: Math.max(0, Math.min(Overlay.H - 60, p.y + move[1])) };
    // Show it at once; save (and send to the cooler) when the keys stop.
    const patch = freePatch({ positions });
    s = { ...s, ...patch };
    renderOverlayPreview();
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(() => save('overlay', freePatch({ positions: editStyle().positions })), 350);
  });
})();

// The picked stat's own colour and size (Free layout).
function renderSelBar(st) {
  const items = Overlay.slots(pageItems(editPage), Overlay.MAX_SLOTS);
  if (st.preset !== 'free' || selSlot === null || !items[selSlot]) {
    $('selBar').hidden = true;
    if (st.preset !== 'free') selSlot = null;
    return;
  }
  const own = editStyle().slotStyle[selSlot] || {};
  $('selBar').hidden = false;
  $('selName').textContent = `${selSlot + 1} · ${Overlay.ITEMS[items[selSlot]].short}`;
  if (document.activeElement !== $('selColor')) $('selColor').value = own.color || normalizeHex(s.textColor) || '#dcdcdc';
  $('selColor').parentElement.style.background = $('selColor').value;
  if (document.activeElement !== $('selSize')) $('selSize').value = String(own.size || 100);
  $('selSizeVal').textContent = `${own.size || 100}%`;
  $('selReset').disabled = !own.color && !own.size;
}
function saveSlotStyle(patch) {
  const slotStyle = editStyle().slotStyle.map((x) => (x ? { ...x } : null));
  slotStyle[selSlot] = patch === null ? null : { ...(slotStyle[selSlot] || {}), ...patch };
  return saveFree({ slotStyle });
}
{
  let tc;
  let ts;
  $('selColor').oninput = (e) => {
    e.target.parentElement.style.background = e.target.value;
    clearTimeout(tc);
    const color = e.target.value;
    tc = setTimeout(() => saveSlotStyle({ color }), 150);
  };
  $('selSize').oninput = (e) => {
    $('selSizeVal').textContent = `${e.target.value}%`;
    clearTimeout(ts);
    const size = Number(e.target.value);
    ts = setTimeout(() => saveSlotStyle({ size: size === 100 ? null : size }), 200);
  };
  $('selReset').onclick = () => saveSlotStyle(null);
}

// '#abc' or 'abc' or '#aabbcc' -> '#aabbcc'; anything else -> null
function normalizeHex(v) {
  let h = String(v || '').trim().toLowerCase().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/.test(h)) h = h.split('').map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/.test(h) ? `#${h}` : null;
}

function renderSwatches() {
  const current = (normalizeHex(shownTextColor()) || '#dcdcdc').toLowerCase();
  $('autoColor').checked = !!s.textColorAuto;
  const isPreset = SWATCHES.includes(current);
  $('swatches').replaceChildren(
    ...SWATCHES.map((c) => {
      const b = document.createElement('button');
      b.style.background = c;
      b.title = c;
      b.className = current === c ? 'on' : '';
      b.onclick = () => save('overlay', { textColor: c, textColorAuto: false });
      return b;
    })
  );
  // The custom swatch shows the rainbow until a custom color is chosen, then that color.
  const custom = $('customSwatch');
  custom.classList.toggle('on', !isPreset);
  custom.style.setProperty('--custom', current);
  $('customColor').value = current;
  if (document.activeElement !== $('hexColor')) $('hexColor').value = current;
  $('hexColor').classList.remove('bad');
}

// Custom color: preview live while dragging, save when the picker closes (or a valid hex is entered).
$('customColor').oninput = (e) => {
  const c = e.target.value.toLowerCase();
  $('customSwatch').classList.add('on');
  $('customSwatch').style.setProperty('--custom', c);
  $('hexColor').value = c;
  renderOverlayPreview(c);
};
$('customColor').onchange = (e) => save('overlay', { textColor: e.target.value.toLowerCase(), textColorAuto: false });

$('hexColor').oninput = (e) => {
  const c = normalizeHex(e.target.value);
  e.target.classList.toggle('bad', !c && e.target.value.trim() !== '');
  if (c) renderOverlayPreview(c);
};
const commitHex = (e) => {
  const c = normalizeHex(e.target.value);
  if (c) {
    if (c !== s.textColor || s.textColorAuto) save('overlay', { textColor: c, textColorAuto: false });
  } else {
    e.target.value = s.textColor;
    e.target.classList.remove('bad');
    renderOverlayPreview();
  }
};
$('hexColor').onchange = commitHex;
$('hexColor').onkeydown = (e) => e.key === 'Enter' && e.target.blur();

// Match video: a readable colour in the video's main hue (from its thumbnail, worked out in main).
$('matchVideo').onclick = async () => {
  const c = await api.videoColor?.();
  if (c) save('overlay', { textColor: c });
  else {
    $('matchVideo').textContent = 'No thumbnail yet';
    setTimeout(() => ($('matchVideo').textContent = 'Match video'), 2500);
  }
};
$('autoColor').onchange = async (e) => {
  const patch = { textColorAuto: e.target.checked };
  if (e.target.checked) {
    const c = await api.videoColor?.();
    if (c) patch.textColor = c; // also the colour kept if this is turned off again
  }
  save('overlay', patch);
};

// ---------- text file item ----------
function renderFileText() {
  const used = usedAnywhere('File Text');
  $('fileTextCell').hidden = !used;
  if (!used) return;
  const f = s.fileText || { path: '', title: '' };
  $('filePath').textContent = f.path ? f.path.split(/[\\/]/).pop() : 'No file chosen';
  $('filePath').title = f.path || '';
  if (document.activeElement !== $('fileTitle')) $('fileTitle').value = f.title || '';
  showLiveExtras(lastStats);
}
$('fileBrowse').onclick = async () => {
  const p = await api.pickTextFile?.();
  if (p) save('fileText', { fileText: { ...(s.fileText || {}), path: p } });
};
{
  let t;
  $('fileTitle').oninput = (e) => {
    clearTimeout(t);
    t = setTimeout(() => save('fileText', { fileText: { ...(s.fileText || {}), title: e.target.value.trim() } }), 600);
  };
}
// Bits of the overlay panel that follow the live stats: the file's current line, notification access.
function showLiveExtras(st) {
  if (!$('fileTextCell').hidden) $('fileNow').textContent = !s.fileText?.path ? 'Shows the first line, read every second.' : st?.fileText ? `Now: ${st.fileText.text}` : '';
  showNotifyHint(st);
  showDownloads(st);
}

// ---------- colour rules ----------
const RULE_DEFAULT = { item: 'GPU Usage', op: '>', value: 90, color: '#ff4d4d' };
const rulesNow = () => (Array.isArray(s.colorRules) ? s.colorRules.map((r) => ({ ...r })) : []);
const saveRules = (list) => save('overlay', { colorRules: list });
// A stat dropdown with the stats that have a number.
function numberStatSelect(value, label, onPick, only) {
  const sel = document.createElement('select');
  sel.setAttribute('aria-label', label);
  for (const [group, names] of Overlay.ITEM_GROUPS) {
    const list = names.filter((n) => Overlay.FORMAT_ITEMS.includes(n) && (!only || only.includes(n)));
    if (!list.length) continue;
    const g = document.createElement('optgroup');
    g.label = group;
    g.append(...list.map((n) => opt(n, Overlay.ITEMS[n].short)));
    sel.append(g);
  }
  sel.value = value;
  sel.onchange = () => onPick(sel.value);
  return sel;
}
function renderRules() {
  const rules = rulesNow();
  $('rulesSummary').textContent = rules.length ? `${rules.length} rule${rules.length === 1 ? '' : 's'}` : 'none yet';
  const focused = document.activeElement;
  if (focused && $('ruleRows').contains(focused) && focused.tagName !== 'BUTTON') return;
  const unit = (name) => {
    const v = Overlay.read(name, lastStats ? { ...PREVIEW_STATS, ...lastStats } : PREVIEW_STATS, { unit: s.unit, formats: s.numberFormats, smart: s.smartItems });
    return v.unit || '';
  };
  $('ruleRows').replaceChildren(...rules.map((r, i) => {
    const row = document.createElement('div');
    row.className = 'rule-row';
    const set = (patch) => {
      const list = rulesNow();
      list[i] = { ...list[i], ...patch };
      saveRules(list);
    };
    const op = document.createElement('select');
    op.setAttribute('aria-label', 'Above or below');
    op.append(opt('>', 'above'), opt('<', 'below'));
    op.value = r.op;
    op.onchange = () => set({ op: op.value });
    const num = Object.assign(document.createElement('input'), { type: 'number', className: 'num', value: String(r.value), step: 'any' });
    num.setAttribute('aria-label', 'Limit');
    num.onchange = () => Number.isFinite(parseFloat(num.value)) && set({ value: parseFloat(num.value) });
    const u = Object.assign(document.createElement('span'), { className: 'hint inline', textContent: unit(r.item) });
    const sw = document.createElement('label');
    sw.className = 'mini-swatch';
    sw.style.background = r.color;
    const col = Object.assign(document.createElement('input'), { type: 'color', value: r.color });
    col.oninput = () => (sw.style.background = col.value);
    col.onchange = () => set({ color: col.value.toLowerCase() });
    sw.append(col);
    const del = Object.assign(document.createElement('button'), { className: 'ghost small', textContent: '×', title: 'Remove this rule' });
    del.onclick = () => saveRules(rulesNow().filter((_, k) => k !== i));
    row.append(numberStatSelect(r.item, 'Stat', (v) => set({ item: v })), op, num, u, sw, del);
    return row;
  }));
  $('ruleAdd').disabled = rules.length >= Overlay.MAX_RULES;
}
$('ruleAdd').onclick = () => {
  // Start from a stat on the screen if there is one.
  const onScreen = Overlay.FORMAT_ITEMS.find((n) => usedAnywhere(n) && n !== 'GPU Usage' && !rulesNow().some((r) => r.item === n));
  const first = usedAnywhere('GPU Usage') && !rulesNow().some((r) => r.item === 'GPU Usage') ? 'GPU Usage' : onScreen || RULE_DEFAULT.item;
  saveRules([...rulesNow(), { ...RULE_DEFAULT, item: first }]);
  $('rulesCard').open = true;
};

// ---------- number formats ----------
function renderFormats() {
  const used = Overlay.FORMAT_ITEMS.filter((n) => usedAnywhere(n));
  $('formatCard').hidden = !used.length;
  if (!used.length) return;
  const f = s.numberFormats || {};
  const changed = Object.keys(f).filter((k) => used.includes(k)).length;
  $('formatSummary').textContent = changed ? `${changed} changed` : '';
  const focused = document.activeElement;
  if (focused && $('formatRows').contains(focused) && focused.tagName === 'SELECT') return;
  const set = (name, patch) => save('overlay', { numberFormats: { ...f, [name]: { ...Overlay.formatOptions(f[name]), ...patch } } });
  $('formatRows').replaceChildren(...used.map((name) => {
    const o = Overlay.formatOptions(f[name]);
    const row = document.createElement('div');
    row.className = 'format-row';
    const tag = Object.assign(document.createElement('span'), { className: 'format-name', textContent: Overlay.ITEMS[name].short });
    const dec = document.createElement('select');
    dec.setAttribute('aria-label', `${name}: decimals`);
    dec.append(opt('auto', 'Decimals: auto'), opt('0', 'No decimals'), opt('1', '1 decimal'), opt('2', '2 decimals'));
    dec.value = String(o.decimals);
    dec.onchange = () => set(name, { decimals: dec.value === 'auto' ? 'auto' : Number(dec.value) });
    const un = document.createElement('select');
    un.setAttribute('aria-label', `${name}: unit`);
    un.append(opt('auto', 'Unit: normal'), ...(Overlay.FORMAT_UNITS[name] || []).map((u) => opt(u, u)), opt('none', 'No unit'));
    un.value = o.unit;
    un.onchange = () => set(name, { unit: un.value });
    const ex = document.createElement('span');
    ex.className = 'hint inline format-example';
    const v = Overlay.read(name, lastStats ? { ...PREVIEW_STATS, ...lastStats } : PREVIEW_STATS, { unit: s.unit, formats: s.numberFormats, smart: s.smartItems, battery: lastStats?.battery, download: lastStats?.downloads?.[0] || null });
    ex.textContent = `${v.value}${v.unit ? ' ' + v.unit : ''}`;
    row.append(tag, dec, un, ex);
    return row;
  }));
}

// ---------- notification banner ----------
function renderNotify() {
  const o = { enabled: false, all: false, apps: [], known: [], seconds: 6, placement: 'top', body: false, color: '#2d6cdf', ...(s.notifyBanner || {}) };
  const saveNb = (patch) => save('notifyBanner', { notifyBanner: { ...o, ...patch } });
  $('nbOn').checked = o.enabled;
  for (const id of ['nbPlacement', 'nbSeconds', 'nbBodyWrap', 'nbColorWrap', 'nbApps']) $(id).hidden = !o.enabled;
  seg($('nbPlacement'), o.placement, (v) => saveNb({ placement: v }));
  $('nbSeconds').value = String(o.seconds);
  if (!$('nbSeconds').value) $('nbSeconds').value = '6';
  $('nbSeconds').onchange = (e) => saveNb({ seconds: Number(e.target.value) });
  $('nbBody').checked = o.body;
  $('nbBody').onchange = (e) => saveNb({ body: e.target.checked });
  if (document.activeElement !== $('nbColor')) $('nbColor').value = o.color;
  $('nbColorWrap').style.background = o.color;
  $('nbColor').oninput = (e) => ($('nbColorWrap').style.background = e.target.value);
  $('nbColor').onchange = (e) => saveNb({ color: e.target.value.toLowerCase() });
  $('nbAll').checked = o.all;
  $('nbAll').onchange = (e) => saveNb({ all: e.target.checked });
  const apps = [...new Set([...o.known, ...o.apps])].sort((a, b) => a.localeCompare(b));
  $('nbAppList').classList.toggle('dim', o.all);
  $('nbAppList').replaceChildren(...(apps.length
    ? apps.map((a) => {
      const b = Object.assign(document.createElement('button'), { textContent: a, className: o.apps.includes(a) ? 'on' : '' });
      b.onclick = () => saveNb({ apps: o.apps.includes(a) ? o.apps.filter((x) => x !== a) : [...o.apps, a] });
      return b;
    })
    : [Object.assign(document.createElement('span'), { className: 'hint inline', textContent: 'No apps yet: they appear here after their first notification.' })]));
  showNotifyHint(lastStats);
}
function renderDownloads() {
  const o = { enabled: false, steam: true, windows: true, placement: 'bottom', done: true, color: '#2d6cdf', ...(s.downloads || {}) };
  const saveDl = (patch) => save('downloads', { downloads: { ...o, ...patch } });
  $('dlOn').checked = o.enabled;
  for (const id of ['dlPlacement', 'dlSteamWrap', 'dlWindowsWrap', 'dlDoneWrap', 'dlColorWrap']) $(id).hidden = !o.enabled;
  seg($('dlPlacement'), o.placement, (v) => saveDl({ placement: v }));
  $('dlSteam').checked = o.steam;
  $('dlSteam').onchange = (e) => saveDl({ steam: e.target.checked });
  $('dlWindows').checked = o.windows;
  $('dlWindows').onchange = (e) => saveDl({ windows: e.target.checked });
  $('dlDone').checked = o.done;
  $('dlDone').onchange = (e) => saveDl({ done: e.target.checked });
  if (document.activeElement !== $('dlColor')) $('dlColor').value = o.color;
  $('dlColorWrap').style.background = o.color;
  $('dlColor').oninput = (e) => ($('dlColorWrap').style.background = e.target.value);
  $('dlColor').onchange = (e) => saveDl({ color: e.target.value.toLowerCase() });
  showDownloads(lastStats);
}
$('dlOn').onchange = (e) => save('downloads', { downloads: { ...(s.downloads || {}), enabled: e.target.checked } });
// What's downloading right now, under the card.
function showDownloads(st) {
  const el = $('dlState');
  const list = st?.downloads || [];
  const on = s?.downloads?.enabled || Overlay.allPages(s || {}).some((p) => p.includes('Download Progress'));
  el.hidden = !on;
  if (!on) return;
  el.textContent = list.length
    ? list.map((d) => `${d.name}: ${d.percent}%`).join(' · ')
    : 'Nothing downloading right now.';
}
$('nbOn').onchange = (e) => save('notifyBanner', { notifyBanner: { ...(s.notifyBanner || {}), enabled: e.target.checked } });
$('nbTest').onclick = () => api.testNotify?.();
function showNotifyHint(st) {
  const el = $('nbHint');
  const status = st?.notifyStatus;
  const blocked = s?.notifyBanner?.enabled && status && status !== 'Allowed';
  el.classList.toggle('warn', !!blocked);
  if (blocked) {
    el.innerHTML = '';
    el.append(
      status === 'Denied' ? 'Windows is blocking apps from reading notifications. ' : `Windows didn't allow reading notifications (${status}). `,
      Object.assign(document.createElement('a'), { href: '#', textContent: 'Open the Windows setting', onclick: (e) => (e.preventDefault(), api.notifySettings?.()) }),
      ', turn on "Let apps access your notifications", then switch the banner off and on.'
    );
  } else if (el.classList.contains('was-warn') || !el.dataset.base) {
    el.dataset.base ||= el.textContent;
    el.textContent = el.dataset.base;
  }
  el.classList.toggle('was-warn', !!blocked);
}

// ---------- layout gallery ----------
// Ready-made looks: the stats for the page being edited, plus the overlay style (shared by every page).
const GALLERY = [
  { id: 'classic', name: 'Classic', desc: 'Eight stats in two columns, like the original app.',
    overlay: ['CPU Temperature', 'CPU Usage', 'CPU Power', 'Memory Usage', 'GPU Temperature', 'GPU Usage', 'GPU Power', 'Clock'],
    style: { preset: 'columns', font: 'roboto-regular', size: 100, titles: true, effect: 'none' }, textColor: '#dcdcdc' },
  { id: 'minimal', name: 'Minimal', desc: 'Three quiet numbers along the bottom.',
    overlay: ['CPU Temperature', 'GPU Temperature', 'Clock'],
    style: { preset: 'row', font: 'roboto-light', size: 110, titles: true, effect: 'none' }, textColor: '#f2f2f2' },
  { id: 'gamer', name: 'Gamer', desc: 'FPS first, and temperatures that change colour with the heat.',
    overlay: ['FPS', 'Frame Time', 'GPU Usage', 'GPU Temperature', 'CPU Temperature', 'CPU Usage', 'GPU Power', 'Clock'],
    style: { preset: 'columns', font: 'orbitron-bold', size: 90, titles: true, effect: 'shadow' }, textColor: '#ffffff', tempColors: { enabled: true } },
  { id: 'bigtemps', name: 'Big temps', desc: 'CPU and GPU temperature, huge, with a small clock.',
    overlay: ['CPU Temperature', 'GPU Temperature', 'Clock'],
    style: { preset: 'free', font: 'roboto-medium', size: 100, titles: true, effect: 'none',
      positions: [{ x: 600, y: 330, align: 'Center' }, { x: 1640, y: 330, align: 'Center' }, { x: 1120, y: 860, align: 'Center' }],
      slotStyle: [{ size: 230 }, { size: 230 }, { size: 80 }] }, textColor: '#ffffff', tempColors: { enabled: true } },
  { id: 'clock', name: 'Clock only', desc: 'A big clock with the date, and nothing else.',
    overlay: ['Clock'],
    style: { preset: 'free', font: 'roboto-thin', size: 100, titles: true, effect: 'none', positions: [{ x: 1120, y: 360, align: 'Center' }], slotStyle: [{ size: 190 }] },
    textColor: '#ffffff', badges: { cpu: false, gpu: false } },
  { id: 'streamer', name: 'Streamer', desc: "Viewers and followers next to your PC's vitals, on dark boxes.",
    overlay: ['Viewers', 'Followers', 'Uptime', 'Clock', 'CPU Temperature', 'GPU Temperature', 'FPS', 'Network Up'],
    style: { preset: 'columns', font: 'roboto-condensed-bold', size: 100, titles: true, effect: 'box' }, textColor: '#e8e8ff' }
];
const GALLERY_STATS = { ...PREVIEW_STATS, uptime: 5 * 3600 + 42 * 60, stream: { platform: 'twitch', live: true, viewers: 128, followers: 2412 } };
// The settings a look gives, on top of the current ones (for its preview, and to apply it).
function lookSettings(d) {
  const style = { ...Overlay.style(s.overlayStyle), positions: [], slotStyle: [], ...d.style };
  return { ...s, overlay: d.overlay, overlayStyle: style, textColor: d.textColor, tempColors: { ...Overlay.tempOptions(s.tempColors), enabled: false, ...(d.tempColors || {}) },
    badges: d.badges || s.badges, nowPlaying: { ...s.nowPlaying, enabled: false }, overlayPages: { enabled: false, pages: [] } };
}
function renderGallery() {
  $('galleryInfo').textContent = `Sets the stats on page ${editPage + 1} and the look of every page. You can undo it.`;
  $('galleryGrid').replaceChildren(...GALLERY.map((d) => {
    const set = lookSettings(d);
    const st = Overlay.style(set.overlayStyle);
    const card = document.createElement('div');
    card.className = 'gallery-card';
    const box = document.createElement('div');
    box.className = 'overlay-preview gallery-preview';
    box.dataset.noI18n = '';
    Object.assign(box.style, Overlay.FONTS[st.font].css);
    const groups = Overlay.groups(set, GALLERY_STATS, { unit: s.unit, now: new Date(), clock: s.clockFormat, nowPlaying: null, banners: [], formats: s.numberFormats });
    box.replaceChildren(...badgePills(set.badges || {}), ...groupNodes(groups));
    const name = Object.assign(document.createElement('b'), { textContent: d.name });
    const desc = Object.assign(document.createElement('p'), { className: 'hint', textContent: d.desc });
    const use = Object.assign(document.createElement('button'), { className: 'ghost small', textContent: 'Use this look' });
    use.onclick = () => applyLook(d);
    const row = document.createElement('div');
    row.className = 'gallery-row';
    row.append(name, use);
    card.append(box, row, desc);
    return card;
  }));
}
let lookUndo = null;
function applyLook(d) {
  const set = lookSettings(d);
  lookUndo = { overlay: s.overlay, overlayStyle: s.overlayStyle, overlayPages: s.overlayPages, textColor: s.textColor, tempColors: s.tempColors, badges: s.badges, textColorAuto: s.textColorAuto };
  const { positions, slotStyle, ...shared } = set.overlayStyle;
  const patch = { textColor: set.textColor, textColorAuto: false, tempColors: set.tempColors };
  if (editPage === 0) {
    Object.assign(patch, { overlay: set.overlay, overlayStyle: set.overlayStyle });
    if (d.badges) patch.badges = d.badges;
  } else {
    const p = pagesOpt();
    const pages = p.pages.map((x, k) => (k === editPage - 1 ? set.overlay : x));
    const free = p.free.map((f, k) => (k === editPage - 1 ? { positions, slotStyle } : f));
    Object.assign(patch, { overlayPages: { ...p, pages, free }, overlayStyle: { ...Overlay.style(s.overlayStyle), ...shared, positions: Overlay.style(s.overlayStyle).positions, slotStyle: Overlay.style(s.overlayStyle).slotStyle } });
  }
  selSlot = null;
  save('overlay', patch);
  $('galleryBack').hidden = true;
  $('galleryUndo').hidden = false;
}
$('galleryOpen').onclick = () => {
  renderGallery();
  $('galleryBack').hidden = false;
};
$('galleryClose').onclick = () => ($('galleryBack').hidden = true);
$('galleryBack').addEventListener('click', (e) => e.target === $('galleryBack') && ($('galleryBack').hidden = true));
document.addEventListener('keydown', (e) => e.key === 'Escape' && !$('galleryBack').hidden && ($('galleryBack').hidden = true));
$('galleryUndo').onclick = () => {
  if (lookUndo) save('overlay', lookUndo);
  lookUndo = null;
  $('galleryUndo').hidden = true;
};

// ---------- pump screenshot ----------
$('shotSave').onclick = async () => {
  const el = $('shotState');
  $('shotSave').disabled = true;
  el.textContent = 'Making the image...';
  try {
    const d = await api.shotData();
    const box = document.createElement('div');
    box.className = 'overlay-preview shot';
    Object.assign(box.style, Overlay.FONTS[d.font]?.css || {});
    Object.assign(box.style, { width: '2240px', height: '1080px', border: '0', borderRadius: '0', aspectRatio: 'auto' });
    if (d.frame) {
      const img = document.createElement('img');
      img.src = d.frame;
      img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover';
      box.append(img);
    }
    box.append(...groupNodes(d.groups));
    const r = await api.shotSave(box.outerHTML);
    el.replaceChildren();
    if (r?.path) {
      const name = r.path.split(/[\\/]/).pop();
      const show = Object.assign(document.createElement('a'), { href: '#', textContent: 'Show in folder' });
      show.onclick = (e) => (e.preventDefault(), api.shotShow(r.path));
      el.append(`Saved ${name}. `, show);
    } else if (r?.error) el.textContent = `Couldn't save the image: ${r.error}`;
  } finally {
    $('shotSave').disabled = false;
  }
};

// ---------- Lumina (case lighting) ----------
const lumOpts = () => ({ enabled: false, key: '', port: 6750, alerts: true, notifications: true, rules: false, follow: 'off', ...(s.lumina || {}) });
const saveLum = (patch) => save('lumina', { lumina: { ...lumOpts(), ...patch } });
let lumTestMsg = '';
function renderLumina() {
  const o = lumOpts();
  $('lumOn').checked = o.enabled;
  $('lumCard').hidden = !o.enabled;
  if (document.activeElement !== $('lumKey')) $('lumKey').value = o.key;
  if (document.activeElement !== $('lumPort')) $('lumPort').value = String(o.port);
  $('lumAlerts').checked = o.alerts;
  $('lumNotify').checked = o.notifications;
  $('lumRules').checked = o.rules;
  seg($('lumFollow'), o.follow, (v) => saveLum({ follow: v }));
  showLuminaState(lastStats);
}
function showLuminaState(st) {
  const o = lumOpts();
  const el = $('lumState');
  const l = st?.lumina;
  el.classList.toggle('warn', l?.ok === false);
  el.textContent = !o.key ? '' : lumTestMsg || (l?.ok === true ? 'Connected' : l?.ok === false ? l.error : '');
  const c = o.follow === 'video' ? st?.autoTextColor || null : o.follow === 'text' ? shownTextColor() : null;
  $('lumSwatch').hidden = !c;
  if (c) $('lumSwatch').style.background = c;
}
$('lumOn').onchange = (e) => saveLum({ enabled: e.target.checked });
$('lumAlerts').onchange = (e) => saveLum({ alerts: e.target.checked });
$('lumNotify').onchange = (e) => saveLum({ notifications: e.target.checked });
$('lumRules').onchange = (e) => saveLum({ rules: e.target.checked });
$('lumPort').onchange = (e) => saveLum({ port: Number(e.target.value) });
{
  let t;
  $('lumKey').oninput = (e) => {
    clearTimeout(t);
    lumTestMsg = '';
    t = setTimeout(() => saveLum({ key: e.target.value.trim() }), 700);
  };
}
$('lumTest').onclick = async () => {
  lumTestMsg = 'Testing...';
  showLuminaState(lastStats);
  const r = await api.testLumina?.();
  lumTestMsg = !r ? '' : r.ok ? `Connected: ${r.profile || 'Lumina'}${r.effect ? ` · ${r.effect}` : ''}. Your lights should pulse teal.` : r.error;
  showLuminaState(lastStats);
  $('lumState').classList.toggle('warn', !!r && !r.ok);
};

// ---------- cooling ----------

const W = 640, H = 300, PAD = { l: 44, r: 16, t: 16, b: 30 };
const cx = (t) => PAD.l + (t / 100) * (W - PAD.l - PAD.r);
const cy = (v) => H - PAD.b - (v / 100) * (H - PAD.t - PAD.b);
let dragIdx = -1;

function drawCurve() {
  const svg = $('curve');
  const pts = s.fan.smartMode;
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => {
    const e = document.createElementNS(ns, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  };
  const grid = mk('g', { class: 'grid' });
  for (let i = 0; i <= 100; i += 25) {
    grid.append(mk('line', { x1: cx(0), x2: cx(100), y1: cy(i), y2: cy(i) }));
    const ty = mk('text', { x: 8, y: cy(i) + 4 });
    ty.textContent = `${i}%`;
    grid.append(ty);
    const tx = mk('text', { x: cx(i) - 10, y: H - 8 });
    tx.textContent = `${fmtTemp(i)}°`;
    grid.append(tx);
  }
  const line = pts.map(([t, v], i) => `${i ? 'L' : 'M'}${cx(t)},${cy(v)}`).join(' ');
  const children = [grid, mk('path', { class: 'area', d: `${line} L${cx(100)},${cy(0)} L${cx(0)},${cy(0)} Z` }), mk('path', { class: 'path', d: line })];
  if (lastStats) {
    const t = Math.min(100, lastStats.cpu.temperature);
    children.push(mk('line', { class: 'now', x1: cx(t), x2: cx(t), y1: cy(0), y2: cy(100) }));
  }
  pts.forEach(([t, v], i) => {
    const c = mk('circle', { class: 'pt' + (i === dragIdx ? ' drag' : ''), cx: cx(t), cy: cy(v), r: 7 });
    c.onpointerdown = (e) => {
      dragIdx = i;
      svg.setPointerCapture(e.pointerId);
    };
    children.push(c);
  });
  svg.replaceChildren(...children);
}

$('curve').onpointermove = (e) => {
  if (dragIdx < 0) return;
  const r = $('curve').getBoundingClientRect();
  const px = ((e.clientX - r.left) / r.width) * W;
  const py = ((e.clientY - r.top) / r.height) * H;
  const pts = s.fan.smartMode.map((p) => [...p]);
  const lo = dragIdx === 0 ? 0 : pts[dragIdx - 1][0] + 1;
  const hi = dragIdx === pts.length - 1 ? 100 : pts[dragIdx + 1][0] - 1;
  let t = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * 100);
  let v = Math.round(((H - PAD.b - py) / (H - PAD.t - PAD.b)) * 100);
  t = Math.max(lo, Math.min(hi, t));
  v = Math.max(0, Math.min(100, v));
  pts[dragIdx] = [t, v];
  s.fan = { ...s.fan, smartMode: pts };
  drawCurve();
};
$('curve').onpointerup = () => {
  if (dragIdx < 0) return;
  dragIdx = -1;
  save('fan', { fan: s.fan });
};

document.querySelectorAll('[data-curve]').forEach((b) => {
  b.onclick = () => save('fan', { fan: { ...s.fan, smartMode: CURVES[b.dataset.curve].map((p) => [...p]) } });
});

let fixedTimer;
$('fixed').oninput = (e) => {
  $('fixedVal').textContent = `${e.target.value}%`;
  clearTimeout(fixedTimer);
  fixedTimer = setTimeout(() => save('fan', { fan: { ...s.fan, fixedMode: Number(e.target.value) } }), 200);
};

// ---------- adding videos ----------

let uploadHideTimer;
function showUpload({ stage, pct, message, target }) {
  const box = $('upload');
  clearTimeout(uploadHideTimer);
  box.hidden = false;
  box.classList.toggle('error', stage === 'error');
  const where = target === 'left' || target === 'right' ? `the ${target} side (1120×1080)` : 'the 2240×1080 screen';
  $('uploadLabel').textContent =
    stage === 'convert' ? `Converting for ${where}…` :
    stage === 'send' ? 'Sending to the cooler…' :
    stage === 'done' ? 'Added and now showing' : `Couldn't add it: ${message}`;
  $('uploadPct').textContent = stage === 'error' ? '' : `${pct}%`;
  $('uploadBar').style.width = `${stage === 'error' ? 0 : pct}%`;
  const busy = stage === 'convert' || stage === 'send';
  document.querySelectorAll('#addVideo, [data-upload]').forEach((b) => (b.disabled = busy));
  if (stage === 'done') uploadHideTimer = setTimeout(() => (box.hidden = true), 4000);
}
api.onUpload?.(showUpload);

async function upload(target) {
  try {
    const info = await api.pickMedia(target);
    if (!info) return;
    const edit = await cropAndTrim(info, target);
    if (!edit) return;
    const next = await api.addMedia(target, edit);
    if (next) {
      s = next;
      render();
    }
  } catch {
    /* shown in the upload box */
  }
}
$('addVideo').onclick = () => upload('full');

// ---------- crop and trim (before adding) ----------
// Shows the file with a frame the shape of the screen (or half of it). Drag the frame, zoom it, and for
// videos pick where it starts and ends. Resolves { src, crop, start, end } in source pixels/seconds, or null.
function cropAndTrim(info, target) {
  return new Promise((resolve) => {
    const [TW, TH] = target === 'left' || target === 'right' ? [1120, 1080] : [2240, 1080];
    const aspect = TW / TH;
    const sw = info.width || 1920;
    const sh = info.height || 1080;
    // The largest frame of the right shape inside the source; zoom makes it smaller.
    const fw0 = sw / sh > aspect ? sh * aspect : sw;
    const fh0 = fw0 / aspect;
    let zoom = 1;
    let cx = sw / 2;
    let cy = sh / 2;
    const trimmable = info.kind === 'video' && info.duration > 0.5;
    let start = 0;
    let end = info.duration || 0;

    const stage = $('cropStage');
    const holder = $('cropMedia');
    const frame = $('cropFrame');
    let el;
    if (info.kind === 'video') {
      el = Object.assign(document.createElement('video'), { src: fileUrl(info.path), muted: true, loop: false, autoplay: true, playsInline: true });
      el.ontimeupdate = () => {
        if (trimmable && (el.currentTime >= end - 0.05 || el.currentTime < start - 0.3)) el.currentTime = start;
      };
      el.onended = () => {
        el.currentTime = start;
        el.play().catch(() => {});
      };
    } else {
      el = Object.assign(document.createElement('img'), { src: fileUrl(info.path), alt: '' });
    }
    holder.replaceChildren(el);
    // Fit the source into the stage.
    const maxW = Math.min(820, window.innerWidth - 120);
    const maxH = Math.min(440, window.innerHeight - 330);
    const k = Math.min(maxW / sw, maxH / sh);
    stage.style.width = `${Math.round(sw * k)}px`;
    stage.style.height = `${Math.round(sh * k)}px`;

    const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
    const clamp = () => {
      const fw = fw0 / zoom;
      const fh = fh0 / zoom;
      cx = Math.max(fw / 2, Math.min(sw - fw / 2, cx));
      cy = Math.max(fh / 2, Math.min(sh - fh / 2, cy));
    };
    const draw = () => {
      clamp();
      const fw = fw0 / zoom;
      const fh = fh0 / zoom;
      Object.assign(frame.style, { left: `${(cx - fw / 2) * k}px`, top: `${(cy - fh / 2) * k}px`, width: `${fw * k}px`, height: `${fh * k}px` });
      $('cropZoom').value = String(Math.round(zoom * 100));
      $('cropZoomVal').textContent = `${Math.round(zoom * 100)}%`;
      $('trimStartVal').textContent = fmt(start);
      $('trimEndVal').textContent = fmt(end);
      $('trimLen').textContent = trimmable ? `Uses ${(end - start).toFixed(1)} s of ${info.duration.toFixed(1)} s. It loops on the cooler.` : '';
    };
    $('cropInfo').textContent = `${sw}×${sh} → ${TW}×${TH}${target === 'full' ? '' : ` (${target} side)`}`;
    $('cropTrim').hidden = !trimmable;
    if (trimmable) {
      for (const id of ['trimStart', 'trimEnd']) $(id).max = String(info.duration);
      $('trimStart').value = '0';
      $('trimEnd').value = String(info.duration);
    }

    // Drag the frame; scroll (or the slider) to zoom.
    let drag = null;
    frame.onpointerdown = (e) => {
      e.preventDefault();
      drag = { x: e.clientX, y: e.clientY, cx, cy };
      frame.setPointerCapture(e.pointerId);
    };
    frame.onpointermove = (e) => {
      if (!drag) return;
      cx = drag.cx + (e.clientX - drag.x) / k;
      cy = drag.cy + (e.clientY - drag.y) / k;
      draw();
    };
    frame.onpointerup = frame.onpointercancel = () => (drag = null);
    stage.onwheel = (e) => {
      e.preventDefault();
      zoom = Math.max(1, Math.min(4, zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
      draw();
    };
    $('cropZoom').oninput = (e) => {
      zoom = Number(e.target.value) / 100;
      draw();
    };
    $('cropReset').onclick = () => {
      zoom = 1;
      cx = sw / 2;
      cy = sh / 2;
      draw();
    };
    $('trimStart').oninput = (e) => {
      start = Math.min(Number(e.target.value), end - 0.5);
      e.target.value = String(start);
      if (el.tagName === 'VIDEO') el.currentTime = start;
      draw();
    };
    $('trimEnd').oninput = (e) => {
      end = Math.max(Number(e.target.value), start + 0.5);
      e.target.value = String(end);
      if (el.tagName === 'VIDEO') el.currentTime = Math.max(start, end - 1.5);
      draw();
    };

    const close = (result) => {
      $('cropBack').hidden = true;
      document.removeEventListener('keydown', onKey, true);
      if (el.tagName === 'VIDEO') el.pause();
      holder.replaceChildren();
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
    };
    $('cropCancel').onclick = () => close(null);
    $('cropOk').onclick = () => {
      clamp();
      const fw = fw0 / zoom;
      const fh = fh0 / zoom;
      const crop = { x: Math.round(cx - fw / 2), y: Math.round(cy - fh / 2), w: Math.round(fw), h: Math.round(fh) };
      const whole = zoom === 1 && Math.abs(cx - sw / 2) < 1 && Math.abs(cy - sh / 2) < 1;
      const trimmed = trimmable && (start > 0.05 || end < info.duration - 0.05);
      close({ src: info.path, crop: whole ? null : crop, start: trimmed ? start : 0, end: trimmed ? end : 0 });
    };
    document.addEventListener('keydown', onKey, true);
    $('cropBack').hidden = false;
    draw();
  });
}
document.querySelectorAll('[data-upload]').forEach((b) => {
  b.onclick = (e) => {
    e.stopPropagation();
    activeSide = b.dataset.upload;
    renderMedia();
    upload(b.dataset.upload);
  };
});

// ---------- settings ----------

$('autostart').onchange = async (e) => {
  try {
    e.target.checked = await api.setAutostart(e.target.checked);
  } catch (err) {
    e.target.checked = !e.target.checked;
    alert(err.message || err);
  }
};
$('quitApp').onclick = () => api.quit?.();

// ---------- updates ----------

let upd = { phase: 'idle' };
function showUpdate(u) {
  upd = u || upd;
  const t = $('updText');
  const btn = $('updBtn');
  t.classList.toggle('avail', upd.phase === 'available' || upd.phase === 'downloading');
  t.classList.toggle('err', upd.phase === 'error' || !!upd.message);
  const cur = upd.current || '';
  const text = {
    idle: `You have version ${cur}.`,
    checking: 'Checking GitHub for updates…',
    none: upd.note || `You're up to date (version ${cur}).`,
    available: `Version ${upd.version} is available (you have ${cur}).`,
    downloading: `Downloading version ${upd.version}… ${upd.pct ?? 0}%`,
    error: upd.message || "Couldn't check for updates."
  }[upd.phase] || `Version ${cur}.`;
  t.textContent = upd.message && upd.phase === 'available' ? `${text} Last try failed: ${upd.message}` : text;
  btn.textContent = upd.phase === 'available' ? 'Download and install' : upd.phase === 'downloading' ? 'Downloading…' : 'Check now';
  btn.disabled = upd.phase === 'checking' || upd.phase === 'downloading';
  $('updPage').hidden = !(upd.phase === 'available' || upd.phase === 'downloading');
}
$('updBtn').onclick = async () => {
  try {
    if (upd.phase === 'available') {
      if (!confirm(`Download and install Frosted-AIO ${upd.version}?\n\nFrosted-AIO will close while the installer runs, then start again. Your settings are kept.`)) return;
      await api.installUpdate();
    } else showUpdate(await api.checkUpdate());
  } catch (err) {
    showUpdate({ ...upd, message: err.message || String(err) });
  }
};
$('updPage').onclick = () => api.openUpdatePage?.();
$('updAuto').onchange = (e) => save('updates', { updates: { ...s.updates, auto: e.target.checked } });
api.onUpdate?.(showUpdate);
api.getUpdate?.().then(showUpdate);
api.onShowView?.((v) => document.querySelector(`.rail [data-view="${v}"]`)?.click());
$('createShortcut').onclick = async () => {
  const b = $('createShortcut');
  b.disabled = true;
  try {
    await api.createShortcut();
    b.textContent = 'Re-create';
    $('shortcutHint').textContent = 'The Frosted-AIO icon is on your desktop. Double-click it to open the app.';
  } catch (err) {
    alert(err.message || err);
  } finally {
    b.disabled = false;
  }
};
$('closeToTray').onchange = (e) => save('none', { closeToTray: e.target.checked });
$('kanaliAutostart').onchange = async (e) => {
  try {
    const k = await api.setKanaliAutostart(e.target.checked);
    e.target.checked = k.enabled;
  } catch (err) {
    e.target.checked = !e.target.checked;
    alert(err.message || err);
  }
};

async function loadSystem() {
  if (!api.getSystem) return;
  const sys = await api.getSystem();
  $('autostart').checked = sys.autostart;
  if (sys.shortcut) {
    $('createShortcut').textContent = 'Re-create';
    $('shortcutHint').textContent = 'The Frosted-AIO icon is on your desktop. Double-click it to open the app.';
  }
  $('kanaliRow').hidden = !sys.kanali.present;
  $('kanaliAutostart').checked = sys.kanali.enabled;
  if (sys.kanali.enabled) $('kanaliHint').textContent = 'KANALI is set to start at boot and will take the cooler before Frosted-AIO can. Turn this off.';
}

$('standby').onchange = (e) => save('screen', { standby: e.target.checked });

// ---------- title bar: active profile and alerts ----------

function renderTopChips() {
  const p = (s.profiles || []).find((x) => x.id === s.activeProfile);
  $('profileChip').hidden = !p || s.profiles.length < 2;
  $('profileChip').textContent = p ? `Profile: ${p.name}${s.autoFrom ? ' (auto)' : ''}` : '';
}
$('profileChip').onclick = () => document.querySelector('.rail [data-view="profiles"]').click();

function showAlerts(st) {
  const list = st.alerts || [];
  const chip = $('alertChip');
  chip.hidden = !list.length;
  if (list.length) {
    chip.textContent = list.map((k) => (k === 'PUMP' ? `Pump stopped (${st.cooler?.pumpSpeed ?? 0} RPM)` : `${k} ${fmtTemp(st[k.toLowerCase()].temperature)}${unitSym()} — too hot`)).join(' · ');
  }
  const status = $('alertStatus');
  status.classList.toggle('alert-on', !!list.length);
  status.textContent = list.length ? `Alert: ${list.map((k) => (k === 'PUMP' ? 'pump stopped' : `${k} too hot`)).join(' + ')}` : st.fanBoost ? 'Fan boost on' : 'No alert';
  $('pumpNow').textContent = st.cooler?.pumpSpeed ? `Now ${st.cooler.pumpSpeed} RPM` : '';
}

// ---------- temperature alerts ----------

// Limits are stored in °C and shown in the chosen unit.
const toShown = (c) => (s.unit === 'Fahrenheit' ? Math.round(c * 1.8 + 32) : c);
const fromShown = (v) => (s.unit === 'Fahrenheit' ? Math.round((v - 32) / 1.8) : Math.round(v));

function renderAlerts() {
  const a = s.alerts;
  $('alertsOn').checked = a.enabled;
  document.querySelector('.alerts').classList.toggle('off', !a.enabled);
  for (const [id, key] of [['alertCpu', 'cpu'], ['alertGpu', 'gpu']]) {
    if (document.activeElement !== $(id)) $(id).value = toShown(a[key]);
    $(id).min = toShown(40);
    $(id).max = toShown(120);
  }
  $('alertSeconds').value = String(a.seconds);
  $('alertNotify').checked = a.notify;
  $('alertFan').checked = a.fanBoost;
  $('alertRed').checked = a.redText;
  $('alertPump').checked = a.pump !== false;
  if (document.activeElement !== $('alertPumpMin')) $('alertPumpMin').value = a.pumpMin ?? 500;
}
$('alertPump').onchange = (e) => saveAlerts({ pump: e.target.checked });
$('alertPumpMin').onchange = (e) => {
  const v = Math.round(Number(e.target.value));
  if (!Number.isFinite(v)) return renderAlerts();
  saveAlerts({ pumpMin: Math.max(100, Math.min(2000, v)) });
};
const saveAlerts = (patch) => save('alerts', { alerts: { ...s.alerts, ...patch } });
$('alertsOn').onchange = (e) => saveAlerts({ enabled: e.target.checked });
$('alertNotify').onchange = (e) => saveAlerts({ notify: e.target.checked });
$('alertFan').onchange = (e) => saveAlerts({ fanBoost: e.target.checked });
$('alertRed').onchange = (e) => saveAlerts({ redText: e.target.checked });
$('alertSeconds').onchange = (e) => saveAlerts({ seconds: Number(e.target.value) });
for (const [id, key] of [['alertCpu', 'cpu'], ['alertGpu', 'gpu']]) {
  $(id).onchange = (e) => {
    const c = Math.max(40, Math.min(120, fromShown(Number(e.target.value))));
    if (!Number.isFinite(c)) return renderAlerts();
    saveAlerts({ [key]: c });
  };
}

// ---------- profiles ----------

function profileSummary(p) {
  const d = p.data || {};
  const video = d.layout === 'dual' ? 'Split screen' : d.media ? (d.layout === 'kaleido' ? 'Kaleidoscope: ' : '') + mediaName(d.media) : 'No video';
  const stats = Overlay.visibleItems(d.overlay, Overlay.style(d.overlayStyle)).length;
  const fan = d.fan?.mode === 'Fixed Mode' ? `Fan fixed at ${d.fan.fixedMode}%` : 'Fan curve';
  return [video, `${d.brightness ?? s.brightness}% brightness`, `${stats} overlay stats`, fan].join(' · ');
}

const saveProfiles = (list) => save('profiles', { profiles: list });

let lastProfKey = '';
function renderProfiles(force = false) {
  $('autoSwitch').checked = s.autoSwitch;
  $('profileToasts').checked = s.profileToasts;
  const key = JSON.stringify([s.profiles, s.activeProfile, s.autoFrom]);
  if (!force && key === lastProfKey) return;
  const typing = document.activeElement;
  if (!force && $('profList').contains(typing) && typing.tagName === 'INPUT' && typing.value !== typing.defaultValue) return; // mid-rename
  lastProfKey = key;
  $('profList').replaceChildren(...s.profiles.map(profileCard));
}

function profileCard(p) {
  const card = document.createElement('div');
  const active = p.id === s.activeProfile;
  card.className = 'prof' + (active ? ' on' : '');

  const head = document.createElement('div');
  head.className = 'prof-head';
  const name = document.createElement('input');
  name.className = 'text-in';
  name.maxLength = 32;
  name.spellcheck = false;
  name.defaultValue = p.name;
  name.onchange = () => {
    const v = name.value.trim() || p.name;
    saveProfiles(s.profiles.map((x) => (x.id === p.id ? { ...x, name: v } : x)));
  };
  name.onkeydown = (e) => e.key === 'Enter' && name.blur();
  head.append(name);
  if (active) {
    const tag = document.createElement('span');
    tag.className = 'prof-tag' + (s.autoFrom ? ' auto' : '');
    tag.textContent = s.autoFrom ? 'Active (switched automatically)' : 'Active';
    head.append(tag);
  }
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  head.append(spacer);
  if (!active) {
    const use = document.createElement('button');
    use.className = 'ghost';
    use.textContent = 'Use';
    use.onclick = async () => {
      s = await api.activateProfile(p.id);
      render();
    };
    head.append(use);
  }
  if (s.profiles.length > 1) {
    const del = document.createElement('button');
    del.className = 'ghost danger';
    del.textContent = 'Delete';
    del.onclick = async () => {
      if (!confirm(`Delete the profile "${p.name}"?\n\nIts saved settings are removed. Videos stay on the cooler.`)) return;
      try {
        s = await api.deleteProfile(p.id);
        render();
      } catch (err) {
        alert(err.message || err);
      }
    };
    head.append(del);
  }
  card.append(head);

  const sum = document.createElement('p');
  sum.className = 'prof-sum';
  sum.textContent = profileSummary(p);
  card.append(sum);

  const apps = document.createElement('div');
  apps.className = 'prof-apps';
  const lbl = document.createElement('span');
  lbl.className = 'color-label';
  lbl.textContent = 'Switch to this while running:';
  apps.append(lbl);
  for (const a of p.apps) {
    const chip = document.createElement('span');
    chip.className = 'app-chip';
    chip.append(a);
    const x = document.createElement('button');
    x.textContent = '×';
    x.title = `Remove ${a}`;
    x.onclick = () => saveProfiles(s.profiles.map((y) => (y.id === p.id ? { ...y, apps: y.apps.filter((z) => z !== a) } : y)));
    chip.append(x);
    apps.append(chip);
  }
  if (!p.apps.length) {
    const none = document.createElement('span');
    none.className = 'hint inline';
    none.textContent = 'no programs';
    apps.append(none);
  }
  const add = document.createElement('button');
  add.className = 'ghost small';
  add.textContent = '+ Add program';
  add.onclick = () => openProgramPicker(p, add);
  apps.append(add);
  card.append(apps);
  return card;
}

function addProgram(p, exe) {
  if (!exe) return;
  const others = s.profiles.find((x) => x.id !== p.id && x.apps.includes(exe));
  if (others && !confirm(`${exe} already switches to "${others.name}". Move it to "${p.name}"?`)) return renderProfiles(true);
  saveProfiles(s.profiles.map((x) => (x.id === p.id ? { ...x, apps: [...new Set([...x.apps, exe])] } : { ...x, apps: x.apps.filter((a) => a !== exe) })));
}

async function openProgramPicker(p, button) {
  button.disabled = true;
  button.textContent = 'Looking for open programs…';
  const list = await api.runningPrograms();
  const sel = document.createElement('select');
  const opt = (value, text) => Object.assign(document.createElement('option'), { value, textContent: text });
  sel.append(opt('', 'Choose an open program…'));
  for (const prog of list) sel.append(opt(prog.exe, `${prog.exe}  —  ${prog.title}`));
  sel.append(opt('__browse', 'Browse for a .exe file…'));
  sel.onchange = async () => {
    if (sel.value === '__browse') addProgram(p, await api.pickProgram());
    else addProgram(p, sel.value);
  };
  sel.onblur = () => setTimeout(() => sel.isConnected && renderProfiles(true), 200);
  button.replaceWith(sel);
  sel.focus();
}

$('profNew').onclick = async () => {
  s = await api.createProfile(`Profile ${s.profiles.length + 1}`);
  render();
  // Put the cursor in the new profile's name.
  const inputs = $('profList').querySelectorAll('.prof-head input');
  inputs[inputs.length - 1]?.select();
};
$('autoSwitch').onchange = (e) => save('profiles', { autoSwitch: e.target.checked });
$('profileToasts').onchange = (e) => save('none', { profileToasts: e.target.checked });

// ---------- keyboard shortcuts ----------

const HOTKEYS = [
  ['toggleScreen', 'Pump screen on / off'],
  ['nextProfile', 'Next profile'],
  ['toggleNight', 'Night mode on / off'],
  ['fanBoost', 'Fan boost (100%) on / off'],
  ['brightnessUp', 'Brightness up 10%'],
  ['brightnessDown', 'Brightness down 10%'],
  ['playPause', 'Play / pause music'],
  ['peek', 'Peek at a stat page']
];
let hotkeyFailed = [];
let recording = null; // key being recorded

const KEY_NAMES = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Space: 'Space', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backquote: '`',
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec'
};

// A keydown -> Electron accelerator ("Ctrl+Alt+S"), '' for "not finished yet", null for "not allowed".
function accelFrom(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  const c = e.code;
  let key = null;
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^Digit\d$/.test(c)) key = c.slice(5);
  else if (/^F([1-9]|1\d|2[0-4])$/.test(c)) key = c;
  else if (/^Numpad\d$/.test(c)) key = `num${c.slice(6)}`;
  else key = KEY_NAMES[c] || null;
  if (!key) return /Control|Alt|Shift|Meta/.test(c) ? '' : null;
  const fKey = /^F\d+$/.test(key);
  if (!fKey && !mods.some((m) => m !== 'Shift')) return null; // a plain letter would break typing everywhere
  return [...mods, key].join('+');
}
const showAccel = (a) => a.split('+').join(' + ');

function hotkeyRows() {
  const rows = HOTKEYS.map(([key, label]) => ({ key, label, accel: s.hotkeys[key] || '' }));
  for (const p of s.profiles) rows.push({ key: `profile:${p.id}`, label: `Switch to "${p.name}"`, accel: p.hotkey || '' });
  return rows;
}

function setHotkey(key, accel) {
  // One shortcut per action: take it away from anything else using it.
  const hotkeys = { ...s.hotkeys };
  for (const k of Object.keys(hotkeys)) if (accel && hotkeys[k] === accel) hotkeys[k] = '';
  let profiles = s.profiles.map((p) => (accel && p.hotkey === accel ? { ...p, hotkey: '' } : p));
  if (key.startsWith('profile:')) {
    const id = key.slice(8);
    profiles = profiles.map((p) => (p.id === id ? { ...p, hotkey: accel } : p));
  } else hotkeys[key] = accel;
  return api.setSettings('hotkeys', { hotkeys }).then(() => api.setSettings('profiles', { profiles }));
}

// Which page the peek shortcut shows, and for how long.
function peekControls() {
  const p = s.peek || { page: 1, seconds: 10 };
  const n = Overlay.allPages(s).length;
  const wrap = document.createElement('p');
  wrap.className = 'peek-row';
  const page = document.createElement('select');
  for (let i = 0; i < n; i++) page.append(opt(String(i), `Page ${i + 1}`));
  page.value = String(Math.min(p.page, n - 1));
  page.onchange = () => save('peek', { peek: { ...p, page: Number(page.value) } });
  const secs = document.createElement('select');
  for (const v of [5, 10, 15, 30]) secs.append(opt(String(v), `${v} seconds`));
  secs.value = String(p.seconds);
  secs.onchange = () => save('peek', { peek: { ...p, seconds: Number(secs.value) } });
  wrap.append('Shows ', page, ' for ', secs, n < 2 ? '. Add a second stat page on the Screen tab first.' : ', then goes back. Press again to go back sooner.');
  return wrap;
}

let lastHotkeyKey = '';
function renderHotkeys(force = false) {
  const rows = hotkeyRows();
  const key = JSON.stringify([rows, hotkeyFailed, recording, s.peek, Overlay.allPages(s).length]);
  if (!force && key === lastHotkeyKey) return;
  lastHotkeyKey = key;
  $('hotkeyList').replaceChildren(
    ...rows.map((r) => {
      const item = document.createElement('div');
      item.className = 'item';
      const text = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = r.label;
      text.append(b);
      if (r.key === 'peek') text.append(peekControls());
      const failed = hotkeyFailed.includes(r.key) && r.accel;
      if (failed) {
        const p = document.createElement('p');
        p.className = 'bad';
        p.textContent = "Windows wouldn't give Frosted-AIO this shortcut. Another program is probably using it; pick a different one.";
        text.append(p);
      }
      const keys = document.createElement('div');
      keys.className = 'key-row';
      const btn = document.createElement('button');
      const rec = recording === r.key;
      btn.className = 'keybtn' + (rec ? ' rec' : r.accel ? '' : ' empty') + (failed ? ' bad' : '');
      btn.textContent = rec ? 'Press the keys…' : r.accel ? showAccel(r.accel) : 'Not set';
      btn.onclick = () => startRecording(r.key);
      keys.append(btn);
      if (r.accel && !rec) {
        const x = document.createElement('button');
        x.className = 'x';
        x.textContent = '×';
        x.title = 'Clear';
        x.onclick = () => setHotkey(r.key, '').then(refreshSettings);
        keys.append(x);
      }
      item.append(text, keys);
      return item;
    })
  );
}

async function refreshSettings() {
  s = await api.getSettings();
  render();
}

async function startRecording(key) {
  if (recording) return;
  recording = key;
  renderHotkeys();
  await api.pauseHotkeys?.(true);
}

async function stopRecording(accel) {
  const key = recording;
  recording = null;
  if (accel !== undefined) await setHotkey(key, accel);
  hotkeyFailed = (await api.pauseHotkeys?.(false)) || [];
  await refreshSettings();
  renderHotkeys(true);
}

window.addEventListener(
  'keydown',
  (e) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') return stopRecording();
    if ((e.code === 'Backspace' || e.code === 'Delete') && !e.ctrlKey && !e.altKey) return stopRecording('');
    const accel = accelFrom(e);
    if (accel === '') return; // only modifiers so far
    if (accel === null) {
      const btn = $('hotkeyList').querySelector('.keybtn.rec');
      if (btn) btn.textContent = 'Add Ctrl or Alt (or use an F-key)';
      return;
    }
    stopRecording(accel);
  },
  true
);
// Clicking elsewhere cancels recording.
document.addEventListener('mousedown', (e) => recording && !e.target.closest('.keybtn') && stopRecording());
api.onHotkeys?.((failed) => {
  hotkeyFailed = failed || [];
  renderHotkeys();
});

// ---------- phone remote ----------

let remote = null;
function renderRemote(info) {
  remote = info || remote;
  if (!remote) return;
  $('remoteOn').checked = remote.enabled;
  $('remoteCard').hidden = !remote.enabled;
  if (!remote.enabled) return;
  $('remoteQr').hidden = !remote.qr;
  if (remote.qr) $('remoteQr').src = remote.qr;
  $('remoteUrl').replaceChildren(
    ...(remote.urls.length ? remote.urls : ['No network connection found']).map((u, i) => {
      const d = document.createElement('div');
      d.textContent = i ? `or ${u}` : u;
      return d;
    })
  );
  $('remotePin').textContent = remote.pin;
  if (document.activeElement !== $('remotePort')) $('remotePort').value = remote.port;
  $('remoteErr').hidden = !remote.error;
  $('remoteErr').textContent = remote.error || '';
}
$('remoteOn').onchange = (e) => save('remote', { remote: { ...s.remote, enabled: e.target.checked } });
$('remotePort').onchange = (e) => save('remote', { remote: { ...s.remote, port: Number(e.target.value) } });
$('remoteNewPin').onclick = async () => {
  if (!confirm('Make a new PIN? Every phone that is signed in now will need the new one.')) return;
  renderRemote(await api.remoteNewPin());
};
api.onRemote?.(renderRemote);
document.querySelector('.rail [data-view="controls"]').addEventListener('click', async () => {
  renderRemote(await api.remoteInfo?.());
  hotkeyFailed = (await api.hotkeyStatus?.()) || [];
  renderHotkeys(true);
});

// ---------- backup & restore ----------

const fmtBytes = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
let backupFile = null;
let backupHide;

function showBackup(b) {
  const box = $('backupStatus');
  clearTimeout(backupHide);
  if (!b || b.stage === 'idle') return (box.hidden = true);
  box.hidden = false;
  box.classList.toggle('error', b.stage === 'error');
  box.classList.toggle('done', b.stage === 'saved' || b.stage === 'restored');
  const busy = ['saving', 'opening', 'uploading'].includes(b.stage);
  $('backupSave').disabled = $('backupRestore').disabled = busy;
  const pct = b.stage === 'saving' || b.stage === 'uploading' ? b.pct || 0 : b.stage === 'opening' ? 5 : 100;
  $('backupBar').style.width = `${b.stage === 'error' ? 0 : pct}%`;
  $('backupBar').parentElement.hidden = !busy;
  $('backupShow').hidden = b.stage !== 'saved';
  if (b.stage === 'saved') backupFile = b.file;
  $('backupText').textContent = {
    saving: `Saving backup… ${pct}%`,
    opening: 'Opening the backup…',
    uploading: `${b.label}… ${pct}%`,
    saved: `Backup saved (${fmtBytes(b.bytes || 0)}${b.media ? `, ${b.media} media files` : ''}): ${b.file}`,
    restored: `Restored ${b.profiles} profile${b.profiles === 1 ? '' : 's'}${b.copied ? ` and ${b.copied} files` : ''}.` +
      (b.sent ? ` Uploaded ${b.sent} to the cooler.` : b.missing ? ` ${b.missing} file${b.missing === 1 ? '' : 's'} your settings use ${b.missing === 1 ? "isn't" : "aren't"} on the cooler.` : ''),
    error: b.message || 'Something went wrong.'
  }[b.stage] || '';
  if (b.stage === 'saved' || b.stage === 'restored') backupHide = setTimeout(() => (box.hidden = true), 20000);
}
api.onBackup?.(showBackup);

async function loadBackupInfo() {
  const info = await api.backupInfo?.();
  if (!info) return;
  $('backupMediaLabel').textContent = info.mediaBytes
    ? `Include my media library (${fmtBytes(info.mediaBytes)} of original images, GIFs and videos)`
    : 'Include my media library (empty)';
  $('backupMedia').disabled = !info.mediaBytes;
}
document.querySelector('.rail [data-view="settings"]').addEventListener('click', loadBackupInfo);
$('backupSave').onclick = async () => {
  try {
    await api.createBackup($('backupMedia').checked);
  } catch {
    /* shown in the status line */
  }
};
$('backupRestore').onclick = async () => {
  try {
    const next = await api.restoreBackup();
    if (next) {
      s = next;
      render();
    }
  } catch {
    /* shown in the status line */
  }
};
$('backupShow').onclick = () => backupFile && api.showBackup(backupFile);

// ---------- drive health ----------

function showDrives(d) {
  const box = $('driveList');
  if (!d || !d.list) {
    box.replaceChildren(Object.assign(document.createElement('p'), { textContent: d?.checked ? "Couldn't read the drives' health." : 'Checked a couple of minutes after the app starts.' }));
    return;
  }
  const rows = d.list.map((x) => {
    const row = document.createElement('div');
    row.className = 'drive' + (x.problems.length ? ' bad' : '');
    const facts = [x.media && x.media !== 'Unspecified' ? x.media : '', x.bus, x.wear !== null && x.wear !== undefined ? `${x.wear}% worn` : '', x.temp ? `${fmtTemp(x.temp)}${unitSym()}` : '', x.hours ? `${Number(x.hours).toLocaleString()} hours on` : '']
      .filter(Boolean).join(' · ');
    row.append(
      Object.assign(document.createElement('b'), { textContent: x.name }),
      Object.assign(document.createElement('span'), { className: 'state', textContent: x.problems.length ? 'Problem' : 'Healthy' }),
      Object.assign(document.createElement('span'), { className: 'facts', textContent: facts })
    );
    if (x.problems.length) row.append(Object.assign(document.createElement('span'), { className: 'why', textContent: x.problems.join('. ') + '. Back up anything important on it.' }));
    return row;
  });
  const when = Object.assign(document.createElement('p'), { className: 'hint', textContent: `Checked ${new Date(d.checked).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` });
  box.replaceChildren(...rows, when);
}
$('drivesOn').onchange = (e) => save('drives', { drives: { ...s.drives, enabled: e.target.checked } });
$('drivesCheck').onclick = async () => {
  $('drivesCheck').disabled = true;
  $('drivesCheck').textContent = 'Checking…';
  try {
    showDrives(await api.checkDrives());
  } finally {
    $('drivesCheck').disabled = false;
    $('drivesCheck').textContent = 'Check now';
  }
};
api.onDrives?.(showDrives);
api.getDrives?.().then(showDrives);

// ---------- render ----------

function render() {
  $('screenOn').checked = s.screenOn;
  $('brightness').value = s.brightness;
  $('brightnessVal').textContent = `${s.brightness}%`;
  seg($('layout'), s.layout, (v) => save('screen', { layout: v }));
  renderMedia();
  renderOverlay();
  renderSwatches();
  seg($('fanMode'), s.fan.mode, (v) => save('fan', { fan: { ...s.fan, mode: v } }));
  $('curveBlock').hidden = s.fan.mode !== 'Smart Mode';
  $('fixedBlock').hidden = s.fan.mode !== 'Fixed Mode';
  $('fixed').value = s.fan.fixedMode;
  $('fixedVal').textContent = `${s.fan.fixedMode}%`;
  seg($('unit'), s.unit, (v) => save('unit', { unit: v }));
  $('language').value = s.language || 'auto';
  $('language').onchange = () => save('language', { language: $('language').value });
  window.I18NDOM?.setLang(I18N.pickLang(s.language, navigator.languages));
  document.querySelectorAll('.unit').forEach((u) => (u.textContent = unitSym()));
  $('standby').checked = s.standby;
  $('closeToTray').checked = s.closeToTray !== false;
  $('updAuto').checked = s.updates?.auto !== false;
  renderNight();
  renderScreenOpts();
  $('drivesOn').checked = s.drives?.enabled !== false;
  renderHistoryControls();
  renderAlerts();
  renderProfiles();
  renderHotkeys();
  renderLumina();
  renderTopChips();
  drawCurve();
}

api.onSettings?.((next) => {
  s = next;
  render();
});

(async () => {
  s = await api.getSettings();
  render();
  showStatus(await api.getStatus());
  setMedia(await api.listMedia());
  loadSystem();
})();

// ---------- browser preview mock ----------

function createMock() {
  let settings = {
    unit: 'Celsius', screenOn: true, brightness: 70, standby: true,
    media: 'sample-a.mp4.h264_2240x1080', textColor: '#dcdcdc', layout: 'dual', badges: { cpu: true, gpu: true },
    splitLeft: 'side-a.png.h264_1120x1080', splitRight: '',
    overlay: ['CPU Temperature', 'CPU Usage', 'CPU Power', 'Memory Usage', 'GPU Temperature', 'GPU Usage', 'GPU Power', 'Clock'],
    // (CURVES isn't defined yet when the mock is created, so the balanced curve is spelled out.)
    fan: { mode: 'Smart Mode', smartMode: [[0, 10], [10, 20], [30, 30], [50, 40], [65, 55], [80, 70], [90, 100], [100, 100]], fixedMode: 50 },
    overlayStyle: { font: 'roboto-regular', size: 100, preset: 'columns', titles: true },
    customText: 'My PC',
    night: { schedule: true, start: '22:00', end: '07:00', brightness: 15, idle: false, idleMinutes: 10, idleBrightness: 10 },
    history: { enabled: true, interval: 5, keepDays: 0 },
    nowPlaying: { enabled: true, placement: 'top', artist: true, time: true, hideWhenPaused: true, scroll: false },
    alerts: { enabled: true, cpu: 95, gpu: 88, seconds: 5, notify: true, fanBoost: true, redText: true },
    hotkeys: { toggleScreen: 'Ctrl+Alt+S', nextProfile: 'Ctrl+Alt+P', toggleNight: '', fanBoost: 'Ctrl+Alt+F', brightnessUp: '', brightnessDown: '', playPause: '' },
    remote: { enabled: true, port: 8457, pin: '482913' },
    autoSwitch: true, autoFrom: '', profileToasts: true, activeProfile: 'a1b2c3d4',
    profiles: [
      { id: 'a1b2c3d4', name: 'Default', apps: [], hotkey: '', data: { media: 'sample-a.mp4.h264_2240x1080', layout: 'single', brightness: 70, overlay: ['CPU Temperature', 'GPU Temperature'], fan: { mode: 'Smart Mode' } } },
      { id: 'e5f6a7b8', name: 'Gaming', apps: ['cs2.exe', 'eldenring.exe'], hotkey: 'Ctrl+Alt+G', data: { media: 'default_01.mp4.h264_2240x1080', layout: 'single', brightness: 100, overlay: ['GPU Temperature', 'GPU Usage', 'GPU Power', 'CPU Temperature'], fan: { mode: 'Fixed Mode', fixedMode: 80 } } }
    ]
  };
  const h = { stats: [], status: [] };
  let t = 0;
  setInterval(() => {
    t++;
    const st = {
      cpu: { load: 20 + Math.round(15 * Math.sin(t / 7)), temperature: Math.round(52 + 9 * Math.sin(t / 9)), frequency: 4620, power: 64 },
      gpu: { load: 35, temperature: Math.round(61 + 6 * Math.sin(t / 11)), frequency: 1850, power: 142 },
      memory: { load: 41, frequency: 6000 },
      network: { down: 2.6 * 1024 * 1024, up: 140 * 1024 },
      disk: { load: 63 },
      cooler: { fansSpeed: 1240, pumpSpeed: 2650 },
      fanPower: 38,
      night: { active: true, reasons: ['schedule'], brightness: 15 }
    };
    h.stats.forEach((f) => f(st));
  }, 1000);
  // A fake day of history for the preview: one sample per minute from 09:00 to 23:00.
  const fakeDay = () => {
    const points = [];
    const start = new Date('2026-11-12T09:00:00').getTime();
    for (let m = 0; m < 14 * 60; m++) {
      const g = m > 600 && m < 780 ? 1 : 0; // a gaming session in the evening
      points.push([start + m * 6e4, 45 + 8 * Math.sin(m / 50) + g * 22, 18 + g * 40, 4600, 40 + g * 70, 38 + g * 30, 5 + g * 85, 1800, 20 + g * 230, 40 + g * 25, 300 + 900 * Math.random(), 40, 63, 30 + g * 35]);
    }
    const summary = {};
    ['cpu_temp_c', 'gpu_temp_c', 'cpu_load_pct', 'gpu_load_pct', 'cpu_power_w', 'gpu_power_w'].forEach((k, i) => {
      const c = [1, 5, 2, 6, 4, 8][i];
      const v = points.map((p) => p[c]);
      summary[k] = { min: Math.min(...v), max: Math.max(...v), avg: v.reduce((a, b) => a + b, 0) / v.length };
    });
    const columns = ['time', 'cpu_temp_c', 'cpu_load_pct', 'cpu_clock_mhz', 'cpu_power_w', 'gpu_temp_c', 'gpu_load_pct', 'gpu_clock_mhz', 'gpu_power_w', 'ram_load_pct', 'net_down_kbps', 'net_up_kbps', 'disk_load_pct', 'fan_power_pct'].map((k) => [k, k]);
    return { day: '2026-11-12', columns, points, summary };
  };
  setTimeout(() => h.status.forEach((f) => f({ status: 'connected', device: { productName: 'PASE' } })), 600);
  return {
    getSettings: async () => settings,
    setSettings: async (_sec, patch) => (settings = { ...settings, ...patch }),
    retry: async () => true,
    getStatus: async () => ({ status: 'connecting' }),
    listMedia: async () => [
      { fileName: 'sample-a.mp4.h264_2240x1080', preview: null },
      { fileName: 'default_01.mp4.h264_2240x1080', preview: null, readOnly: true },
      { fileName: 'side-a.png.h264_1120x1080', preview: null, half: true },
      { fileName: 'side-b.gif.h264_1120x1080', preview: null, half: true }
    ],
    getHardwareNames: async () => ({ cpu: 'Intel(R) Core(TM) Ultra 7 270K Plus', gpu: 'NVIDIA GeForce RTX 5070 Ti' }),
    historyDays: async () => ({ dir: 'C:\\Users\\you\\Documents\\Frosted-AIO\\History', days: ['2026-11-12', '2026-11-11'] }),
    historyRead: async () => fakeDay(),
    historyOpen: async () => '',
    addMedia: async () => null,
    videoColor: async () => '#8fd0ff',
    pickTextFile: async () => '',
    testNotify: async () => null,
    testLumina: async () => ({ ok: false, error: 'Not in the browser preview' }),
    shotData: async () => ({ groups: [], font: 'roboto-regular', frame: '' }),
    shotSave: async () => ({ canceled: true }),
    shotShow: async () => null,
    notifySettings: async () => null,
    deleteMedia: async () => settings,
    activateProfile: async (id) => (settings = { ...settings, activeProfile: id }),
    createProfile: async () => settings,
    deleteProfile: async () => settings,
    runningPrograms: async () => [{ exe: 'spotify.exe', title: 'Spotify Premium' }, { exe: 'cs2.exe', title: 'Counter-Strike 2' }],
    pickProgram: async () => null,
    remoteInfo: async () => ({ enabled: true, running: true, port: 8457, pin: '482913', urls: ['http://192.168.1.20:8457'], qr: '', error: null }),
    onStatus: (cb) => h.status.push(cb),
    onStats: (cb) => h.stats.push(cb),
    onMedia: () => {},
    onSettings: () => {}
  };
}
