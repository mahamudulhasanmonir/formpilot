/* FormPilot shared storage + helpers. Loaded in content script, popup and options page. */
(function (g) {
  'use strict';

  const KEY = 'formpilot_v1';
  const PENDING_KEY = 'formpilot_pending';

  const CATEGORIES = {
    government: { label: 'Government Job', color: '#0f9d73' },
    private: { label: 'Non-Government Job', color: '#5b5bf0' },
    education: { label: 'Education / Admission', color: '#d946a8' },
    other: { label: 'Other', color: '#e08a1e' }
  };

  const KINDS = ['text', 'select', 'radio', 'checkbox'];
  const now = () => Date.now();
  const uid = () => 'p_' + now().toString(36) + Math.random().toString(36).slice(2, 7);

  function newProfile(name, category) {
    return {
      id: uid(),
      name: String(name || 'Untitled').trim().slice(0, 60) || 'Untitled',
      category: CATEGORIES[category] ? category : 'other',
      fields: {},
      createdAt: now(),
      updatedAt: now()
    };
  }

  function defaults() {
    const a = newProfile('Government Jobs', 'government');
    const b = newProfile('Non-Government Jobs', 'private');
    return {
      version: 1,
      profiles: [a, b],
      activeProfileId: a.id,
      settings: { enabledSites: {}, autoPrompt: true, overwrite: true }
    };
  }

  function normalize(d) {
    d = d && typeof d === 'object' ? d : {};
    if (!Array.isArray(d.profiles)) d.profiles = [];
    d.settings = Object.assign({ enabledSites: {}, autoPrompt: true, overwrite: true }, d.settings || {});
    if (!d.settings.enabledSites || typeof d.settings.enabledSites !== 'object') d.settings.enabledSites = {};
    if (!d.profiles.some((p) => p.id === d.activeProfileId)) {
      d.activeProfileId = d.profiles[0] ? d.profiles[0].id : null;
    }
    return d;
  }

  async function load() {
    const r = await chrome.storage.local.get(KEY);
    if (!r[KEY]) {
      const d = defaults();
      await chrome.storage.local.set({ [KEY]: d });
      return d;
    }
    return normalize(r[KEY]);
  }

  async function save(d) {
    await chrome.storage.local.set({ [KEY]: d });
  }

  let queue = Promise.resolve();
  /** Read-modify-write, serialised within this context. fn may mutate d and may return a value. */
  function update(fn) {
    const run = async () => {
      const d = await load();
      const out = await fn(d);
      await save(d);
      return out;
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  function normKey(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim();
  }

  /** Merge captured fields into a profile. Returns counts. */
  function mergeFields(profile, fields) {
    let added = 0, updated = 0, unchanged = 0;
    for (const f of fields) {
      const old = profile.fields[f.key];
      if (!old) added++;
      else if (JSON.stringify(old.value) !== JSON.stringify(f.value)) updated++;
      else unchanged++;
      profile.fields[f.key] = Object.assign({}, f, { updatedAt: now() });
    }
    profile.updatedAt = now();
    return { added, updated, unchanged };
  }

  /** Count what a save WOULD change, without saving. */
  function diffFields(profile, fields) {
    let added = 0, updated = 0;
    for (const f of fields) {
      const old = profile && profile.fields[f.key];
      if (!old) added++;
      else if (JSON.stringify(old.value) !== JSON.stringify(f.value)) updated++;
    }
    return { added, updated };
  }

  /* ---------- pending capture (survives page navigation after submit) ---------- */
  async function getPending() {
    const r = await chrome.storage.local.get(PENDING_KEY);
    return r[PENDING_KEY] || null;
  }
  async function setPending(p) {
    await chrome.storage.local.set({ [PENDING_KEY]: p });
  }
  async function clearPending() {
    await chrome.storage.local.remove(PENDING_KEY);
  }

  /* ---------- import / export ---------- */
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

  function sanitizeField(f) {
    if (!f || typeof f !== 'object') return null;
    const key = str(f.key, 300);
    if (!key) return null;
    const kind = KINDS.includes(f.kind) ? f.kind : 'text';
    let value;
    if (kind === 'checkbox') value = !!f.value;
    else if (typeof f.value === 'string') value = f.value.slice(0, 5000);
    else if (typeof f.value === 'number') value = String(f.value);
    else return null;
    return {
      key,
      label: str(f.label, 200) || key,
      section: str(f.section, 200),
      name: str(f.name, 200),
      id: str(f.id, 200),
      type: str(f.type, 40) || 'text',
      kind,
      value,
      text: str(f.text, 500),
      updatedAt: Number.isFinite(f.updatedAt) ? f.updatedAt : now()
    };
  }

  function sanitizeProfile(p) {
    if (!p || typeof p !== 'object') return null;
    const out = {
      id: str(p.id, 80) || uid(),
      name: str(p.name, 60).trim() || 'Imported profile',
      category: CATEGORIES[p.category] ? p.category : 'other',
      fields: {},
      createdAt: Number.isFinite(p.createdAt) ? p.createdAt : now(),
      updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt : now()
    };
    let n = 0;
    const src = p.fields && typeof p.fields === 'object' ? p.fields : {};
    for (const k of Object.keys(src)) {
      if (n >= 3000) break;
      const f = sanitizeField(Object.assign({ key: k }, src[k]));
      if (f) { out.fields[f.key] = f; n++; }
    }
    return out;
  }

  function buildExport(profiles) {
    return JSON.stringify(
      { app: 'FormPilot', version: 1, exportedAt: new Date().toISOString(), profiles },
      null, 2
    );
  }

  /** Parse an export file. Throws Error with a readable message when invalid. */
  function parseImport(text) {
    let obj;
    try { obj = JSON.parse(text); } catch (e) { throw new Error('This file is not valid JSON.'); }
    let list;
    if (obj && obj.app === 'FormPilot' && Array.isArray(obj.profiles)) list = obj.profiles;
    else if (obj && Array.isArray(obj.profiles)) list = obj.profiles;
    else if (obj && obj.fields && typeof obj.fields === 'object') list = [obj];
    else throw new Error('This does not look like a FormPilot export.');
    const profiles = list.map(sanitizeProfile).filter(Boolean);
    if (!profiles.length) throw new Error('No profiles were found in this file.');
    return profiles;
  }

  /** mode: 'merge' keeps existing data and overlays imported values; 'replace' wipes first. */
  function applyImport(d, incoming, mode) {
    let added = 0, merged = 0, fields = 0;
    if (mode === 'replace') d.profiles = [];
    for (const p of incoming) {
      let target = d.profiles.find((x) => x.id === p.id) ||
        d.profiles.find((x) => x.name.toLowerCase() === p.name.toLowerCase() && x.category === p.category);
      if (target) {
        for (const k of Object.keys(p.fields)) { target.fields[k] = p.fields[k]; fields++; }
        target.updatedAt = now();
        merged++;
      } else {
        if (d.profiles.some((x) => x.id === p.id)) p.id = uid();
        d.profiles.push(p);
        fields += Object.keys(p.fields).length;
        added++;
      }
    }
    d.activeProfileId = d.profiles.some((p) => p.id === d.activeProfileId)
      ? d.activeProfileId : (d.profiles[0] ? d.profiles[0].id : null);
    return { added, merged, fields };
  }

  function downloadText(filename, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  const stamp = () => new Date().toISOString().slice(0, 10);

  g.FP = {
    KEY, PENDING_KEY, CATEGORIES, newProfile, load, save, update, normKey, mergeFields, diffFields,
    getPending, setPending, clearPending, buildExport, parseImport, applyImport, downloadText, stamp, uid
  };
})(typeof window !== 'undefined' ? window : self);
