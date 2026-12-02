// FormPilot service worker: keyboard shortcuts + first-run seeding.
importScripts('common.js');

async function sendToActiveTab(type) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id || !/^https?:/.test(tab.url || '')) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type });
  } catch (e) {
    // Tab was open before install: inject, then retry once.
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['common.js', 'content.js'] });
      await new Promise((r) => setTimeout(r, 250));
      await chrome.tabs.sendMessage(tab.id, { type });
    } catch (e2) { /* page not scriptable */ }
  }
}

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'fill-form') sendToActiveTab('FP_FILL');
  if (cmd === 'save-form') sendToActiveTab('FP_SAVE_PROMPT');
});

chrome.runtime.onInstalled.addListener(() => { FP.load(); });
