// Translates the window as it is drawn: every text node and title/placeholder/aria-label, kept up to
// date by a MutationObserver. The English original is remembered, so switching languages (or back to
// English) works without a reload. The pump preview, gallery previews and user content are skipped.
(function () {
  const SKIP = '#overlayPreview, .gallery-preview, [data-no-i18n], script, style, textarea, .rename, .file-path';
  const ATTRS = ['title', 'placeholder', 'aria-label'];
  const RICH = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'CODE', 'KBD', 'BR']);
  let lang = 'en';
  const textSrc = new WeakMap(); // text node -> { en, shown }
  const attrSrc = new WeakMap(); // element -> { [attr]: { en, shown } }
  const richSrc = new WeakMap(); // element -> { en (html key), html (original), shown (html) }
  const richKeys = () => (lang === 'en' ? null : I18N.dict[lang]);

  const skipped = (el) => !el || !!el.closest(SKIP);

  function doText(node) {
    const cur = node.nodeValue;
    let rec = textSrc.get(node);
    if (!rec || cur !== rec.shown) rec = { en: cur };
    const out = I18N.t(rec.en, lang);
    rec.shown = out;
    textSrc.set(node, rec);
    if (out !== cur) node.nodeValue = out;
  }

  function doAttrs(el) {
    let recs = attrSrc.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const cur = el.getAttribute(a);
      recs = recs || {};
      let rec = recs[a];
      if (!rec || cur !== rec.shown) rec = { en: cur };
      rec.shown = I18N.t(rec.en, lang);
      recs[a] = rec;
      if (rec.shown !== cur) el.setAttribute(a, rec.shown);
    }
    if (recs) attrSrc.set(el, recs);
  }

  // A sentence with bold words in it is one phrase: "Allow it on <b>private networks</b> only."
  function richKey(el) {
    const kids = [...el.childNodes];
    if (!kids.some((k) => k.nodeType === 1) || !kids.some((k) => k.nodeType === 3 && /[A-Za-z]{2}/.test(k.nodeValue))) return null;
    if (!kids.every((k) => k.nodeType === 3 || (k.nodeType === 1 && RICH.has(k.tagName) && !k.children.length))) return null;
    return kids.map((k) => (k.nodeType === 3 ? k.nodeValue : k.tagName === 'BR' ? '<br>' : `<${k.tagName.toLowerCase()}>${k.textContent}</${k.tagName.toLowerCase()}>`)).join('').replace(/\s+/g, ' ').trim();
  }

  function doRich(el) {
    let rec = richSrc.get(el);
    if (rec && el.innerHTML !== rec.shown) rec = null; // the app rewrote it
    if (!rec) {
      const key = richKey(el);
      if (!key) return false;
      const any = I18N.LANGS.slice(1).some((l) => I18N.dict[l][key] !== undefined);
      if (!any) return false;
      rec = { en: key, html: el.innerHTML };
    }
    const tr = richKeys()?.[rec.en];
    const html = tr === undefined ? rec.html : tr;
    if (el.innerHTML !== html) el.innerHTML = html; // dictionary text only, never user input
    rec.shown = el.innerHTML;
    richSrc.set(el, rec);
    return true;
  }

  function walk(rootNode) {
    if (rootNode.nodeType === 3) {
      if (!skipped(rootNode.parentElement) && !(rootNode.parentElement && richSrc.has(rootNode.parentElement))) doText(rootNode);
      return;
    }
    if (rootNode.nodeType !== 1 || skipped(rootNode)) return;
    const els = [rootNode, ...rootNode.querySelectorAll('*')];
    const richDone = new Set();
    for (const el of els) {
      if (skipped(el)) continue;
      doAttrs(el);
      if (doRich(el)) richDone.add(el);
    }
    const w = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const p = n.parentElement;
      if (richDone.has(p) || richSrc.has(p) || skipped(p)) continue;
      doText(n);
    }
  }

  let busy = false;
  const obs = new MutationObserver((list) => {
    if (busy) return;
    busy = true;
    try {
      for (const m of list) {
        if (m.type === 'characterData') walk(m.target);
        else if (m.type === 'attributes') { if (!skipped(m.target)) doAttrs(m.target); }
        else {
          const parent = m.target;
          if (parent.nodeType === 1 && richSrc.has(parent)) { doRich(parent); continue; }
          if (parent.nodeType === 1 && !skipped(parent) && doRich(parent)) continue;
          for (const n of m.addedNodes) walk(n);
        }
      }
    } finally {
      obs.takeRecords();
      busy = false;
    }
  });

  function setLang(next) {
    next = I18N.LANGS.includes(next) ? next : 'en';
    document.documentElement.lang = next;
    if (next === lang && document.body.dataset.i18n) return;
    lang = next;
    document.body.dataset.i18n = lang;
    busy = true;
    try { walk(document.body); } finally { obs.takeRecords(); busy = false; }
  }

  // Pop-up questions and messages from the app.
  const nativeConfirm = window.confirm.bind(window);
  const nativeAlert = window.alert.bind(window);
  window.confirm = (msg) => nativeConfirm(I18N.t(String(msg), lang));
  window.alert = (msg) => nativeAlert(I18N.t(String(msg), lang));

  obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  window.I18NDOM = { setLang, get lang() { return lang; }, t: (x) => I18N.t(x, lang) };
})();
