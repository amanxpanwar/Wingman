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
// service worker can be stopped while the page loads. The tab id is kept in session storage: tab ids
// are reused after a browser restart, and a stale id would close one of your own tabs.
const CONNECTIONS_URL = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';
const MIN_GAP = 10 * 60e3; // automatic checks at most every 10 minutes

async function startSync(force) {
  const { lastSyncAt = 0 } = await chrome.storage.local.get('lastSyncAt');
  const { syncTabId = null } = await chrome.storage.session.get('syncTabId');
  if (syncTabId && Date.now() - lastSyncAt < 3 * 60e3) return { running: true };
  if (!force && Date.now() - lastSyncAt < MIN_GAP) return { skipped: true };
  const tab = await chrome.tabs.create({ url: CONNECTIONS_URL, active: false });
  await chrome.storage.session.set({ syncTabId: tab.id });
  await chrome.storage.local.set({ lastSyncAt: Date.now() });
  chrome.alarms.create('syncTimeout', { delayInMinutes: 2 }); // loading + up to 8 scroll rounds
  return { started: true };
}

async function finishSync(result) {
  const { syncTabId } = await chrome.storage.session.get('syncTabId');
  await chrome.storage.session.set({ syncTabId: null });
  await chrome.storage.local.set({ syncResult: { ...result, at: Date.now() } });
  chrome.alarms.clear('syncTimeout');
  if (!syncTabId) return;
  const tab = await chrome.tabs.get(syncTabId).catch(() => null);
  if (tab && !tab.active) chrome.tabs.remove(syncTabId).catch(() => {}); // never close a tab you're looking at
}

chrome.tabs.onRemoved.addListener(async id => {
  const { syncTabId } = await chrome.storage.session.get('syncTabId');
  if (id === syncTabId) finishSync({ error: 'sync tab was closed' });
});

// You switched to the sync tab: it's yours now, so it stays open. The check still reports its result.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const { syncTabId } = await chrome.storage.session.get('syncTabId');
  if (tabId === syncTabId) { await chrome.storage.session.set({ syncTabId: null }); chrome.alarms.clear('syncTimeout'); }
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'sync') { startSync(msg.force).then(reply, e => reply({ error: e.message })); return true; }
  if (msg.type === 'amISyncTab') {
    chrome.storage.session.get('syncTabId').then(({ syncTabId }) => reply(!!sender.tab && sender.tab.id === syncTabId));
    return true;
  }
  if (msg.type === 'syncDone') { finishSync(msg.result); return; }
  // Dashboard "Copy & open chat": open the profile; content.js there asks once whether to click Message.
  if (msg.type === 'openMessage') {
    if (!/^https:\/\/www\.linkedin\.com\/in\/[^/?#]+\/?$/.test(msg.url || '')) return;
    chrome.tabs.create({ url: msg.url, active: true }).then(tab => chrome.storage.session.set({ messageTabId: tab.id }));
    return;
  }
  if (msg.type === 'shouldOpenMessage') {
    chrome.storage.session.get('messageTabId').then(async ({ messageTabId }) => {
      const yes = !!sender.tab && sender.tab.id === messageTabId;
      if (yes) await chrome.storage.session.set({ messageTabId: null });
      reply(yes);
    });
    return true;
  }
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
