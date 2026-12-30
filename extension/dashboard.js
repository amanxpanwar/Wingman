// Runs on the local dashboard: starts a LinkedIn connection check on page load and relays results to the page.
const post = data => window.postMessage({ source: 'wingman-ext', ...data }, location.origin);
const sync = force => chrome.runtime.sendMessage({ type: 'sync', force }, r => post({ type: 'state', ...(r || {}) }));

chrome.storage.local.get('syncResult').then(({ syncResult }) => post({ type: 'result', ...(syncResult || {}) }));
chrome.storage.onChanged.addListener(c => { if (c.syncResult?.newValue) post({ type: 'result', ...c.syncResult.newValue }); });
window.addEventListener('message', e => {
  if (e.source !== window || e.data?.source !== 'wingman-page') return;
  if (e.data.type === 'sync-now') sync(true);
  if (e.data.type === 'open-message') chrome.runtime.sendMessage({ type: 'openMessage', url: e.data.url });
});
sync(false);
