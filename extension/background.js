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

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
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
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'flush') flush(); });
