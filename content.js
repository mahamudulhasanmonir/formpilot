/* FormPilot content script: detects fields, captures values, autofills, shows the save prompt. */
(function () {
  'use strict';
  if (window.__formpilotLoaded) return;
  window.__formpilotLoaded = true;

  const FP = window.FP;
  const host = location.hostname;
  const opts = window.__FP_OPTS || { skipVisibility: false };

  let data = null;
  let enabled = false;
  let ui = null;        // { host, root, pill, toast, dialog }
  let lastPromptAt = 0;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ------------------------------------------------------------------ */
  /* Field detection                                                     */
  /* ------------------------------------------------------------------ */
  const SKIP_TYPES = new Set(['password', 'hidden', 'file', 'submit', 'button', 'reset', 'image', 'color', 'range', 'search']);
  const SENSITIVE_RE = /captcha|verification code|security code|\botp\b|one.?time|passcode|password|\bcvv\b|\bcvc\b|card number/i;
  const LEGAL_RE = /\bdeclare\b|declaration|i agree|terms and|consent/i;

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function cleanLabel(s) {
    return clean(s).replace(/[*:]+\s*$/, '').replace(/\(\s*required\s*\)/i, '').replace(/\s*\*\s*$/, '').trim().slice(0, 90);
  }

  function textOf(node) {
    const c = node.cloneNode(true);
    c.querySelectorAll('select,input,textarea,script,style,option').forEach((n) => n.remove());
    return clean(c.textContent);
  }

  function isVisible(el) {
    if (opts.skipVisibility) return true;
    if (el.getClientRects().length > 0) return true;
    return !!(el.labels && Array.from(el.labels).some((l) => l.getClientRects().length > 0));
  }

  function isCandidate(el) {
    if (el.closest('[data-fp-ui]')) return false;
    if (el.tagName === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      if (SKIP_TYPES.has(t)) return false;
    }
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (/cc-|one-time-code|current-password|new-password/.test(ac)) return false;
    return isVisible(el);
  }

  function isFormControl(c) {
    if (c.tagName === 'INPUT') return !['hidden', 'submit', 'button', 'reset', 'image'].includes((c.type || '').toLowerCase());
    return true;
  }

  function findLabelText(container, own) {
    const cands = container.querySelectorAll('label,legend,th,.control-label,.form-label,b,strong');
    for (const l of cands) {
      if (l.querySelector('input,select,textarea') && l.tagName === 'LABEL' && !textOf(l)) continue;
      if (l.control && own.includes(l.control)) continue;
      if (l.htmlFor && own.some((c) => c.id === l.htmlFor)) continue;
      if (l.tagName === 'LABEL' && l.querySelector('input,select,textarea')) continue;
      const t = cleanLabel(textOf(l));
      if (t) return t;
    }
    return '';
  }

  function labelFor(el, group) {
    const own = group || [el];
    if (el.type !== 'radio') {
      if (el.labels && el.labels.length) {
        const t = cleanLabel(textOf(el.labels[0]));
        if (t) return t;
      }
      const al = el.getAttribute('aria-label');
      if (al && clean(al)) return cleanLabel(al);
      const lb = el.getAttribute('aria-labelledby');
      if (lb) {
        const t = lb.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(textOf).join(' ');
        if (clean(t)) return cleanLabel(t);
      }
    }
    if (el.type === 'checkbox') {
      // Text sitting right next to a lone checkbox (not wrapped in a <label>)
      let n = el.nextSibling;
      for (let i = 0; i < 3 && n; i++, n = n.nextSibling) {
        if (n.nodeType === 3 && clean(n.textContent)) return cleanLabel(n.textContent);
        if (n.nodeType === 1 && !/^(INPUT|SELECT|TEXTAREA|BR)$/.test(n.tagName) && !n.querySelector('input,select,textarea')) {
          const t = cleanLabel(textOf(n));
          if (t) return t;
        }
      }
    }
    let a = el.parentElement;
    for (let i = 0; i < 6 && a && a !== document.body; i++, a = a.parentElement) {
      const ctl = Array.from(a.querySelectorAll('input,select,textarea')).filter(isFormControl);
      if (!ctl.every((c) => own.includes(c))) break;
      const t = findLabelText(a, own);
      if (t) return t;
      const prev = a.previousElementSibling;
      if (prev && !prev.querySelector('input,select,textarea')) {
        const pt = cleanLabel(textOf(prev));
        if (pt && pt.length <= 90) return pt;
      }
    }
    return cleanLabel(el.getAttribute('placeholder') || el.title || el.name || el.id || 'field');
  }

  function sectionFor(el) {
    let fs = el.closest('fieldset');
    while (fs) {
      const lg = fs.querySelector(':scope > legend');
      if (lg) { const t = cleanLabel(textOf(lg)); if (t) return t; }
      fs = fs.parentElement ? fs.parentElement.closest('fieldset') : null;
    }
    let a = el.parentElement;
    for (let i = 0; i < 8 && a && a !== document.body; i++, a = a.parentElement) {
      const h = a.querySelector(':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > .card-header,:scope > .panel-heading,:scope > legend');
      if (h) { const t = cleanLabel(textOf(h)); if (t) return t; }
      const p = a.previousElementSibling;
      if (p && /^(H[1-6]|LEGEND)$/.test(p.tagName)) { const t = cleanLabel(textOf(p)); if (t) return t; }
    }
    return '';
  }

  function radioLabel(r) {
    if (r.labels && r.labels.length) { const t = cleanLabel(textOf(r.labels[0])); if (t) return t; }
    const n = r.nextSibling;
    if (n && n.nodeType === 3 && clean(n.textContent)) return cleanLabel(n.textContent);
    return r.value || '';
  }

  /** All fillable controls on the page as items: {el, group, kind, type, label, section, key, name, id}. */
  function collect() {
    const els = Array.from(document.querySelectorAll('input,select,textarea')).filter(isCandidate);
    const items = [];
    const seenRadio = new Set();
    const counts = {};
    const labelCounts = {};

    for (const el of els) {
      const type = el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : (el.type || 'text').toLowerCase();
      let kind = type === 'select' ? 'select' : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : 'text';
      let group = null;
      if (kind === 'radio') {
        const gk = el.name ? (el.form ? 'f' : 'n') + '|' + el.name : null;
        if (gk) {
          if (seenRadio.has(gk)) continue;
          seenRadio.add(gk);
          group = Array.from(document.querySelectorAll('input[type=radio]')).filter((r) => r.name === el.name && r.form === el.form);
        } else group = [el];
      }
      if (kind === 'select' && el.multiple) continue;

      const label = labelFor(el, group);
      const section = sectionFor(el);
      const probe = label + ' ' + (el.name || '') + ' ' + (el.id || '');
      if (SENSITIVE_RE.test(probe)) continue;
      if (kind === 'checkbox' && LEGAL_RE.test(label)) continue;

      const base = (section ? FP.normKey(section) + '::' : '') + FP.normKey(label || el.name || el.id);
      counts[base] = (counts[base] || 0) + 1;
      const key = counts[base] > 1 ? base + '#' + counts[base] : base;
      const nl = FP.normKey(label);
      labelCounts[nl] = (labelCounts[nl] || 0) + 1;

      items.push({ el, group, kind, type, label, section, key, name: el.name || '', id: el.id || '', nl });
    }
    items.forEach((it) => { it.labelUnique = labelCounts[it.nl] === 1; });
    return items;
  }

  function readItem(it) {
    const el = it.el;
    if (it.kind === 'select') {
      const o = el.selectedOptions && el.selectedOptions[0];
      if (!o || !o.value || /^\s*(select|choose|please|--)/i.test(o.text)) return null;
      return { value: o.value, text: clean(o.text) };
    }
    if (it.kind === 'radio') {
      const c = it.group.find((r) => r.checked);
      return c ? { value: c.value, text: radioLabel(c) } : null;
    }
    if (it.kind === 'checkbox') return el.checked ? { value: true } : null;
    const v = String(el.value || '').trim();
    return v ? { value: v } : null;
  }

  /** Current filled-in values on the page, as profile field records. */
  function snapshot() {
    const out = [];
    for (const it of collect()) {
      if (it.el.disabled) continue;
      const r = readItem(it);
      if (!r) continue;
      out.push({
        key: it.key, label: it.label, section: it.section, name: it.name, id: it.id,
        type: it.type, kind: it.kind, value: r.value, text: r.text || ''
      });
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Autofill                                                            */
  /* ------------------------------------------------------------------ */
  function lookup(profile, it) {
    const fields = profile.fields;
    if (fields[it.key]) return fields[it.key];
    const arr = Object.values(fields);
    if (it.name) {
      const m = arr.filter((x) => x.name === it.name && x.kind === it.kind);
      if (m.length === 1) return m[0];
    }
    if (it.id) {
      const m = arr.filter((x) => x.id === it.id && x.kind === it.kind);
      if (m.length === 1) return m[0];
    }
    if (it.labelUnique) {
      const m = arr.filter((x) => FP.normKey(x.label) === it.nl && x.kind === it.kind);
      if (m.length === 1) return m[0];
    }
    return null;
  }

  function setNative(el, v) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, v); else el.value = v;
  }

  function fire(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: false }));
  }

  /** returns 'ok' | 'same' | 'missing' */
  function applyValue(it, f, overwrite) {
    const el = it.el;
    if (it.kind === 'checkbox') {
      const want = !!f.value;
      if (el.checked === want) return 'same';
      el.click();
      if (el.checked !== want) { el.checked = want; fire(el); }
      return 'ok';
    }
    if (it.kind === 'radio') {
      let t = it.group.find((r) => r.value === f.value);
      if (!t && f.text) t = it.group.find((r) => FP.normKey(radioLabel(r)) === FP.normKey(f.text));
      if (!t) return 'missing';
      if (t.checked) return 'same';
      if (!overwrite && it.group.some((r) => r.checked)) return 'same';
      t.click();
      if (!t.checked) { t.checked = true; fire(t); }
      return 'ok';
    }
    if (it.kind === 'select') {
      const opts = Array.from(el.options);
      let o = f.text ? opts.find((x) => FP.normKey(x.text) === FP.normKey(f.text)) : null;
      if (!o) o = opts.find((x) => x.value === f.value && x.value !== '');
      if (!o) return 'missing';
      if (el.value === o.value && el.selectedIndex === opts.indexOf(o)) return 'same';
      if (!overwrite && el.value) return 'same';
      setNative(el, o.value);
      fire(el);
      return 'ok';
    }
    const cur = el.value;
    if (cur === f.value) return 'same';
    if (!overwrite && cur) return 'same';
    setNative(el, f.value);
    fire(el);
    return 'ok';
  }

  function flash(el) {
    try {
      const prev = el.style.boxShadow, prevT = el.style.transition;
      el.style.transition = 'box-shadow .25s';
      el.style.boxShadow = '0 0 0 3px rgba(91,91,240,.4)';
      setTimeout(() => { el.style.boxShadow = prev; el.style.transition = prevT; }, 1100);
    } catch (e) { /* ignore */ }
  }

  /**
   * Fill the page. Runs several passes so dependent controls work:
   * disabled sections enabled by a checkbox, and cascading dropdowns (district -> upazila).
   */
  async function fillAll(profile, overwrite) {
    const done = new WeakSet();
    let filled = 0;
    let stalePasses = 0;
    let unresolved = 0;
    const passes = opts.passes || 6;
    const delay = opts.delay == null ? 450 : opts.delay;

    for (let pass = 0; pass < passes; pass++) {
      let progress = 0;
      unresolved = 0;
      for (const it of collect()) {
        if (done.has(it.el)) continue;
        const f = lookup(profile, it);
        if (!f) { done.add(it.el); continue; }
        if (it.el.disabled || it.el.readOnly) { unresolved++; continue; }
        const res = applyValue(it, f, overwrite);
        if (res === 'missing') { unresolved++; continue; }
        done.add(it.el);
        if (res === 'ok') { progress++; filled++; flash(it.el); }
      }
      if (!unresolved) break;
      stalePasses = progress ? 0 : stalePasses + 1;
      if (stalePasses >= 2) break;
      await sleep(delay);
    }
    return { filled, unresolved };
  }

  async function runFill(profileId) {
    data = await FP.load();
    const p = data.profiles.find((x) => x.id === (profileId || data.activeProfileId));
    if (!p) { toast('No profile selected. Open FormPilot to create one.', 'warn'); return { ok: false, error: 'no-profile' }; }
    if (!Object.keys(p.fields).length) { toast('"' + p.name + '" is empty. Fill a form once and save it.', 'warn'); return { ok: false, error: 'empty' }; }
    const r = await fillAll(p, data.settings.overwrite !== false);
    if (!r.filled && !r.unresolved) toast('Nothing to fill here. This form has no fields saved in "' + p.name + '" yet.', 'warn');
    else toast('Filled ' + r.filled + ' field' + (r.filled === 1 ? '' : 's') + ' from "' + p.name + '"' +
      (r.unresolved ? ' · ' + r.unresolved + ' could not be matched' : ''), 'ok');
    return { ok: true, filled: r.filled, unresolved: r.unresolved };
  }

  /* ------------------------------------------------------------------ */
  /* UI (shadow DOM so site CSS cannot break it)                         */
  /* ------------------------------------------------------------------ */
  const CSS = `
  :host{all:initial}
  *{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Bengali",sans-serif}
  .wrap{position:fixed;right:18px;bottom:18px;z-index:2147483647;display:flex;flex-direction:column;align-items:flex-end;gap:10px;pointer-events:none}
  .wrap>*{pointer-events:auto}
  .pill{display:flex;align-items:center;gap:8px;background:#fff;color:#1b1f3b;border:1px solid #e3e6f3;border-radius:16px;padding:7px 8px 7px 8px;box-shadow:0 10px 30px rgba(30,35,90,.18);font-size:13px}
  .logo{width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,#5b5bf0,#8b5cf6);display:grid;place-items:center;color:#fff;font-weight:700;font-size:14px}
  select,input[type=text]{font-size:13px;border:1px solid #d9ddf0;border-radius:9px;padding:6px 8px;background:#f7f8fd;color:#1b1f3b;max-width:150px;outline:none}
  select:focus,input:focus{border-color:#5b5bf0;box-shadow:0 0 0 3px rgba(91,91,240,.15)}
  button{font-size:13px;font-weight:600;border:0;border-radius:10px;padding:7px 12px;cursor:pointer;background:#eef0fb;color:#3b3fa8}
  button:hover{background:#e2e5f8}
  button.primary{background:linear-gradient(135deg,#5b5bf0,#7c5cf0);color:#fff}
  button.primary:hover{filter:brightness(1.07)}
  button.x{padding:4px 8px;background:transparent;color:#8a8fb0}
  .toast{max-width:340px;background:#1b1f3b;color:#fff;border-radius:12px;padding:10px 14px;font-size:13px;line-height:1.4;box-shadow:0 10px 30px rgba(0,0,0,.25);animation:in .2s ease}
  .toast.ok{border-left:4px solid #19c37d}.toast.warn{border-left:4px solid #f5a524}
  .dialog{width:330px;background:#fff;color:#1b1f3b;border-radius:18px;border:1px solid #e3e6f3;box-shadow:0 20px 50px rgba(30,35,90,.28);padding:16px;animation:in .2s ease}
  .dialog h3{margin:0 0 4px;font-size:16px}
  .dialog p{margin:0 0 12px;color:#6b7194;font-size:13px;line-height:1.45}
  .dialog label{display:block;font-size:12px;font-weight:600;color:#6b7194;margin:10px 0 4px}
  .dialog select,.dialog input[type=text]{width:100%;max-width:none}
  .row{display:flex;gap:8px;margin-top:14px;justify-content:flex-end}
  .hidden{display:none!important}
  @keyframes in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
  @media (prefers-color-scheme:dark){
    .pill,.dialog{background:#1c2040;color:#eef0ff;border-color:#2e3466}
    select,input[type=text]{background:#12152e;color:#eef0ff;border-color:#2e3466}
    button{background:#2a3068;color:#cfd3ff}button:hover{background:#343b7c}
    .dialog p,.dialog label{color:#a5abd6}
  }`;

  function ensureUI() {
    if (ui) return ui;
    const hostEl = document.createElement('div');
    hostEl.setAttribute('data-fp-ui', '');
    const root = hostEl.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style><div class="wrap">' +
      '<div class="dialog hidden" id="dialog"></div>' +
      '<div class="toast hidden" id="toast"></div>' +
      '<div class="pill hidden" id="pill"><div class="logo">F</div>' +
      '<select id="prof" title="Active profile"></select>' +
      '<button id="fill" class="primary" title="Fill this form (Alt+Shift+F)">Fill</button>' +
      '<button id="save" title="Save this form (Alt+Shift+S)">Save</button></div></div>';
    document.documentElement.appendChild(hostEl);
    ui = {
      host: hostEl, root,
      pill: root.getElementById('pill'), toast: root.getElementById('toast'),
      dialog: root.getElementById('dialog'), prof: root.getElementById('prof')
    };
    root.getElementById('fill').addEventListener('click', () => runFill(ui.prof.value));
    root.getElementById('save').addEventListener('click', () => openSave());
    ui.prof.addEventListener('change', () => FP.update((d) => { d.activeProfileId = ui.prof.value; }));
    return ui;
  }

  let toastTimer = null;
  function toast(msg, kind) {
    const u = ensureUI();
    u.toast.textContent = msg;
    u.toast.className = 'toast ' + (kind || 'ok');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => u.toast.classList.add('hidden'), 5000);
  }

  function renderPill() {
    if (!data) return;
    if (!enabled) { if (ui) ui.pill.classList.add('hidden'); return; }
    const u = ensureUI();
    u.pill.classList.remove('hidden');
    u.prof.textContent = '';
    data.profiles.forEach((p) => {
      const o = document.createElement('option');
      o.value = p.id; o.textContent = p.name; u.prof.appendChild(o);
    });
    if (data.activeProfileId) u.prof.value = data.activeProfileId;
  }

  function el(tag, props, children) {
    const n = document.createElement(tag);
    Object.assign(n, props || {});
    (children || []).forEach((c) => n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return n;
  }

  function closeDialog() { if (ui) { ui.dialog.classList.add('hidden'); ui.dialog.textContent = ''; } }

  /** Save dialog. fields: captured records. */
  async function openSave(pendingFields) {
    data = await FP.load();
    const fields = pendingFields || snapshot();
    if (!fields.length) { toast('No filled fields found on this page yet.', 'warn'); return; }
    const u = ensureUI();
    const d = u.dialog;
    d.textContent = '';

    const sel = el('select');
    data.profiles.forEach((p) => sel.appendChild(el('option', { value: p.id, textContent: p.name })));
    sel.appendChild(el('option', { value: '__new', textContent: '+ New profile…' }));
    sel.value = data.activeProfileId || '__new';
    if (!data.profiles.length) sel.value = '__new';

    const nameIn = el('input', { type: 'text', placeholder: 'Profile name, e.g. Bank Jobs' });
    const catSel = el('select');
    Object.keys(FP.CATEGORIES).forEach((k) => catSel.appendChild(el('option', { value: k, textContent: FP.CATEGORIES[k].label })));
    const newBox = el('div', {}, [el('label', { textContent: 'Name' }), nameIn, el('label', { textContent: 'Category' }), catSel]);
    const syncNew = () => newBox.classList.toggle('hidden', sel.value !== '__new');
    sel.addEventListener('change', syncNew); syncNew();

    const diffLine = el('p', {});
    const syncDiff = () => {
      const p = data.profiles.find((x) => x.id === sel.value);
      const df = FP.diffFields(p, fields);
      diffLine.textContent = fields.length + ' fields found on ' + host + '. ' +
        (p ? df.added + ' new, ' + df.updated + ' changed.' : 'All will be added to the new profile.');
    };
    sel.addEventListener('change', syncDiff); syncDiff();

    const saveBtn = el('button', { className: 'primary', textContent: 'Save data' });
    const skipBtn = el('button', { textContent: 'Not now' });
    d.appendChild(el('h3', { textContent: 'Save this form’s data?' }));
    d.appendChild(diffLine);
    d.appendChild(el('label', { textContent: 'Save to profile' }));
    d.appendChild(sel);
    d.appendChild(newBox);
    d.appendChild(el('div', { className: 'row' }, [skipBtn, saveBtn]));
    d.classList.remove('hidden');

    skipBtn.addEventListener('click', async () => { closeDialog(); await FP.clearPending(); });
    saveBtn.addEventListener('click', async () => {
      if (sel.value === '__new' && !nameIn.value.trim()) { nameIn.focus(); return; }
      let res, pname;
      await FP.update((dd) => {
        let p;
        if (sel.value === '__new') { p = FP.newProfile(nameIn.value, catSel.value); dd.profiles.push(p); }
        else p = dd.profiles.find((x) => x.id === sel.value);
        res = FP.mergeFields(p, fields);
        dd.activeProfileId = p.id;
        pname = p.name;
      });
      await FP.clearPending();
      closeDialog();
      toast('Saved to "' + pname + '": ' + res.added + ' new, ' + res.updated + ' updated.', 'ok');
    });
  }

  /* ------------------------------------------------------------------ */
  /* Capture triggers                                                    */
  /* ------------------------------------------------------------------ */
  async function onSubmitLike(formEl) {
    if (!enabled || !data.settings.autoPrompt) return;
    const t = Date.now();
    if (t - lastPromptAt < 2500) return;
    if (formEl && formEl.checkValidity && !formEl.noValidate && !formEl.checkValidity()) return;
    const fields = snapshot();
    if (fields.length < 3) return;
    const p = data.profiles.find((x) => x.id === data.activeProfileId);
    const df = FP.diffFields(p, fields);
    if (!df.added && !df.updated) return;       // nothing new to save
    lastPromptAt = t;
    // Stored first: if the page navigates away, the prompt reappears on the next page.
    await FP.setPending({ host, url: location.href, ts: t, fields });
    openSave(fields);
  }

  function attachListeners() {
    document.addEventListener('submit', (e) => onSubmitLike(e.target), true);
    document.addEventListener('click', (e) => {
      const b = e.target && e.target.closest && e.target.closest('button,input[type=submit],input[type=button],a.btn');
      if (!b || b.closest('[data-fp-ui]')) return;
      const label = clean(b.textContent || b.value || '');
      if (b.type === 'submit' || /^(submit|apply|save|next|continue|register|finish|confirm)\b/i.test(label)) {
        onSubmitLike(b.form || null);
      }
    }, true);
  }

  async function checkPending() {
    if (!enabled || !data.settings.autoPrompt) return;
    const p = await FP.getPending();
    if (!p) return;
    if (p.host !== host || Date.now() - p.ts > 15 * 60 * 1000) { if (Date.now() - p.ts > 15 * 60 * 1000) await FP.clearPending(); return; }
    openSave(p.fields);
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle & messages                                                */
  /* ------------------------------------------------------------------ */
  function applyEnabled() {
    const was = enabled;
    enabled = !!(data && data.settings.enabledSites[host]);
    renderPill();
    if (enabled && !was) checkPending();
  }

  async function init() {
    data = await FP.load();
    attachListeners();
    applyEnabled();
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch[FP.KEY]) return;
      data = ch[FP.KEY].newValue;
      if (!data) return;
      applyEnabled();
    });
  }

  chrome.runtime.onMessage.addListener((msg, _s, send) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'FP_PING') { send({ ok: true, enabled }); return; }
    if (msg.type === 'FP_STATUS') { send({ ok: true, enabled, count: snapshot().length }); return; }
    if (msg.type === 'FP_FILL') { runFill(msg.profileId).then(send); return true; }
    if (msg.type === 'FP_SAVE_PROMPT') {
      FP.getPending().then((p) => {
        const live = snapshot();
        const useP = !live.length && p && p.host === host;
        openSave(useP ? p.fields : live);
        send({ ok: true });
      });
      return true;
    }
  });

  window.__FP_TEST = { collect, snapshot, fillAll, lookup, runFill, openSave, init, getUI: () => ui };
  init();
})();
