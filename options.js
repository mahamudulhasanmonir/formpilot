(async function () {
  const $ = (id) => document.getElementById(id);
  let data = await FP.load();
  let selectedId = data.activeProfileId;
  let query = '';

  /** DOM builder. Never uses innerHTML so imported data can't inject markup. */
  function h(tag, props, children) {
    const n = document.createElement(tag);
    for (const k in props || {}) {
      if (k === 'class') n.className = props[k];
      else if (k === 'style') n.style.cssText = props[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), props[k]);
      else n[k] = props[k];
    }
    (children || []).forEach((c) => c != null && n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return n;
  }

  const sel = () => data.profiles.find((p) => p.id === selectedId) || null;
  async function refresh() { data = await FP.load(); if (!sel()) selectedId = data.activeProfileId; renderAll(); }

  let toastEl = null;
  function toast(msg) {
    if (toastEl) toastEl.remove();
    toastEl = h('div', { class: 'toastbar' }, [msg]);
    document.body.appendChild(toastEl);
    setTimeout(() => toastEl && toastEl.remove(), 3200);
  }

  /* ---------- sidebar ---------- */
  function renderList() {
    const box = $('list'); box.textContent = '';
    if (!data.profiles.length) { box.appendChild(h('div', { class: 'empty' }, ['No profiles yet.'])); return; }
    Object.keys(FP.CATEGORIES).forEach((cat) => {
      const ps = data.profiles.filter((p) => p.category === cat);
      if (!ps.length) return;
      box.appendChild(h('h3', {}, [FP.CATEGORIES[cat].label]));
      ps.forEach((p) => {
        const n = Object.keys(p.fields).length;
        box.appendChild(h('div', {
          class: 'pi' + (p.id === selectedId ? ' on' : ''),
          onclick: () => { selectedId = p.id; FP.update((d) => { d.activeProfileId = p.id; }); renderAll(); }
        }, [
          h('span', { class: 'dot', style: 'background:' + FP.CATEGORIES[cat].color }),
          h('span', { class: 'n' }, [p.name]),
          h('span', { class: 'c' }, [String(n)])
        ]));
      });
    });
  }

  /* ---------- main panel ---------- */
  function fieldValueEditor(p, f) {
    if (f.kind === 'checkbox') {
      const lab = h('label', { class: 'switch' }, [
        h('input', { type: 'checkbox', checked: !!f.value, onchange: (e) => saveField(p.id, f.key, { value: e.target.checked }) }),
        h('span')
      ]);
      return lab;
    }
    const shown = f.kind === 'select' || f.kind === 'radio' ? (f.text || f.value) : f.value;
    const isLong = String(shown).length > 60 || f.type === 'textarea';
    const input = h(isLong ? 'textarea' : 'input', { value: shown, rows: 3, type: 'text' });
    input.addEventListener('change', () => {
      const v = input.value;
      saveField(p.id, f.key, f.kind === 'select' || f.kind === 'radio' ? { value: v, text: v } : { value: v });
    });
    return input;
  }

  async function saveField(pid, key, patch) {
    await FP.update((d) => {
      const p = d.profiles.find((x) => x.id === pid);
      if (p && p.fields[key]) { Object.assign(p.fields[key], patch, { updatedAt: Date.now() }); p.updatedAt = Date.now(); }
    });
    data = await FP.load();
  }

  function renderMain() {
    const root = $('main'); root.textContent = '';
    const p = sel();
    if (!p) {
      root.appendChild(h('div', { class: 'empty' }, ['Create a profile to get started.']));
      return;
    }

    const name = h('input', { type: 'text', value: p.name, maxLength: 60 });
    name.addEventListener('change', async () => {
      const v = name.value.trim() || 'Untitled';
      await FP.update((d) => { const x = d.profiles.find((y) => y.id === p.id); x.name = v; x.updatedAt = Date.now(); });
      await refresh();
    });
    const cat = h('select');
    Object.keys(FP.CATEGORIES).forEach((k) => cat.appendChild(h('option', { value: k, textContent: FP.CATEGORIES[k].label })));
    cat.value = p.category;
    cat.addEventListener('change', async () => {
      await FP.update((d) => { d.profiles.find((y) => y.id === p.id).category = cat.value; });
      await refresh();
    });
    root.appendChild(h('div', { class: 'phead' }, [name, cat]));

    const search = h('input', { type: 'text', placeholder: 'Search fields…', value: query });
    search.addEventListener('input', () => { query = search.value; renderFields(p, fieldsBox); });
    root.appendChild(h('div', { class: 'tools' }, [
      search,
      h('button', { class: 'btn sm', onclick: () => FP.downloadText('formpilot-' + p.name.replace(/[^\w-]+/g, '_') + '-' + FP.stamp() + '.json', FP.buildExport([p])) }, ['Export profile']),
      h('button', { class: 'btn sm', onclick: duplicate }, ['Duplicate']),
      h('button', { class: 'btn sm danger', onclick: remove }, ['Delete'])
    ]));

    const fieldsBox = h('div');
    root.appendChild(fieldsBox);
    renderFields(p, fieldsBox);

    // manual add
    const aL = h('input', { type: 'text', placeholder: 'Field label (e.g. Mobile Number)' });
    const aS = h('input', { type: 'text', placeholder: 'Section (optional)' });
    const aV = h('input', { type: 'text', placeholder: 'Value' });
    root.appendChild(h('div', { class: 'addrow' }, [aL, aS, aV, h('button', {
      class: 'btn primary', onclick: async () => {
        if (!aL.value.trim() || !aV.value.trim()) return;
        const key = (aS.value.trim() ? FP.normKey(aS.value) + '::' : '') + FP.normKey(aL.value);
        await FP.update((d) => {
          const x = d.profiles.find((y) => y.id === p.id);
          x.fields[key] = { key, label: aL.value.trim(), section: aS.value.trim(), name: '', id: '', type: 'text', kind: 'text', value: aV.value.trim(), text: '', updatedAt: Date.now() };
        });
        await refresh();
      }
    }, ['Add field'])]));
  }

  function renderFields(p, box) {
    box.textContent = '';
    const q = FP.normKey(query);
    const list = Object.values(p.fields).filter((f) =>
      !q || FP.normKey(f.label + ' ' + f.section + ' ' + (f.text || f.value)).includes(q));
    if (!list.length) {
      box.appendChild(h('div', { class: 'empty' }, [Object.keys(p.fields).length
        ? 'No fields match your search.'
        : 'No data yet. Enable FormPilot on a site, fill a form, and press Submit or Save. Your answers will appear here.']));
      return;
    }
    const groups = {};
    list.forEach((f) => { (groups[f.section || 'General'] = groups[f.section || 'General'] || []).push(f); });
    Object.keys(groups).forEach((s) => {
      box.appendChild(h('div', { class: 'sec' }, [s]));
      groups[s].forEach((f) => {
        const row = h('div', { class: 'frow' }, [
          h('div', { class: 'lb' }, [f.label]),
          fieldValueEditor(p, f),
          h('button', {
            class: 'x', title: 'Remove field', onclick: async () => {
              await FP.update((d) => { delete d.profiles.find((y) => y.id === p.id).fields[f.key]; });
              await refresh();
            }
          }, ['×'])
        ]);
        box.appendChild(row);
      });
    });
  }

  async function duplicate() {
    const p = sel(); if (!p) return;
    await FP.update((d) => {
      const c = JSON.parse(JSON.stringify(p));
      c.id = FP.uid(); c.name = p.name + ' (copy)'; c.createdAt = c.updatedAt = Date.now();
      d.profiles.push(c); selectedId = c.id; d.activeProfileId = c.id;
    });
    await refresh(); toast('Profile duplicated.');
  }

  async function remove() {
    const p = sel(); if (!p) return;
    if (!confirm('Delete profile "' + p.name + '" and all its saved fields? Export it first if you may need it.')) return;
    await FP.update((d) => { d.profiles = d.profiles.filter((x) => x.id !== p.id); });
    selectedId = null; await refresh(); toast('Profile deleted.');
  }

  /* ---------- new profile ---------- */
  $('newProfile').addEventListener('click', () => {
    const name = h('input', { type: 'text', placeholder: 'e.g. Bank Jobs' });
    const cat = h('select');
    Object.keys(FP.CATEGORIES).forEach((k) => cat.appendChild(h('option', { value: k, textContent: FP.CATEGORIES[k].label })));
    modal('New profile', 'Group profiles by the kind of form you fill.', [
      h('label', { class: 'muted', style: 'font-size:12px;font-weight:600' }, ['Name']), name,
      h('label', { class: 'muted', style: 'font-size:12px;font-weight:600;display:block;margin-top:10px' }, ['Category']), cat
    ], 'Create', async (close) => {
      if (!name.value.trim()) { name.focus(); return; }
      await FP.update((d) => { const p = FP.newProfile(name.value, cat.value); d.profiles.push(p); selectedId = p.id; d.activeProfileId = p.id; });
      close(); await refresh();
    });
    setTimeout(() => name.focus(), 30);
  });

  /* ---------- export / import ---------- */
  $('exportAll').addEventListener('click', () => {
    if (!data.profiles.length) { toast('Nothing to export yet.'); return; }
    FP.downloadText('formpilot-backup-' + FP.stamp() + '.json', FP.buildExport(data.profiles));
    toast('Backup downloaded.');
  });
  $('importBtn').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', async () => {
    const f = $('file').files[0]; $('file').value = '';
    if (!f) return;
    let incoming;
    try {
      if (f.size > 20 * 1024 * 1024) throw new Error('File is too large.');
      incoming = FP.parseImport(await f.text());
    } catch (e) { toast(e.message || 'Could not read this file.'); return; }
    const total = incoming.reduce((a, p) => a + Object.keys(p.fields).length, 0);
    let mode = 'merge';
    const mk = (val, title, desc, checked) => {
      const r = h('input', { type: 'radio', name: 'mode', checked, onchange: () => { mode = val; } });
      return h('label', { class: 'ch' }, [r, h('div', {}, [h('b', {}, [title]), h('span', {}, [desc])])]);
    };
    modal('Import ' + incoming.length + ' profile' + (incoming.length === 1 ? '' : 's'),
      total + ' saved fields found: ' + incoming.map((p) => p.name).join(', ').slice(0, 120),
      [
        mk('merge', 'Merge (recommended)', 'Keep what you have. Matching profiles get the imported values; new ones are added.', true),
        mk('replace', 'Replace everything', 'Delete all current profiles first, then load the file.', false)
      ], 'Import', async (close) => {
        let res;
        await FP.update((d) => { res = FP.applyImport(d, incoming, mode); selectedId = d.activeProfileId; });
        close(); await refresh();
        toast('Imported: ' + res.added + ' new, ' + res.merged + ' merged profile(s).');
      });
  });

  /* ---------- modal ---------- */
  function modal(title, sub, bodyNodes, okLabel, onOk) {
    const root = $('modalRoot'); root.textContent = '';
    const close = () => { root.textContent = ''; };
    const box = h('div', { class: 'box' }, [
      h('h3', {}, [title]), h('div', { class: 'muted', style: 'font-size:13px;margin-bottom:8px' }, [sub]),
      ...bodyNodes,
      h('div', { class: 'row' }, [
        h('button', { class: 'btn', onclick: close }, ['Cancel']),
        h('button', { class: 'btn primary', onclick: () => onOk(close) }, [okLabel])
      ])
    ]);
    const back = h('div', { class: 'modal', onclick: (e) => { if (e.target === back) close(); } }, [box]);
    root.appendChild(back);
  }

  /* ---------- settings ---------- */
  function renderSettings() {
    $('optPrompt').checked = data.settings.autoPrompt !== false;
    $('optOverwrite').checked = data.settings.overwrite !== false;
    const s = $('sites'); s.textContent = '';
    const hosts = Object.keys(data.settings.enabledSites);
    if (!hosts.length) s.appendChild(h('span', { class: 'muted' }, ['None yet. Use the toolbar button on a site to enable it.']));
    hosts.forEach((hn) => s.appendChild(h('span', { class: 'chip' }, [hn + ' ', h('a', {
      style: 'cursor:pointer;font-weight:800', title: 'Remove', onclick: async () => {
        await FP.update((d) => { delete d.settings.enabledSites[hn]; }); await refresh();
      }
    }, ['×'])])));
  }
  $('optPrompt').addEventListener('change', (e) => FP.update((d) => { d.settings.autoPrompt = e.target.checked; }));
  $('optOverwrite').addEventListener('change', (e) => FP.update((d) => { d.settings.overwrite = e.target.checked; }));

  function renderAll() { renderList(); renderMain(); renderSettings(); }
  renderAll();

  // Keep in sync when the content script saves new data while this tab is open.
  chrome.storage.onChanged.addListener((ch) => {
    if (ch[FP.KEY] && !document.activeElement.matches('input,textarea')) refresh();
  });
})();
