// The stats overlay drawn on the Panorama SE screen (2240x1080): which items exist, how they're laid out,
// and the exact label groups sent to the cooler. Shared by the main process (what the cooler gets) and
// the renderer (the preview), so the two always match. Loaded with require() in main and a <script> tag
// in the renderer (window.Overlay).

(function (root) {
  const W = 2240;
  const H = 1080;
  const MARGIN_X = 60;
  const COLUMN_Y = [179, 416, 652, 888];
  // Now Playing is one centred line, at the top between the CPU/GPU badges or at the bottom between the
  // bottom-left and bottom-right stats. Either way the stats keep their normal positions and size.
  const NP_TOP_Y = 70;
  const NP_BOTTOM_Y = 975; // level with the numbers of the bottom stat row
  const NP_SIZE = 34;
  const NP_CENTER_X = 700;
  const NP_CENTER_W = 840;

  // Fonts built into the cooler's firmware, found by probing it: an unknown name draws nothing.
  // Ids are what the cooler expects: <family>-<weight>[-italic], with "<family>-italic" for regular italic.
  const WEIGHTS = {
    thin: { name: 'Thin', css: 100 },
    extralight: { name: 'ExtraLight', css: 200 },
    light: { name: 'Light', css: 300 },
    regular: { name: 'Regular', css: 400 },
    medium: { name: 'Medium', css: 500 },
    semibold: { name: 'SemiBold', css: 600 },
    bold: { name: 'Bold', css: 700 },
    extrabold: { name: 'ExtraBold', css: 800 },
    black: { name: 'Black', css: 900 }
  };
  const ALL_WEIGHTS = Object.keys(WEIGHTS);
  const FAMILIES = {
    roboto: { name: 'Roboto', weights: ALL_WEIGHTS, italic: ALL_WEIGHTS, chars: 0.55, css: { family: 'Roboto Cooler', stretch: '100%' } },
    'roboto-condensed': { name: 'Roboto Condensed', weights: ALL_WEIGHTS, italic: ['regular', 'bold'], chars: 0.45, css: { family: 'Roboto Cooler', stretch: '75%' } },
    'roboto-semicondensed': { name: 'Roboto SemiCondensed', weights: ['regular'], italic: [], chars: 0.5, css: { family: 'Roboto Cooler', stretch: '87.5%' } },
    // KANALI shrinks Orbitron numbers by 50/160 so they fit the same space; we do the same.
    orbitron: { name: 'Orbitron', weights: ['regular', 'medium', 'bold', 'black'], italic: [], chars: 0.78, valueScale: 1 - 50 / 160, css: { family: 'Orbitron Cooler', stretch: '100%' } }
  };
  const fontId = (family, weight, italic) => (italic && weight === 'regular' ? `${family}-italic` : `${family}-${weight}${italic ? '-italic' : ''}`);
  const FONTS = {};
  for (const [family, f] of Object.entries(FAMILIES)) {
    for (const weight of f.weights) {
      for (const italic of f.italic.includes(weight) ? [false, true] : [false]) {
        FONTS[fontId(family, weight, italic)] = {
          family, weight, italic,
          name: `${f.name} ${WEIGHTS[weight].name}${italic ? ' Italic' : ''}`.replace(' Regular Italic', ' Italic'),
          valueScale: f.valueScale || 1,
          chars: f.chars,
          css: { fontFamily: `'${f.css.family}', 'Segoe UI', sans-serif`, fontWeight: WEIGHTS[weight].css, fontStyle: italic ? 'italic' : 'normal', fontStretch: f.css.stretch }
        };
      }
    }
  }

  const SENSOR_COUNT = 8;
  const SMART_COUNT = 4;
  const SMART_NAMES = Array.from({ length: SMART_COUNT }, (_, i) => `Smart ${i + 1}`);
  const SMART_WHEN = {
    game: { name: 'a game is running', test: (s) => !!(s.game || s.fps) },
    music: { name: 'music is playing', test: (_s, c) => !!c.nowPlaying?.playing },
    gpu: { name: 'the GPU is busy', test: (s) => (Number(s.gpu?.load) || 0) >= 30 },
    cpuHot: { name: 'the CPU is hot (70°+)', test: (s) => (Number(s.cpu?.temperature) || 0) >= 70 }
  };
  const SMART_DEFAULT = { when: 'game', a: 'FPS', b: 'Clock' };
  /** The stat a Smart item shows right now. */
  function smartPick(sm, s, c) {
    const w = SMART_WHEN[sm.when] || SMART_WHEN.game;
    return w.test(s || {}, c || {}) ? sm.a : sm.b;
  }
  /** Every stat a page list really uses (Smart items count as both of their stats). */
  function usedNames(list, smart) {
    const out = new Set();
    for (const n of list || []) {
      out.add(n);
      const k = SMART_NAMES.indexOf(n);
      if (k >= 0) {
        const sm = { ...SMART_DEFAULT, ...((smart || [])[k] || {}) };
        out.add(sm.a);
        out.add(sm.b);
      }
    }
    return out;
  }
  const SENSOR_NAMES = Array.from({ length: SENSOR_COUNT }, (_, i) => `Sensor ${i + 1}`);
  const PRESETS = {
    columns: { name: 'Two columns', max: 8, slotted: true },
    left: { name: 'Left column', max: 4, slotted: true },
    right: { name: 'Right column', max: 4, slotted: true },
    row: { name: 'Bottom row', max: 4 },
    // Free: 16 slots, each drawn wherever it was dragged to (overlayStyle.positions), else at a default spot
    // (1-8 where Two columns puts them, 9-16 in two middle columns). The cooler draws 32 stat groups fine
    // (tested), so 16 stats still fit with the shadow effect's copies.
    free: { name: 'Free', max: 16, slotted: true }
  };
  const EFFECTS = ['none', 'shadow', 'box'];
  const MAX_SLOTS = 16;

  const fmtRate = (bytesPerSec) => {
    const b = Math.max(0, Number(bytesPerSec) || 0);
    if (b >= 1024 * 1024) return { value: (b / 1024 / 1024).toFixed(b >= 10 * 1024 * 1024 ? 0 : 1), unit: 'MB/s' };
    return { value: String(Math.round(b / 1024)), unit: 'KB/s' };
  };
  // ---------- clock and date formats (settings.clockFormat) ----------
  // hours: 'auto' (Windows' setting) | '12' | '24'; seconds: bool;
  // date: 'short' (Dec 6) | 'dayfirst' (6 Dec) | 'mdy' (12/06) | 'dmy' (06/12) | 'iso' (2026-12-06)
  const CLOCK_DEFAULTS = { hours: 'auto', seconds: false, date: 'short' };
  const clockOptions = (o) => ({ ...CLOCK_DEFAULTS, ...(o || {}) });
  function fmtTime(d, o) {
    o = clockOptions(o);
    const opt = { hour: '2-digit', minute: '2-digit' };
    if (o.seconds) opt.second = '2-digit';
    if (o.hours === '12') opt.hour12 = true;
    if (o.hours === '24') opt.hourCycle = 'h23';
    return d.toLocaleTimeString([], opt);
  }
  function fmtDate(d, o, withYear) {
    o = clockOptions(o);
    const p = (n) => String(n).padStart(2, '0');
    const M = p(d.getMonth() + 1);
    const D = p(d.getDate());
    switch (o.date) {
      case 'dayfirst': return `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })}${withYear ? ` ${d.getFullYear()}` : ''}`;
      case 'mdy': return withYear ? `${M}/${D}/${d.getFullYear()}` : `${M}/${D}`;
      case 'dmy': return withYear ? `${D}/${M}/${d.getFullYear()}` : `${D}/${M}`;
      case 'iso': return withYear ? `${d.getFullYear()}-${M}-${D}` : `${M}-${D}`;
      default: return withYear ? d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }
  }

  const temp = (c, ctx) => (ctx.unit === 'Fahrenheit' ? Math.floor(c * 1.8 + 32) : Math.round(c));
  const tempUnit = (ctx) => (ctx.unit === 'Fahrenheit' ? '°F' : '°C');

  // Every overlay item: button label, title on the screen, and how to read its value and unit.
  // `get(stats, ctx)` returns { value, unit, title? } (title only when it changes, like the date).
  const ITEMS = {
    'CPU Temperature': { short: 'CPU Temp', title: 'CPU TEMP', get: (s, c) => ({ value: temp(s.cpu.temperature, c), unit: tempUnit(c) }) },
    'CPU Usage': { short: 'CPU Usage', title: 'CPU Usage', get: (s) => ({ value: s.cpu.load, unit: '%' }) },
    'CPU Frequency': { short: 'CPU Clock', title: 'CPU Clock', get: (s) => ({ value: s.cpu.frequency, unit: 'MHz' }) },
    'CPU Power': { short: 'CPU Power', title: 'CPU Power', get: (s) => ({ value: s.cpu.power, unit: 'W' }) },
    'GPU Temperature': { short: 'GPU Temp', title: 'GPU TEMP', get: (s, c) => ({ value: temp(s.gpu.temperature, c), unit: tempUnit(c) }) },
    'GPU Usage': { short: 'GPU Usage', title: 'GPU Usage', get: (s) => ({ value: s.gpu.load, unit: '%' }) },
    'GPU Frequency': { short: 'GPU Clock', title: 'GPU Clock', get: (s) => ({ value: s.gpu.frequency, unit: 'MHz' }) },
    'GPU Power': { short: 'GPU Power', title: 'GPU Power', get: (s) => ({ value: s.gpu.power, unit: 'W' }) },
    'Memory Usage': { short: 'RAM Usage', title: 'Memory Usage', get: (s) => ({ value: s.memory.load, unit: '%' }) },
    'Memory Frequency': { short: 'RAM Clock', title: 'Memory Clock', get: (s) => ({ value: s.memory.frequency, unit: 'MHz' }) },
    'Network Down': { short: 'Download', title: 'Download', get: (s) => fmtRate(s.network?.down) },
    'Network Up': { short: 'Upload', title: 'Upload', get: (s) => fmtRate(s.network?.up) },
    'Disk Usage': { short: 'Disk C:', title: 'Disk C:', get: (s) => ({ value: s.disk?.load ?? 0, unit: '%' }) },
    'Fan Power': { short: 'Fan %', title: 'Fan', get: (s) => ({ value: s.fanPower ?? 0, unit: '%' }) },
    'Pump Speed': { short: 'Pump Speed', title: 'Pump', get: (s) => ({ value: s.cooler.pumpSpeed, unit: 'RPM' }) },
    'Fan Speed': { short: 'Fan Speed', title: 'Fans', get: (s) => ({ value: s.cooler.fansSpeed, unit: 'RPM' }) },
    Clock: {
      short: 'Clock',
      title: 'date',
      get: (_s, c) => {
        const d = c.now || new Date();
        return { title: fmtDate(d, c.clock, true), value: fmtTime(d, c.clock), unit: '' };
      }
    },
    Date: {
      short: 'Date',
      title: 'weekday',
      get: (_s, c) => {
        const d = c.now || new Date();
        return { title: d.toLocaleDateString([], { weekday: 'long' }), value: fmtDate(d, c.clock, false), unit: '' };
      }
    },
    'Custom Text': { short: 'Custom text', title: '', get: (_s, c) => ({ value: (c.customText || '').slice(0, 24) || ' ', unit: '' }) },
    // Frame rate of the game in front (PresentMon). The title names the program.
    FPS: {
      short: 'FPS',
      title: 'FPS',
      get: (s) => {
        const f = s.fps || {};
        return { title: f.app ? `FPS · ${String(f.app).slice(0, 18)}` : 'FPS', value: f.fps > 0 ? String(Math.round(f.fps)) : '--', unit: f.fps > 0 ? 'FPS' : '' };
      }
    },
    'Frame Time': {
      short: 'Frame time',
      title: 'Frame Time',
      get: (s) => ({ value: s.fps?.frameTime > 0 ? s.fps.frameTime.toFixed(1) : '--', unit: s.fps?.frameTime > 0 ? 'ms' : '' })
    },
    // Battery of a Bluetooth device (controller, headset, mouse). The title is the device's name.
    Battery: {
      short: 'Battery',
      title: 'Battery',
      get: (_s, c) => {
        const b = c.battery;
        return b ? { title: String(b.name).slice(0, 22), value: String(b.level), unit: '%' } : { title: 'Battery', value: '--', unit: '' };
      }
    }
  };
  // Hours:minutes from seconds ("5:07"), or days and hours past a day ("2d 5h").
  const span = (secs) => {
    const m = Math.floor(Math.max(0, Number(secs) || 0) / 60);
    const d = Math.floor(m / 1440);
    if (d) return { value: `${d}d ${Math.floor((m % 1440) / 60)}h`, unit: '' };
    return { value: `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`, unit: 'h' };
  };
  ITEMS.Uptime = { short: 'Uptime', title: 'Uptime', get: (s) => span(s.uptime) };
  ITEMS['Game Time'] = {
    short: 'Game time',
    title: 'Game Time',
    get: (s) => (s.game ? { title: `Playing · ${String(s.game.app).slice(0, 16)}`, ...span(s.game.seconds) } : { title: 'Game Time', value: '--', unit: '' })
  };
  ITEMS.Microphone = { short: 'Mic', title: 'Mic', get: (_s, c) => ({ value: c.micMuted === true ? 'Muted' : c.micMuted === false ? 'On' : '--', unit: '' }) };
  // Any sensor LibreHardwareMonitor sees (main.js formats them into stats.custom[i]). One per stat slot.
  for (let i = 0; i < SENSOR_COUNT; i++) {
    ITEMS[`Sensor ${i + 1}`] = {
      short: `Sensor ${i + 1}`,
      title: 'Sensor',
      get: (s) => {
        const v = s.custom?.[i];
        return v ? { title: v.title || 'Sensor', value: v.value, unit: v.unit } : { title: `Sensor ${i + 1}`, value: '--', unit: '' };
      }
    };
  }
  // Smart 1-4: shows one stat while something is true (a game runs, music plays, the GPU is busy), else
  // another. settings.smartItems[i] = { when, a, b } comes in as ctx.smart.
  for (let i = 0; i < SMART_COUNT; i++) {
    ITEMS[`Smart ${i + 1}`] = {
      short: `Smart ${i + 1}`,
      title: 'Smart',
      get: (s, c) => {
        const sm = c.smart?.[i] || {};
        const name = smartPick(sm, s, c);
        if (!name || !ITEMS[name] || SMART_NAMES.includes(name)) return { title: `Smart ${i + 1}`, value: '--', unit: '' };
        return read(name, s, c);
      }
    };
  }
  // The first line of a text file (settings.fileText, read by main.js every second into ctx.fileText).
  ITEMS['File Text'] = {
    short: 'Text file',
    title: 'File',
    get: (_s, c) => {
      const f = c.fileText;
      return f ? { title: f.title || 'File', value: f.text || ' ', unit: '' } : { title: 'File', value: '--', unit: '' };
    }
  };
  // The biggest download in progress (Steam game or Windows Update), from main.js's downloads.js as ctx.download.
  ITEMS['Download Progress'] = {
    short: 'Download %',
    title: 'Download',
    get: (_s, c) => {
      const d = c.download;
      return d ? { title: String(d.name).slice(0, 22), value: String(d.percent), unit: '%' } : { title: 'Download', value: '--', unit: '' };
    }
  };
  // Streaming (main.js fills stats.stream from stream.js).
  const count = (n) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return '--';
    if (n < 10000) return n.toLocaleString('en-US');
    if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e5 ? 1 : 0)}K`;
    return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M`;
  };
  ITEMS.Viewers = {
    short: 'Viewers',
    title: 'Viewers',
    get: (s) => {
      const t = s.stream;
      if (!t || t.error || t.platform === 'youtube') return { title: 'Viewers', value: '--', unit: '' };
      return t.live ? { title: 'Live viewers', value: count(t.viewers), unit: '' } : { title: 'Viewers', value: 'Offline', unit: '' };
    }
  };
  ITEMS.Followers = {
    short: 'Followers',
    title: 'Followers',
    get: (s) => {
      const t = s.stream;
      const title = t?.platform === 'youtube' ? 'Subscribers' : 'Followers';
      return { title, value: t && !t.error ? count(t.followers) : '--', unit: '' };
    }
  };

  // How the "Add stat" dropdown groups the items.
  const ITEM_GROUPS = [
    ['CPU', ['CPU Temperature', 'CPU Usage', 'CPU Frequency', 'CPU Power']],
    ['Graphics card', ['GPU Temperature', 'GPU Usage', 'GPU Frequency', 'GPU Power']],
    ['Memory and drive', ['Memory Usage', 'Memory Frequency', 'Disk Usage']],
    ['Cooling', ['Fan Power', 'Fan Speed', 'Pump Speed']],
    ['Gaming', ['FPS', 'Frame Time', 'Game Time']],
    ['Network and streaming', ['Network Down', 'Network Up', 'Download Progress', 'Viewers', 'Followers']],
    ['Time', ['Clock', 'Date', 'Uptime']],
    ['Other', ['Custom Text', 'File Text', 'Battery', 'Microphone']],
    ['Any sensor', SENSOR_NAMES],
    ['Smart (switches between two)', SMART_NAMES]
  ];

  // Items whose title can change while showing (sent with the per-second text).
  const LIVE_TITLES = ['Clock', 'Date', 'FPS', 'Battery', 'Game Time', 'Viewers', 'Followers', 'File Text', 'Download Progress', ...SMART_NAMES];
  const TEMP_ITEMS = { 'CPU Temperature': 'cpu', 'GPU Temperature': 'gpu' };
  const ITEM_ORDER = Object.keys(ITEMS);

  const style = (st = {}) => ({
    font: FONTS[st.font] ? st.font : 'roboto-regular',
    size: Math.max(60, Math.min(140, Number(st.size) || 100)),
    // (each Free-layout stat can scale this again with its own size)
    preset: PRESETS[st.preset] ? st.preset : 'columns',
    titles: st.titles !== false,
    // Text effect for readability over bright videos: a dark drop shadow, or a dark box behind the text.
    effect: EFFECTS.includes(st.effect) ? st.effect : 'none',
    // Free layout: per slot { x, y, align } (x is the left edge, centre or right edge, by align), or null.
    positions: Array.from({ length: MAX_SLOTS }, (_, i) => cleanPos((st.positions || [])[i])),
    // Free layout: per slot { color: '#rrggbb' | null, size: 50-250 (% of the overall size) | null }.
    slotStyle: Array.from({ length: MAX_SLOTS }, (_, i) => cleanSlotStyle((st.slotStyle || [])[i]))
  });
  function cleanSlotStyle(o) {
    if (!o || typeof o !== 'object') return null;
    const color = /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color.toLowerCase() : null;
    const size = Number.isFinite(Number(o.size)) && o.size ? Math.max(50, Math.min(250, Math.round(Number(o.size)))) : null;
    return color || size ? { color, size } : null;
  }
  function cleanPos(p) {
    if (!p || typeof p !== 'object' || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) return null;
    return { x: Math.max(0, Math.min(W, Math.round(Number(p.x)))), y: Math.max(0, Math.min(H - 40, Math.round(Number(p.y)))), align: ['Left', 'Center', 'Right'].includes(p.align) ? p.align : 'Left' };
  }

  // ---------- temperature colours ----------
  // CPU/GPU temperature values fade cool -> warm -> hot between two limits (°C), in STEPS steps so the
  // cooler only needs a new layout when the colour really changes.
  const TEMP_DEFAULTS = { enabled: false, cool: '#4fb3ff', warm: '#ffc247', hot: '#ff4d4d', low: 45, high: 85 };
  const TEMP_STEPS = 8;
  const tempOptions = (o) => ({ ...TEMP_DEFAULTS, ...(o || {}) });
  const hexInt = (h, fallback) => {
    const n = parseInt(String(h || '').replace('#', ''), 16);
    return Number.isFinite(n) ? n : fallback;
  };
  function tempStep(c, o) {
    const lo = Number(o.low) || 0;
    const hi = Math.max(lo + 1, Number(o.high) || 0);
    return Math.max(0, Math.min(TEMP_STEPS, Math.round(((Number(c) || 0) - lo) / (hi - lo) * TEMP_STEPS)));
  }
  function mix(a, b, t) {
    const ch = (n, sh) => (n >> sh) & 255;
    const m = (sh) => Math.round(ch(a, sh) + (ch(b, sh) - ch(a, sh)) * t) << sh;
    return m(16) | m(8) | m(0);
  }
  function stepColor(step, o) {
    const f = step / TEMP_STEPS;
    const cool = hexInt(o.cool, 0x4fb3ff);
    const warm = hexInt(o.warm, 0xffc247);
    const hot = hexInt(o.hot, 0xff4d4d);
    return f <= 0.5 ? mix(cool, warm, f * 2) : mix(warm, hot, (f - 0.5) * 2);
  }
  // ctx.tempSteps (from main, with hysteresis) wins over the raw reading so colours don't flicker.
  function tempColors(settings, stats, ctx) {
    const o = tempOptions(settings.tempColors);
    if (!o.enabled) return null;
    const out = {};
    for (const k of ['cpu', 'gpu']) out[k] = stepColor(ctx?.tempSteps?.[k] ?? tempStep(stats?.[k]?.temperature, o), o);
    return out;
  }

  // ---------- overlay pages ----------
  // Page 1 is settings.overlay; overlayPages.pages holds the extra pages, shown in turn every N seconds.
  const PAGES_DEFAULTS = { enabled: false, seconds: 10, pages: [] };
  const pagesOptions = (o) => {
    const p = { ...PAGES_DEFAULTS, ...(o || {}) };
    p.pages = (Array.isArray(p.pages) ? p.pages : []).filter(Array.isArray).slice(0, 4);
    // Free layout per extra page: free[k] = { positions, slotStyle } for pages[k] (page 1 keeps its own in overlayStyle).
    p.free = p.pages.map((_, k) => {
      const f = Array.isArray(p.free) ? p.free[k] : null;
      return f && typeof f === 'object' ? { positions: Array.isArray(f.positions) ? f.positions : [], slotStyle: Array.isArray(f.slotStyle) ? f.slotStyle : [] } : null;
    });
    p.seconds = Math.max(3, Math.min(120, Number(p.seconds) || 10));
    return p;
  };
  /** Every page's item list, page 1 first. */
  const allPages = (settings) => [settings.overlay || [], ...pagesOptions(settings.overlayPages).pages];
  /** How many pages rotate (1 when pages are off). */
  const pageCount = (settings) => {
    const p = pagesOptions(settings.overlayPages);
    return p.enabled ? 1 + p.pages.length : 1;
  };
  /** Page i's overlay style: the shared one, with that page's own Free-layout positions and stat styles. */
  const pageStyle = (settings, i) => {
    if (!i) return settings.overlayStyle;
    const f = pagesOptions(settings.overlayPages).free[i - 1];
    return { ...(settings.overlayStyle || {}), positions: f?.positions || [], slotStyle: f?.slotStyle || [] };
  };
  /** The settings with page i (0 = page 1) as the overlay, whether or not pages take turns. */
  const pageSettings = (settings, i) => (i ? { ...settings, overlay: allPages(settings)[i] || [], overlayStyle: pageStyle(settings, i) } : settings);
  /** The settings with page `index` as the overlay (pages that take turns). */
  const withPage = (settings, index) => {
    const n = pageCount(settings);
    const i = ((Number(index) || 0) % n + n) % n;
    return pageSettings(settings, i);
  };

  // ---------- banners ----------
  // Big centred warnings: "PUMP STOPPED" (always centre) and "MIC MUTED" (centre, top or bottom).
  // ctx.banners: [{ text, placement, color }]. Groups 700-702, labels 7001-7021.
  const BANNER_Y = { top: 150, center: 470, bottom: 860 };
  function bannerGroups(ctx, font) {
    const used = {};
    return (ctx.banners || []).slice(0, 3).map((b, i) => {
      const place = BANNER_Y[b.placement] ? b.placement : 'center';
      const k = (used[place] = (used[place] || 0) + 1) - 1;
      const y = BANNER_Y[place] + (place === 'bottom' ? -k : k) * 130;
      // wide: a notification (app and title), smaller text across most of the screen.
      const box = b.wide ? { x: 160, w: W - 320, size: 54 } : { x: 620, w: 1000, size: 72 };
      if (b.progress !== undefined) return progressGroup(b, i, y, font);
      return {
        groupId: 700 + i, groupX: box.x, groupY: y, groupWidth: box.w, groupHeight: 90, textAlign: 'Center', lineGap: 1,
        labels: [{ labelId: 7001 + i * 10, gapLeft: 0, line: 0, textColor: 0xffffff, text: `  ${b.text}  `, textSize: box.size, textFont: font,
          background: 'BackGround_Color', backgroundColor: b.color ?? 0xd93636, gradientColor: 0 }]
      };
    });
  }

  // A download: its line of text, and under it a bar made of two runs of spaces with coloured backgrounds
  // (filled and still to go), so it needs no special characters in the cooler's fonts.
  const BAR_CELLS = 120;
  const BAR_SIZE = 40;
  function progressLabels(b, i, font) {
    const fill = Math.max(1, Math.min(BAR_CELLS - 1, Math.round((BAR_CELLS * (Number(b.progress) || 0)) / 100)));
    const color = b.color ?? 0x2d6cdf;
    return [
      { labelId: 7001 + i * 10, gapLeft: 0, line: 1, textColor: 0xffffff, text: `  ${b.text}  `, textSize: 50, textFont: font, background: 'BackGround_Color', backgroundColor: 0x16181c, gradientColor: 0 },
      { labelId: 7002 + i * 10, gapLeft: 0, line: 0, textColor: 0xffffff, text: ' '.repeat(fill), textSize: BAR_SIZE, textFont: font, background: 'BackGround_Color', backgroundColor: color, gradientColor: 0 },
      { labelId: 7003 + i * 10, gapLeft: 0, line: 0, textColor: 0xffffff, text: ' '.repeat(BAR_CELLS - fill), textSize: BAR_SIZE, textFont: font, background: 'BackGround_Color', backgroundColor: 0x3a3f47, gradientColor: 0 }
    ];
  }
  function progressGroup(b, i, y, font) {
    return { groupId: 700 + i, groupX: 160, groupY: y - 30, groupWidth: W - 320, groupHeight: 150, textAlign: 'Center', lineGap: 14, labels: progressLabels(b, i, font) };
  }
  // Per-second text for banners that change while they show (download progress).
  function bannerUpdates(ctx, font) {
    return (ctx.banners || []).slice(0, 3).flatMap((b, i) => (b.progress === undefined ? [] : [{
      groupId: 700 + i,
      labelTexts: progressLabels(b, i, font).map((l) => ({ labelId: l.labelId, text: l.text }))
    }]));
  }

  // ---------- Now Playing ----------

  const NP_DEFAULTS = { enabled: true, placement: 'top', artist: true, time: true, hideWhenPaused: true, scroll: false };
  const npOptions = (o) => ({ ...NP_DEFAULTS, ...(o || {}) });

  const APP_NAMES = [
    [/spotify/i, 'Spotify'],
    [/chrome/i, 'Chrome'],
    [/msedge|edge/i, 'Edge'],
    [/308046B0AF4A39CB|firefox/i, 'Firefox'],
    [/opera/i, 'Opera'],
    [/brave/i, 'Brave'],
    [/AppleMusic|AppleInc/i, 'Apple Music'],
    [/ZuneMusic|ZuneVideo|Media\.Player/i, 'Media Player'],
    [/vlc/i, 'VLC'],
    [/foobar/i, 'foobar2000'],
    [/tidal/i, 'TIDAL'],
    [/deezer/i, 'Deezer'],
    [/amazon/i, 'Amazon Music'],
    [/youtube/i, 'YouTube Music']
  ];
  function appName(id) {
    if (!id) return '';
    for (const [re, name] of APP_NAMES) if (re.test(id)) return name;
    return String(id).split('!')[0].split('\\').pop().replace(/\.exe$/i, '').replace(/^[^.]+\./, '');
  }

  const clock = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };

  // Is the Now Playing text on screen right now?
  function npVisible(settings, np) {
    const o = npOptions(settings.nowPlaying);
    if (!o.enabled || !np || !np.title) return false;
    return np.playing || (!o.hideWhenPaused && np.status === 'Paused');
  }

  // Fit text into `max` characters: cut with "..." or, with scrolling on, show a moving window.
  function fit(text, max, scroll, now) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length <= max) return t;
    if (!scroll) return t.slice(0, Math.max(1, max - 3)).trimEnd() + '...';
    const loop = t + '     ';
    const offset = Math.floor((now || Date.now()) / 500) % loop.length; // 2 characters a second
    return (loop + loop).slice(offset, offset + max);
  }

  // Roughly how many characters fit a width at a text size (Orbitron is wider than Roboto).
  const charsFor = (widthPx, textSize, font) => Math.floor(widthPx / (textSize * (FONTS[font]?.chars || 0.55)));

  /** Where the Now Playing line goes, in cooler pixels. */
  function npSlot(settings, st) {
    const o = npOptions(settings.nowPlaying);
    if (o.placement === 'bottom') {
      if (st.preset === 'row') {
        // The bottom row of stats fills the width, so the line sits just above it, centred.
        const sz = sizes(st);
        return { x: MARGIN_X, y: H - 70 - sz.value - sz.title - NP_SIZE - 30, width: W - MARGIN_X * 2 };
      }
      return { x: NP_CENTER_X, y: NP_BOTTOM_Y, width: NP_CENTER_W }; // between the bottom-left and bottom-right stats
    }
    const badges = settings.badges || {};
    const wide = !badges.cpu && !badges.gpu; // no badges: the whole top edge is free
    return wide ? { x: MARGIN_X, y: NP_TOP_Y, width: W - MARGIN_X * 2 } : { x: NP_CENTER_X, y: NP_TOP_Y, width: NP_CENTER_W };
  }

  /** The Now Playing line (empty when it isn't showing). Group 500, label 5001. */
  function npGroups(settings, ctx, color, font) {
    const np = ctx.nowPlaying;
    if (!npVisible(settings, np)) return [];
    const o = npOptions(settings.nowPlaying);
    const pos = npSlot(settings, style(settings.overlayStyle));
    const time = o.time && np.duration > 0 ? `${clock(np.position)} / ${clock(np.duration)}` : '';
    // Shorten (or scroll) the title, never the artist or time.
    const artist = o.artist && np.artist ? fit(np.artist, 24, false) : '';
    const room = charsFor(pos.width, NP_SIZE, font) - (time ? time.length + 3 : 0) - (artist ? artist.length + 3 : 0);
    const title = fit(np.title, Math.max(10, room), o.scroll, ctx.now?.getTime?.());
    const line = [title, artist].filter(Boolean).join(' · ') + (time ? `   ${time}` : '');
    return [{
      groupId: 500, groupX: pos.x, groupY: pos.y, groupWidth: pos.width, groupHeight: NP_SIZE, textAlign: 'Center', lineGap: 1,
      labels: [{ labelId: 5001, gapLeft: 0, line: 0, textColor: color, text: line || ' ', textSize: NP_SIZE, textFont: font }]
    }];
  }

  // Per-second text for Now Playing (matches npGroups' labels).
  function npUpdates(settings, ctx) {
    return npGroups(settings, ctx, 0, style(settings.overlayStyle).font).map((g) => ({
      groupId: g.groupId,
      labelTexts: g.labels.map((l) => ({ labelId: l.labelId, text: l.text }))
    }));
  }


  function sizes(st) {
    const k = st.size / 100;
    return {
      value: Math.round(118 * k * FONTS[st.font].valueScale),
      title: Math.max(16, Math.round(22 * k)),
      unit: Math.max(18, Math.round(27 * k))
    };
  }

  // Where slot i of n goes, in cooler pixels.
  function slot(i, n, st) {
    const sz = sizes(st);
    const ys = COLUMN_Y;
    switch (st.preset) {
      case 'left':
        return { x: MARGIN_X, y: ys[i], width: 1000, align: 'Left' };
      case 'right':
        return { x: W / 2 + MARGIN_X, y: ys[i], width: 1000, align: 'Right' };
      case 'row': {
        const cell = (W - MARGIN_X * 2) / Math.max(1, n);
        return { x: Math.round(MARGIN_X + cell * i), y: H - 70 - sz.value - sz.title, width: Math.round(cell - 20), align: 'Left' };
      }
      case 'free': {
        const p = st.positions?.[i];
        if (p) return boxAt(p);
        if (i < 8) return slot(i, n, { ...st, preset: 'columns' });
        // 9-12 and 13-16: two centred columns between the left and right ones.
        return boxAt({ x: i < 12 ? 750 : 1490, y: ys[(i - 8) % 4], align: 'Center' });
      }
      default:
        return i < 4 ? { x: MARGIN_X, y: ys[i], width: 1000, align: 'Left' } : { x: W / 2 + MARGIN_X, y: ys[i - 4], width: 1000, align: 'Right' };
    }
  }

  // A free position (anchor + alignment) as a group box that stays on the screen.
  function boxAt({ x, y, align }) {
    if (align === 'Right') {
      const gx = Math.max(0, x - 1000);
      return { x: gx, y, width: Math.max(40, x - gx), align };
    }
    if (align === 'Center') {
      const half = Math.max(20, Math.min(500, x, W - x));
      return { x: Math.max(0, x - half), y, width: half * 2, align };
    }
    return { x: Math.min(x, W - 40), y, width: Math.max(40, Math.min(1000, W - x)), align: 'Left' };
  }
  /** Slot i's current anchor in the Free layout: { x, y, align }. */
  function anchorOf(i, st) {
    const b = slot(i, MAX_SLOTS, { ...st, preset: 'free' });
    return { x: b.align === 'Right' ? b.x + b.width : b.align === 'Center' ? b.x + b.width / 2 : b.x, y: b.y, align: b.align };
  }

  // Group/label IDs per slot: same numbering as before (100-103 left, 200-203 right).
  // Free-layout slots 9-16 use groups 900-907 (shadows 1900-1907).
  function ids(i) {
    const groupId = i < 4 ? 100 + i : i < 8 ? 200 + (i - 4) : 900 + (i - 8);
    return { groupId, title: groupId * 10 + 1, value: groupId * 10 + 2, unit: groupId * 10 + 3 };
  }

  // In the column layouts the list is slots, '' = an empty slot, so any slot can be used on its own
  // (L1, L2 and L4, say). "Two columns": 0-3 the left column, 4-7 the right. The bottom row uses the
  // stats in order.
  /** [{ name, i }] with i the slot each stat is drawn in. */
  function placed(overlay, st) {
    const list = overlay || [];
    if (PRESETS[st.preset].slotted) return list.slice(0, PRESETS[st.preset].max).map((name, i) => ({ name, i })).filter((p) => ITEMS[p.name]);
    return list.filter((n) => ITEMS[n]).slice(0, PRESETS[st.preset].max).map((name, i) => ({ name, i }));
  }
  function visibleItems(overlay, st) {
    return placed(overlay, st).map((p) => p.name);
  }
  /** A slot list of exactly max entries ('' = empty). */
  const slots = (overlay, max) => Array.from({ length: max }, (_, i) => (ITEMS[(overlay || [])[i]] ? overlay[i] : ''));
  /** A slot list as saved: no empty slots at the end. */
  function trimSlots(list) {
    const out = [...list];
    while (out.length && !out[out.length - 1]) out.pop();
    return out;
  }
  /** The stats in order, without empty slots (for switching to another layout). */
  const compact = (overlay) => (overlay || []).filter((n) => ITEMS[n]);

  // ---------- number formats (settings.numberFormats, comes in as ctx.formats) ----------
  // Per stat: { decimals: 'auto' | 0 | 1 | 2, unit: 'auto' | one of FORMAT_UNITS[stat] | 'none' (hide it) }.
  const NOT_NUMBERS = ['Clock', 'Date', 'Custom Text', 'File Text', 'Uptime', 'Game Time', 'Microphone', 'Viewers', 'Followers', ...SMART_NAMES];
  /** Stats a number format can apply to. */
  const FORMAT_ITEMS = Object.keys(ITEMS).filter((n) => !NOT_NUMBERS.includes(n));
  const RATE_UNITS = ['KB/s', 'MB/s', 'Mbps'];
  const FORMAT_UNITS = {
    'CPU Frequency': ['MHz', 'GHz'], 'GPU Frequency': ['MHz', 'GHz'], 'Memory Frequency': ['MHz', 'GHz'],
    'Network Down': RATE_UNITS, 'Network Up': RATE_UNITS
  };
  function formatOptions(o) {
    const d = o && Number(o.decimals);
    return {
      decimals: o && o.decimals !== 'auto' && [0, 1, 2].includes(d) ? d : 'auto',
      unit: o && typeof o.unit === 'string' && o.unit ? o.unit : 'auto'
    };
  }
  const NUMBER = /^-?\d+(\.\d+)?$/;
  // A few decimals for small numbers (4.85 GHz, 12.4 Mbps), none for big ones.
  const autoText = (n) => n.toFixed(Math.abs(n) < 10 ? 2 : Math.abs(n) < 100 ? 1 : 0);
  function applyFormat(name, v, stats, o) {
    let unit = v.unit;
    let num = NUMBER.test(v.value) ? Number(v.value) : NaN;
    let converted = false;
    const rate = name === 'Network Down' ? stats?.network?.down : name === 'Network Up' ? stats?.network?.up : undefined;
    if (rate !== undefined && RATE_UNITS.includes(o.unit)) {
      const b = Math.max(0, Number(rate) || 0);
      num = o.unit === 'Mbps' ? (b * 8) / 1e6 : o.unit === 'MB/s' ? b / 1048576 : b / 1024;
      unit = o.unit;
      converted = true;
    } else if (o.unit === 'GHz' && unit === 'MHz' && Number.isFinite(num)) {
      num /= 1000;
      unit = 'GHz';
      converted = true;
    }
    if (o.unit === 'none') unit = '';
    if (!Number.isFinite(num)) return { ...v, unit };
    const value = o.decimals !== 'auto' ? num.toFixed(o.decimals) : converted ? autoText(num) : v.value;
    return { ...v, value, unit };
  }

  // key: the stat really shown (a Smart item's current pick), for colour rules.
  function read(name, stats, ctx) {
    const item = ITEMS[name];
    const v = item.get(stats, ctx);
    const out = { title: v.title ?? item.title, value: String(v.value), unit: v.unit || '', key: v.key || name };
    const f = ctx?.formats?.[name];
    return f && !SMART_NAMES.includes(name) ? applyFormat(name, out, stats, formatOptions(f)) : out;
  }

  // ---------- colour rules (settings.colorRules) ----------
  // [{ item, op: '>' | '<', value, color }]: the stat's number and unit turn that colour while the number
  // shown is above / below the limit. When several match, the strictest wins (the highest "above" limit).
  const MAX_RULES = 12;
  function ruleOptions(list) {
    return (Array.isArray(list) ? list : [])
      .filter((r) => r && ITEMS[r.item] && !SMART_NAMES.includes(r.item) && Number.isFinite(Number(r.value)) && /^#[0-9a-f]{6}$/i.test(r.color || ''))
      .slice(0, MAX_RULES)
      .map((r) => ({ item: r.item, op: r.op === '<' ? '<' : '>', value: Number(r.value), color: r.color.toLowerCase() }));
  }
  /** The colour (number) rules give a stat showing `value`, or null. */
  function ruleColor(key, value, rules) {
    const n = NUMBER.test(String(value).trim()) ? Number(String(value).trim()) : NaN;
    if (!Number.isFinite(n)) return null;
    let best = null;
    for (const r of rules) {
      if (r.item !== key || !(r.op === '<' ? n < r.value : n > r.value)) continue;
      if (!best || (best.op === r.op && (r.op === '>' ? r.value > best.value : r.value < best.value))) best = r;
    }
    return best ? hexInt(best.color, null) : null;
  }
  /** { stat: colour | null } for every stat the rules mention (main.js holds these steady for a moment). */
  function ruleColors(settings, stats, ctx) {
    const rules = ruleOptions(settings.colorRules);
    const out = {};
    for (const key of new Set(rules.map((r) => r.item))) {
      try {
        out[key] = ruleColor(key, read(key, stats, ctx).value, rules);
      } catch {
        out[key] = null;
      }
    }
    return out;
  }
  // The rule colour for a stat being drawn: main's steady value when it has one, else worked out now.
  function ruleFor(v, rules, ctx) {
    if (!rules.length) return null;
    if (ctx.ruleColors && v.key in ctx.ruleColors) return ctx.ruleColors[v.key];
    return ruleColor(v.key, v.value, rules);
  }

  /** Label groups for CMD_Set_RunConfig (without the CPU/GPU badges). Includes Now Playing when it shows. */
  function groups(settings, stats, ctx) {
    const st = style(settings.overlayStyle);
    const sz = sizes(st);
    const color = parseInt(String(settings.textColor || '#dcdcdc').replace('#', ''), 16) || 0xdcdcdc;
    if (ctx.summary) return [...summaryGroups(ctx.summary, ctx, st, color), ...bannerGroups(ctx, st.font)];
    const szAll = sz;
    const baseColor = color;
    const list = placed(settings.overlay, st);
    const heat = tempColors(settings, stats, ctx);
    const rules = ruleOptions(settings.colorRules);
    const statGroups = list.map(({ name, i }) => {
      const id = ids(i);
      const pos = slot(i, list.length, st);
      const v = read(name, stats, ctx);
      // Free layout: this stat's own colour and size.
      const own = st.preset === 'free' ? st.slotStyle[i] : null;
      const sz = own?.size ? sizes({ ...st, size: (st.size * own.size) / 100 }) : szAll;
      const color = own?.color ? hexInt(own.color, baseColor) : baseColor;
      const rule = ruleFor(v, rules, ctx);
      const valueColor = rule !== null && rule !== undefined ? rule : heat && TEMP_ITEMS[name] ? heat[TEMP_ITEMS[name]] : color;
      const box = st.effect === 'box' ? { background: 'BackGround_Color', backgroundColor: BOX_COLOR, gradientColor: 0 } : {};
      const label = (labelId, text, textSize, line, textColor = color) => ({ labelId, gapLeft: 0, line, textColor, text, textSize, textFont: st.font, ...box });
      const t = padded(v, st);
      const labels = [];
      if (st.titles && v.title) labels.push(label(id.title, t.title, sz.title, 1));
      labels.push(label(id.value, t.value, sz.value, 0, valueColor));
      labels.push(label(id.unit, t.unit, sz.unit, 0, valueColor)); // always present so units can change live (KB/s -> MB/s)
      return { groupId: id.groupId, groupX: pos.x, groupY: pos.y, groupWidth: pos.width, groupHeight: sz.value, textAlign: pos.align, lineGap: -10, labels };
    });
    // Shadow: a black copy of each stat, a few pixels down and right, sent first so it's drawn underneath.
    const shadows = st.effect === 'shadow' ? statGroups.map((g) => shadowOf(g, { value: g.groupHeight })) : [];
    return [...shadows, ...statGroups, ...npGroups(settings, ctx, color, st.font), ...bannerGroups(ctx, st.font)];
  }

  // ---------- text effects ----------
  const BOX_COLOR = 0x0b0c0f;
  const SHADOW = 1000; // shadow group = stat group + 1000 (1100-1103, 1200-1203); labels follow (id * 10 + n)
  const shadowOffset = (sz) => Math.max(2, Math.round(sz.value / 34));
  function shadowOf(g, sz) {
    const d = shadowOffset(sz);
    return {
      ...g, groupId: g.groupId + SHADOW, groupX: Math.min(W - 40, g.groupX + d), groupY: Math.min(H - 40, g.groupY + d),
      labels: g.labels.map((l) => ({ ...l, labelId: l.labelId + SHADOW * 10, textColor: 0x000000 }))
    };
  }
  // In a box the text gets a space either side so the box doesn't hug it.
  function padded(v, st) {
    const unit = v.unit || ' ';
    if (st.effect !== 'box') return { title: v.title, value: v.value, unit };
    return { title: ` ${v.title} `, value: ` ${v.value}`, unit: `${unit} ` };
  }

  // ---------- game summary card ----------
  // Shown for a while after a game closes (main.js): the game and time played, then up to 4 big numbers.
  // Groups 800-804.
  function summaryGroups(sum, ctx, st, color) {
    const font = st.font;
    const lab = (labelId, text, textSize, line, textColor = color) => ({ labelId, gapLeft: 0, line, textColor, text, textSize, textFont: font });
    const h = Math.floor(sum.seconds / 3600);
    const m = Math.round((sum.seconds % 3600) / 60);
    const played = h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`;
    const out = [{
      groupId: 800, groupX: 120, groupY: 200, groupWidth: W - 240, groupHeight: 90, textAlign: 'Center', lineGap: 4,
      labels: [lab(8001, 'SESSION SUMMARY', 34, 1, 0x9aa0aa), lab(8002, `${String(sum.app || 'Game').slice(0, 28)}  ·  ${played}`, 80, 0)]
    }];
    const fps = (n) => (Number.isFinite(n) && n > 0 ? String(Math.round(n)) : '--');
    const cells = [
      ['AVERAGE FPS', fps(sum.avgFps), 'FPS', Number.isFinite(sum.avgFps)],
      ['1% LOW FPS', fps(sum.lowFps), 'FPS', Number.isFinite(sum.lowFps)],
      ['CPU PEAK', Number.isFinite(sum.cpuMax) ? String(temp(sum.cpuMax, ctx)) : '--', tempUnit(ctx), true],
      ['GPU PEAK', Number.isFinite(sum.gpuMax) ? String(temp(sum.gpuMax, ctx)) : '--', tempUnit(ctx), true]
    ].filter((c) => c[3]);
    const cw = Math.floor((W - 240) / cells.length);
    cells.forEach(([title, value, unit], k) => {
      const id = 801 + k;
      out.push({
        groupId: id, groupX: 120 + cw * k, groupY: 560, groupWidth: cw, groupHeight: 160, textAlign: 'Center', lineGap: -6,
        labels: [lab(id * 10 + 1, title, 30, 1, 0x9aa0aa), lab(id * 10 + 2, value, 150, 0), lab(id * 10 + 3, unit, 44, 0)]
      });
    });
    return out;
  }

  /** Changes when the overlay's layout (not just its text) must be re-sent to the cooler. */
  function layoutKey(settings, ctx, stats) {
    const np = ctx.nowPlaying;
    const visible = npVisible(settings, np);
    const o = npOptions(settings.nowPlaying);
    const st = style(settings.overlayStyle);
    const items = placed(settings.overlay, st).map((p) => `${p.i}:${p.name}`);
    const heat = items.some((n) => TEMP_ITEMS[n.split(':')[1]]) ? tempColors(settings, stats, ctx) : null;
    const rules = ruleOptions(settings.colorRules);
    const ruled = rules.length ? placed(settings.overlay, st).map((p) => ruleFor(read(p.name, stats, ctx), rules, ctx)) : [];
    return JSON.stringify([visible, visible && o.placement, visible && o.time && np.duration > 0, items, heat, ruled, (ctx.banners || []).map((b) => (b.key || b.text) + b.placement), ctx.summary ? ctx.summary.id : 0]);
  }

  /** Per-second text updates for CMD_Update_UIItemText. */
  function updates(settings, stats, ctx) {
    const st = style(settings.overlayStyle);
    if (ctx.summary) return bannerUpdates(ctx, st.font); // the summary card doesn't change while it shows
    const stat = placed(settings.overlay, st).map(({ name, i }) => {
      const id = ids(i);
      const t = padded(read(name, stats, ctx), st);
      const labelTexts = [
        { labelId: id.value, text: t.value },
        { labelId: id.unit, text: t.unit }
      ];
      if (st.titles && LIVE_TITLES.includes(name)) labelTexts.push({ labelId: id.title, text: t.title });
      return { groupId: id.groupId, labelTexts };
    });
    const shadows = st.effect === 'shadow'
      ? stat.map((u) => ({ groupId: u.groupId + SHADOW, labelTexts: u.labelTexts.map((l) => ({ ...l, labelId: l.labelId + SHADOW * 10 })) }))
      : [];
    return [...shadows, ...stat].concat(npUpdates(settings, ctx), bannerUpdates(ctx, st.font));
  }

  const api = {
    ITEM_GROUPS, W, H, FONTS, FAMILIES, WEIGHTS, fontId, PRESETS, ITEMS, ITEM_ORDER, NP_DEFAULTS, TEMP_DEFAULTS, TEMP_STEPS, PAGES_DEFAULTS,
    tempOptions, tempStep, stepColor, tempColors, pagesOptions, allPages, pageCount, withPage, pageStyle, pageSettings, TEMP_ITEMS,
    bannerGroups, placed, FORMAT_ITEMS, FORMAT_UNITS, formatOptions, ruleOptions, ruleColors, MAX_RULES, charsFor, slots, trimSlots, compact, MAX_SLOTS, SENSOR_COUNT, SMART_COUNT, SMART_NAMES, SMART_WHEN, SMART_DEFAULT, smartPick, usedNames, CLOCK_DEFAULTS, clockOptions, fmtTime, fmtDate, EFFECTS, anchorOf, summaryGroups, style, sizes, slot, ids, visibleItems, read, groups, updates, layoutKey, npVisible, npOptions, appName, clock
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Overlay = api;
})(typeof window !== 'undefined' ? window : globalThis);
