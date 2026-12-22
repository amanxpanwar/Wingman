const $ = id => document.getElementById(id);
const api = (method, path, body) => chrome.runtime.sendMessage({ type: 'api', method, path, body });
const say = (text, err) => { $('msg').textContent = text; $('msg').className = err ? 'err' : ''; };

async function showActive() {
  const { activeApp } = await chrome.storage.local.get('activeApp');
  $('active').textContent = activeApp ? `Active: ${activeApp.company}` : 'No active application — people you connect with get no company';
  return activeApp;
}

async function setActive(app) {
  await chrome.storage.local.set({ activeApp: app ? { id: app.id, company: app.company } : null });
  await showActive();
}

async function loadApps() {
  const [res, activeApp] = await Promise.all([api('GET', '/api/applications'), showActive()]);
  if (!res.ok) return say('Local server is not running. Start it: node server/server.js', true);
  $('apps').innerHTML = '';
  $('apps').append(new Option('— none —', ''));
  for (const a of res.data) $('apps').append(new Option(`${a.company}${a.title ? ' — ' + a.title : ''}`, a.id, false, activeApp?.id === a.id));
  $('apps').onchange = () => setActive(res.data.find(a => a.id == $('apps').value));
}

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && /^https?:/.test(tab.url) && !/linkedin\.com\/(in|search|mynetwork)\//.test(tab.url)) {
    $('url').value = tab.url;
    // A LinkedIn post's tab title is the post text, not a job title.
    if (!/linkedin\.com\/(posts|feed)\//.test(tab.url)) $('title').value = (tab.title || '').replace(/^\(\d+\)\s*/, '').split('|')[0].trim();
    $('company').value = guessCompany(tab.url, tab.title);
  }
  loadApps();
})();

$('save').onclick = async () => {
  const body = { company: $('company').value.trim(), title: $('title').value.trim() || null, job_url: $('url').value.trim() || null, description: $('description').value.trim() || null };
  if (!body.company) return say('Company is required', true);
  const res = await api('POST', '/api/applications', body);
  if (!res.ok) return say(res.error, true);
  await setActive(res.data);
  say(`Saved. Now go find people at ${res.data.company} on LinkedIn.`);
  loadApps();
};

$('dashboard').onclick = () => chrome.tabs.create({ url: 'http://localhost:4545' });
