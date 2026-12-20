// Talks to Lumina (the user's RGB app) through its local API: http://127.0.0.1:<port>/api/v1, with an API key
// made in Lumina under Settings > Lumina API. Used for flashing the case lights on alerts and notifications,
// and (optionally) setting them to the pump screen's colour.
const http = require('http');

const PATTERNS = ['flash', 'pulse', 'strobe', 'solid'];

class LuminaClient {
  constructor({ port = 6750, key = '', log = () => {} } = {}) {
    this.port = port;
    this.key = key;
    this.log = log;
  }

  /** Resolves with the JSON reply; rejects with an Error whose .code is 'auth', 'offline', 'readonly' or 'http'. */
  request(method, path, body) {
    return new Promise((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : null;
      const req = http.request(
        {
          host: '127.0.0.1', port: this.port, path: `/api/v1${path}`, method, timeout: 3000,
          headers: { Authorization: `Bearer ${this.key}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) }
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (text += c));
          res.on('end', () => {
            let json = null;
            try {
              json = text ? JSON.parse(text) : {};
            } catch {
              /* not JSON */
            }
            if (res.statusCode >= 200 && res.statusCode < 300) return resolve(json || {});
            const msg = json?.error || `HTTP ${res.statusCode}`;
            const err = new Error(msg);
            err.code = res.statusCode === 401 ? 'auth' : /read-only/i.test(msg) ? 'readonly' : 'http';
            reject(err);
          });
        }
      );
      req.on('timeout', () => req.destroy(Object.assign(new Error('Lumina did not answer'), { code: 'offline' })));
      req.on('error', (e) => reject(e.code === 'offline' ? e : Object.assign(new Error(e.code === 'ECONNREFUSED' ? "Lumina isn't running" : e.message), { code: 'offline' })));
      if (data) req.write(data);
      req.end();
    });
  }

  state() {
    return this.request('GET', '/state');
  }

  /** An alert on top of whatever effect is running; Lumina goes back to it by itself. */
  flash(color, pattern = 'pulse', seconds = 3) {
    return this.request('POST', '/flash', {
      color,
      pattern: PATTERNS.includes(pattern) ? pattern : 'pulse',
      seconds: Math.max(0.3, Math.min(30, Number(seconds) || 3))
    });
  }

  /** Change the lighting: { type: 'color', hex } / { type: 'profile', id } / ... */
  action(a) {
    return this.request('POST', '/action', a);
  }
}

// Pastel or dim screen colours look washed out on LEDs: full brightness, and more saturation unless it's a grey.
function ledColor(hex) {
  const n = parseInt(String(hex || '').replace('#', ''), 16);
  if (!Number.isFinite(n)) return '#ffffff';
  let r = ((n >> 16) & 255) / 255;
  let g = ((n >> 8) & 255) / 255;
  let b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 0.01) return '#ffffff';
  const s = (max - min) / max;
  if (s < 0.12) return '#ffffff';
  const ns = Math.min(1, s * 1.6 + 0.15);
  [r, g, b] = [r, g, b].map((v) => (max - (max - v) * (ns / s)) / max);
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
}

module.exports = { LuminaClient, ledColor, PATTERNS };
