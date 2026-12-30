// Runs on linkedin.com. Reads only pages you open and clicks you make; never crawls.
// When LinkedIn changes its markup, this block is what needs fixing.
const SEL = {
  connectLabel: /^Invite (.+?) to connect$/i,          // aria-label on Connect buttons/links (search, profile, "More" menu)
  connectText: /^\s*Connect\s*$/i,                     // fallback: visible button text
  profileLink: 'a[href*="/in/"]',
  profileName: 'main h1',                              // name on a profile page
  headlineSkip: /^(•|·|\d+(st|nd|rd|th)\b|1st|2nd|3rd|Connect|Message|Follow|Pending|View|Mutual|Status is|Premium|He\/Him|She\/Her|They\/Them|Contact info|\d+ (followers|connections))/i,
  connectionsPage: /^\/mynetwork\/invite-connect\/connections\/?/,
  profilePage: /^\/in\/([^/]+)\/?$/,
  photo: 'img[src*="profile-displayphoto"]',
  showMore: /^(show more results|load more|show more)$/i,
  chatLink: 'a[href*="/messaging/compose"], a[href*="/messaging/thread"]', // LinkedIn's own Message links
  messageButton: /^Message\b/i,                         // "Message" button on a profile's top card (aria-label "Message <Name>")       // button at the bottom of the Connections list          // LinkedIn profile photos (media.licdn.com/.../profile-displayphoto-...)
};

const api = (method, path, body, queue) =>
  new Promise(res => chrome.runtime.sendMessage({ type: 'api', method, path, body, queue }, r => res(r || { ok: false, error: chrome.runtime.lastError?.message })));
const getActive = async () => (await chrome.storage.local.get('activeApp')).activeApp || null;
const clean = s => (s || '').replace(/\s+/g, ' ').trim();
// Profile tab titles are "(3) Name | LinkedIn"; more stable than the page's heading markup.
const pageName = () => clean(document.querySelector(SEL.profileName)?.innerText) || clean(document.title.replace(/^\(\d+\)\s*/, '').split('|')[0]) || null;
// The photo whose alt text names the person, else the first profile photo in that area.
function photoIn(root, name) {
  const imgs = [...(root || document).querySelectorAll(SEL.photo)];
  const n = (name || '').toLowerCase();
  return (n && imgs.find(i => (i.alt || '').toLowerCase().includes(n)) || imgs[0])?.src || null;
}
const lines = el => (el?.innerText || '').split('\n').map(clean).filter(Boolean);

// ---- toast ---------------------------------------------------------------
function toast(text, isError) {
  const t = document.createElement('div');
  t.setAttribute('role', 'status');
  t.textContent = text;
  Object.assign(t.style, { position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)', zIndex: 2147483647,
    background: isError ? '#b42318' : '#1d2129', color: '#fff', padding: '8px 14px', borderRadius: '8px', font: '13px system-ui', boxShadow: '0 4px 14px rgba(0,0,0,.25)' });
  document.body.append(t);
  setTimeout(() => t.remove(), 3000);
}

// ---- 1. Connect clicks -> "requested" ------------------------------------
function headlineFrom(card, name) {
  const ls = lines(card);
  const i = ls.findIndex(l => l.toLowerCase().startsWith(name.toLowerCase()));
  return ls.slice(i + 1).find(l => !SEL.headlineSkip.test(l) && l.toLowerCase() !== name.toLowerCase()) || null;
}

function personFromConnect(btn) {
  const label = btn.getAttribute('aria-label') || '';
  let name = clean(label.match(SEL.connectLabel)?.[1]);
  const onProfile = location.pathname.match(SEL.profilePage);
  const h1 = document.querySelector(SEL.profileName);

  // Profile page top card (or its "More" menu): the person is the page itself.
  const here = onProfile && pageName();
  if (here && (!name || here === name) && !btn.closest('aside')) {
    name = here;
    return { profile_url: location.origin + `/in/${onProfile[1]}/`, name, photo_url: photoIn(document.querySelector('main'), name),
      headline: h1 ? headlineFrom(h1.closest('section') || h1.parentElement?.parentElement, name) : null };
  }

  // Newer search UI: <a href="/preload/search-custom-invite/?vanityName=slug">
  const vanity = btn.closest('a')?.href && new URL(btn.closest('a').href).searchParams.get('vanityName');

  // Walk up to the nearest container that holds a profile link (the result card).
  let card = btn, link = null;
  for (let i = 0; i < 12 && card && card !== document.body; i++, card = card.parentElement) {
    const links = [...card.querySelectorAll(SEL.profileLink)].filter(a => !a.contains(btn));
    if (!links.length) continue;
    link = (name && links.find(a => clean(a.innerText).toLowerCase().includes(name.toLowerCase()))) || links[0];
    break;
  }
  const profile_url = vanity ? `https://www.linkedin.com/in/${vanity}/` : link?.href;
  if (!profile_url) return null;
  if (!name && link) name = clean(link.innerText.split('\n')[0]).replace(/View .*$/i, '').trim();
  return { profile_url, name: name || null, photo_url: card ? photoIn(card, name) : null, headline: name ? headlineFrom(card, name) : null };
}

document.addEventListener('click', async e => {
  const btn = e.target.closest('button, a, [role="button"], [role="menuitem"]');
  if (!btn) return;
  const label = btn.getAttribute('aria-label') || '';
  if (!SEL.connectLabel.test(label) && !SEL.connectText.test(btn.innerText || '')) return;
  if (btn.closest('[role="dialog"]')) return; // the "Send / Add a note" modal, not a new person
  const person = personFromConnect(btn);
  if (!person) return toast('Referral tracker: could not read this profile — use the panel on their profile page', true);
  const active = await getActive();
  const r = await api('POST', '/api/people', { ...person, status: 'requested', application_id: active?.id }, true);
  if (r.ok) toast(`Tracked ${person.name || 'person'} → ${active?.company || 'no company (set one in the extension popup)'}`);
  else toast(r.queued ? r.error : `Referral tracker: ${r.error}`, !r.queued);
}, true);

// ---- 2. Profile page panel -> "saved" ------------------------------------
let panel;
function profileDetails(slug) {
  const h1 = document.querySelector(SEL.profileName);
  const name = pageName();
  return {
    profile_url: `https://www.linkedin.com/in/${slug}/`, name,
    photo_url: photoIn(document.querySelector('main'), name),
    headline: h1 && name ? headlineFrom(h1.closest('section') || h1.parentElement?.parentElement, name) : null,
    message_url: h1?.closest('section')?.querySelector(SEL.chatLink)?.href || null, // top card only, not sidebars
  };
}

// Profile links in the list, each with the chat link from its own card's Message button when it has one.
function connectionLinks() {
  const map = new Map();
  const slugOf = h => h.match(/\/in\/([^/?#]+)/)?.[1];
  for (const a of document.querySelectorAll(`main ${SEL.profileLink}`)) {
    const url = a.href.split('?')[0];
    if (map.get(url)) continue;
    map.set(url, null);
    for (let el = a, i = 0; i < 8 && el && el.tagName !== 'MAIN'; i++, el = el.parentElement) {
      if (new Set([...el.querySelectorAll(SEL.profileLink)].map(x => slugOf(x.href))).size > 1) break; // left this person's card
      const chat = el.querySelector(SEL.chatLink);
      if (chat) { map.set(url, chat.href); break; }
    }
  }
  return map;
}
const chatMap = m => Object.fromEntries([...m].filter(([, v]) => v));

async function showPanel(slug) {
  panel?.remove();
  api('POST', '/api/people/refresh', profileDetails(slug)); // keeps photo/name current for people already tracked
  const active = await getActive();
  const appsRes = await api('GET', '/api/applications');
  const apps = appsRes.ok ? appsRes.data : [];
  panel = document.createElement('div');
  const root = panel.attachShadow({ mode: 'open' }); // isolate from LinkedIn CSS
  root.innerHTML = `
    <style>
      .box { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; width: 250px; background: #fff; color: #1d2129;
        border: 1px solid #d1d5db; border-radius: 10px; padding: 10px; font: 13px system-ui; box-shadow: 0 6px 20px rgba(0,0,0,.18); }
      .row { display: flex; gap: 6px; margin-top: 6px; }
      input { flex: 1; min-width: 0; font: inherit; padding: 5px 7px; border: 1px solid #d1d5db; border-radius: 6px; }
      button { font: inherit; padding: 5px 10px; border-radius: 6px; border: 1px solid #0a66c2; background: #0a66c2; color: #fff; cursor: pointer; }
      .x { background: none; border: none; color: #6b7280; padding: 0 4px; float: right; }
      .muted { color: #6b7280; font-size: 12px; }
    </style>
    <div class="box">
      <button class="x" aria-label="Close">✕</button>
      <strong>Referral tracker</strong>
      <div class="muted">Save this person to:</div>
      <div class="row">
        <input list="rt-apps" aria-label="Company" placeholder="Company">
        <button class="save">Save</button>
      </div>
      <datalist id="rt-apps"></datalist>
    </div>`;
  const input = root.querySelector('input');
  input.value = active?.company || '';
  for (const c of new Set(apps.map(a => a.company))) root.querySelector('datalist').append(new Option(c));
  root.querySelector('.x').onclick = () => panel.remove();
  root.querySelector('.save').onclick = async () => {
    const company = input.value.trim();
    const app = apps.find(a => a.company.toLowerCase() === company.toLowerCase());
    const person = profileDetails(slug), name = person.name;
    const r = await api('POST', '/api/people', { ...person, company: company || null, application_id: app?.id || null, status: 'saved' }, true);
    if (r.ok) { toast(`Saved ${name || slug} → ${company || 'no company'}`); panel.remove(); }
    else toast(r.queued ? r.error : `Referral tracker: ${r.error}`, !r.queued);
  };
  document.body.append(panel);
}

// ---- 3. Connections page -> mark tracked people "connected" -------------
const seen = new Set();
async function syncConnections() {
  const fresh = [...document.querySelectorAll(SEL.profileLink)].map(a => a.href.split('?')[0]).filter(u => !seen.has(u));
  if (!fresh.length) return;
  fresh.forEach(u => seen.add(u));
  const r = await api('POST', '/api/people/connected', { profile_urls: fresh, message_urls: chatMap(connectionLinks()) });
  if (r.ok && r.data.updated) toast(`Referral tracker: ${r.data.updated} tracked people are now connected`);
}

// ---- 4. Background sync tab opened by the dashboard ----------------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const connectionUrls = () => [...connectionLinks().keys()];
if (SEL.connectionsPage.test(location.pathname)) {
  chrome.runtime.sendMessage({ type: 'amISyncTab' }, async isSync => {
    if (!isSync) return;
    // The list is sorted "Recently added", so the first screenful holds the new acceptances.
    for (let i = 0; i < 25 && connectionUrls().length < 3; i++) await sleep(1000);
    await sleep(2500); // let the rest of the first batch render
    // Load the ~100 most recent connections: enough, since every dashboard visit re-checks. Human-paced.
    const seen = connectionLinks();
    for (let round = 0, stale = 0; round < 8 && stale < 2 && seen.size < 100; round++) {
      if (document.visibilityState === 'visible') break; // you switched to this tab: stop moving the page
      const before = seen.size;
      [...document.querySelectorAll(`main ${SEL.profileLink}`)].at(-1)?.scrollIntoView({ block: 'end' });
      window.scrollTo(0, document.documentElement.scrollHeight);
      [...document.querySelectorAll('main button')].find(b => SEL.showMore.test(clean(b.innerText)))?.click();
      await sleep(2000 + Math.random() * 1000);
      for (const [u, m] of connectionLinks()) if (m || !seen.has(u)) seen.set(u, m);
      stale = seen.size === before ? stale + 1 : 0;
    }
    const urls = [...seen.keys()];
    if (!urls.length) return chrome.runtime.sendMessage({ type: 'syncDone', result: { error: 'no connections found — are you logged in to LinkedIn?' } });
    const r = await api('POST', '/api/people/connected', { profile_urls: urls, message_urls: chatMap(seen) });
    chrome.runtime.sendMessage({ type: 'syncDone', result: r.ok ? { checked: urls.length, updated: r.data.updated } : { error: r.error } });
  });
}

// ---- 5. Opened from the dashboard's "Copy & open chat": click Message ----
if (SEL.profilePage.test(location.pathname)) {
  chrome.runtime.sendMessage({ type: 'shouldOpenMessage' }, async yes => {
    if (!yes) return;
    for (let i = 0; i < 20; i++) {
      const btn = [...document.querySelectorAll('main button, main a')]
        .find(b => SEL.messageButton.test(b.getAttribute('aria-label') || '') || SEL.messageButton.test(clean(b.innerText)) && clean(b.innerText).length < 12);
      if (btn) { btn.click(); return toast('Message copied — press Ctrl+V to paste'); }
      await sleep(500);
    }
    toast('No Message button here — they may not have accepted yet. Text is still copied.', true);
  });
}

// LinkedIn is a single-page app: poll the URL instead of relying on page loads.
let lastPath = '';
setInterval(() => {
  const p = location.pathname;
  if (SEL.connectionsPage.test(p)) syncConnections(); // keeps picking up rows as you scroll
  if (p === lastPath) return;
  lastPath = p;
  const prof = p.match(SEL.profilePage);
  if (prof && prof[1] !== 'me') setTimeout(() => showPanel(decodeURIComponent(prof[1])), 1200); // let the top card render
  else panel?.remove();
}, 1500);
