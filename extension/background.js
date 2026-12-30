// All server calls go through here: the extension origin has host permission for localhost,
// so there are no CORS issues from linkedin.com, and failed writes are queued instead of lost.
const API = 'http://localhost:4545';

async function call(method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
  return data;
}

async function enqueue(item) {
  const { queue = [] } = await chrome.storage.local.get('queue');
  queue.push(item);
  await chrome.storage.local.set({ queue });
}

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    const { queue = [] } = await chrome.storage.local.get('queue');
    while (queue.length) {
      const { method, path, body } = queue[0];
      try { await call(method, path, body); }
      catch (e) { if (!e.status) break; } // server down: keep it; server rejected (4xx): drop it
      queue.shift();
      await chrome.storage.local.set({ queue });
    }
  } finally { flushing = false; }
}

// ---- Connection sync: the dashboard asks, we open the Connections page in a background tab,
// content.js reads it and reports back, we close the tab. State lives in storage because the
// service worker can be stopped while the page loads.
const CONNECTIONS_URL = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';
const MIN_GAP = 10 * 60e3; // automatic checks at most every 10 minutes

async function startSync(force) {
  const { lastSyncAt = 0, syncTabId = null } = await chrome.storage.local.get(['lastSyncAt', 'syncTabId']);
  if (syncTabId && Date.now() - lastSyncAt < 2 * 60e3) return { running: true };
  if (!force && Date.now() - lastSyncAt < MIN_GAP) return { skipped: true };
  const tab = await chrome.tabs.create({ url: CONNECTIONS_URL, active: false });
  await chrome.storage.local.set({ syncTabId: tab.id, lastSyncAt: Date.now() });
  chrome.alarms.create('syncTimeout', { delayInMinutes: 1 });
  return { started: true };
}

async function finishSync(result) {
  const { syncTabId } = await chrome.storage.local.get('syncTabId');
  await chrome.storage.local.set({ syncTabId: null, syncResult: { ...result, at: Date.now() } });
  chrome.alarms.clear('syncTimeout');
  if (syncTabId) chrome.tabs.remove(syncTabId).catch(() => {});
}

chrome.tabs.onRemoved.addListener(async id => {
  const { syncTabId } = await chrome.storage.local.get('syncTabId');
  if (id === syncTabId) finishSync({ error: 'sync tab was closed' });
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'sync') { startSync(msg.force).then(reply, e => reply({ error: e.message })); return true; }
  if (msg.type === 'amISyncTab') {
    chrome.storage.local.get('syncTabId').then(({ syncTabId }) => reply(!!sender.tab && sender.tab.id === syncTabId));
    return true;
  }
  if (msg.type === 'syncDone') { finishSync(msg.result); return; }
  if (msg.type !== 'api') return;
  call(msg.method, msg.path, msg.body)
    .then(data => { flush(); reply({ ok: true, data }); })
    .catch(async e => {
      if (!e.status && msg.queue) { await enqueue(msg); return reply({ ok: false, queued: true, error: 'Server offline — saved, will sync later' }); }
      reply({ ok: false, error: e.message });
    });
  return true; // async reply
});

chrome.alarms.create('flush', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'flush') flush();
  if (a.name === 'syncTimeout') finishSync({ error: 'LinkedIn took too long to load' });
});
