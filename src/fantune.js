// Automatic fan-curve tuning: load every CPU core, step the fans down from 100% and note where the
// temperature settles at each speed. The quietest speed that keeps a full load under the target becomes
// the curve's working point. Stops (fans to 100%) if the CPU reaches the safety limit.

const os = require('os');
const { Worker } = require('worker_threads');

const STEPS = [100, 75, 55, 40, 30, 20];
const SAFETY = 95; // °C: stop and go back to full speed
const STRESS = `
  const { parentPort } = require('worker_threads');
  let x = 0;
  for (;;) { for (let i = 0; i < 5e6; i++) x = Math.sqrt(x + i) * 1.0001; if (x === -1) parentPort.postMessage(x); }
`;

class FanTuner {
  /**
   * setFan(p): drive the fans. getTemp(): CPU °C. onUpdate(state): progress for the window.
   * timing: { idle, min, max, window } in seconds (shortened in UI tests).
   */
  constructor({ setFan, getTemp, onUpdate, log, timing }) {
    this.setFan = setFan;
    this.getTemp = getTemp;
    this.onUpdate = onUpdate || (() => {});
    this.log = log || (() => {});
    this.t = { idle: 20, min: 45, max: 150, window: 20, ...(timing || {}) };
    this.workers = [];
    this.timer = null;
    this.state = null;
  }

  get active() {
    return !!this.state && ['idle', 'step'].includes(this.state.phase);
  }

  start({ target = 80, minFan = 20 } = {}) {
    if (this.active) return this.state;
    target = Math.max(60, Math.min(90, Math.round(Number(target) || 80)));
    minFan = Math.max(0, Math.min(50, Math.round(Number(minFan) || 0)));
    const steps = STEPS.filter((p) => p >= minFan);
    if (!steps.includes(minFan) && minFan > 0) steps.push(minFan);
    this.state = { phase: 'idle', target, minFan, steps, step: -1, fan: steps[0], temp: null, idleTemp: null, results: [], curve: null, message: 'Measuring the idle temperature', started: Date.now(), stepStarted: Date.now() };
    this.samples = [];
    this.setFan(steps[0]);
    this.log('fan tuning: start', { target, minFan, steps });
    this.timer = setInterval(() => this._tick(), 1000);
    this._emit();
    return this.state;
  }

  _startStress() {
    const n = Math.max(1, os.cpus().length);
    for (let i = 0; i < n; i++) {
      try {
        const w = new Worker(STRESS, { eval: true });
        w.on('error', () => {});
        this.workers.push(w);
      } catch (e) {
        this.log('fan tuning: worker failed', e.message);
      }
    }
  }

  _stopStress() {
    for (const w of this.workers) w.terminate().catch(() => {});
    this.workers = [];
  }

  _tick() {
    const s = this.state;
    const temp = Number(this.getTemp()) || 0;
    s.temp = temp;
    this.samples.push(temp);
    if (this.samples.length > 600) this.samples.shift();
    const secs = (Date.now() - s.stepStarted) / 1000;
    s.elapsed = Math.round((Date.now() - s.started) / 1000);

    if (s.phase === 'idle') {
      if (secs >= this.t.idle) {
        s.idleTemp = avg(this.samples.slice(-10));
        this._startStress();
        this._nextStep();
      }
      return this._emit();
    }

    // Too hot: back to full speed, keep what we measured.
    if (temp >= SAFETY) {
      this.setFan(100);
      s.results.push({ fan: s.fan, temp: Math.round(temp), hot: true });
      this.log('fan tuning: safety limit at', s.fan, '%', temp, '°C');
      return this._finish(`The CPU reached ${SAFETY} °C at ${s.fan}% so the test stopped there.`);
    }

    const win = this.samples.slice(-this.t.window);
    const settled = secs >= this.t.min && win.length >= this.t.window && Math.max(...win) - Math.min(...win) <= 1.5;
    s.progress = Math.min(1, secs / this.t.max);
    if (settled || secs >= this.t.max) {
      const steady = Math.round(avg(win.slice(-Math.ceil(this.t.window / 2))) * 10) / 10;
      s.results.push({ fan: s.fan, temp: steady });
      this.log('fan tuning:', s.fan, '% ->', steady, '°C', settled ? '' : '(not fully settled)');
      // Already well over the target: slower speeds will only be hotter.
      if (steady >= s.target + 6 || s.step >= s.steps.length - 1) return this._finish();
      this._nextStep();
    }
    this._emit();
  }

  _nextStep() {
    const s = this.state;
    s.phase = 'step';
    s.step++;
    s.fan = s.steps[s.step];
    s.stepStarted = Date.now();
    s.progress = 0;
    s.message = `Full CPU load, fans at ${s.fan}%`;
    this.samples = [];
    this.setFan(s.fan);
  }

  _finish(note) {
    const s = this.state;
    clearInterval(this.timer);
    this._stopStress();
    s.phase = 'done';
    s.curve = buildCurve(s);
    s.workFan = s.curve.workFan;
    s.message = note || `Done in ${Math.round((Date.now() - s.started) / 60000) || 1} min.`;
    this.log('fan tuning: done', { results: s.results, idle: s.idleTemp, curve: s.curve.points });
    this.onUpdate(s, true);
  }

  abort(why = 'stopped') {
    if (!this.active) return;
    clearInterval(this.timer);
    this._stopStress();
    this.state.phase = 'aborted';
    this.state.message = why === 'quit' ? 'Stopped (app closing).' : why === 'disconnected' ? 'Stopped: the cooler disconnected.' : 'Stopped.';
    this.log('fan tuning: aborted', why);
    this.onUpdate(this.state, true);
  }

  _emit() {
    this.onUpdate(this.state, false);
  }
}

const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

/**
 * The curve: quiet (minimum speed) up to just above idle, a ramp to the working speed a few degrees under
 * the target, then quickly to 100% past it. 8 points [°C, %] like the fan editor uses.
 */
function buildCurve(s) {
  const ok = s.results.filter((r) => !r.hot).sort((a, b) => a.fan - b.fan);
  const goal = s.target - 2;
  // The slowest measured speed that holds the goal, interpolated with the next slower one.
  let workFan = 100;
  for (let i = 0; i < ok.length; i++) {
    if (ok[i].temp <= goal) {
      workFan = ok[i].fan;
      const slower = ok[i - 1];
      if (slower && slower.temp > goal) workFan = Math.round(slower.fan + ((slower.temp - goal) / (slower.temp - ok[i].temp)) * (ok[i].fan - slower.fan));
      break;
    }
  }
  const minFan = Math.min(s.minFan || 20, workFan);
  const idle = Math.max(25, Math.min(s.target - 25, Math.round((s.idleTemp || 40) + 5)));
  const b = s.target - 3;
  const lerp = (f) => [Math.round(idle + (b - idle) * f), Math.round(minFan + (workFan - minFan) * f)];
  const points = [
    [0, minFan],
    [idle, minFan],
    lerp(1 / 3),
    lerp(2 / 3),
    [b, workFan],
    [s.target, Math.round(workFan + (100 - workFan) / 2)],
    [Math.min(99, s.target + 5), 100],
    [100, 100]
  ];
  // Strictly increasing temperatures, never-decreasing speeds.
  for (let i = 1; i < points.length; i++) {
    points[i][0] = Math.max(points[i][0], points[i - 1][0] + 1);
    points[i][1] = Math.max(points[i][1], points[i - 1][1]);
  }
  points[points.length - 1][0] = Math.max(100, points[points.length - 2][0] + 1);
  return { points, workFan };
}

module.exports = { FanTuner, buildCurve, SAFETY, STEPS };
