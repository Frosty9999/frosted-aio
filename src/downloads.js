// Downloads in progress, for the pump screen: Steam games (from Steam's own library files, read every
// 2 seconds) and Windows downloads (Windows Update and the Microsoft Store, through downloads.ps1).
// Nothing is sent anywhere; this only reads files and asks Windows.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

// Steam's StateFlags: 512 means paused; any of these means it's working on the download.
const ACTIVE = 256 | 1024 | 1048576 | 2097152 | 4194304; // update running/started, downloading, staging, committing
const PAUSED = 512;

const vdfValue = (text, key) => {
  const m = new RegExp(`"${key}"\\s+"([^"]*)"`, 'i').exec(text);
  return m ? m[1] : '';
};

class Downloads {
  constructor({ log = () => {}, script = null } = {}) {
    this.log = log;
    this.script = script; // path to downloads.ps1
    this.steamRoot = null;
    this.libraries = [];
    this.libsReadAt = 0;
    this.steam = []; // [{ id, name, done, total }]
    this.windows = null; // { size, done, callers }
    this.proc = null;
    this.timer = null;
    this.samples = new Map(); // key -> [[time, bytes]] for the speed
    this.seen = new Map(); // key -> { name, total } while downloading, to notice when it finishes
    this.finished = []; // names that just finished (main.js takes them)
    this.options = { steam: true, windows: true };
  }

  start(options = {}) {
    this.options = { ...this.options, ...options };
    if (!this.timer) {
      this.timer = setInterval(() => this.readSteam(), 2000);
      this.readSteam();
    }
    if (this.options.windows) this.startWindows();
    else this.stopWindows();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.stopWindows();
    this.steam = [];
    this.windows = null;
    this.seen.clear();
    this.samples.clear();
  }

  get running() {
    return !!this.timer;
  }

  // ---------- Steam ----------
  findSteam() {
    if (this.steamRoot !== null) return Promise.resolve(this.steamRoot);
    return new Promise((resolve) => {
      execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true }, (err, out) => {
        const m = !err && /SteamPath\s+REG_SZ\s+(.+)/i.exec(String(out));
        this.steamRoot = m ? path.normalize(m[1].trim()) : 'C:\\Program Files (x86)\\Steam';
        resolve(this.steamRoot);
      });
    });
  }

  async readLibraries() {
    if (Date.now() - this.libsReadAt < 60000 && this.libraries.length) return this.libraries;
    this.libsReadAt = Date.now();
    const root = await this.findSteam();
    const libs = new Set([path.join(root, 'steamapps')]);
    try {
      const vdf = await fs.promises.readFile(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/gi)) libs.add(path.join(m[1].replace(/\\\\/g, '\\'), 'steamapps'));
    } catch {
      /* no Steam, or an old one without the file */
    }
    this.libraries = [...new Map([...libs].map((l) => [l.toLowerCase(), l])).values()]; // Steam writes the same path in two cases
    return this.libraries;
  }

  async readSteam() {
    if (!this.options.steam) {
      this.steam = [];
      return;
    }
    if (this.reading) return;
    this.reading = true;
    try {
      const found = [];
      for (const lib of await this.readLibraries()) {
        let files;
        try {
          files = (await fs.promises.readdir(lib)).filter((f) => /^appmanifest_\d+\.acf$/i.test(f));
        } catch {
          continue; // a library on a drive that isn't there now
        }
        for (const f of files) {
          let text;
          try {
            text = await fs.promises.readFile(path.join(lib, f), 'utf8');
          } catch {
            continue;
          }
          const flags = Number(vdfValue(text, 'StateFlags')) || 0;
          const total = Number(vdfValue(text, 'BytesToDownload')) || 0;
          const done = Number(vdfValue(text, 'BytesDownloaded')) || 0;
          if (!(flags & ACTIVE) || flags & PAUSED || total <= 0 || done >= total) continue;
          found.push({ id: 'steam:' + vdfValue(text, 'appid'), name: vdfValue(text, 'name') || 'Steam game', done, total });
        }
      }
      this.steam = found;
    } finally {
      this.reading = false;
    }
  }

  // ---------- Windows ----------
  startWindows() {
    if (this.proc || !this.script) return;
    const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, '-ParentPid', String(process.pid)], { windowsHide: true });
    this.proc = p;
    let buf = '';
    p.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) {
        try {
          const o = JSON.parse(l);
          if (o.error) {
            if (this.windowsError !== o.error) this.log('downloads: Windows said', o.error);
            this.windowsError = o.error;
            this.windows = null;
          } else this.windows = o.count > 0 && o.size > 0 ? { size: o.size, done: Math.min(o.done, o.size), callers: [].concat(o.callers || []) } : null;
        } catch {
          /* partial line */
        }
      }
    });
    p.on('exit', () => {
      if (this.proc === p) this.proc = null;
      this.windows = null;
    });
  }

  stopWindows() {
    const p = this.proc;
    this.proc = null;
    p?.kill();
    this.windows = null;
  }

  static windowsName(callers) {
    const c = callers.join(' ');
    if (/store|winstore/i.test(c)) return 'Microsoft Store';
    if (/wu|update/i.test(c)) return 'Windows Update';
    return 'Windows';
  }

  // ---------- what to show ----------
  // Every active download: { id, name, source, done, total, percent, speed (bytes/s), eta (seconds) }.
  // netDown (bytes/s) stands in for the speed while Steam hasn't written new numbers yet.
  list(netDown = 0) {
    const all = this.steam.map((d) => ({ ...d, source: 'steam' }));
    if (this.windows) all.push({ id: 'windows', name: Downloads.windowsName(this.windows.callers), source: 'windows', done: this.windows.done, total: this.windows.size });
    const now = Date.now();
    const live = new Set();
    const out = all.map((d) => {
      live.add(d.id);
      const s = this.samples.get(d.id) || [];
      if (!s.length || s[s.length - 1][1] !== d.done) s.push([now, d.done]);
      while (s.length > 2 && now - s[0][0] > 20000) s.shift();
      this.samples.set(d.id, s);
      let speed = s.length > 1 ? (s[s.length - 1][1] - s[0][1]) / ((s[s.length - 1][0] - s[0][0]) / 1000) : 0;
      if (!(speed > 0) || now - s[s.length - 1][0] > 15000) speed = all.length === 1 ? netDown : 0;
      const left = Math.max(0, d.total - d.done);
      this.seen.set(d.id, { name: d.name, total: d.total });
      return { ...d, percent: Math.max(0, Math.min(100, Math.floor((d.done / d.total) * 100))), speed, eta: speed > 0 ? left / speed : null };
    });
    // Gone from the list: finished, unless it was paused or cancelled (Steam marks those differently, so
    // only Steam games that are now fully installed count).
    for (const [id, info] of this.seen) {
      if (live.has(id)) continue;
      this.seen.delete(id);
      this.samples.delete(id);
      if (id !== 'windows' && this.installed(id)) this.finished.push(info.name); // Windows jobs come and go in pieces
    }
    return out.sort((a, b) => b.total - b.done - (a.total - a.done));
  }

  installed(id) {
    // Fully installed (flag 4) and nothing left: written by readSteam's last pass.
    const appid = id.split(':')[1];
    for (const lib of this.libraries) {
      try {
        const text = fs.readFileSync(path.join(lib, `appmanifest_${appid}.acf`), 'utf8');
        const flags = Number(vdfValue(text, 'StateFlags')) || 0;
        return (flags & 4) === 4 && !(flags & (ACTIVE | PAUSED | 2));
      } catch {
        /* not in this library */
      }
    }
    return false;
  }

  takeFinished() {
    const f = this.finished;
    this.finished = [];
    return f;
  }
}

// "42 MB/s", "850 KB/s"
function speedText(bps) {
  if (!(bps > 0)) return '';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(1)} GB/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} MB/s`;
  return `${Math.max(1, Math.round(bps / 1e3))} KB/s`;
}

// "3 min left", "1 h 20 min left", "under a minute left"
function etaText(secs) {
  if (secs === null || secs === undefined || !Number.isFinite(secs)) return '';
  if (secs < 60) return 'under a minute left';
  const m = Math.round(secs / 60);
  if (m < 60) return `${m} min left`;
  const h = Math.floor(m / 60);
  return h >= 48 ? `${Math.round(h / 24)} days left` : `${h} h ${m % 60} min left`;
}

module.exports = { Downloads, speedText, etaText };
