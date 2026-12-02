(async function () {
  const $ = (id) => document.getElementById(id);
  let data = await FP.load();
  let tab = null, host = '', scriptable = false;

  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = t;
  try {
    if (tab && /^https?:/.test(tab.url || '')) { host = new URL(tab.url).hostname; scriptable = true; }
  } catch (e) { /* ignore */ }

  $('host').textContent = scriptable ? host : 'This page can’t be used (browser page)';
  $('enable').disabled = !scriptable;
  $('fillBtn').disabled = !scriptable;
  $('saveBtn').disabled = !scriptable;

  Object.keys(FP.CATEGORIES).forEach((k) => {
    const o = document.createElement('option'); o.value = k; o.textContent = FP.CATEGORIES[k].label; $('newCat').appendChild(o);
  });

  function activeProfile() { return data.profiles.find((p) => p.id === data.activeProfileId) || null; }

  function render() {
    const sel = $('profile');
    sel.textContent = '';
    data.profiles.forEach((p) => {
      const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; sel.appendChild(o);
    });
    if (!data.profiles.length) {
      const o = document.createElement('option'); o.textContent = 'No profiles yet'; o.value = ''; sel.appendChild(o);
    }
    const p = activeProfile();
    if (p) sel.value = p.id;
    const cat = p ? FP.CATEGORIES[p.category] : null;
    $('catDot').style.background = cat ? cat.color : 'transparent';
    $('catName').textContent = cat ? cat.label : '';
    const n = p ? Object.keys(p.fields).length : 0;
    $('count').textContent = n + ' field' + (n === 1 ? '' : 's');
    $('enable').checked = !!data.settings.enabledSites[host];
  }

  async function send(msg) {
    try { return await chrome.tabs.sendMessage(tab.id, msg); }
    catch (e) {
      // Page was open before the extension was installed: inject, then retry.
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['common.js', 'content.js'] });
      await new Promise((r) => setTimeout(r, 300));
      return await chrome.tabs.sendMessage(tab.id, msg);
    }
  }

  $('profile').addEventListener('change', async () => {
    await FP.update((d) => { d.activeProfileId = $('profile').value; });
    data = await FP.load(); render();
  });

  $('enable').addEventListener('change', async () => {
    const on = $('enable').checked;
    await FP.update((d) => { if (on) d.settings.enabledSites[host] = true; else delete d.settings.enabledSites[host]; });
    data = await FP.load();
    try { await send({ type: 'FP_PING' }); } catch (e) { /* ignore */ }
    $('status').textContent = on ? 'Enabled. A FormPilot bar now appears on this site and will offer to save when you submit.' : 'Disabled on this site.';
  });

  $('newBtn').addEventListener('click', () => { $('newBox').classList.toggle('hidden'); $('newName').focus(); });
  $('createBtn').addEventListener('click', async () => {
    const name = $('newName').value.trim();
    if (!name) { $('newName').focus(); return; }
    await FP.update((d) => { const p = FP.newProfile(name, $('newCat').value); d.profiles.push(p); d.activeProfileId = p.id; });
    data = await FP.load();
    $('newName').value = ''; $('newBox').classList.add('hidden'); render();
  });

  $('fillBtn').addEventListener('click', async () => {
    const p = activeProfile();
    if (!p) { $('status').textContent = 'Create a profile first.'; return; }
    try { await send({ type: 'FP_FILL', profileId: p.id }); window.close(); }
    catch (e) { $('status').textContent = 'Could not reach this page. Try reloading it.'; }
  });

  $('saveBtn').addEventListener('click', async () => {
    try { await send({ type: 'FP_SAVE_PROMPT' }); window.close(); }
    catch (e) { $('status').textContent = 'Could not reach this page. Try reloading it.'; }
  });

  $('manage').addEventListener('click', () => { chrome.runtime.openOptionsPage(); window.close(); });
  $('export').addEventListener('click', () => {
    FP.downloadText('formpilot-backup-' + FP.stamp() + '.json', FP.buildExport(data.profiles));
  });

  // Pending (unsaved) capture for this site
  const pending = await FP.getPending();
  if (pending && pending.host === host && Date.now() - pending.ts < 15 * 60 * 1000) {
    $('pendingBanner').classList.remove('hidden');
    $('pendingBtn').addEventListener('click', async () => {
      try { await send({ type: 'FP_SAVE_PROMPT' }); window.close(); } catch (e) { /* ignore */ }
    });
  }

  render();

  if (scriptable) {
    try {
      const s = await send({ type: 'FP_STATUS' });
      if (s && s.ok) $('status').textContent = s.count + ' filled field' + (s.count === 1 ? '' : 's') + ' detected on this page.';
    } catch (e) { /* ignore */ }
  }

  chrome.storage.onChanged.addListener(async (ch) => { if (ch[FP.KEY]) { data = await FP.load(); render(); } });
})();
