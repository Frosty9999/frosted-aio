const { app, BrowserWindow, ipcMain, powerMonitor, dialog, Tray, Menu, shell, globalShortcut, Notification, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');
const { CoolerClient } = require('./cooler');
const { LocalSensors } = require('./sensors-local');
const { convertMedia, describeMedia } = require('./media');
const Overlay = require('./overlay');
const I18N = require('./i18n');
const { Downloads, speedText, etaText } = require('./downloads');
// Tray menu text in the chosen language ('auto' follows Windows).
const tr = (text) => I18N.t(text, I18N.pickLang(settings?.language, app.getPreferredSystemLanguages?.() || [app.getLocale()]));
const { StatsHistory } = require('./history');
const updater = require('./updater');
const system = require('./system');
const Profiles = require('./profiles');
const { LuminaClient, ledColor } = require('./lumina');
const Backup = require('./backup');
const { RemoteServer, lanAddresses, newPin } = require('./remote');
const { FpsMeter, batteryLevels } = require('./fps');
const { FanTuner } = require('./fantune');
const { checkDrives } = require('./drives');
const { fetchStream } = require('./stream');
const { ensureElevated, isElevated, log: launchLog } = require('./elevate');

// --ui-test (development only): the full app with a throwaway settings folder and no cooler connection,
// so the interface can be exercised without touching the real install.
const uiTest = !app.isPackaged && process.argv.includes('--ui-test');
if (uiTest) globalThis.__electron = require('electron'); // lets automated UI tests stub dialogs

// Same settings folder for the installed app and the development copy (%APPDATA%\frosted-aio).
app.setPath('userData', uiTest ? path.join(app.getPath('temp'), 'frosted-aio-ui-test') : path.join(app.getPath('appData'), 'frosted-aio'));

// The app used to be called "My Kanali". On first start under the new name, bring its settings, uploaded
// media copies and thumbnails across (copied, so the old folder stays as a backup).
function migrateFromMyKanali() {
  if (uiTest) return;
  const oldDir = path.join(app.getPath('appData'), 'my-kanali');
  const newDir = app.getPath('userData');
  if (!fs.existsSync(oldDir) || fs.existsSync(path.join(newDir, 'settings.json'))) return;
  fs.mkdirSync(newDir, { recursive: true });
  for (const item of ['settings.json', 'media', 'thumbs']) {
    const from = path.join(oldDir, item);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(newDir, item), { recursive: true, force: false, errorOnExist: false });
  }
  fs.appendFileSync(path.join(newDir, 'app.log'), `${new Date().toISOString()} migrated settings and media from ${oldDir}\n`);
}
try {
  migrateFromMyKanali();
} catch {
  /* start anyway with defaults */
}

const startHidden = process.argv.includes('--hidden');
const selfLaunch = { execPath: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] };

// Run by the installer (which is already elevated): point the no-prompt tasks at this exe, then exit.
const registering = process.argv.includes('--register-tasks');
if (registering) {
  const opts = { execPath: process.execPath, appPath: app.getAppPath(), isPackaged: app.isPackaged };
  const done = (code, msg) => {
    launchLog('register-tasks:', msg);
    process.exit(code);
  };
  if (!isElevated()) done(1, 'not elevated, nothing changed');
  // --enable-autostart: the installer saw the old "My Kanali" start at sign-in, so keep that on.
  const enableAutostart = process.argv.includes('--enable-autostart');
  system
    .syncTasks(opts, { force: true })
    .then(async (changed) => {
      if (enableAutostart) {
        await system.setAutostart(true, opts);
        changed.push('start at sign-in kept on (was on in My Kanali)');
      }
      done(0, `ok (${changed.join(', ') || 'already current'})`);
    })
    .catch((e) => done(1, `failed: ${e.message}`));
}

// Not elevated? Hand off to the approved admin task (no prompt) and stop here.
if (!registering) {
  if (!uiTest && !ensureElevated(selfLaunch)) process.exit(0);
  if (!app.requestSingleInstanceLock()) app.exit(0);
}

// ---------- settings ----------

const DEFAULTS = {
  language: 'auto', // 'auto' follows Windows, or one of I18N.LANGS (the window and tray; the pump stays English)
  unit: 'Celsius',
  screenOn: true,
  brightness: 70,
  standby: true, // show the standby animation while the PC sleeps
  media: '', // device file name, e.g. 2026-11-11_22-40-37-836.mp4.h264_2240x1080
  layout: 'single', // 'single' (one full-screen file), 'dual' (split screen) or 'kaleido' (the full-screen file mirrored)
  kaleidoSource: 'left', // kaleidoscope: mirror the left or right half of the video
  // Clock and Date items: 12/24 hours, seconds, date style (overlay.js CLOCK_DEFAULTS).
  clockFormat: { hours: 'auto', seconds: false, date: 'short' },
  // Smart 1-4 items: { when, a, b } (show a while `when` is true, else b).
  smartItems: Array.from({ length: Overlay.SMART_COUNT }, () => ({ ...Overlay.SMART_DEFAULT })),
  splitLeft: '', // device file names, e.g. 2026-11-09_23-20-37-282.png.h264_1120x1080
  splitRight: '',
  poweronMedia: 'default_poweron.mp4.h264_2240x1080',
  standbyMedia: 'default_standby.mp4.h264_2240x1080',
  // Turn the video 180° (for a pump mounted upside down). The cooler doesn't turn the stats text.
  display: { flip: false },
  // Idle video: play another full-screen video while the PC is idle, then go back.
  idleVideo: { enabled: false, minutes: 10, media: '' },
  // Names you gave videos on the cooler: { deviceFileName: 'My name' }.
  mediaNames: {},
  // Drive health check (shortly after start, then every 6 hours). warned: problem key -> last notification time.
  drives: { enabled: true, warned: {} },
  // Viewers / Followers items: Twitch channel (via decapi.me), or YouTube with the user's own API key.
  stream: { platform: 'twitch', channel: '', youtubeKey: '' },
  overlay: ['CPU Temperature', 'CPU Usage', 'CPU Power', 'Memory Usage', 'GPU Temperature', 'GPU Usage', 'GPU Power', 'Clock'],
  textColor: '#dcdcdc',
  // Text colour picked from the video's thumbnail instead (picked again whenever the video changes).
  textColorAuto: false,
  // Colour rules: a stat's number turns a colour above/below a limit, [{ item, op, value, color }] (overlay.js).
  colorRules: [],
  // Number formats per stat: { 'CPU Frequency': { decimals: 'auto'|0|1|2, unit: 'auto'|'GHz'|... } } (overlay.js).
  numberFormats: {},
  // "File Text" item: the first line of this text file, read every second. title '' = the file's name.
  fileText: { path: '', title: '' },
  // Windows notifications flash on the pump screen for `seconds`: from every app (all) or the apps chosen.
  // known: apps seen sending notifications (for the list to choose from). body: also show the message text.
  // Lumina (the RGB app): its local API on `port` with a key made in Lumina. alerts: flash red during temperature
  // alerts and when the pump stops. notifications: flash with the notification banner. rules: a short pulse
  // when a colour rule kicks in. follow: 'off' | 'video' | 'text' sets the lights to that colour (replacing
  // Lumina's effect); restoreProfile is the Lumina profile put back when follow is turned off.
  lumina: { enabled: false, key: '', port: 6750, alerts: true, notifications: true, rules: false, follow: 'off', restoreProfile: '' },
  // Download progress on the pump: Steam games and Windows Update, a banner with a bar, and "ready" when a game finishes.
  downloads: { enabled: false, steam: true, windows: true, placement: 'bottom', done: true, color: '#2d6cdf' },
  notifyBanner: { enabled: false, all: false, apps: [], known: [], seconds: 6, placement: 'top', body: false, color: '#2d6cdf' },
  badges: { cpu: true, gpu: true }, // CPU/GPU name pills at the top of the screen, like KANALI
  overlayStyle: { font: 'roboto-regular', size: 100, preset: 'columns', titles: true },
  customText: 'My PC',
  // CPU/GPU temperature values coloured from cool to hot (overlay.js).
  tempColors: { ...Overlay.TEMP_DEFAULTS },
  // Extra overlay pages shown in turn (page 1 is `overlay`).
  overlayPages: { ...Overlay.PAGES_DEFAULTS },
  // Battery overlay item: which Bluetooth device ('' = the one with the lowest charge).
  battery: { device: '' },
  // "Sensor 1-8" overlay items: any LibreHardwareMonitor sensor (id from its list), with a label.
  sensorItems: Array.from({ length: Overlay.SENSOR_COUNT }, () => ({ id: '', label: '', type: '' })),
  // "MIC MUTED" banner on the pump screen while Windows' default microphone is muted.
  mic: { banner: false, placement: 'center' },
  // While Windows is locked: clock-only overlay and/or a dimmer screen (brightness 0 = off).
  lock: { enabled: false, clockOnly: true, brightness: 20 },
  // Now Playing: the song Windows' media controls report, as a top line or a bottom bar (stat slots stay).
  nowPlaying: { ...Overlay.NP_DEFAULTS },
  // Night mode: dim (or turn off, brightness 0) the pump screen on a schedule and/or when the PC is idle.
  night: { schedule: false, start: '22:00', end: '07:00', brightness: 15, idle: false, idleMinutes: 10, idleBrightness: 10 },
  // Stats history: one CSV per day in Documents\Frosted-AIO\History. keepDays 0 = keep forever.
  history: { enabled: true, interval: 5, keepDays: 0 },
  // Updates: check GitHub Releases shortly after start and every 12 hours.
  updates: { auto: true },
  // Profiles (see profiles.js): snapshots of screen/overlay/fan settings. Edits save into the active one.
  profiles: [],
  activeProfile: '',
  autoSwitch: true, // switch profiles when one of their programs is running
  autoFrom: '', // the profile to go back to when the program that switched us closes
  profileToasts: true, // Windows notification when a program or hotkey switches profile
  // Temperature alerts: after `seconds` at or over the limit (°C); clears 5 °C below it.
  // pump: warn when the pump's speed drops under pumpMin RPM for 10 s (after it was seen running normally).
  alerts: { enabled: true, cpu: 95, gpu: 88, seconds: 5, notify: true, fanBoost: true, redText: true, pump: true, pumpMin: 500 },
  // Global keyboard shortcuts (Electron accelerators, '' = off). Profile shortcuts live on each profile.
  hotkeys: { toggleScreen: '', nextProfile: '', toggleNight: '', fanBoost: '', brightnessUp: '', brightnessDown: '', playPause: '', peek: '' },
  // Peek shortcut: show stat page `page` (0 = page 1) for `seconds`, then go back.
  peek: { page: 1, seconds: 10 },
  // After a game closes: a summary card on the pump screen for `seconds`, for sessions of minMinutes or more.
  gameSummary: { enabled: true, seconds: 30, minMinutes: 5 },
  // Phone remote: web page on the home network, signed in with a 6-digit PIN.
  remote: { enabled: false, port: 8457, pin: '' },
  closeToTray: true,
  fan: {
    mode: 'Smart Mode',
    smartMode: [[0, 10], [10, 20], [30, 30], [50, 40], [65, 55], [80, 70], [90, 100], [100, 100]],
    fixedMode: 50
  }
};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

// Bundled open-source parts: ffmpeg (video conversion) and LibreHardwareMonitor (sensors).
// resources\<name> when installed, vendor\<name> in the project. No TRYX software is used.
const vendorDir = (name) => (app.isPackaged ? path.join(process.resourcesPath, name) : path.join(app.getAppPath(), 'vendor', name));
const ffmpegDir = () => vendorDir('ffmpeg');
let settings = { ...DEFAULTS };

// Small rolling log at %APPDATA%\frosted-aio\app.log for troubleshooting.
function log(...parts) {
  try {
    const file = path.join(app.getPath('userData'), 'app.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.old');
    const line = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* logging must never break the app */
  }
}

const firstFileName = (v) => (Array.isArray(v) ? firstFileName(v[0]) : typeof v === 'string' ? v : '');

// from: settings restored from a backup (cleaned up exactly like the file on disk), or nothing to read the file.
function loadSettings(from) {
  let saved = {};
  try {
    saved = from || JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch (e) {
    let listing = [];
    try {
      listing = fs.readdirSync(path.dirname(settingsFile()));
    } catch (e2) {
      listing = ['readdir failed: ' + e2.code];
    }
    log('could not read settings:', e.code, 'dir has:', listing, 'user=', process.env.USERNAME, 'appdata=', process.env.APPDATA);
  }
  // Keep only known keys (drops leftovers from the first version of the app).
  settings = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (k in saved) settings[k] = saved[k];
  // Grouped settings: fill in any options added since the file was saved.
  for (const k of ['badges', 'overlayStyle', 'night', 'history', 'fan', 'nowPlaying', 'updates', 'alerts', 'hotkeys', 'remote', 'tempColors', 'overlayPages', 'battery', 'mic', 'lock', 'display', 'idleVideo', 'drives', 'stream', 'peek', 'gameSummary', 'fileText', 'notifyBanner', 'lumina', 'downloads']) settings[k] = { ...DEFAULTS[k], ...(saved[k] || {}) };
  settings.media = firstFileName(settings.media);
  settings.splitLeft = firstFileName(settings.splitLeft);
  settings.splitRight = firstFileName(settings.splitRight);
  if (!['single', 'dual', 'kaleido'].includes(settings.layout)) settings.layout = 'single';
  if (!['left', 'right'].includes(settings.kaleidoSource)) settings.kaleidoSource = 'left';
  settings.clockFormat = Overlay.clockOptions(saved.clockFormat);
  settings.smartItems = DEFAULTS.smartItems.map((d, i) => ({ ...d, ...(Array.isArray(saved.smartItems) && saved.smartItems[i] && typeof saved.smartItems[i] === 'object' ? saved.smartItems[i] : {}) }));
  settings.overlayPages = Overlay.pagesOptions(settings.overlayPages);
  settings.mediaNames = settings.mediaNames && typeof settings.mediaNames === 'object' && !Array.isArray(settings.mediaNames) ? settings.mediaNames : {};
  settings.sensorItems = DEFAULTS.sensorItems.map((d, i) => ({ ...d, ...(Array.isArray(saved.sensorItems) && saved.sensorItems[i] && typeof saved.sensorItems[i] === 'object' ? saved.sensorItems[i] : {}) }));
  // First start with profiles: today's settings become the "Default" profile.
  settings.profiles = Profiles.normalize(settings.profiles, settings);
  if (!settings.profiles.some((p) => p.id === settings.activeProfile)) settings.activeProfile = settings.profiles[0].id;
  if (!/^\d{6}$/.test(settings.remote.pin)) settings.remote.pin = newPin();
  const port = Number(settings.remote.port);
  settings.remote.port = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULTS.remote.port;
  // Keep the new profile ids and PIN stable from the first start.
  if (!Array.isArray(saved.profiles) || !saved.profiles.length || saved.remote?.pin !== settings.remote.pin) {
    try {
      saveSettings();
    } catch (e) {
      log('could not save settings:', e.message);
    }
  }
  log('loaded settings from', settingsFile(), 'keys=', Object.keys(saved).length, 'saved.media=', saved.media, 'media=', settings.media);
}

function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

// ---------- state ----------

let win = null;
let bridge = null;
let sensors = null;
let tickTimer = null;
let status = { status: 'idle', detail: '', device: null };
let deviceMedia = [];
let lastFanPower = null;
let smoothTemp = null;
let haveTemp = false;
const stats = {
  cpu: { load: 0, temperature: 0, frequency: 0, power: 0 },
  gpu: { load: 0, temperature: 0, frequency: 0, power: 0 },
  memory: { load: 0, frequency: 0 },
  network: { down: 0, up: 0 }, // bytes per second
  disk: { load: 0 }, // C: drive, % used
  cooler: { fansSpeed: 0, pumpSpeed: 0 }
};

function setStatus(s, detail = '') {
  status = { status: s, detail, device: bridge?.device || null };
  win?.webContents.send('status', status);
  buildTrayMenu();
}

// ---------- screen config (Panorama SE / Panorama, 2240x1080) ----------

// Rotation is in degrees. Tested on a Panorama SE: media_rotation 180 turns the video upside down, but
// ui_rotation 180 leaves the stats text upright (90/270 turn both, sideways), and "mirror" is ignored.
const ROTATE_180 = 180;
const DEFAULT_POWERON = 'default_poweron.mp4.h264_2240x1080';
const DEFAULT_STANDBY = 'default_standby.mp4.h264_2240x1080';

// Idle video: on once Windows has seen no input for the chosen minutes (checked every second).
let idleVideoOn = false;
const idleVideoWanted = () => {
  const v = settings.idleVideo;
  return !!(v.enabled && v.media && powerMonitor.getSystemIdleTime() >= Math.max(1, Number(v.minutes) || 10) * 60);
};
function checkIdleVideo() {
  const want = idleVideoWanted();
  if (want === idleVideoOn) return;
  idleVideoOn = want;
  log(want ? `idle video: ${settings.idleVideo.media}` : 'idle video: back');
  if (bridge?.device && screenReady()) bridge.setUserConfig(userConfig());
}

function userConfig() {
  const idle = idleVideoOn && settings.idleVideo.media;
  const turn = settings.display.flip ? ROTATE_180 : 0; // video only (see ROTATE_180)
  return {
    poweronConfig: { mediaFile: settings.poweronMedia || DEFAULT_POWERON },
    standbyConfig: { enable: settings.standby, mediaFile: settings.standbyMedia || DEFAULT_STANDBY },
    workConfig: {
      mediaMode: idle ? 'MediaMode_Single' : settings.layout === 'dual' ? 'MediaMode_Dual' : settings.layout === 'kaleido' ? 'MediaMode_Kaleidoscope' : 'MediaMode_Single',
      singleModeMediaFile: idle || settings.media,
      dualModeLeftMediaFile: settings.splitLeft,
      dualModeRightMediaFile: settings.splitRight,
      // Kaleidoscope works with full-screen videos only (tested: half-size files show nothing).
      kaleidoscopeMediaFile: settings.media,
      kaleidoscopeSource: settings.kaleidoSource === 'right' ? 'KaleidoscopeSource_Right' : 'KaleidoscopeSource_Left',
      loopMode: 'LoopMode_Single'
    },
    displayConfig: {
      backlightBrightness: (sentBrightness = effectiveBrightness()),
      backlightEnable: settings.screenOn && sentBrightness > 0, // night mode at 0% turns the screen off
      mirror: false,
      uiRotation: 0,
      mediaRotation: turn
    }
  };
}

// ---------- stats overlay (layout and items live in overlay.js, shared with the preview) ----------

const overlayCtx = () => ({
  unit: settings.unit, customText: settings.customText, now: new Date(), nowPlaying, tempSteps, battery: batteryShown(), micMuted, banners: banners(),
  summary: summaryShown(), clock: settings.clockFormat, smart: settings.smartItems, formats: settings.numberFormats, fileText: fileTextState, ruleColors: ruleShown, download: downloadList[0] || null
});

// Big warnings drawn over everything: a stopped pump, a muted microphone.
function banners() {
  const out = [];
  if (alertState.pump.active) out.push({ text: 'PUMP STOPPED', placement: 'center', color: 0xd93636 });
  if (settings.mic.banner && micMuted === true) out.push({ text: 'MIC MUTED', placement: settings.mic.placement, color: 0xd93636 });
  if (notifShown) out.push({ text: notifShown.text, placement: settings.notifyBanner.placement, color: parseInt(String(settings.notifyBanner.color).slice(1), 16) || 0x2d6cdf, wide: true });
  const dl = settings.downloads;
  if (dl.enabled && downloadReady && Date.now() < downloadReady.until) out.push({ text: downloadReady.text, placement: dl.placement, color: 0x2e9e5b, wide: true });
  else if (dl.enabled && downloadList[0]) out.push({ key: 'download', text: downloadLine(), placement: dl.placement, color: parseInt(String(dl.color).slice(1), 16) || 0x2d6cdf, progress: downloadList[0].percent });
  return out;
}

// ---------- download progress (downloads.js) ----------

let downloadWatch = null;
let downloadList = []; // what's downloading now, biggest first
let downloadReady = null; // { text, until }: "<game> is ready to play" for a few seconds
let downloadReadyQueue = [];
const wantDownloads = () => (settings.downloads.enabled || overlayUses('Download Progress')) && !quitting;
function applyDownloads() {
  if (uiTest) return;
  if (wantDownloads() && (settings.downloads.steam || settings.downloads.windows)) {
    downloadWatch ||= new Downloads({ log, script: unpackedScript('downloads.ps1') });
    downloadWatch.start({ steam: settings.downloads.steam, windows: settings.downloads.windows });
  } else if (downloadWatch?.running) {
    downloadWatch.stop();
    downloadList = [];
  }
}
// Every second: the list, and a "ready to play" banner (and a green Lumina pulse) when a game finishes.
function updateDownloads() {
  if (downloadWatch?.running) downloadList = downloadWatch.list(stats.network?.down || 0);
  for (const name of downloadWatch?.takeFinished() || []) {
    log('downloads: finished', name);
    if (settings.downloads.done) downloadReadyQueue.push(`${String(name).slice(0, 40)} is ready to play`);
  }
  if ((!downloadReady || Date.now() >= downloadReady.until) && downloadReadyQueue.length) {
    downloadReady = { text: downloadReadyQueue.shift(), until: Date.now() + 8000 };
    if (settings.lumina.notifications) luminaFlash('#2e9e5b', 'pulse', 4);
  }
}
// "Downloading Enshrouded · 64% · 42 MB/s · 3 min left (+1 more)"
function downloadLine() {
  const d = downloadList[0];
  const name = d.name.length > 30 ? d.name.slice(0, 29) + '…' : d.name;
  const parts = [`Downloading ${name}`, `${d.percent}%`, speedText(d.speed), etaText(d.eta)].filter(Boolean);
  return parts.join(' · ') + (downloadList.length > 1 ? ` (+${downloadList.length - 1} more)` : '');
}

// Something drawn on the screen changed outside the per-second tick: re-send the layout if it needs it.
function overlayNow() {
  if (bridge?.device && currentLayoutKey() !== lastLayoutKey) appliers.overlay();
  win?.webContents.send('stats', liveStats());
}

// ---------- notification banner (notify.ps1) ----------
// Windows notifications from the chosen apps flash on the pump screen, one at a time, for a few seconds.

let notifProc = null;
let notifRetry = null;
let notifStatus = ''; // what Windows said about reading notifications: Allowed / Denied / Unspecified / Error
let notifQueue = [];
let notifShown = null;
let notifTimer = null;
function startNotify() {
  if (notifProc || quitting || uiTest) return;
  clearTimeout(notifRetry);
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', unpackedScript('notify.ps1'), '-ParentPid', String(process.pid)], { windowsHide: true });
  notifProc = p;
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const l of lines) {
      let o;
      try {
        o = JSON.parse(l);
      } catch {
        continue;
      }
      if (o.status) {
        if (o.status !== notifStatus) log('notifications:', o.status, o.error || '');
        notifStatus = o.status;
        rememberApps(o.apps || []);
        win?.webContents.send('stats', liveStats());
      } else onNotification(o);
    }
  });
  p.stderr.on('data', (d) => log('notify helper:', String(d).trim().slice(0, 300)));
  p.on('exit', (code) => {
    if (notifProc !== p) return;
    notifProc = null;
    // Not allowed: wait for the user to allow it (turning the banner off and on tries again).
    if (!quitting && notifStatus !== 'Denied') notifRetry = setTimeout(updateHelpers, 30000);
    if (code) log('notify helper exited', code);
  });
}
function stopNotify() {
  clearTimeout(notifRetry);
  const p = notifProc;
  notifProc = null;
  p?.kill();
  notifQueue = [];
}
// Apps seen sending notifications, for the list in the window.
function rememberApps(list) {
  const nb = settings.notifyBanner;
  const add = list.map((a) => String(a || '').trim().slice(0, 40)).filter((a) => a && !nb.known.includes(a));
  if (!add.length) return;
  settings.notifyBanner = { ...nb, known: [...nb.known, ...add].slice(-40) };
  saveSettings();
  win?.webContents.send('settings', settings);
}
function onNotification(n, test = false) {
  const app = String(n.app || '').trim();
  if (!app) return;
  rememberApps([app]);
  const o = settings.notifyBanner;
  if (!test && (!o.enabled || (!o.all && !o.apps.includes(app)))) return;
  const one = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  let text = `${app}: ${one(n.title) || 'New notification'}`;
  if (o.body && one(n.body)) text += ` - ${one(n.body)}`;
  const max = Overlay.charsFor(Overlay.W - 320, 54, Overlay.style(settings.overlayStyle).font) - 6;
  if (text.length > max) text = text.slice(0, max - 3).trimEnd() + '...';
  notifQueue = [...notifQueue, { text }].slice(-3);
  if (!notifShown) nextNotification();
}
function nextNotification() {
  clearTimeout(notifTimer);
  notifShown = notifQueue.shift() || null;
  overlayNow();
  if (notifShown && settings.lumina.notifications) luminaFlash(settings.notifyBanner.color, 'pulse', Math.min(4, Number(settings.notifyBanner.seconds) || 4));
  if (notifShown) notifTimer = setTimeout(nextNotification, Math.max(2, Math.min(30, Number(settings.notifyBanner.seconds) || 6)) * 1000);
}

// ---------- "File Text" item ----------
// The first line with text in settings.fileText.path, read every second while the item is on a page.

let fileTextState = null; // { title, text }
let fileTextBusy = false;
function readFileText() {
  const f = settings.fileText;
  if (!f.path || !overlayUses('File Text')) {
    fileTextState = null;
    return;
  }
  if (fileTextBusy) return;
  fileTextBusy = true;
  const title = String(f.title || '').trim().slice(0, 24) || path.basename(f.path).replace(/\.[^.]+$/, '').slice(0, 24);
  fs.promises
    .open(f.path, 'r')
    .then(async (h) => {
      try {
        const b = Buffer.alloc(4096);
        const { bytesRead } = await h.read(b, 0, b.length, 0);
        const raw = b.subarray(0, bytesRead);
        const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.subarray(2).toString('utf16le') : raw.toString('utf8').replace(/^\uFEFF/, '');
        const line = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).find(Boolean) || ' ';
        fileTextState = { title, text: line.slice(0, 32) };
      } finally {
        await h.close();
      }
    })
    .catch(() => (fileTextState = { title, text: '--' }))
    .finally(() => (fileTextBusy = false));
}

// ---------- colour rules ----------
// A rule's colour shows (or goes) only after the number has stayed past the limit for 2 seconds, so a
// number sitting right on the limit doesn't flick the colour (and re-send the layout) every second.

let ruleShown = {};
const rulePending = {};
function updateRuleColors() {
  const now = Overlay.ruleColors(overlaySettings(), overlayStats(), overlayCtx());
  const next = {};
  for (const [k, c] of Object.entries(now)) {
    if (!(k in ruleShown) || ruleShown[k] === c) {
      next[k] = c;
      delete rulePending[k];
      continue;
    }
    const p = rulePending[k];
    if (p && p.color === c && Date.now() - p.since >= 1500) {
      next[k] = c;
      delete rulePending[k];
    } else {
      if (!p || p.color !== c) rulePending[k] = { color: c, since: Date.now() };
      next[k] = ruleShown[k];
    }
  }
  for (const [k, c] of Object.entries(next)) {
    if (c !== null && c !== undefined && c !== ruleShown[k] && k in ruleShown && settings.lumina.rules) luminaFlash('#' + c.toString(16).padStart(6, '0'), 'pulse', 3);
  }
  ruleShown = next;
}

// ---------- Lumina (case lighting) ----------

let lumina = null;
let luminaStatus = { ok: null, error: '' }; // ok: true / false / null (not tried yet)
let luminaWait = 0; // after a failure, leave Lumina alone until then
let luminaAlertAt = 0;
let luminaFollowSent = '';
function luminaClient() {
  const o = settings.lumina;
  if (!o.enabled || !o.key) return null;
  if (!lumina || lumina.port !== o.port || lumina.key !== o.key) lumina = new LuminaClient({ port: o.port, key: o.key, log });
  return lumina;
}
function luminaCall(fn) {
  const c = luminaClient();
  if (!c || Date.now() < luminaWait) return Promise.resolve(null);
  return fn(c)
    .then((r) => {
      if (luminaStatus.ok !== true) luminaStatus = { ok: true, error: '' };
      return r;
    })
    .catch((e) => {
      const msg = e.code === 'auth' ? 'Lumina turned down the key. Make a new one in Lumina (Settings › Lumina API).'
        : e.code === 'readonly' ? 'That key is read-only. Make a control key in Lumina.'
        : e.code === 'offline' ? "Lumina isn't running, or its API is turned off." : e.message;
      if (luminaStatus.error !== msg) log('lumina:', msg);
      luminaStatus = { ok: false, error: msg };
      luminaWait = Date.now() + 15000;
      return null;
    });
}
const luminaFlash = (color, pattern, seconds) => luminaCall((c) => c.flash(color, pattern, seconds));
// The colour the lights follow: the video's, or the overlay's text colour.
function luminaFollowColor() {
  const f = settings.lumina.follow;
  if (f === 'video') return videoColor() || null;
  if (f === 'text') return normalHex(overlaySettings().textColor);
  return null;
}
const normalHex = (h) => (/^#[0-9a-f]{6}$/i.test(h || '') ? h.toLowerCase() : null);
// Every second: alert flashes (short, repeated, so they stop soon after the alert ends) and the follow colour.
function luminaTick() {
  const o = settings.lumina;
  if (!o.enabled || !o.key) return;
  const alerts = alertActive();
  if (o.alerts && alerts.length && Date.now() - luminaAlertAt >= 5000) {
    luminaAlertAt = Date.now();
    luminaFlash('#ff1e1e', alerts.includes('PUMP') ? 'strobe' : 'pulse', 5);
  }
  if (o.follow !== 'off') {
    const c = luminaFollowColor();
    const led = c && ledColor(c);
    if (led && led !== luminaFollowSent) {
      luminaFollowSent = led;
      luminaCall((cl) => cl.action({ type: 'color', hex: led })).then((r) => r === null && (luminaFollowSent = ''));
    }
  }
}
// Follow turned on: remember Lumina's profile. Turned off (or Lumina sync off): put that profile back.
async function luminaFollowChanged(before, after) {
  const was = before.enabled && before.follow !== 'off';
  const now = after.enabled && after.follow !== 'off';
  if (!was && now) {
    luminaFollowSent = '';
    const st = await luminaCall((c) => c.state());
    if (st?.profile?.id) {
      settings.lumina = { ...settings.lumina, restoreProfile: st.profile.id };
      saveSettings();
    }
  } else if (was && !now && before.restoreProfile) {
    lumina = new LuminaClient({ port: before.port, key: before.key, log });
    luminaWait = 0;
    await luminaCall((c) => c.action({ type: 'profile', id: before.restoreProfile }));
    lumina = null;
    settings.lumina = { ...settings.lumina, restoreProfile: '' };
    saveSettings();
  }
}

// ---------- text colour from the video ----------
// A readable colour in the video's main hue: light over dark videos, dark over bright ones. Worked out from
// the video's thumbnail and kept per thumbnail.

const videoColors = new Map();
const shownMediaFile = () => (settings.layout === 'dual' ? settings.splitLeft || settings.splitRight : settings.media);
function videoColor(fileName = shownMediaFile()) {
  const t = fileName && thumbFor(fileName);
  if (!t) return null;
  if (videoColors.has(t)) return videoColors.get(t);
  let c = null;
  try {
    const img = nativeImage.createFromPath(t);
    if (!img.isEmpty()) c = colorFromPixels(img.resize({ width: 64 }).toBitmap());
  } catch (e) {
    log('video colour failed:', e.message);
  }
  videoColors.set(t, c);
  return c;
}
// BGRA pixels -> '#rrggbb'.
function colorFromPixels(px) {
  const BINS = 24;
  const bins = new Array(BINS).fill(0);
  let lum = 0;
  let n = 0;
  for (let i = 0; i + 3 < px.length; i += 4) {
    const b = px[i] / 255;
    const g = px[i + 1] / 255;
    const r = px[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    n++;
    const sat = max ? (max - min) / max : 0;
    if (sat < 0.3 || max < 0.2) continue;
    const d = max - min;
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    bins[Math.floor(h / (360 / BINS)) % BINS] += sat * max;
  }
  if (!n) return null;
  const light = lum / n < 0.55; // a darker video gets light text
  const best = bins.indexOf(Math.max(...bins));
  if (bins[best] / n < 0.04) return light ? '#f2f2f2' : '#161616'; // hardly any colour in it
  return hslHex(((best + 0.5) * 360) / BINS, 0.85, light ? 0.78 : 0.24);
}
function hslHex(h, s, l) {
  const k = (m) => (m + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (m) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(m) - 3, 9 - k(m), 1))));
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// ---------- Now Playing helper ----------
// A small PowerShell script (src/nowplaying.ps1) reads Windows' media controls and prints a JSON line per second.
// It sits outside the app's archive (asarUnpack) so PowerShell can read it.

let nowPlaying = { playing: false, status: 'None' };
let npProc = null;
let npRetry = null;
const unpackedScript = (name) => path.join(__dirname, name).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const npScript = () => unpackedScript('nowplaying.ps1');

function startNowPlaying() {
  if (npProc || !settings.nowPlaying.enabled || quitting) return;
  clearTimeout(npRetry);
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', npScript()];
  npProc = spawn('powershell', args, { windowsHide: true });
  let buf = '';
  npProc.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const next = JSON.parse(line);
        if (next.error && next.error !== nowPlaying.error) log('now playing:', next.error);
        nowPlaying = next;
      } catch {
        /* ignore partial lines */
      }
    }
  });
  npProc.stderr.on('data', (d) => log('now playing helper:', String(d).trim().slice(0, 300)));
  npProc.on('exit', (code) => {
    npProc = null;
    nowPlaying = { playing: false, status: 'None' };
    if (settings.nowPlaying.enabled && !quitting) {
      log('now playing helper exited', code, '- restarting in 10 s');
      npRetry = setTimeout(startNowPlaying, 10000);
    }
  });
}

function stopNowPlaying() {
  clearTimeout(npRetry);
  const p = npProc;
  npProc = null;
  p?.kill();
  nowPlaying = { playing: false, status: 'None' };
}

function mediaCommand(cmd) {
  if (!['play-pause', 'next', 'previous'].includes(cmd)) return;
  spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', npScript(), '-Command', cmd], { windowsHide: true });
}

// During a temperature alert (with "red text" on) the overlay is drawn in red.
const ALERT_COLOR = '#ff4d4d';
// The page being shown (overlay pages), then red text during an alert (which also replaces the temperature colours).
function overlaySettings() {
  let s = peekPage !== null ? Overlay.pageSettings(settings, peekPage) : Overlay.withPage(settings, pageIndex);
  if (lockedNow()) {
    // Locked: just the time and date along the bottom.
    s = { ...s, overlay: ['Clock', 'Date'], overlayStyle: { ...Overlay.style(s.overlayStyle), preset: 'row' }, nowPlaying: { ...s.nowPlaying, enabled: false }, badges: { cpu: false, gpu: false } };
  }
  if (settings.textColorAuto) {
    const c = videoColor();
    if (c) s = { ...s, textColor: c };
  }
  return alertActive().length && settings.alerts.redText ? { ...s, textColor: ALERT_COLOR, tempColors: { enabled: false }, colorRules: [] } : s;
}

// ---------- overlay pages ----------

let pageIndex = 0;
let pageTimer = null;
function schedulePages() {
  clearInterval(pageTimer);
  pageTimer = null;
  const n = Overlay.pageCount(settings);
  if (pageIndex >= n) pageIndex = 0;
  if (n < 2) return;
  pageTimer = setInterval(() => {
    pageIndex = (pageIndex + 1) % Overlay.pageCount(settings);
    if (peekPage !== null) return;
    if (bridge?.device) appliers.overlay();
    win?.webContents.send('page', pageIndex);
  }, Overlay.pagesOptions(settings.overlayPages).seconds * 1000);
}

// ---------- peek (shortcut: show one stat page for a few seconds) ----------

let peekPage = null;
let peekTimer = null;
function peek() {
  clearTimeout(peekTimer);
  if (peekPage !== null) return endPeek(); // pressed again: back now
  const pages = Overlay.allPages(settings);
  let page = Math.max(0, Math.round(Number(settings.peek.page) || 0));
  if (page >= pages.length) page = pages.length > 1 ? 1 : 0;
  peekPage = page;
  log('peek: page', page + 1);
  if (bridge?.device) appliers.overlay();
  win?.webContents.send('page', peekPage);
  peekTimer = setTimeout(endPeek, Math.max(3, Math.min(60, Number(settings.peek.seconds) || 10)) * 1000);
}
function endPeek() {
  clearTimeout(peekTimer);
  peekPage = null;
  if (bridge?.device) appliers.overlay();
  win?.webContents.send('page', pageIndex);
}

// ---------- temperature colour steps ----------
// The colour moves to a new step only once the temperature is clearly past it, so it doesn't flicker
// between two steps (each change re-sends the overlay layout).

const tempSteps = { cpu: null, gpu: null };
function updateTempSteps() {
  const o = Overlay.tempOptions(settings.tempColors);
  const lo = Number(o.low) || 0;
  const hi = Math.max(lo + 1, Number(o.high) || 0);
  for (const k of ['cpu', 'gpu']) {
    const p = Math.max(0, Math.min(Overlay.TEMP_STEPS, ((Number(stats[k].temperature) || 0) - lo) / (hi - lo) * Overlay.TEMP_STEPS));
    if (tempSteps[k] === null || Math.abs(p - tempSteps[k]) > 0.75) tempSteps[k] = Math.round(p);
  }
}

// ---------- locked PC ----------

let locked = false;
const lockedNow = () => locked && settings.lock.enabled;
function onLockChange(isLocked) {
  if (locked === isLocked) return;
  locked = isLocked;
  log(isLocked ? 'windows locked' : 'windows unlocked');
  if (!settings.lock.enabled || !bridge?.device) return;
  appliers.overlay();
  if (screenReady()) bridge.setUserConfig(userConfig());
  buildTrayMenu();
}

// ---------- microphone mute (mic.ps1) ----------

let micMuted = null; // true / false, null = unknown or no microphone
let micProc = null;
let micRetry = null;
function startMic() {
  if (micProc || quitting || uiTest) return;
  clearTimeout(micRetry);
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', unpackedScript('mic.ps1'), '-ParentPid', String(process.pid)], { windowsHide: true });
  micProc = p;
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const l of lines) {
      const v = l.trim();
      if (!/^-?\d$/.test(v)) continue;
      const next = v === '1' ? true : v === '0' ? false : null;
      if (next !== micMuted) {
        micMuted = next;
        win?.webContents.send('stats', liveStats());
        if (bridge?.device && settings.mic.banner) {
          const key = currentLayoutKey();
          if (key !== lastLayoutKey) appliers.overlay(); // banner on/off right away
        }
      }
    }
  });
  p.on('exit', () => {
    if (micProc !== p) return;
    micProc = null;
    micMuted = null;
    if (!quitting) micRetry = setTimeout(updateHelpers, 10000);
  });
}
function stopMic() {
  clearTimeout(micRetry);
  const p = micProc;
  micProc = null;
  micMuted = null;
  p?.kill();
}

// ---------- uptime and game time ----------
// A "game" is a program on any profile's list that's running, or else the program the FPS counter measures.

let game = null; // { app, since, lastSeen }
let gameTimer = null;
async function checkGame() {
  let app = null;
  const apps = new Set(settings.profiles.flatMap((p) => p.apps));
  if (apps.size) {
    const running = await Profiles.runningPrograms();
    if (running) app = [...apps].find((a) => running.has(a))?.replace(/\.exe$/i, '') || null;
  }
  app ||= fpsInfo()?.app || null;
  const now = Date.now();
  if (app) {
    if (!game || game.app !== app) game = { app, since: now };
    game.lastSeen = now;
  } else if (game && now - game.lastSeen > 15000) game = null;
}
const gameInfo = () => {
  if (uiTest && overlayUses('Game Time')) return { app: 'cs2', seconds: 4980 };
  return game ? { app: game.app, seconds: (Date.now() - game.since) / 1000 } : null;
};

// ---------- game summary ----------
// While a game runs: its frame times (from the FPS counter) and the hottest CPU/GPU readings. When it closes,
// sessions of a few minutes or more get a summary card on the pump screen and a line in games.csv.

// Programs the FPS counter sees that aren't games.
const NOT_GAMES = /^(chrome|msedge|firefox|opera|brave|vivaldi|discord|spotify|steam|steamwebhelper|epicgameslauncher|battle\.net|code|devenv|explorer|teams|ms-teams|slack|obs64|obs|vlc|mpc-hc64|wallpaper(32|64)|lively|photoshop|premiere|afterfx|blender|resolve|frosted-aio|electron|applicationframehost|systemsettings|nvcontainer|nvidia app|radeonsoftware)$/i;
const FRAME_BINS = 2001; // frame times in 0.1 ms steps up to 200 ms
let session = null; // { app, start, lastSeen, fpsSum, fpsN, hist, cpuMax, gpuMax }
let summary = null; // { id, app, seconds, avgFps, lowFps, cpuMax, gpuMax, ended }
let summaryTimer = null;

function trackSession() {
  const g = game;
  if (!settings.gameSummary.enabled || !g || NOT_GAMES.test(g.app)) {
    if (session) endSession();
    return;
  }
  if (session && session.app !== g.app) endSession();
  session ||= { app: g.app, start: g.since, lastSeen: g.lastSeen, fpsSum: 0, fpsN: 0, hist: new Uint32Array(FRAME_BINS), cpuMax: null, gpuMax: null };
  session.lastSeen = g.lastSeen;
  const peak = (a, b) => (Number.isFinite(b) && b > 0 ? Math.max(a ?? b, b) : a);
  session.cpuMax = peak(session.cpuMax, stats.cpu?.temperature);
  session.gpuMax = peak(session.gpuMax, stats.gpu?.temperature);
}
function onFrames(app, list, fps) {
  if (!session || app.toLowerCase() !== session.app.toLowerCase()) return;
  session.fpsSum += fps;
  session.fpsN++;
  for (const ms of list) session.hist[Math.min(FRAME_BINS - 1, Math.round(ms * 10))]++;
}
// "1% low": the frame rate the slowest 1% of frames ran at (their shortest frame time).
function lowFps(hist) {
  let total = 0;
  for (const n of hist) total += n;
  if (total < 200) return null;
  let acc = 0;
  for (let b = hist.length - 1; b > 0; b--) {
    acc += hist[b];
    if (acc >= total * 0.01) return 1000 / (b / 10);
  }
  return null;
}
function endSession() {
  const s = session;
  session = null;
  if (!s) return;
  const seconds = Math.max(0, (s.lastSeen - s.start) / 1000);
  if (seconds < settings.gameSummary.minMinutes * 60) return;
  const sum = {
    id: Date.now(), app: s.app, seconds, ended: Date.now(),
    avgFps: s.fpsN >= 30 ? s.fpsSum / s.fpsN : null, lowFps: lowFps(s.hist), cpuMax: s.cpuMax, gpuMax: s.gpuMax
  };
  log('game summary:', JSON.stringify({ ...sum, seconds: Math.round(seconds) }));
  saveGame(sum);
  showSummary(sum);
}
function showSummary(sum) {
  summary = sum;
  clearTimeout(summaryTimer);
  summaryTimer = setTimeout(() => {
    summary = null;
    if (bridge?.device) appliers.overlay();
  }, Math.max(5, Number(settings.gameSummary.seconds) || 30) * 1000);
  if (bridge?.device) appliers.overlay();
}
const summaryShown = () => (summary && !lockedNow() ? summary : null);

// games.csv in the History folder: one line per session.
const GAME_COLUMNS = ['ended', 'game', 'minutes', 'avg_fps', 'low_1pct_fps', 'cpu_peak_c', 'gpu_peak_c'];
const gamesFile = () => path.join(historyDir(), 'games.csv');
function saveGame(sum) {
  try {
    fs.mkdirSync(historyDir(), { recursive: true });
    const file = gamesFile();
    const r = (n, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : '');
    const d = new Date(sum.ended);
    const pad = (n) => String(n).padStart(2, '0');
    const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const row = [when, `"${String(sum.app).replace(/"/g, "'")}"`, r(sum.seconds / 60, 1), r(sum.avgFps), r(sum.lowFps), r(sum.cpuMax), r(sum.gpuMax)].join(',');
    if (!fs.existsSync(file)) fs.writeFileSync(file, GAME_COLUMNS.join(',') + '\r\n');
    fs.appendFileSync(file, row + '\r\n');
    win?.webContents.send('games', readGames());
  } catch (e) {
    log('games.csv:', e.message);
  }
}
/** Newest first: [{ ended, game, minutes, avgFps, lowFps, cpuMax, gpuMax }] */
function readGames(max = 100) {
  try {
    const lines = fs.readFileSync(gamesFile(), 'utf8').split(/\r?\n/).slice(1).filter(Boolean);
    const num = (v) => (v === '' || v === undefined ? null : Number(v));
    return lines.slice(-max).reverse().map((l) => {
      const m = l.match(/^([^,]*),"([^"]*)",([^,]*),([^,]*),([^,]*),([^,]*),([^,]*)$/);
      return m && { ended: m[1], game: m[2], minutes: num(m[3]), avgFps: num(m[4]), lowFps: num(m[5]), cpuMax: num(m[6]), gpuMax: num(m[7]) };
    }).filter(Boolean);
  } catch {
    return [];
  }
}

// ---------- drive health (drives.js) ----------

let driveList = null; // last result, null = not checked yet
let driveChecked = 0;
let driveTimer = null;
let driveBusy = null;

async function runDriveCheck() {
  if (driveBusy) return driveBusy;
  driveBusy = (async () => {
    const list = uiTest
      ? [
          { id: 'A1', name: 'KINGSTON SNV3S2000G', media: 'SSD', bus: 'NVMe', health: 'Healthy', status: 'OK', wear: 3, temp: 41, readErrors: 0, writeErrors: 0, hours: 2210, problems: [] },
          { id: 'B2', name: 'ST4000LM024-2AN17V', media: 'HDD', bus: 'SATA', health: process.env.FROSTED_DRIVE ? 'Warning' : 'Healthy', status: 'OK', wear: null, temp: 36, readErrors: process.env.FROSTED_DRIVE ? 4 : 0, writeErrors: 0, hours: 18800, problems: process.env.FROSTED_DRIVE ? ['Windows reports its health as "Warning"', '4 uncorrected read/write errors'] : [] }
        ]
      : await checkDrives();
    driveChecked = Date.now();
    if (!list) {
      log('drive health: check failed');
      return driveList;
    }
    driveList = list;
    const bad = list.filter((d) => d.problems.length);
    if (bad.length) log('drive health:', bad.map((d) => `${d.name}: ${d.problems.join('; ')}`));
    // Notify once a day per drive and problem.
    const warned = { ...(settings.drives.warned || {}) };
    let changed = false;
    for (const d of bad) {
      const key = `${d.id}|${d.problems.join('|')}`;
      if (Date.now() - (warned[key] || 0) < 24 * 3600 * 1000) continue;
      warned[key] = Date.now();
      changed = true;
      toast(`Drive problem: ${d.name}`, `${d.problems.join('. ')}. Back up anything important on it soon.`);
    }
    if (changed) {
      settings.drives = { ...settings.drives, warned };
      saveSettings();
    }
    win?.webContents.send('drives', { list: driveList, checked: driveChecked });
    return driveList;
  })().finally(() => (driveBusy = null));
  return driveBusy;
}

function scheduleDriveChecks() {
  clearTimeout(driveTimer);
  clearInterval(driveTimer);
  driveTimer = null;
  if (!settings.drives.enabled) return;
  driveTimer = setTimeout(() => {
    runDriveCheck();
    driveTimer = setInterval(runDriveCheck, 6 * 3600 * 1000);
  }, uiTest ? 2000 : 2 * 60 * 1000);
}

// ---------- streaming stats (stream.js) ----------

let streamInfo = null;
let streamTimer = null;
let streamKey = '';
async function refreshStream() {
  const st = settings.stream;
  if (uiTest) {
    streamInfo = st.platform === 'youtube' ? { platform: 'youtube', channel: st.channel || '@you', followers: 48200 } : { platform: 'twitch', channel: st.channel || 'you', live: true, viewers: 128, followers: 5321, uptime: '1 hour, 4 minutes' };
    return;
  }
  try {
    streamInfo = await fetchStream(st);
  } catch (e) {
    streamInfo = { platform: st.platform, channel: st.channel, error: String(e.message || e).slice(0, 120) };
  }
  if (streamInfo.error) log('stream stats:', streamInfo.error);
}
function scheduleStream() {
  const st = settings.stream;
  const want = overlayUses('Viewers', 'Followers') && !!String(st.channel || '').trim() && !quitting;
  const key = want ? JSON.stringify(st) : '';
  if (key === streamKey) return;
  streamKey = key;
  clearInterval(streamTimer);
  streamTimer = null;
  streamInfo = null;
  if (!want) return;
  refreshStream();
  // YouTube's free quota is per day: subscribers every 5 minutes is plenty.
  streamTimer = setInterval(refreshStream, (st.platform === 'youtube' ? 300 : 60) * 1000);
}

// ---------- any-sensor items ----------

function fmtSensor(type, v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return { value: '--', unit: '' };
  const n = Number(v);
  const r = (d) => (Math.round(n * 10 ** d) / 10 ** d).toFixed(d);
  switch (type) {
    case 'Temperature': return settings.unit === 'Fahrenheit' ? { value: String(Math.round(n * 1.8 + 32)), unit: '°F' } : { value: String(Math.round(n)), unit: '°C' };
    case 'Fan': return { value: String(Math.round(n)), unit: 'RPM' };
    case 'Voltage': return { value: r(n < 10 ? 3 : 2), unit: 'V' };
    case 'Current': return { value: r(1), unit: 'A' };
    case 'Power': return { value: String(Math.round(n)), unit: 'W' };
    case 'Clock': return { value: String(Math.round(n)), unit: 'MHz' };
    case 'Load': case 'Control': case 'Level': case 'Humidity': return { value: String(Math.round(n)), unit: '%' };
    case 'Data': return { value: r(n < 100 ? 1 : 0), unit: 'GB' };
    case 'SmallData': return { value: String(Math.round(n)), unit: 'MB' };
    case 'Throughput': return n >= 1048576 ? { value: (n / 1048576).toFixed(1), unit: 'MB/s' } : { value: String(Math.round(n / 1024)), unit: 'KB/s' };
    case 'Flow': return { value: String(Math.round(n)), unit: 'L/h' };
    case 'Frequency': return { value: String(Math.round(n)), unit: 'Hz' };
    case 'Noise': return { value: String(Math.round(n)), unit: 'dBA' };
    case 'Energy': return { value: String(Math.round(n)), unit: 'mWh' };
    default: return { value: r(n < 10 ? 2 : 0), unit: '' };
  }
}
const customSensors = () =>
  settings.sensorItems.map((it) => {
    if (!it.id) return null;
    const raw = uiTest ? 41.5 : stats.x?.[it.id];
    return { title: it.label || 'Sensor', ...fmtSensor(it.type, raw) };
  });
const watchSensors = () => sensors?.watch?.(settings.sensorItems.map((it) => it.id).filter(Boolean));

// Programs/devices the overlay needs right now (any page).
// Smart items count as both of their stats.
const overlayUses = (...names) => Overlay.allPages(settings).some((page) => names.some((n) => Overlay.usedNames(page, settings.smartItems).has(n)));

// ---------- FPS counter and battery levels (fps.js) ----------
// Only run while an overlay page shows them (or the window asks for the device list).

let fpsMeter = null;
let batteries = []; // [{ name, level }]
let batteryTimer = null;
let batteryChecked = 0;

function refreshBatteries() {
  batteryChecked = Date.now();
  if (uiTest) {
    batteries = [{ name: 'Xbox Wireless Controller', level: 64 }, { name: 'WH-1000XM5', level: 35 }];
    return Promise.resolve(batteries);
  }
  return batteryLevels().then((list) => {
    batteries = list;
    return list;
  });
}

/** The battery the overlay shows: the chosen device, else the one with the lowest charge. */
function batteryShown() {
  if (!batteries.length) return null;
  return batteries.find((b) => b.name === settings.battery?.device) || [...batteries].sort((a, b) => a.level - b.level)[0];
}

function updateHelpers() {
  const wantFps = (overlayUses('FPS', 'Frame Time') || settings.gameSummary.enabled) && !quitting;
  if (wantFps && !uiTest) {
    fpsMeter ||= new FpsMeter({ dir: vendorDir('presentmon'), script: unpackedScript('fps-foreground.ps1'), log });
    fpsMeter.onFrames = onFrames;
    if (!fpsMeter.running) log('fps: starting PresentMon');
    fpsMeter.start();
  } else if (fpsMeter?.running) {
    log('fps: stopping PresentMon');
    fpsMeter.stop();
  }
  if ((settings.mic.banner || overlayUses('Microphone')) && !quitting) startMic();
  else stopMic();
  if (settings.notifyBanner.enabled && !quitting) startNotify();
  else stopNotify();
  applyDownloads();
  readFileText();
  const smartGame = Overlay.allPages(settings).some((page) => Overlay.SMART_NAMES.some((n, k) => page.includes(n) && settings.smartItems[k]?.when === 'game'));
  const wantGame = (overlayUses('Game Time') || settings.gameSummary.enabled || smartGame) && !quitting;
  if (wantGame && !gameTimer) {
    checkGame();
    gameTimer = setInterval(checkGame, 4000);
  } else if (!wantGame && gameTimer) {
    clearInterval(gameTimer);
    gameTimer = null;
    game = null;
    session = null;
  }
  watchSensors();
  scheduleStream();
  const wantBattery = overlayUses('Battery') && !quitting;
  if (wantBattery && !batteryTimer) {
    refreshBatteries();
    batteryTimer = setInterval(refreshBatteries, 60 * 1000);
  } else if (!wantBattery && batteryTimer) {
    clearInterval(batteryTimer);
    batteryTimer = null;
  }
}

// Anything that can change which items the overlay shows.
function overlayChanged() {
  tempSteps.cpu = tempSteps.gpu = null; // limits may have changed: recolour now
  updateTempSteps();
  schedulePages();
  updateHelpers();
}

const fpsInfo = () => {
  if (uiTest) return overlayUses('FPS', 'Frame Time') ? { fps: 141 + Math.round(Math.random() * 6), frameTime: 7, app: 'cs2' } : null;
  return fpsMeter?.current || null;
};

function runConfig() {
  const labelGroups = Overlay.groups(overlaySettings(), overlayStats(), overlayCtx());
  labelGroups.push(...badgeGroups());
  return { labelGroups };
}

const overlayStats = () => ({ ...stats, fanPower: lastFanPower ?? 0, fps: fpsInfo(), custom: customSensors(), uptime: require('os').uptime(), game: gameInfo(), stream: streamInfo });

// ---------- CPU / GPU badges ----------
// The hardware-name pills KANALI drew at the top of the screen: white text on a horizontal gradient in
// the brand's colors, CPU top-left (group 300), GPU top-right (group 400). Values copied from KANALI 2.6.0.

const BRAND_COLORS = {
  intel: { backgroundColor: 26805, gradientColor: 5664152 },
  amd: { backgroundColor: 11087660, gradientColor: 13328950 },
  nvidia: { backgroundColor: 6461952, gradientColor: 7973713 }
};
const NEUTRAL_BADGE = { backgroundColor: 0x2b2f36, gradientColor: 0x4a505a }; // any other brand

let hwNames = { cpu: '', gpu: '' };

function brandOf(name) {
  const n = String(name).toLowerCase();
  if (n.includes('intel')) return 'intel';
  if (n.includes('nvidia') || n.includes('geforce')) return 'nvidia';
  if (n.includes('amd') || n.includes('radeon') || n.includes('ryzen')) return 'amd';
  return null;
}

function badgeLabel(labelId, name) {
  const colors = BRAND_COLORS[brandOf(name)] || NEUTRAL_BADGE;
  return {
    labelId,
    text: `  ${name}  `,
    background: 'BackGround_GardientHorizontal', // TRYX's spelling
    ...colors,
    textSize: 30,
    textColor: 14474460,
    gapLeft: 0,
    textFont: 'roboto-regular'
  };
}

function badgeGroups() {
  const groups = [];
  const b = overlaySettings().badges || {};
  if (b.cpu && hwNames.cpu) {
    groups.push({ groupId: 300, groupX: 70, groupY: 70, groupWidth: 1000, textAlign: 'Left', lineGap: 1, labels: [badgeLabel(301, hwNames.cpu)] });
  }
  if (b.gpu && hwNames.gpu) {
    groups.push({ groupId: 400, groupX: 1180, groupY: 70, groupWidth: 1000, textAlign: 'Right', lineGap: 1, labels: [badgeLabel(402, hwNames.gpu)] });
  }
  return groups;
}

// CPU from Windows' processor name; GPU from the video adapters, preferring a discrete card.
function detectHardwareNames() {
  const cpu = (require('os').cpus()[0]?.model || '').replace(/\s+/g, ' ').trim();
  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Name'],
      { windowsHide: true },
      (err, out) => {
        const gpus = err ? [] : String(out).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        const discrete = gpus.find((g) => /nvidia|geforce|radeon rx|radeon pro|arc a|arc b/i.test(g));
        resolve({ cpu, gpu: discrete || gpus.find((g) => !/basic display|virtual|remote/i.test(g)) || '' });
      }
    );
  });
}

const labelUpdates = () => Overlay.updates(overlaySettings(), overlayStats(), overlayCtx());
const currentLayoutKey = () => {
  const s = overlaySettings();
  return Overlay.layoutKey(s, overlayCtx(), overlayStats()) + s.textColor; // the colour can change on its own (matching the video)
};

// ---------- fan ----------

function curveAt(points, t) {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i];
    const [t0, v0] = points[i - 1];
    if (t <= t1) return Math.round(v0 + ((t - t0) / Math.max(1, t1 - t0)) * (v1 - v0));
  }
  return points[points.length - 1][1];
}

function applyFan(force = false) {
  if (!bridge?.device || fanTuner?.active) return; // the tuner drives the fans while it runs
  let p;
  if (fanBoost || (settings.alerts.fanBoost && alertActive().length)) {
    p = 100; // fan boost (hotkey/tray/phone) or a temperature alert
  } else if (settings.fan.mode === 'Fixed Mode') {
    p = settings.fan.fixedMode;
  } else {
    // No reading yet: leave the cooler on whatever it was doing rather than drive it from 0 °C.
    if (!haveTemp) return;
    // Smooth CPU temperature (it spikes by several degrees from second to second).
    const raw = stats.cpu.temperature;
    smoothTemp = smoothTemp === null ? raw : smoothTemp * 0.8 + raw * 0.2;
    p = curveAt(settings.fan.smartMode, smoothTemp);
    // Only slow down once it's 3 °C cooler than needed for the current speed, so fans don't flutter.
    if (lastFanPower !== null && p < lastFanPower) p = Math.min(lastFanPower, curveAt(settings.fan.smartMode, smoothTemp + 3));
  }
  p = Math.max(0, Math.min(100, Math.round(p)));
  if (force || p !== lastFanPower) {
    bridge.setFanPower(p);
    lastFanPower = p;
  }
}

// ---------- automatic fan-curve tuning (fantune.js) ----------

let fanTuner = null;

function startFanTune(opts) {
  if (fanTuner?.active) return fanTuner.state;
  if (!uiTest && !bridge?.device) throw new Error('Connect the cooler first.');
  if (!uiTest && !haveTemp) throw new Error('No CPU temperature reading yet (is PawnIO installed?).');
  fanTuner = new FanTuner({
    setFan: (p) => {
      bridge?.device && bridge.setFanPower(p);
      lastFanPower = p;
    },
    getTemp: () => stats.cpu.temperature,
    log,
    timing: uiTest ? { idle: 3, min: 4, max: 8, window: 3 } : undefined,
    onUpdate: (state, final) => {
      win?.webContents.send('fantune', state);
      if (final) applyFan(true); // back to the user's own curve
    }
  });
  return fanTuner.start(opts);
}

// ---------- device push ----------

// Only send screen settings once there's something to show, so we never blank or confuse the cooler.
const screenReady = () => (settings.layout === 'dual' ? !!(settings.splitLeft || settings.splitRight) : !!settings.media);

const appliers = {
  screen: () => screenReady() && bridge.setUserConfig(userConfig()),
  overlay: () => {
    lastLayoutKey = currentLayoutKey();
    bridge.setRunConfig(runConfig());
  },
  fan: () => applyFan(true),
  unit: () => bridge.setRunConfig(runConfig()),
  mic: () => appliers.overlay(),
  display: () => screenReady() && bridge.setUserConfig(userConfig()),
  idleVideo: () => {
    idleVideoOn = idleVideoWanted();
    if (screenReady()) bridge.setUserConfig(userConfig());
  },
  lock: () => {
    if (!locked) return;
    appliers.overlay();
    if (screenReady()) bridge.setUserConfig(userConfig());
  }
};

// Turning Now Playing on/off starts/stops the helper; any of its options can change the layout.
function applyNowPlayingSetting() {
  settings.nowPlaying.enabled ? startNowPlaying() : stopNowPlaying();
  if (bridge?.device) appliers.overlay();
}

function pushAll() {
  const sent = screenReady() ? bridge.setUserConfig(userConfig()) : 'skipped (nothing chosen yet)';
  log('pushAll layout=', settings.layout, 'media=', settings.media, 'left=', settings.splitLeft, 'right=', settings.splitRight, 'sent=', sent);
  setTimeout(() => bridge?.setRunConfig(runConfig()), 300);
  setTimeout(() => applyFan(true), 500);
  bridge.requestFileList();
}

// ---------- loop ----------

let busy = false;
let loggedRaw = false;
let lastDiskCheck = 0;
let history = null;

async function tick() {
  if (busy) return;
  busy = true;
  try {
    if (sensors) {
      const { raw, ...r } = await sensors.read();
      Object.assign(stats, r);
      if (r.cpu.temperature > 0) haveTemp = true;
      if (!loggedRaw && raw) {
        loggedRaw = true;
        log('sensor sample (raw keys and values):', raw);
      }
    }
  } catch {
    /* skip this tick */
  }
  busy = false;
  readFileText();
  updateDownloads();
  if (Date.now() - lastDiskCheck > 30000) {
    lastDiskCheck = Date.now();
    fs.promises
      .statfs('C:\\')
      .then((s) => (stats.disk = { load: Math.round((1 - s.bavail / s.blocks) * 100) }))
      .catch(() => {});
  }
  if (bridge?.device) {
    // Now Playing appearing/disappearing changes the layout (bar, compact rows): re-send it. Otherwise just text.
    updateTempSteps();
    updateRuleColors();
    const key = currentLayoutKey();
    if (key !== lastLayoutKey) {
      lastLayoutKey = key;
      bridge.setRunConfig(runConfig());
    } else {
      bridge.updateLabels(labelUpdates());
    }
    bridge.requestCoolerStatus();
  }
  checkAlerts();
  luminaTick();
  trackSession();
  if (bridge?.device) {
    applyFan();
    applyNight();
    checkIdleVideo();
  }
  if (settings.history.enabled && haveTemp) {
    history ||= new StatsHistory(historyDir());
    history.record(stats, lastFanPower, settings.history.interval);
    const removed = history.prune(settings.history.keepDays);
    if (removed.length) log('history: removed old days', removed);
  }
  win?.webContents.send('stats', liveStats());
}

const liveStats = () => ({
  ...stats, fanPower: lastFanPower, night: nightState(), nowPlaying, alerts: alertActive(), fanBoost,
  micMuted, locked: lockedNow(), stream: streamInfo, summary: summaryShown(), game: gameInfo(), uptime: require('os').uptime(), custom: customSensors(), banners: banners(),
  peeking: peekPage !== null, lumina: luminaStatus, fileText: fileTextState, notifyStatus: notifStatus, downloads: downloadList, autoTextColor: settings.textColorAuto ? videoColor() : null, ruleColors: ruleShown,
  fps: fpsInfo(), fpsError: fpsMeter?.running ? fpsMeter.error : '', batteries, battery: batteryShown(), page: peekPage ?? pageIndex, tempSteps, fanTune: fanTuner?.state || null
});

let lastLayoutKey = null;

// ---------- temperature alerts ----------
// A sensor is "in alert" after settings.alerts.seconds at or over its limit, and leaves it 5 °C below.
// While any alert is on: a Windows notification (at most every 5 minutes per sensor), fans at 100% and
// red overlay text, each optional.

const alertState = { cpu: { over: 0, active: false, notified: 0 }, gpu: { over: 0, active: false, notified: 0 }, pump: { over: 0, hot: 0, zero: 0, byHeat: false, active: false, notified: 0, seen: false } };
const alertActive = () => Object.keys(alertState).filter((k) => alertState[k].active).map((k) => k.toUpperCase());

function checkAlerts() {
  const a = settings.alerts;
  const before = alertActive().join();
  for (const kind of ['cpu', 'gpu']) {
    const s = alertState[kind];
    const limit = Number(a[kind]) || 0;
    const t = stats[kind].temperature;
    if (!a.enabled || !limit || !haveTemp || !(t > 0)) {
      s.over = 0;
      s.active = false;
      continue;
    }
    s.over = t >= limit ? s.over + 1 : 0;
    if (!s.active && s.over >= Math.max(1, a.seconds)) {
      s.active = true;
      log(`alert: ${kind} at ${t} °C (limit ${limit})`);
      if (a.notify && Date.now() - s.notified > 5 * 60 * 1000) {
        s.notified = Date.now();
        const shown = settings.unit === 'Fahrenheit' ? `${Math.round(t * 1.8 + 32)} °F` : `${Math.round(t)} °C`;
        toast(`${kind.toUpperCase()} is at ${shown}`, `That's over your ${kind.toUpperCase()} alert limit.${a.fanBoost ? ' Fans are at full speed until it cools down.' : ''}`);
      }
    } else if (s.active && t < limit - 5) {
      s.active = false;
      log(`alert: ${kind} back to ${t} °C`);
    }
  }
  checkPump(a);
  if (alertActive().join() !== before && bridge?.device) {
    appliers.overlay(); // red text on/off
    applyFan(true);
  }
}

// The pump: only once it has been seen running normally on this connection (so a cooler that doesn't report
// pump speed never warns). Two ways to warn:
//  - a real reading under pumpMin RPM for 10 s in a row. Clears 300 RPM above the limit.
//  - 0 RPM. The cooler sends the same 0 when it leaves the speed out (seen on a Panorama under load), so on its
//    own it means nothing: the CPU must also stay at PUMP_HOT for 20 s, as it does without a pump.
const PUMP_HOT = 90;
const PUMP_COOL = 75; // a 0 RPM warning clears here: a CPU that cools down has a working pump
function checkPump(a) {
  const s = alertState.pump;
  const rpm = Number(stats.cooler.pumpSpeed) || 0;
  const cpu = haveTemp ? Number(stats.cpu.temperature) || 0 : 0;
  const limit = Math.max(100, Number(a.pumpMin) || 500);
  const live = bridge?.device || uiTest;
  if (!a.enabled || !a.pump || !live) {
    s.over = s.hot = s.zero = 0;
    s.active = false;
    if (!live) s.seen = false;
    return;
  }
  if (rpm >= limit + 500) s.seen = true;
  if (!s.seen) return;
  if (rpm > 0 && s.zero >= 10) log(`pump speed is back: ${rpm} RPM after ${s.zero} s of 0`);
  s.zero = rpm === 0 ? s.zero + 1 : 0;
  if (s.zero === 10) log(`pump speed reads 0 RPM (CPU ${cpu} °C, fans ${stats.cooler.fansSpeed} RPM): warning only if the CPU stays hot`);
  s.over = rpm > 0 && rpm < limit ? s.over + 1 : 0;
  s.hot = rpm === 0 && cpu >= PUMP_HOT ? s.hot + 1 : 0;
  if (!s.active && (s.over >= 10 || s.hot >= 20)) {
    s.active = true;
    s.byHeat = s.over < 10;
    log(`alert: pump at ${rpm} RPM (limit ${limit}), CPU ${cpu} °C`);
    if (a.notify && Date.now() - s.notified > 5 * 60 * 1000) {
      s.notified = Date.now();
      toast('The pump has stopped', `Pump speed is ${rpm} RPM. Check the pump's cable to the motherboard or cooler hub. Save your work: without the pump the CPU heats up fast.`);
    }
  } else if (s.active && (rpm >= limit + 300 || (s.byHeat && cpu > 0 && cpu <= PUMP_COOL))) {
    s.active = false;
    log(`alert: pump back to ${rpm} RPM, CPU ${cpu} °C`);
  }
}

function toast(title, body, { silent = false } = {}) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent, icon: path.join(__dirname, 'assets', 'icon-256.png') });
    n.on('click', showWindow);
    n.show();
  } catch (e) {
    log('notification failed:', e.message);
  }
}

const historyDir = () => path.join(app.getPath('documents'), 'Frosted-AIO', 'History');

// History used to live in Documents\My Kanali; rename that folder once so nothing is lost.
function migrateHistoryFolder() {
  if (uiTest) return;
  const oldDir = path.join(app.getPath('documents'), 'My Kanali');
  const newDir = path.join(app.getPath('documents'), 'Frosted-AIO');
  if (!fs.existsSync(oldDir) || fs.existsSync(newDir)) return;
  try {
    fs.renameSync(oldDir, newDir);
    log('moved history from', oldDir, 'to', newDir);
  } catch (e) {
    log('could not move history folder:', e.message);
  }
}

// ---------- night mode ----------
// Lowers the pump screen's brightness on a schedule and/or after the PC has been idle for a while.
// Your normal brightness setting is untouched; it comes back by itself when night mode ends.

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || '0:0').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

// Night mode toggled by hotkey, tray or phone: 'on' forces it on, 'off' cancels it until the schedule/idle
// rule that turned it on ends, null follows the rules.
let nightOverride = null;
let fanBoost = false;

function nightState() {
  const base = nightRules();
  if (nightOverride === 'off') {
    if (!base.active) nightOverride = null;
    else return { active: false, reasons: [], overridden: true, brightness: settings.brightness };
  }
  if (nightOverride === 'on') {
    const brightness = Math.min(base.brightness, settings.night.brightness, settings.brightness);
    return { active: true, reasons: [...base.reasons, 'manual'], brightness };
  }
  return base;
}

function nightRules() {
  const n = settings.night;
  const reasons = [];
  let level = Infinity;
  if (n.schedule) {
    const now = new Date();
    const t = now.getHours() * 60 + now.getMinutes();
    const a = toMinutes(n.start);
    const b = toMinutes(n.end);
    const inWindow = a === b ? false : a < b ? t >= a && t < b : t >= a || t < b; // window may cross midnight
    if (inWindow) {
      reasons.push('schedule');
      level = Math.min(level, n.brightness);
    }
  }
  if (n.idle && powerMonitor.getSystemIdleTime() >= n.idleMinutes * 60) {
    reasons.push('idle');
    level = Math.min(level, n.idleBrightness);
  }
  return reasons.length ? { active: true, reasons, brightness: Math.min(settings.brightness, level) } : { active: false, reasons, brightness: settings.brightness };
}

let sentBrightness = null;
const effectiveBrightness = () => {
  const b = nightState().brightness;
  return lockedNow() ? Math.min(b, Math.max(0, Number(settings.lock.brightness) || 0)) : b;
};

function applyNight() {
  const b = effectiveBrightness();
  if (b === sentBrightness || !screenReady()) return;
  log('night mode:', nightState().active ? `dimming to ${b}%` : `back to ${b}%`);
  bridge.setUserConfig(userConfig());
  buildTrayMenu(); // the tray's "Night mode" tick
}

// ---------- connection ----------

function kanaliRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq KANALI.exe', '/NH'], { windowsHide: true }, (err, out) =>
      resolve(!err && out.toLowerCase().includes('kanali.exe'))
    );
  });
}

const mediaDir = () => path.join(app.getPath('userData'), 'media');
const localPreview = (fileName) => {
  const base = fileName.replace(/\.h264_\d+x\d+$/, '');
  for (const dir of [mediaDir(), path.join(app.getPath('appData'), 'kanali', 'media')]) {
    const p = path.join(dir, base);
    if (fs.existsSync(p)) return p;
  }
  return null;
};

// ---------- thumbnails ----------
// Small still images for the media grid, cached in %APPDATA%\frosted-aio\thumbs. They're keyed by the
// file's name on the cooler (without the .h264_WxH suffix), so they keep working even after the source
// file is gone, e.g. KANALI's own copies, which its uninstaller deleted. Made at upload time, and in the
// background for anything that has a local source but no thumbnail yet.

const thumbDir = () => path.join(app.getPath('userData'), 'thumbs');
const thumbKey = (fileName) => fileName.replace(/\.h264_\d+x\d+$/, '');
const thumbPath = (fileName) => path.join(thumbDir(), thumbKey(fileName) + '.jpg');
const thumbFor = (fileName) => (fileName && fs.existsSync(thumbPath(fileName)) ? thumbPath(fileName) : null);

function runFfmpeg(args, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const ffmpeg = path.join(ffmpegDir(), 'ffmpeg.exe');
    execFile(ffmpeg, ['-nostdin', ...args], { windowsHide: true, timeout: timeoutMs }, (err, _o, stderr) =>
      resolve(err ? (String(stderr).trim().split('\n').pop() || err.message) : null)
    );
  });
}

// Writes the thumbnail for `fileName` from `source`. Returns null on success, or an error message.
async function makeThumb(fileName, source) {
  fs.mkdirSync(thumbDir(), { recursive: true });
  const out = thumbPath(fileName);
  const still = /\.(png|jpe?g|bmp|webp)$/i.test(source);
  const tail = ['-i', source, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', out];
  let err = await runFfmpeg(['-y', '-v', 'error', ...(still ? [] : ['-ss', '1']), ...tail]);
  if (!fs.existsSync(out) && !still) err = await runFfmpeg(['-y', '-v', 'error', ...tail]); // clips under 1 s
  return fs.existsSync(out) ? null : err || 'no image written';
}

let thumbQueue = [];
let thumbBusy = false;

function queueThumbs(list) {
  for (const m of list) {
    if (m.preview && !m.thumb && !thumbQueue.some((q) => q.fileName === m.fileName)) thumbQueue.push({ fileName: m.fileName, source: m.preview });
  }
  if (!thumbBusy) drainThumbs();
}

async function drainThumbs() {
  thumbBusy = true;
  try {
    while (thumbQueue.length) {
      const { fileName, source } = thumbQueue.shift();
      if (thumbFor(fileName)) continue;
      const err = await makeThumb(fileName, source);
      if (err) {
        log('thumbnail failed for', fileName, err);
        continue;
      }
      const t = thumbFor(fileName);
      let changed = false;
      for (const m of deviceMedia) if (m.fileName === fileName && m.thumb !== t) (m.thumb = t), (changed = true);
      if (changed) win?.webContents.send('media', deviceMedia);
    }
  } catch (e) {
    log('thumbnail queue error:', e.message);
  } finally {
    thumbBusy = false;
  }
}

function disconnect() {
  clearInterval(tickTimer);
  tickTimer = null;
  bridge?.removeAllListeners();
  bridge?.stop();
  sensors?.stop();
  bridge = null;
  sensors = null;
  lastFanPower = null;
  smoothTemp = null;
  haveTemp = false;
}

async function connect() {
  disconnect();
  if (await kanaliRunning()) {
    return setStatus('blocked', 'KANALI is running and is using the cooler. Quit KANALI from the system tray, then click Retry.');
  }
  setStatus('starting', 'Starting…');
  // TRYX's own services (from KANALI or older Frosted-AIO builds) would compete for the cooler: stop them.
  for (const img of ['UDB.exe', 'Screen.exe']) {
    const stopped = await system.stopForeignService(img, '');
    if (stopped.length) log('stopped TRYX service', img, stopped);
  }
  if (bridge || sensors) return; // a newer connect() started while we waited
  sensors = new LocalSensors({ libDir: vendorDir('sensors'), log });
  bridge = new CoolerClient({ log });
  bridge.on('waiting', (m) => setStatus('connecting', m));

  bridge.on('online', (d) => {
    setStatus('connected', `${d.productName} · ${d.sn}`);
    pushAll();
  });
  bridge.on('offline', () => {
    fanTuner?.abort('disconnected');
    setStatus('connecting', 'The cooler went offline. Waiting for it to come back…');
  });
  bridge.on('lost', (why) => setStatus('error', `${why} Click Retry.`));
  bridge.on('coolerStatus', (c) => {
    if (c.fansSpeed <= 3700) stats.cooler.fansSpeed = c.fansSpeed;
    stats.cooler.pumpSpeed = c.pumpSpeed ?? stats.cooler.pumpSpeed;
  });
  bridge.on('userConfig', (u) => {
    // First run: adopt what's already on the cooler instead of overwriting it.
    // The cooler may report this as a string, a (possibly empty) array, or nested arrays.
    const current = firstFileName(u?.workConfig?.singleModeMediaFile);
    log('cooler userConfig: media=', current, 'ours=', settings.media);
    if (!settings.media && current) {
      settings.media = current;
      if (u.displayConfig?.backlightBrightness != null) settings.brightness = u.displayConfig.backlightBrightness;
      saveSettings();
      win?.webContents.send('settings', settings);
    }
  });
  bridge.on('fileList', (list) => {
    deviceMedia = list
      .map((f) => {
        const fileName = path.posix.basename(f.filePath || '');
        const size = (fileName.match(/\.h264_(\d+)x(\d+)$/) || [])[1];
        return {
          fileName,
          bytes: f.fileSize,
          readOnly: !!f.readOnly || /^\/userdata\/default\//.test(f.filePath || ''),
          half: size === '1120', // split-screen side media
          preview: localPreview(fileName)
        };
      })
      .filter((m) => m.fileName && !/^default_(poweron|standby)/.test(m.fileName));
    for (const m of deviceMedia) m.thumb = thumbFor(m.fileName);
    win?.webContents.send('media', deviceMedia);
    queueThumbs(deviceMedia);
  });

  try {
    await sensors.start();
    watchSensors();
  } catch (e) {
    sensors = null; // the screen still works without live stats
    console.warn(e.message);
  }
  try {
    setStatus('connecting', 'Connecting to the cooler…');
    await bridge.start();
    setTimeout(() => {
      if (bridge && !bridge.device) setStatus('connecting', 'Waiting for the cooler to show up on USB…');
    }, 4000);
  } catch (e) {
    return setStatus('error', e.message);
  }
  tickTimer = setInterval(tick, 1000);
}

// ---------- adding videos ----------

let uploading = false;
const sendUpload = (u) => win?.webContents.send('upload', u);

function waitForTransmit(trackId, onPct) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('The cooler stopped responding during the transfer.')), 15 * 60 * 1000);
    const onT = (s) => {
      if (s.trackId !== trackId) return;
      if (s.fileSize) onPct(Math.min(100, Math.round((s.transSize / s.fileSize) * 100)));
      if (s.status === 'Success') done();
      else if (['Canceled', 'PreProcessFail', 'Failed'].includes(s.status)) done(new Error(`The cooler reported "${s.status}" ${s.detailInfo || ''}`.trim()));
    };
    const onLost = () => done(new Error('Lost the connection to the cooler during the transfer.'));
    const done = (err) => {
      clearTimeout(timer);
      bridge?.off('transmit', onT);
      bridge?.off('lost', onLost);
      err ? reject(err) : resolve();
    };
    bridge.on('transmit', onT);
    bridge.on('lost', onLost);
  });
}

// Step 1 of adding: choose the file. Returns what the crop/trim window needs, or null if cancelled.
async function pickMedia(target = 'full') {
  if (uploading) throw new Error('Something is already being added.');
  if (!uiTest && !bridge?.device) throw new Error('The cooler is not connected.');
  const side = target === 'left' || target === 'right';
  const pick = await dialog.showOpenDialog(win, {
    title: side ? `Add an image, GIF or video for the ${target} side` : 'Add a video to your cooler',
    properties: ['openFile'],
    filters: side
      ? [{ name: 'Images, GIFs and videos', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif', 'mp4', 'mov', 'mkv', 'webm', 'avi'] }]
      : [{ name: 'Videos and GIFs', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'gif'] }]
  });
  if (pick.canceled || !pick.filePaths[0]) return null;
  return describeMedia(ffmpegDir(), pick.filePaths[0]);
}

// target: 'full' (whole screen) or 'left' / 'right' (one half of split screen).
// edit: { src, crop: { x, y, w, h }, start, end } from the crop/trim window; without it, a file is picked here.
async function addMedia(target = 'full', edit = null) {
  if (uploading) throw new Error('Something is already being added.');
  if (!bridge?.device) throw new Error('The cooler is not connected.');
  const side = target === 'left' || target === 'right';
  const pick = edit?.src ? { canceled: false, filePaths: [edit.src] } : await dialog.showOpenDialog(win, {
    title: side ? `Add an image, GIF or video for the ${target} side` : 'Add a video to your cooler',
    properties: ['openFile'],
    filters: side
      ? [{ name: 'Images, GIFs and videos', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'gif', 'mp4', 'mov', 'mkv', 'webm', 'avi'] }]
      : [{ name: 'Videos and GIFs', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'gif'] }]
  });
  if (pick.canceled) return null;
  uploading = true;
  let h264Path;
  try {
    sendUpload({ stage: 'convert', pct: 0, target });
    const out = await convertMedia({
      ffmpegDir: ffmpegDir(),
      src: pick.filePaths[0],
      size: side ? 'half' : 'full',
      outDir: mediaDir(),
      crop: edit?.crop,
      start: edit?.start,
      end: edit?.end,
      onProgress: (pct) => sendUpload({ stage: 'convert', pct, target })
    });
    h264Path = out.h264Path;
    // Thumbnail now, while the source is certainly here.
    const thumbErr = await makeThumb(out.deviceName, out.previewPath);
    if (thumbErr) log('thumbnail failed for', out.deviceName, thumbErr);
    sendUpload({ stage: 'send', pct: 0, target });
    const trackId = String(Date.now() % 1e6);
    const wait = waitForTransmit(trackId, (pct) => sendUpload({ stage: 'send', pct, target }));
    if (!bridge.transmitFile(h264Path, trackId)) throw new Error('The cooler is not connected.');
    await wait;
    if (target === 'left') Object.assign(settings, { splitLeft: out.deviceName, layout: 'dual' });
    else if (target === 'right') Object.assign(settings, { splitRight: out.deviceName, layout: 'dual' });
    else Object.assign(settings, { media: out.deviceName, layout: settings.layout === 'kaleido' ? 'kaleido' : 'single' });
    saveSettings();
    log('added', target, out.deviceName);
    appliers.screen();
    setTimeout(() => bridge?.requestFileList(), 500);
    sendUpload({ stage: 'done', pct: 100, target });
    return settings;
  } catch (e) {
    sendUpload({ stage: 'error', pct: 0, message: e.message, target });
    throw e;
  } finally {
    uploading = false;
    // The cooler keeps its own copy; the large H.264 intermediate isn't needed here.
    if (h264Path) fs.rm(h264Path, { force: true }, () => {});
  }
}

// ---------- window, tray, IPC ----------

let tray = null;
let quitting = false;

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quitApp() {
  quitting = true;
  stopNowPlaying();
  try {
    disconnect();
  } catch {
    /* quitting anyway */
  }
  tray?.destroy();
  tray = null;
  app.quit();
  setTimeout(() => app.exit(0), 2000); // never leave a hidden instance behind
}

function createWindow() {
  win = new BrowserWindow({
    icon: path.join(__dirname, 'assets', 'icon.ico'), // taskbar/window icon when running from source
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 620,
    show: !startHidden,
    backgroundColor: '#0c0d10',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0c0d10', symbolColor: '#8b909a', height: 44 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Page warnings and errors go to app.log too.
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 2) log('page', level === 3 ? 'error' : 'warn', message, `${path.basename(source || '')}:${line}`);
  });
  win.on('close', (e) => {
    if (!quitting && settings.closeToTray) {
      e.preventDefault();
      win.hide();
    }
  });
}

function buildTrayMenu() {
  if (!tray) return;
  tray.setToolTip(status.status === 'connected' ? 'Frosted-AIO · cooler connected' : 'Frosted-AIO · not connected');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: tr('Open Frosted-AIO'), click: showWindow },
      ...(updateState.phase === 'available'
        ? [{ label: tr(`Update to ${updateState.version}…`), click: () => { showWindow(); win?.webContents.send('show-view', 'settings'); } }]
        : []),
      { type: 'separator' },
      {
        label: tr('Profile'),
        submenu: settings.profiles.map((p) => ({
          label: p.name.replace(/&/g, '&&'),
          type: 'radio',
          checked: p.id === settings.activeProfile,
          click: () => activateProfile(p.id, 'manual')
        }))
      },
      { label: tr('Pump screen on'), type: 'checkbox', checked: settings.screenOn, click: (item) => actions.screen(item.checked) },
      { label: tr('Night mode'), type: 'checkbox', checked: nightState().active, click: () => actions.toggleNight() },
      { label: tr('Fan boost (100%)'), type: 'checkbox', checked: fanBoost, click: (item) => actions.fanBoost(item.checked) },
      { type: 'separator' },
      { label: tr('Quit'), click: quitApp }
    ])
  );
}

function createTray() {
  tray = new Tray(system.trayIcon());
  tray.on('click', showWindow);
  buildTrayMenu();
}

const autostartOpts = () => ({ execPath: process.execPath, appPath: app.getAppPath(), isPackaged: app.isPackaged });

ipcMain.handle('media:pick', (_e, target) => pickMedia(target));
ipcMain.handle('media:color', () => videoColor());
ipcMain.handle('fileText:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Text file to show', properties: ['openFile'], filters: [{ name: 'Text files', extensions: ['txt', 'log', 'csv', 'md', 'json'] }, { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? '' : r.filePaths[0] || '';
});
// ---------- pump screenshot ----------
// The video frame (from the local copy of what's on the screen) plus exactly the label groups the cooler
// draws, rendered at 2240x1080 in a hidden window and saved as a PNG.

async function grabFrame() {
  const tmp = app.getPath('temp');
  const one = async (fileName, w, out) => {
    const srcFile = fileName && (localPreview(fileName) || thumbFor(fileName));
    if (!srcFile) return false;
    try {
      fs.unlinkSync(out);
    } catch {
      /* not there */
    }
    const tail = ['-i', srcFile, '-frames:v', '1', '-vf', `scale=${w}:1080,setsar=1`, '-q:v', '2', out];
    const still = /\.(png|jpe?g|bmp|webp)$/i.test(srcFile);
    await runFfmpeg(['-y', '-v', 'error', ...(still ? [] : ['-ss', '1']), ...tail]);
    if (!fs.existsSync(out) && !still) await runFfmpeg(['-y', '-v', 'error', ...tail]);
    return fs.existsSync(out);
  };
  const out = path.join(tmp, `frosted-shot-${Date.now()}.jpg`);
  if (settings.layout === 'dual') {
    const l = path.join(tmp, 'frosted-shot-l.jpg');
    const r = path.join(tmp, 'frosted-shot-r.jpg');
    const hasL = await one(settings.splitLeft, 1120, l);
    const hasR = await one(settings.splitRight, 1120, r);
    if (hasL && hasR) await runFfmpeg(['-y', '-v', 'error', '-i', l, '-i', r, '-filter_complex', 'hstack', '-q:v', '2', out]);
    else if (hasL || hasR) await runFfmpeg(['-y', '-v', 'error', '-i', hasL ? l : r, '-vf', 'pad=2240:1080:' + (hasL ? 0 : 1120) + ':0', '-q:v', '2', out]);
  } else await one(settings.media, 2240, out);
  return fs.existsSync(out) ? out : null;
}
ipcMain.handle('shot:data', async () => {
  const frame = await grabFrame();
  return {
    groups: runConfig().labelGroups,
    font: Overlay.style(overlaySettings().overlayStyle).font,
    frame: frame ? require('url').pathToFileURL(frame).href : ''
  };
});
ipcMain.handle('shot:save', async (_e, html) => {
  const tmpHtml = path.join(app.getPath('temp'), 'frosted-shot.html');
  const base = require('url').pathToFileURL(path.join(__dirname, 'renderer') + path.sep).href;
  fs.writeFileSync(tmpHtml, `<!doctype html><html><head><meta charset="utf-8"><base href="${base}"><link rel="stylesheet" href="styles.css">` +
    '<style>html,body{margin:0;padding:0;background:#000;overflow:hidden;width:2240px;height:1080px}</style></head><body>' + String(html) + '</body></html>');
  const w = new BrowserWindow({ show: false, width: 2240, height: 1080, useContentSize: true, webPreferences: { offscreen: true, sandbox: true } });
  try {
    await w.loadFile(tmpHtml);
    await w.webContents.executeJavaScript('document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.decode().catch(() => 0)))).then(() => new Promise((r) => setTimeout(r, 400)))');
    let img = await w.webContents.capturePage({ x: 0, y: 0, width: 2240, height: 1080 });
    const sz = img.getSize();
    if (sz.width !== 2240) img = img.resize({ width: 2240, height: 1080, quality: 'best' });
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '.');
    const r = uiTest && process.env.FROSTED_SHOT ? { filePath: process.env.FROSTED_SHOT } : await dialog.showSaveDialog(win, { title: 'Save pump screenshot', defaultPath: path.join(app.getPath('pictures'), `Frosted-AIO ${stamp}.png`), filters: [{ name: 'PNG image', extensions: ['png'] }] });
    if (r.canceled || !r.filePath) return { canceled: true };
    fs.writeFileSync(r.filePath, img.toPNG());
    log('screenshot saved:', r.filePath, sz);
    return { path: r.filePath };
  } catch (e) {
    log('screenshot failed:', e.message);
    return { error: e.message };
  } finally {
    w.destroy();
    try {
      fs.unlinkSync(tmpHtml);
    } catch {
      /* gone */
    }
  }
});
ipcMain.handle('shot:show', (_e, p) => p && fs.existsSync(p) && shell.showItemInFolder(p));
ipcMain.handle('lumina:test', async () => {
  luminaWait = 0;
  const st = await luminaCall((c) => c.state());
  win?.webContents.send('stats', liveStats());
  if (!st) return { ok: false, error: luminaStatus.error || 'Turn Lumina sync on and paste a key first.' };
  await luminaFlash('#7dd3c0', 'pulse', 2);
  return { ok: true, profile: st.profile?.name || '', effect: st.current?.effectName || '' };
});
ipcMain.handle('notify:settings', () => shell.openExternal('ms-settings:privacy-notifications'));
ipcMain.handle('notify:test', () => onNotification({ app: 'Frosted-AIO', title: 'Test notification', body: 'This is how a notification looks on the pump screen.' }, true));
ipcMain.handle('media:add', (_e, target, edit) => addMedia(target, edit));
ipcMain.handle('games:list', () => readGames());
// "Show a sample": the last session's card (or a made-up one) on the pump screen.
ipcMain.handle('games:sample', () => {
  const last = readGames(1)[0];
  showSummary(last
    ? { id: Date.now(), app: last.game, seconds: (last.minutes || 0) * 60, avgFps: last.avgFps ?? NaN, lowFps: last.lowFps ?? NaN, cpuMax: last.cpuMax ?? NaN, gpuMax: last.gpuMax ?? NaN }
    : { id: Date.now(), app: 'Sample game', seconds: 5025, avgFps: 144, lowFps: 101, cpuMax: 78, gpuMax: 69 });
  return true;
});

// Permanently removes a file from the cooler, after the renderer has confirmed with the user.
ipcMain.handle('media:delete', (_e, fileName) => {
  const item = deviceMedia.find((m) => m.fileName === fileName);
  if (!item) throw new Error('That file is no longer on the cooler.');
  if (item.readOnly) throw new Error("That's one of TRYX's built-in videos and can't be deleted.");
  if (!bridge?.device) throw new Error('The cooler is not connected.');

  // If it's on screen right now, switch to something else first so the screen never points at a missing file.
  const fullFallback = deviceMedia.find((m) => !m.half && m.fileName !== fileName)?.fileName || 'default_01.mp4.h264_2240x1080';
  let changed = false;
  if (settings.media === fileName) (settings.media = fullFallback), (changed = true);
  if (settings.splitLeft === fileName) (settings.splitLeft = ''), (changed = true);
  if (settings.splitRight === fileName) (settings.splitRight = ''), (changed = true);
  if (settings.layout === 'dual' && !settings.splitLeft && !settings.splitRight) (settings.layout = 'single'), (changed = true);
  if (settings.mediaNames[fileName]) {
    const { [fileName]: _gone, ...rest } = settings.mediaNames;
    settings.mediaNames = rest;
  }
  if (settings.poweronMedia === fileName) (settings.poweronMedia = DEFAULT_POWERON), (changed = true);
  if (settings.standbyMedia === fileName) (settings.standbyMedia = DEFAULT_STANDBY), (changed = true);
  if (settings.idleVideo.media === fileName) (settings.idleVideo = { ...settings.idleVideo, media: '', enabled: false }), (idleVideoOn = false), (changed = true);
  // Other profiles may use it too: point them at the same fallback.
  for (const p of settings.profiles) {
    const d = p.data;
    if (d.media === fileName) d.media = fullFallback;
    if (d.splitLeft === fileName) d.splitLeft = '';
    if (d.splitRight === fileName) d.splitRight = '';
    if (d.layout === 'dual' && !d.splitLeft && !d.splitRight) d.layout = 'single';
    if (p.id === settings.activeProfile) Object.assign(d, { media: settings.media, splitLeft: settings.splitLeft, splitRight: settings.splitRight, layout: settings.layout });
  }
  saveSettings();
  if (changed) {
    saveSettings();
    bridge.setUserConfig(userConfig());
  }

  bridge.removeFile(fileName);
  log('deleted', fileName, 'switched screen:', changed);
  const local = localPreview(fileName);
  if (local && local.startsWith(mediaDir())) fs.rm(local, { force: true }, () => {});
  fs.rm(thumbPath(fileName), { force: true }, () => {});
  deviceMedia = deviceMedia.filter((m) => m.fileName !== fileName);
  win?.webContents.send('media', deviceMedia);
  setTimeout(() => bridge?.requestFileList(), 600);
  return settings;
});
ipcMain.handle('app:quit', () => quitApp());
ipcMain.handle('system:shortcut', async () => {
  try {
    const lnk = await system.createDesktopShortcut({ ...autostartOpts(), userData: app.getPath('userData'), desktop: app.getPath('desktop') });
    log('desktop shortcut created at', lnk);
    return lnk;
  } catch (e) {
    log('desktop shortcut failed:', e.message);
    throw e;
  }
});

ipcMain.handle('system:get', async () => {
  const r = {
    autostart: await system.isAutostartEnabled(),
    shortcut: await system.hasDesktopShortcut(app.getPath('desktop')),
    kanali: await system.kanaliAutostart()
  };
  log('system state:', r);
  return r;
});
ipcMain.handle('system:autostart', async (_e, on) => {
  log('Frosted-AIO start-with-Windows switch flipped to', on);
  await system.setAutostart(on, autostartOpts());
  return system.isAutostartEnabled();
});
ipcMain.handle('system:kanaliAutostart', async (_e, on) => {
  log('KANALI autostart switch flipped to', on);
  try {
    const r = await system.setKanaliAutostart(on);
    log('KANALI autostart set to', on, 'now:', r);
    return r;
  } catch (e) {
    log('KANALI autostart change failed:', e.message);
    throw e;
  }
});

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, section, patch) => changeSettings(section, patch));

// The one place settings change: from the window, the tray, hotkeys and the phone.
// notify: also tell the window (it already knows when it made the change itself).
function changeSettings(section, patch, { notify = false } = {}) {
  if (section === 'profiles' && patch.profiles) {
    // The window may rename, reorder and edit program lists; each profile's saved settings stay as they are here.
    const byId = new Map(settings.profiles.map((p) => [p.id, p]));
    const merged = patch.profiles.filter((p) => byId.has(p?.id)).map((p) => ({ ...p, data: byId.get(p.id).data }));
    patch = { ...patch, profiles: Profiles.normalize(merged, settings) };
  }
  if (section === 'remote' && patch.remote) {
    const port = Number(patch.remote.port);
    patch = { ...patch, remote: { ...settings.remote, enabled: !!patch.remote.enabled, port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : settings.remote.port } };
  }
  if ('language' in patch) patch = { ...patch, language: I18N.LANGS.includes(patch.language) ? patch.language : 'auto' };
  if (patch.colorRules) patch = { ...patch, colorRules: Overlay.ruleOptions(patch.colorRules) };
  if (patch.numberFormats) {
    const clean = {};
    for (const [k, v] of Object.entries(patch.numberFormats || {})) {
      if (!Overlay.FORMAT_ITEMS.includes(k)) continue;
      const f = Overlay.formatOptions(v);
      if (f.unit !== 'auto' && f.unit !== 'none' && !(Overlay.FORMAT_UNITS[k] || []).includes(f.unit)) f.unit = 'auto';
      if (f.decimals !== 'auto' || f.unit !== 'auto') clean[k] = f;
    }
    patch = { ...patch, numberFormats: clean };
  }
  if (patch.fileText) patch = { ...patch, fileText: { path: String(patch.fileText.path || '').slice(0, 500), title: String(patch.fileText.title || '').slice(0, 24) } };
  if (patch.lumina) {
    const l = { ...settings.lumina, ...patch.lumina };
    l.key = String(l.key || '').trim().slice(0, 200);
    l.port = Math.max(1, Math.min(65535, Math.round(Number(l.port) || 6750)));
    if (!['off', 'video', 'text'].includes(l.follow)) l.follow = 'off';
    for (const k of ['enabled', 'alerts', 'notifications', 'rules']) l[k] = !!l[k];
    const before = settings.lumina;
    patch = { ...patch, lumina: l };
    luminaStatus = { ok: null, error: '' };
    luminaWait = 0;
    setTimeout(() => luminaFollowChanged(before, settings.lumina), 0);
  }
  if (patch.downloads) {
    const d = { ...settings.downloads, ...patch.downloads };
    for (const k of ['enabled', 'steam', 'windows', 'done']) d[k] = !!d[k];
    if (!['top', 'center', 'bottom'].includes(d.placement)) d.placement = 'bottom';
    if (!/^#[0-9a-f]{6}$/i.test(d.color || '')) d.color = '#2d6cdf';
    patch = { ...patch, downloads: d };
  }
  if (patch.notifyBanner) {
    const n = { ...settings.notifyBanner, ...patch.notifyBanner };
    n.apps = (Array.isArray(n.apps) ? n.apps : []).map(String).slice(0, 40);
    n.seconds = Math.max(2, Math.min(30, Math.round(Number(n.seconds) || 6)));
    if (!['top', 'center', 'bottom'].includes(n.placement)) n.placement = 'top';
    if (!/^#[0-9a-f]{6}$/i.test(n.color || '')) n.color = '#2d6cdf';
    patch = { ...patch, notifyBanner: n };
  }
  if (section === 'mediaNames' && patch.mediaNames) {
    const clean = {};
    for (const [k, v] of Object.entries(patch.mediaNames || {})) if (typeof v === 'string' && v.trim()) clean[k] = v.trim().slice(0, 60);
    patch = { ...patch, mediaNames: clean };
  }
  if (section === 'drives' && patch.drives) patch = { ...patch, drives: { ...settings.drives, enabled: !!patch.drives.enabled } };
  settings = { ...settings, ...patch };
  settings.media = firstFileName(settings.media);
  // Profile settings are saved into the active profile as well.
  const active = settings.profiles.find((p) => p.id === settings.activeProfile);
  if (active) for (const k of Object.keys(patch)) if (Profiles.PROFILE_KEYS.includes(k)) active.data[k] = Profiles.clone(settings[k]);
  saveSettings();
  if (section === 'nowPlaying') applyNowPlayingSetting();
  else if (section === 'updates') scheduleUpdateChecks();
  else if (section === 'drives') scheduleDriveChecks();
  else if (section === 'alerts') checkAlerts();
  else if (section === 'hotkeys' || section === 'profiles') registerHotkeys();
  else if (section === 'remote') applyRemote();
  else if (section === 'night' && bridge?.device) applyNight();
  else if (bridge?.device && appliers[section]) appliers[section]();
  if (section === 'profiles') scheduleAutoSwitch();
  overlayChanged();
  buildTrayMenu();
  if (notify) win?.webContents.send('settings', settings);
  return settings;
}

// ---------- profiles ----------

// how: 'manual' (window/tray/phone), 'hotkey', 'auto' (a program started), 'auto-end' (it closed)
function activateProfile(id, how = 'manual') {
  const p = settings.profiles.find((x) => x.id === id);
  if (!p) throw new Error('That profile no longer exists.');
  if (how === 'manual' || how === 'hotkey') {
    // Picked by hand while a program's profile is on: stay on this one until that program closes.
    if (autoMatchId) autoSuppressed = autoMatchId;
    settings.autoFrom = '';
  }
  if (settings.activeProfile === id) {
    saveSettings();
    return settings;
  }
  const prevNp = settings.nowPlaying?.enabled;
  settings = { ...settings, ...Profiles.clone(p.data), activeProfile: id };
  saveSettings();
  log(`profile: ${p.name} (${how})`);
  if (bridge?.device) {
    appliers.screen();
    appliers.overlay();
    applyFan(true);
  }
  if (settings.nowPlaying?.enabled !== prevNp) applyNowPlayingSetting();
  overlayChanged();
  win?.webContents.send('settings', settings);
  buildTrayMenu();
  if (settings.profileToasts && how !== 'manual') {
    const why = how === 'auto' ? 'A program on its list started.' : how === 'auto-end' ? 'The program that switched it closed.' : 'Keyboard shortcut.';
    toast(`Profile: ${p.name}`, why, { silent: true });
  }
  return settings;
}

function nextProfile() {
  const list = settings.profiles;
  const i = list.findIndex((p) => p.id === settings.activeProfile);
  return activateProfile(list[(i + 1) % list.length].id, 'hotkey');
}

// Auto-switch: every 4 seconds, look for a running program from any profile's list.
let autoTimer = null;
let autoMatchId = null; // the profile whose program is running now
let autoSuppressed = null; // ...but the user picked another profile by hand while it ran
let autoBusy = false;

function scheduleAutoSwitch() {
  const needed = settings.autoSwitch && (settings.profiles.some((p) => p.apps.length) || settings.autoFrom);
  if (needed && !autoTimer) {
    autoTimer = setInterval(checkAutoSwitch, 4000);
    checkAutoSwitch();
  } else if (!needed && autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
}

async function checkAutoSwitch() {
  if (autoBusy || !settings.autoSwitch) return;
  autoBusy = true;
  try {
    const running = await Profiles.runningPrograms();
    if (!running) return;
    const match = Profiles.autoMatch(settings.profiles, running);
    autoMatchId = match?.id || null;
    if (autoSuppressed && autoSuppressed !== autoMatchId) autoSuppressed = null;
    if (match && match.id !== autoSuppressed) {
      if (settings.activeProfile !== match.id) {
        if (!settings.autoFrom) settings.autoFrom = settings.activeProfile;
        activateProfile(match.id, 'auto');
      }
    } else if (!match && settings.autoFrom) {
      const back = settings.autoFrom;
      settings.autoFrom = '';
      if (settings.profiles.some((p) => p.id === back) && back !== settings.activeProfile) activateProfile(back, 'auto-end');
      else saveSettings();
    }
  } catch (e) {
    log('auto-switch failed:', e.message);
  } finally {
    autoBusy = false;
  }
}

ipcMain.handle('profile:activate', (_e, id) => activateProfile(id, 'manual'));
ipcMain.handle('profile:create', (_e, name) => {
  const p = Profiles.makeProfile(name || `Profile ${settings.profiles.length + 1}`, settings);
  settings.profiles = [...settings.profiles, p];
  saveSettings();
  activateProfile(p.id, 'manual');
  buildTrayMenu();
  return settings;
});
ipcMain.handle('profile:delete', (_e, id) => {
  if (settings.profiles.length <= 1) throw new Error("You can't delete the last profile.");
  const list = settings.profiles.filter((p) => p.id !== id);
  if (settings.activeProfile === id) activateProfile(list[0].id, 'manual');
  if (settings.autoFrom === id) settings.autoFrom = '';
  return changeSettings('profiles', { profiles: list });
});
ipcMain.handle('profile:programs', () => Profiles.windowedPrograms());
ipcMain.handle('profile:pickExe', async () => {
  const pick = await dialog.showOpenDialog(win, { title: 'Choose a game or program', properties: ['openFile'], filters: [{ name: 'Programs', extensions: ['exe'] }] });
  return pick.canceled ? null : Profiles.normApp(pick.filePaths[0]);
});

// ---------- actions (tray, hotkeys, phone) ----------

const clampPct = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));

const actions = {
  toggleScreen: () => changeSettings('screen', { screenOn: !settings.screenOn }, { notify: true }),
  screen: (on) => changeSettings('screen', { screenOn: !!on }, { notify: true }),
  brightness: (v) => changeSettings('screen', { brightness: clampPct(v) }, { notify: true }),
  brightnessUp: () => actions.brightness(settings.brightness + 10),
  brightnessDown: () => actions.brightness(settings.brightness - 10),
  nextProfile: () => nextProfile(),
  profile: (id) => activateProfile(String(id), 'manual'),
  toggleNight: () => {
    nightOverride = nightState().active ? 'off' : 'on';
    log('night mode toggled:', nightOverride);
    if (bridge?.device) applyNight();
    buildTrayMenu();
  },
  fanBoost: (on) => {
    fanBoost = typeof on === 'boolean' ? on : !fanBoost;
    log('fan boost:', fanBoost);
    applyFan(true);
    buildTrayMenu();
  },
  playPause: () => mediaCommand('play-pause'),
  peek: () => peek(),
  media: (cmd) => mediaCommand(cmd),
  show: (fileName) => {
    const m = deviceMedia.find((x) => x.fileName === fileName && !x.half);
    if (!m) throw new Error('That video is no longer on the cooler.');
    return changeSettings('screen', { media: m.fileName, layout: settings.layout === 'kaleido' ? 'kaleido' : 'single' }, { notify: true });
  }
};

// ---------- global hotkeys ----------

// UI tests reach these through the main-process inspector.
if (uiTest) globalThis.__frosted = { actions, overlaySettings: () => overlaySettings(), userConfig: () => userConfig(), runDriveCheck };

const HOTKEY_ACTIONS = ['toggleScreen', 'nextProfile', 'toggleNight', 'fanBoost', 'brightnessUp', 'brightnessDown', 'playPause', 'peek'];
let hotkeyFailed = []; // keys of shortcuts Windows wouldn't give us (in use by another program, or a duplicate)
let hotkeysPaused = false;

function registerHotkeys() {
  globalShortcut.unregisterAll();
  hotkeyFailed = [];
  if (hotkeysPaused) return;
  const used = new Set();
  const add = (key, accel, fn) => {
    if (!accel) return;
    const norm = accel.toLowerCase();
    let ok = false;
    try {
      ok = !used.has(norm) && globalShortcut.register(accel, () => {
        try {
          fn();
        } catch (e) {
          log('hotkey action failed:', key, e.message);
        }
      });
    } catch {
      ok = false;
    }
    used.add(norm);
    if (!ok) hotkeyFailed.push(key);
  };
  for (const a of HOTKEY_ACTIONS) add(a, settings.hotkeys[a], () => actions[a]());
  for (const p of settings.profiles) add(`profile:${p.id}`, p.hotkey, () => activateProfile(p.id, 'hotkey'));
  if (hotkeyFailed.length) log('hotkeys not available:', hotkeyFailed);
  win?.webContents.send('hotkeys', hotkeyFailed);
}

ipcMain.handle('hotkeys:status', () => hotkeyFailed);
// While the window records a new shortcut, our own shortcuts are switched off so the keys reach it.
ipcMain.handle('hotkeys:pause', (_e, paused) => {
  hotkeysPaused = !!paused;
  registerHotkeys();
  return hotkeyFailed;
});

// ---------- phone remote ----------

const remote = new RemoteServer({
  log,
  host: uiTest ? '127.0.0.1' : '0.0.0.0', // UI tests stay on this PC (no firewall prompt)
  getState: () => remoteState(),
  thumbFile: (fileName) => (deviceMedia.some((m) => m.fileName === fileName) ? thumbFor(fileName) : null),
  act: (action, value) => {
    const ok = ['screen', 'brightness', 'profile', 'toggleNight', 'night', 'fanBoost', 'media', 'show'];
    if (!ok.includes(action)) throw new Error('Unknown action.');
    log('remote action:', action, value ?? '');
    if (action === 'night') return actions.toggleNight();
    if (action === 'media' && !['play-pause', 'next', 'previous'].includes(value)) throw new Error('Unknown media command.');
    return actions[action](value);
  }
});
let remoteError = null;

function remoteState() {
  const t = (c) => (settings.unit === 'Fahrenheit' ? Math.round(c * 1.8 + 32) : Math.round(c));
  return {
    connected: status.status === 'connected',
    device: status.device ? `Panorama ${status.device.productName === 'PASE' ? 'SE' : status.device.productName}` : '',
    stats: {
      cpuTemp: t(stats.cpu.temperature), cpuTempC: stats.cpu.temperature, cpuLoad: stats.cpu.load,
      gpuTemp: t(stats.gpu.temperature), gpuTempC: stats.gpu.temperature, gpuLoad: stats.gpu.load,
      fanPower: lastFanPower, pump: stats.cooler.pumpSpeed, unit: settings.unit === 'Fahrenheit' ? '°F' : '°C'
    },
    screenOn: settings.screenOn,
    brightness: settings.brightness,
    night: { active: nightState().active },
    fanBoost,
    alerts: alertActive(),
    profiles: settings.profiles.map((p) => ({ id: p.id, name: p.name })),
    activeProfile: settings.activeProfile,
    layout: settings.layout,
    current: settings.media,
    media: deviceMedia.filter((m) => !m.half).map((m) => ({ fileName: m.fileName, name: settings.mediaNames[m.fileName] || m.fileName.replace(/\.h264_\d+x\d+$/, '').replace(/\.(mp4|mov|gif|png|jpg|mkv|webm)$/i, ''), thumb: !!m.thumb })),
    nowPlaying: nowPlaying.title ? { title: nowPlaying.title, artist: nowPlaying.artist || '', playing: !!nowPlaying.playing } : {}
  };
}

async function applyRemote() {
  const r = settings.remote;
  remoteError = r.enabled ? await remote.start(r.port, r.pin) : (await remote.stop(), null);
  win?.webContents.send('remote', remoteInfo());
}

function remoteInfo() {
  const r = settings.remote;
  const urls = lanAddresses().map((ip) => `http://${ip}:${r.port}`);
  let qr = '';
  if (r.enabled && urls.length) {
    try {
      const qrcode = require('qrcode-generator');
      const q = qrcode(0, 'M');
      q.addData(`${urls[0]}/#pin=${r.pin}`);
      q.make();
      qr = q.createDataURL(5, 2);
    } catch (e) {
      log('QR code failed:', e.message);
    }
  }
  return { enabled: r.enabled, running: remote.running, port: r.port, pin: r.pin, urls, qr, error: remoteError };
}

ipcMain.handle('remote:info', () => remoteInfo());
ipcMain.handle('fantune:start', (_e, opts) => startFanTune(opts));
ipcMain.handle('fantune:stop', () => fanTuner?.abort('stopped'));
ipcMain.handle('fantune:state', () => fanTuner?.state || null);
ipcMain.handle('fantune:apply', () => {
  const curve = fanTuner?.state?.curve?.points;
  if (!curve || fanTuner.state.phase !== 'done') throw new Error('Run the test first.');
  return changeSettings('fan', { fan: { ...settings.fan, mode: 'Smart Mode', smartMode: curve } }, { notify: true });
});
ipcMain.handle('sensors:list', async () => {
  if (uiTest) {
    return [
      { id: '/lpc/nct6799d/0/temperature/1', hw: 'ASUS ROG STRIX Z890-E', name: 'Motherboard', type: 'Temperature', value: 38 },
      { id: '/lpc/nct6799d/0/fan/1', hw: 'ASUS ROG STRIX Z890-E', name: 'Fan #1', type: 'Fan', value: 812 },
      { id: '/nvme/0/temperature/0', hw: 'Samsung SSD 990 PRO 2TB', name: 'Composite Temperature', type: 'Temperature', value: 41.5 },
      { id: '/memory/dimm/0/temperature/0', hw: 'DIMM #1', name: 'Temperature', type: 'Temperature', value: 44 }
    ];
  }
  return sensors?.list ? sensors.list() : [];
});
ipcMain.handle('drives:get', () => ({ list: driveList, checked: driveChecked }));
ipcMain.handle('drives:check', async () => ({ list: await runDriveCheck(), checked: driveChecked }));
ipcMain.handle('battery:list', async () => (Date.now() - batteryChecked > 15000 ? refreshBatteries() : batteries));
ipcMain.handle('remote:newPin', async () => {
  settings.remote = { ...settings.remote, pin: newPin() };
  saveSettings();
  await applyRemote(); // signs out every phone
  return remoteInfo();
});
ipcMain.handle('device:retry', () => connect());
ipcMain.handle('media:control', (_e, cmd) => mediaCommand(cmd));
ipcMain.handle('device:status', () => status);
ipcMain.handle('hw:names', () => hwNames);

// ---------- updates (GitHub Releases) ----------

let updateState = { phase: 'idle', current: app.getVersion() };
let updateTimer = null;

function setUpdate(next) {
  updateState = { current: app.getVersion(), ...next };
  win?.webContents.send('update', updateState);
  buildTrayMenu();
}

async function checkUpdates() {
  if (['checking', 'downloading'].includes(updateState.phase)) return updateState;
  setUpdate({ phase: 'checking' });
  try {
    const info = await updater.checkForUpdate(app.getVersion());
    if (info.available) log('update available:', info.version);
    setUpdate({ phase: info.available ? 'available' : 'none', version: info.version, page: info.page, notes: info.notes, note: info.note, info });
  } catch (e) {
    log('update check failed:', e.message);
    setUpdate({ phase: 'error', message: "Couldn't reach GitHub to check for updates." });
  }
  return updateState;
}

function scheduleUpdateChecks() {
  clearInterval(updateTimer);
  updateTimer = null;
  if (uiTest || !app.isPackaged || !settings.updates.auto) return;
  setTimeout(checkUpdates, 30 * 1000);
  updateTimer = setInterval(checkUpdates, 12 * 3600 * 1000);
}

ipcMain.handle('update:get', () => updateState);
ipcMain.handle('update:check', () => checkUpdates());
ipcMain.handle('update:page', () => {
  const page = updateState.page || `https://github.com/${updater.REPO}/releases`;
  if (page.startsWith(`https://github.com/${updater.REPO}/`)) shell.openExternal(page);
});
ipcMain.handle('update:install', async () => {
  if (updateState.phase !== 'available' || !updateState.info) throw new Error('No update to install.');
  const info = updateState.info;
  try {
    setUpdate({ ...updateState, phase: 'downloading', pct: 0 });
    const file = await updater.downloadUpdate(info, path.join(app.getPath('temp'), 'frosted-aio-update'), (pct) =>
      win?.webContents.send('update', { ...updateState, phase: 'downloading', pct })
    );
    log('update downloaded:', file, '- starting the installer');
    updater.runInstaller(file);
    setTimeout(quitApp, 1500); // the installer replaces the app and starts the new version
  } catch (e) {
    log('update install failed:', e.message);
    setUpdate({ ...updateState, phase: 'available', message: e.message });
    throw e;
  }
});
// ---------- backup & restore ----------

const sendBackup = (b) => win?.webContents.send('backup', b);

ipcMain.handle('backup:info', () => ({ mediaBytes: Backup.dirBytes(mediaDir()), mediaFiles: fs.existsSync(mediaDir()) ? fs.readdirSync(mediaDir()).length : 0 }));

ipcMain.handle('backup:create', async (_e, includeMedia) => {
  const day = new Date().toISOString().slice(0, 10);
  const pick = await dialog.showSaveDialog(win, {
    title: 'Save a Frosted-AIO backup',
    defaultPath: path.join(app.getPath('documents'), `Frosted-AIO backup ${day}.zip`),
    filters: [{ name: 'Frosted-AIO backup', extensions: ['zip'] }]
  });
  if (pick.canceled || !pick.filePath) return null;
  sendBackup({ stage: 'saving', pct: 0 });
  try {
    const r = await Backup.createBackup({
      outFile: pick.filePath,
      settings,
      mediaDir: mediaDir(),
      thumbDir: thumbDir(),
      includeMedia: !!includeMedia,
      appVersion: app.getVersion(),
      onProgress: (pct) => sendBackup({ stage: 'saving', pct })
    });
    log('backup saved:', r);
    sendBackup({ stage: 'saved', ...r });
    return r;
  } catch (e) {
    log('backup failed:', e.message);
    sendBackup({ stage: 'error', message: e.message });
    throw e;
  }
});

ipcMain.handle('backup:show', (_e, file) => file && fs.existsSync(file) && shell.showItemInFolder(file));

// Every cooler file the settings and profiles point at.
function referencedFiles(s = settings) {
  const names = new Set();
  for (const d of [s, ...(s.profiles || []).map((p) => p.data || {})]) {
    for (const k of ['media', 'splitLeft', 'splitRight']) if (d[k]) names.add(d[k]);
  }
  for (const n of [s.poweronMedia, s.standbyMedia, s.idleVideo?.media]) if (n) names.add(n);
  return [...names].filter((n) => !/^default_/.test(n));
}

// Converts a restored original again and sends it under its old cooler name.
async function resendFile(deviceName, onPct) {
  const m = deviceName.match(/^(.+)\.h264_(\d+)x(\d+)$/);
  const src = m && path.join(mediaDir(), m[1]);
  if (!m || !Backup.SAFE_NAME.test(m[1]) || !fs.existsSync(src)) throw new Error(`No original for ${deviceName}`);
  const out = await convertMedia({ ffmpegDir: ffmpegDir(), src, size: m[2] === '1120' ? 'half' : 'full', outDir: mediaDir(), baseName: m[1], onProgress: (p) => onPct(p / 2) });
  try {
    if (!thumbFor(out.deviceName)) await makeThumb(out.deviceName, out.previewPath);
    const trackId = String(Date.now() % 1e6);
    const wait = waitForTransmit(trackId, (p) => onPct(50 + p / 2));
    if (!bridge?.transmitFile(out.h264Path, trackId)) throw new Error('The cooler is not connected.');
    await wait;
  } finally {
    fs.rm(out.h264Path, { force: true }, () => {});
  }
}

ipcMain.handle('backup:restore', async () => {
  if (uploading) throw new Error('Wait for the current upload to finish first.');
  const pick = await dialog.showOpenDialog(win, {
    title: 'Restore a Frosted-AIO backup',
    defaultPath: app.getPath('documents'),
    properties: ['openFile'],
    filters: [{ name: 'Frosted-AIO backup', extensions: ['zip'] }]
  });
  if (pick.canceled) return null;
  sendBackup({ stage: 'opening' });
  let opened;
  try {
    opened = await Backup.openBackup(pick.filePaths[0]);
  } catch (e) {
    sendBackup({ stage: 'error', message: e.message });
    throw e;
  }
  const { dir, manifest, settings: restored } = opened;
  try {
    const when = new Date(manifest.created).toLocaleString();
    const hasMedia = manifest.includesMedia && manifest.media?.length;
    const answer = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'Restore backup',
      message: 'Replace your Frosted-AIO settings with this backup?',
      detail:
        `Made ${when} with Frosted-AIO ${manifest.appVersion}.\n` +
        `Profiles: ${(manifest.profiles || []).join(', ') || 'none'}.\n` +
        (hasMedia ? `Media library: ${manifest.media.length} files.\n` : 'No media library in this backup.\n') +
        '\nYour current settings are saved next to the new ones as settings.before-restore.json, just in case. Start at sign-in and the desktop shortcut are not changed.',
      buttons: ['Restore', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (answer.response !== 0) {
      sendBackup({ stage: 'idle' });
      return null;
    }

    // Keep a copy of what we're replacing, then load the backup like a settings file.
    try {
      fs.copyFileSync(settingsFile(), path.join(app.getPath('userData'), 'settings.before-restore.json'));
    } catch {
      /* no settings file yet */
    }
    const copied = Backup.copyLibrary(dir, { mediaDir: mediaDir(), thumbDir: thumbDir(), includeMedia: !!hasMedia });
    loadSettings(restored);
    saveSettings();
    log('restored backup from', manifest.created, 'files copied:', copied);
    if (bridge?.device) pushAll();
    applyNowPlayingSetting();
    registerHotkeys();
    scheduleAutoSwitch();
    overlayChanged();
    applyRemote();
    scheduleUpdateChecks();
    for (const m of deviceMedia) m.thumb = thumbFor(m.fileName);
    win?.webContents.send('settings', settings);
    win?.webContents.send('media', deviceMedia);
    buildTrayMenu();

    // On a new PC or after a cooler reset, files the settings use may be missing from the cooler.
    const onCooler = new Set(deviceMedia.map((m) => m.fileName));
    const missing = bridge?.device ? referencedFiles().filter((n) => !onCooler.has(n)) : [];
    const canSend = missing.filter((n) => fs.existsSync(path.join(mediaDir(), n.replace(/\.h264_\d+x\d+$/, ''))));
    let sent = 0;
    if (canSend.length) {
      const up = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Restore backup',
        message: `${canSend.length} file${canSend.length > 1 ? 's' : ''} your settings use ${canSend.length > 1 ? "aren't" : "isn't"} on the cooler.`,
        detail: 'Convert and upload them from the backup now? This can take a few minutes.',
        buttons: ['Upload', 'Not now'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      });
      if (up.response === 0) {
        uploading = true;
        try {
          for (let i = 0; i < canSend.length; i++) {
            const label = `Uploading ${i + 1} of ${canSend.length}`;
            await resendFile(canSend[i], (pct) => sendBackup({ stage: 'uploading', label, pct: Math.round(pct) }));
            sent++;
          }
        } catch (e) {
          log('restore upload failed:', e.message);
          sendBackup({ stage: 'error', message: `Settings restored, but uploading stopped: ${e.message}` });
        } finally {
          uploading = false;
        }
        if (bridge?.device) {
          bridge.setUserConfig(userConfig());
          bridge.requestFileList();
        }
      }
    }
    const result = { stage: 'restored', copied, missing: missing.length, sent, profiles: settings.profiles.length };
    if (sent === canSend.length || !canSend.length) sendBackup(result);
    return settings;
  } finally {
    Backup.discard(dir);
  }
});

ipcMain.handle('history:days', () => {
  history ||= new StatsHistory(historyDir());
  return { dir: historyDir(), days: history.days() };
});
ipcMain.handle('history:read', (_e, day) => {
  history ||= new StatsHistory(historyDir());
  return history.read(day);
});
ipcMain.handle('history:open', () => {
  fs.mkdirSync(historyDir(), { recursive: true });
  return shell.openPath(historyDir());
});
ipcMain.handle('media:list', () => {
  bridge?.requestFileList();
  return deviceMedia;
});

app.on('second-instance', showWindow);

const startedAt = Date.now();
app.whenReady().then(() => {
  if (registering) return; // installer mode: no window, exits when the tasks are written
  app.setAppUserModelId('io.github.frosty9999.frosted-aio'); // Windows notifications show as Frosted-AIO
  loadSettings();
  log('started', app.isPackaged ? 'installed' : 'development', 'copy:', process.execPath, 'version', app.getVersion());
  migrateHistoryFolder();
  // Keep the no-prompt admin tasks pointing at this copy, and tidy up after installing.
  if (!uiTest) system
    .syncTasks(autostartOpts())
    .then((changed) => changed.length && log('updated tasks for this copy:', changed))
    .catch((e) => log('task sync failed:', e.message));
  if (app.isPackaged) {
    system
      .removeDevShortcut(app.getPath('desktop'))
      .then((removed) => removed && log('removed the development copy desktop icon'))
      .catch(() => {});
  }
  createWindow();
  detectHardwareNames().then((names) => {
    hwNames = names;
    log('hardware names:', names);
    win?.webContents.send('hw', names);
    if (bridge?.device) appliers.overlay(); // add the badges if the cooler connected first
  });
  createTray();
  startNowPlaying();
  scheduleUpdateChecks();
  registerHotkeys();
  scheduleAutoSwitch();
  overlayChanged();
  scheduleDriveChecks();
  if (settings.remote.enabled) applyRemote();
  if (uiTest) {
    // Feed the page sample stats every second, like a connected cooler would.
    setInterval(() => {
      Object.assign(stats, {
        cpu: { load: 25, temperature: 50 + Math.round(Math.random() * 10), frequency: 4800, power: 70 },
        gpu: { load: 30, temperature: 60, frequency: 1800, power: 140 },
        memory: { load: 40, frequency: 6000 },
        network: { down: 1.5e6, up: 2e5 }
      });
      if (process.env.FROSTED_HOT) stats.cpu.temperature = Number(process.env.FROSTED_HOT); // try the alerts
      if (fanTuner?.active) {
        // Pretend cooler: hotter under the tuner's load, cooler with faster fans.
        const load = fanTuner.state.phase === 'step' ? 1 : 0;
        stats.cpu.temperature = Math.round((38 + load * (62 - 0.3 * (lastFanPower ?? 100)) + Math.random() * 0.6) * 10) / 10;
      }
      updateTempSteps();
      // Try the pump warning, mic banner and locked mode: FROSTED_PUMP=0, FROSTED_MIC=1, FROSTED_LOCKED=1.
      stats.cooler = { fansSpeed: 1240, pumpSpeed: process.env.FROSTED_PUMP !== undefined && Date.now() - startedAt > 8000 ? Number(process.env.FROSTED_PUMP) : 2650 };
      if (process.env.FROSTED_MIC) micMuted = process.env.FROSTED_MIC === '1';
      if (process.env.FROSTED_LOCKED) locked = true;
      haveTemp = true;
      checkAlerts();
      updateRuleColors();
      readFileText();
      // Try the download banner: FROSTED_DOWNLOAD="Game name:seconds" counts up to 100% in that time.
      if (process.env.FROSTED_DOWNLOAD) {
        const [name, secs] = process.env.FROSTED_DOWNLOAD.split(':');
        const p = Math.min(1, (Date.now() - startedAt) / 1000 / (Number(secs) || 60));
        const total = 26e9;
        if (p < 1) downloadList = [{ id: 'test', name, source: 'steam', done: total * p, total, percent: Math.floor(p * 100), speed: 42e6, eta: ((1 - p) * total) / 42e6 }];
        else if (downloadList.length) {
          downloadList = [];
          if (settings.downloads.done) downloadReadyQueue.push(`${name} is ready to play`);
        }
      }
      updateDownloads();
      luminaTick();
      win?.webContents.send('stats', { ...liveStats(), fanPower: 40 });
    }, 1000);
    return log('UI test mode: not connecting to the cooler');
  }
  win.webContents.once('did-finish-load', () => connect());
  powerMonitor.on('resume', () => setTimeout(() => connect(), 3000));
  powerMonitor.on('lock-screen', () => onLockChange(true));
  powerMonitor.on('unlock-screen', () => onLockChange(false));
});

app.on('will-quit', () => globalShortcut.unregisterAll());

app.on('before-quit', () => {
  quitting = true;
  remote.stop();
  stopNowPlaying();
  fpsMeter?.stop();
  stopMic();
  fanTuner?.abort('quit');
  try {
    disconnect();
  } catch {
    /* quitting anyway */
  }
});

app.on('window-all-closed', () => {
  if (quitting || !settings.closeToTray) app.quit();
});
