// Frame rate of the game in front, from Intel PresentMon (MIT, bundled in resources\presentmon).
// PresentMon reads Windows' graphics events (ETW), so it needs administrator rights, which the app has.
// It prints one CSV line per frame; we count frames per program each second and report the program
// whose window is in front (or, while another window like this app is in front, the last one that was).

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const EXE = 'frosted-presentmon.exe'; // renamed copy, so cleaning up never touches someone's own PresentMon
const SESSION = 'FrostedAIO';
const SKIP = new Set(['dwm.exe', 'frosted-aio.exe', 'electron.exe', 'explorer.exe', 'searchhost.exe', 'startmenuexperiencehost.exe', 'shellexperiencehost.exe', 'textinputhost.exe']);

class FpsMeter {
  /** dir: folder with frosted-presentmon.exe. script: fps-foreground.ps1. */
  constructor({ dir, script, log }) {
    this.exe = path.join(dir, EXE);
    this.script = script;
    this.log = log || (() => {});
    this.current = null; // { fps, frameTime, app }
    this.error = '';
    this.running = false;
    this.pm = null;
    this.fg = null;
    this.fgPid = 0;
    this.lastPid = 0;
    this.frames = new Map(); // pid -> { app, n, ms }
    this.timer = null;
    this.retry = null;
    this.onFrames = null; // (app, frameTimesMs[], fps) once a second for the program measured
  }

  get available() {
    return fs.existsSync(this.exe);
  }

  start() {
    if (this.running) return;
    if (!this.available) {
      this.error = 'PresentMon is missing from this install.';
      return;
    }
    this.running = true;
    this.error = '';
    // A PresentMon left behind by a crash would keep the session busy.
    execFile('taskkill', ['/F', '/IM', EXE], { windowsHide: true }, () => this._spawn());
  }

  _spawn() {
    if (!this.running) return;
    const args = ['--output_stdout', '--no_console_stats', '--v1_metrics', '--session_name', SESSION, '--stop_existing_session',
      '--no_track_input', '--no_track_gpu', '--no_track_display', '--exclude', 'dwm.exe'];
    const pm = spawn(this.exe, args, { windowsHide: true });
    this.pm = pm;
    let buf = '';
    let cols = null;
    pm.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const f = line.split(',');
        if (!cols) {
          const lower = f.map((x) => x.toLowerCase());
          cols = { app: lower.indexOf('application'), pid: lower.indexOf('processid'), ms: lower.indexOf('msbetweenpresents') };
          if (cols.app < 0 || cols.pid < 0 || cols.ms < 0) {
            this.log('fps: unexpected PresentMon columns', line.slice(0, 200));
            cols = null;
          }
          continue;
        }
        const pid = Number(f[cols.pid]);
        const ms = Number(f[cols.ms]);
        if (!pid || !(ms > 0)) continue;
        let e = this.frames.get(pid);
        if (!e) this.frames.set(pid, (e = { app: f[cols.app], n: 0, ms: 0, list: [] }));
        e.n++;
        e.ms += ms;
        if (e.list.length < 2000) e.list.push(ms);
      }
    });
    let err = '';
    pm.stderr.on('data', (d) => (err = (err + d).slice(-400)));
    pm.on('error', (e) => (this.error = e.message));
    pm.on('exit', (code) => {
      if (this.pm !== pm) return;
      this.pm = null;
      this.current = null;
      if (!this.running) return;
      this.error = /access|denied|elevat|administrator/i.test(err) ? 'Needs administrator rights.' : `PresentMon stopped (${code}).`;
      this.log('fps: PresentMon exited', code, err.trim().slice(0, 300), '- restarting in 15 s');
      this.retry = setTimeout(() => this._spawn(), 15000);
    });

    if (!this.fg) this._foreground();
    let last = Date.now();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      const now = Date.now();
      const secs = Math.max(0.2, (now - last) / 1000);
      last = now;
      this._report(secs);
    }, 1000);
  }

  // Which process owns the window in front (a small PowerShell loop, one PID per second).
  _foreground() {
    const fg = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, '-ParentPid', String(process.pid)], { windowsHide: true });
    this.fg = fg;
    let buf = '';
    fg.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) if (/^\d+$/.test(l.trim())) this.fgPid = Number(l.trim());
    });
    fg.on('exit', () => {
      if (this.fg === fg) this.fg = null;
      if (this.running) setTimeout(() => this.running && !this.fg && this._foreground(), 5000);
    });
  }

  _report(secs) {
    const frames = this.frames;
    this.frames = new Map();
    const pick = (pid) => {
      const e = frames.get(pid);
      return e && e.n >= 2 && !SKIP.has(String(e.app).toLowerCase()) ? e : null;
    };
    let pid = 0;
    if (pick(this.fgPid)) pid = this.fgPid;
    else if (pick(this.lastPid)) pid = this.lastPid; // e.g. alt-tabbed to this app while the game keeps running
    const e = pid && frames.get(pid);
    if (!e) {
      this.current = null;
      return;
    }
    this.lastPid = pid;
    const fps = e.n / secs;
    const frameTime = e.ms / e.n;
    // The game summary (main.js) collects every second's frame times.
    try {
      this.onFrames?.(String(e.app).replace(/\.exe$/i, ''), e.list, fps);
    } catch {
      /* never let a listener stop the meter */
    }
    // Light smoothing so the number doesn't jump every second.
    const prev = this.current && this.current.pid === pid ? this.current : null;
    this.current = {
      pid,
      app: String(e.app).replace(/\.exe$/i, ''),
      fps: prev ? prev.fps * 0.4 + fps * 0.6 : fps,
      frameTime: prev ? prev.frameTime * 0.4 + frameTime * 0.6 : frameTime
    };
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer);
    clearTimeout(this.retry);
    this.current = null;
    const pm = this.pm;
    this.pm = null;
    pm?.kill();
    const fg = this.fg;
    this.fg = null;
    fg?.kill();
    // Close the ETW session too (killing PresentMon leaves it open).
    if (fs.existsSync(this.exe)) execFile(this.exe, ['--session_name', SESSION, '--terminate_existing_session'], { windowsHide: true, timeout: 10000 }, () => {});
  }
}

// ---------- Bluetooth battery levels ----------
// Windows keeps the battery % of connected Bluetooth devices (controllers, headsets, mice) as a device property.
const BATTERY_SCRIPT = [
  "$k = '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'",
  '$list = @(Get-PnpDevice -PresentOnly -Class Bluetooth -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq "OK" } | ForEach-Object {',
  '  $b = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName $k -ErrorAction SilentlyContinue).Data',
  '  if ($null -ne $b) { [pscustomobject]@{ name = $_.FriendlyName; level = [int]$b } }',
  '})',
  'ConvertTo-Json -Compress -InputObject $list'
].join('\n');

/** [{ name, level }] for connected Bluetooth devices that report a battery. */
function batteryLevels() {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', BATTERY_SCRIPT], { windowsHide: true, timeout: 30000 }, (err, out) => {
      if (err) return resolve([]);
      try {
        let list = JSON.parse(String(out).trim() || '[]');
        if (!Array.isArray(list)) list = [list];
        const seen = new Set();
        resolve(list.filter((d) => d && d.name && Number.isFinite(d.level) && !seen.has(d.name) && seen.add(d.name))
          .map((d) => ({ name: String(d.name), level: Math.max(0, Math.min(100, d.level)) })));
      } catch {
        resolve([]);
      }
    });
  });
}

module.exports = { FpsMeter, batteryLevels, EXE };
