// Shows the window (and tray menu) in the user's language. English text stays the source everywhere in
// the code; this swaps it for a translation from i18n-dict.js as it appears. Shared by main and renderer.
(function (root) {
  const D = typeof module !== 'undefined' && module.exports ? require('./i18n-dict') : root.I18N_DICT;
  const NAMES = { en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', pt: 'Português' };

  // 'auto' follows Windows: the first of the user's languages that we have.
  function pickLang(setting, preferred = []) {
    if (D.LANGS.includes(setting)) return setting;
    for (const l of preferred) {
      const code = String(l || '').toLowerCase().slice(0, 2);
      if (D.LANGS.includes(code)) return code;
    }
    return 'en';
  }

  // Phrases with {0}, {1}... become patterns, longest first so the most specific one wins.
  const patterns = {};
  function patternsFor(lang) {
    if (patterns[lang]) return patterns[lang];
    const list = [];
    for (const [en, tr] of Object.entries(D.dict[lang] || {})) {
      if (!/\{\d\}/.test(en)) continue;
      const order = [];
      const src = en.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\d)\}/g, (_m, k) => {
        order.push(k);
        return '((?:(?! · ).)+?)'; // a value never spans the ' · ' between parts
      });
      list.push({ re: new RegExp('^' + src + '$', 's'), order, tr, len: en.length });
    }
    list.sort((a, b) => b.len - a.len);
    return (patterns[lang] = list);
  }

  // Translates one piece of text, or returns it unchanged. Surrounding spaces are kept.
  function t(text, lang) {
    if (!lang || lang === 'en' || typeof text !== 'string') return text;
    const dict = D.dict[lang];
    if (!dict) return text;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    const core = m[2].replace(/[ \t]*\n[ \t]+/g, ' ').replace(/[ \t]+/g, ' '); // lines wrapped in the page source
    if (!/[A-Za-z]{2}/.test(core)) return text;
    let out = dict[core];
    if (out === undefined) {
      for (const p of patternsFor(lang)) {
        const hit = p.re.exec(core);
        if (!hit) continue;
        const vals = {};
        p.order.forEach((k, i) => (vals[k] = hit[i + 1]));
        out = p.tr.replace(/\{(\d)\}/g, (_x, k) => (vals[k] === undefined ? '' : dict[vals[k]] ?? vals[k]));
        break;
      }
    }
    // Summary lines like "No video · 70% brightness · Fan curve": each part on its own.
    if (out === undefined && core.includes(' · ')) {
      const parts = core.split(' · ');
      const done = parts.map((x) => t(x, lang));
      if (done.some((x, i) => x !== parts[i])) out = done.join(' · ');
    }
    return out === undefined ? text : m[1] + out + m[3];
  }

  const api = { pickLang, t, NAMES, LANGS: D.LANGS, dict: D.dict };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.I18N = api;
})(typeof window !== 'undefined' ? window : globalThis);
