// Referral tracker API + dashboard. Zero dependencies: node:http + node:sqlite (Node 22.13+).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { normalizeProfileUrl, parseSheetCsv, toCsv } = require('./lib');

const PORT = Number(process.env.PORT) || 4545;
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'tracker.db'));

db.exec(`
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY,
  company TEXT NOT NULL,
  job_url TEXT UNIQUE,
  title TEXT,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY,
  profile_url TEXT NOT NULL UNIQUE,
  name TEXT,
  headline TEXT,
  company TEXT,
  application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'saved' CHECK (status IN ('saved','requested','connected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);`);

// Existing databases were created before the description column.
if (!db.prepare('PRAGMA table_info(applications)').all().some(c => c.name === 'description')) {
  db.exec('ALTER TABLE applications ADD COLUMN description TEXT');
}
if (!db.prepare('PRAGMA table_info(people)').all().some(c => c.name === 'photo_url')) {
  db.exec('ALTER TABLE people ADD COLUMN photo_url TEXT');
}
// How many follow-up message steps have been sent to this person.
if (!db.prepare('PRAGMA table_info(people)').all().some(c => c.name === 'message_step')) {
  db.exec('ALTER TABLE people ADD COLUMN message_step INTEGER NOT NULL DEFAULT 0');
}
// LinkedIn's own chat link for this person, captured from a Message button; opens the chat directly.
if (!db.prepare('PRAGMA table_info(people)').all().some(c => c.name === 'message_url')) {
  db.exec('ALTER TABLE people ADD COLUMN message_url TEXT');
}
db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

const DEFAULT_TEMPLATES = [
  "Hi {first_name}, it's great to connect with you.",
  `I came across the {role} opening at {company} and saw you're working there.

I have 2 years of experience in backend development, primarily working with Node.js, TypeScript, PostgreSQL, MongoDB, and Redis. I've worked on microservices, event-driven architectures, payment integrations, real-time systems, and performance optimization.

The role particularly interests me because of its focus on building scalable systems, ownership, and handling real-world engineering challenges.

I wanted to ask if you could refer me for this position or share some guidance on the hiring process. I'd be happy to share my resume.

Thanks!`,
];
function getTemplates() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'templates'").get();
  return row ? JSON.parse(row.value) : DEFAULT_TEMPLATES;
}

const RANK = { saved: 0, requested: 1, connected: 2 };
// Only LinkedIn's image CDN, so the dashboard never loads images from arbitrary hosts.
function photo(v) {
  try { const u = new URL(v); return u.protocol === 'https:' && /(^|\.)licdn\.com$/.test(u.hostname) ? u.href.slice(0, 2000) : null; }
  catch { return null; }
}
// Only linkedin.com/messaging/... links, since the dashboard opens them.
function msgUrl(v) {
  try { const u = new URL(v); return u.protocol === 'https:' && u.hostname === 'www.linkedin.com' && u.pathname.startsWith('/messaging/') ? u.href.slice(0, 2000) : null; }
  catch { return null; }
}
const str = (v, max = 2000) => (v == null || v === '' ? null : String(v).trim().slice(0, max) || null);

function upsertApplication({ company, job_url, title, description }) {
  company = str(company, 200);
  if (!company) throw httpError(400, 'company is required');
  job_url = str(job_url);
  if (job_url && !/^https?:\/\//i.test(job_url)) throw httpError(400, 'job_url must be http(s)');
  const existing = job_url && db.prepare('SELECT * FROM applications WHERE job_url = ?').get(job_url);
  if (existing) {
    db.prepare('UPDATE applications SET company = ?, title = COALESCE(?, title), description = COALESCE(?, description) WHERE id = ?')
      .run(company, str(title, 500), str(description, 20000), existing.id);
    return db.prepare('SELECT * FROM applications WHERE id = ?').get(existing.id);
  }
  const r = db.prepare('INSERT INTO applications (company, job_url, title, description) VALUES (?, ?, ?, ?)')
    .run(company, job_url, str(title, 500), str(description, 20000));
  return db.prepare('SELECT * FROM applications WHERE id = ?').get(r.lastInsertRowid);
}

// Latest action wins for company/application; status never goes down (connected stays connected).
function upsertPerson(p) {
  const profile_url = normalizeProfileUrl(p.profile_url);
  if (!profile_url) throw httpError(400, 'profile_url must be a linkedin.com/in/ link');
  const status = p.status && RANK[p.status] !== undefined ? p.status : 'saved';
  let application_id = p.application_id ? Number(p.application_id) : null;
  let company = str(p.company, 200);
  if (application_id) {
    const app = db.prepare('SELECT * FROM applications WHERE id = ?').get(application_id);
    if (!app) application_id = null;
    else if (!company) company = app.company;
  }
  const old = db.prepare('SELECT * FROM people WHERE profile_url = ?').get(profile_url);
  if (!old) {
    const r = db.prepare('INSERT INTO people (profile_url, name, headline, company, application_id, status, photo_url, message_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(profile_url, str(p.name, 200), str(p.headline, 500), company, application_id, status, photo(p.photo_url), msgUrl(p.message_url));
    return db.prepare('SELECT * FROM people WHERE id = ?').get(r.lastInsertRowid);
  }
  db.prepare(`UPDATE people SET name = COALESCE(?, name), headline = COALESCE(?, headline),
      company = COALESCE(?, company), application_id = COALESCE(?, application_id),
      photo_url = COALESCE(?, photo_url), message_url = COALESCE(?, message_url), status = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(str(p.name, 200), str(p.headline, 500), company, application_id, photo(p.photo_url), msgUrl(p.message_url),
      RANK[status] > RANK[old.status] ? status : old.status, old.id);
  return db.prepare('SELECT * FROM people WHERE id = ?').get(old.id);
}

function patchRow(table, id, body, fields) {
  const sets = [], vals = [];
  for (const f of fields) if (f in body) {
    if (f === 'status' && RANK[body.status] === undefined) throw httpError(400, 'bad status');
    if (f === 'job_url' && body.job_url && !/^https?:\/\//i.test(body.job_url)) throw httpError(400, 'job_url must be http(s)');
    if (f === 'company' && table === 'applications' && !str(body.company)) throw httpError(400, 'company is required');
    sets.push(`${f} = ?`);
    if (f === 'message_step') { vals.push(Math.max(0, Math.min(20, parseInt(body[f], 10) || 0))); continue; }
    vals.push(f === 'application_id' ? (body[f] ? Number(body[f]) : null) : str(body[f], f === 'description' ? 20000 : 2000));
  }
  if (!sets.length) throw httpError(400, 'nothing to update');
  if (table === 'people') sets.push("updated_at = datetime('now')");
  const r = db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...vals, Number(id));
  if (!r.changes) throw httpError(404, 'not found');
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
}

function httpError(status, message) { return Object.assign(new Error(message), { status }); }

const routes = {
  'GET /api/applications': () => db.prepare('SELECT * FROM applications ORDER BY created_at DESC, id DESC').all(),
  'POST /api/applications': (_, b) => upsertApplication(b),
  'PATCH /api/applications/:id': (id, b) => patchRow('applications', id, b, ['company', 'job_url', 'title', 'description']),
  'DELETE /api/applications/:id': id => ({ deleted: db.prepare('DELETE FROM applications WHERE id = ?').run(Number(id)).changes }),
  'GET /api/people': () => db.prepare('SELECT * FROM people ORDER BY updated_at DESC, id DESC').all(),
  'POST /api/people': (_, b) => upsertPerson(b),
  'PATCH /api/people/:id': (id, b) => patchRow('people', id, b, ['name', 'headline', 'company', 'application_id', 'status', 'message_step']),
  'DELETE /api/people/:id': id => ({ deleted: db.prepare('DELETE FROM people WHERE id = ?').run(Number(id)).changes }),
  // Only marks people already tracked; never inserts your whole connection list.
  // Visiting a tracked profile refreshes its details; untracked people are ignored, activity date untouched.
  'POST /api/people/refresh': (_, b) => {
    const url = normalizeProfileUrl(b.profile_url);
    if (!url) throw httpError(400, 'profile_url must be a linkedin.com/in/ link');
    const r = db.prepare('UPDATE people SET name = COALESCE(?, name), headline = COALESCE(?, headline), photo_url = COALESCE(?, photo_url), message_url = COALESCE(?, message_url) WHERE profile_url = ?')
      .run(str(b.name, 200), str(b.headline, 500), photo(b.photo_url), msgUrl(b.message_url), url);
    return { updated: r.changes };
  },
  'GET /api/templates': () => getTemplates(),
  'POST /api/templates': (_, b) => {
    const list = Array.isArray(b.templates) ? b.templates.map(t => String(t ?? '').slice(0, 5000)).filter(t => t.trim()) : null;
    if (!list || !list.length || list.length > 20) throw httpError(400, 'templates must be 1-20 non-empty messages');
    db.prepare("INSERT INTO settings (key, value) VALUES ('templates', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(list));
    return list;
  },
  'POST /api/people/connected': (_, b) => {
    const urls = (Array.isArray(b.profile_urls) ? b.profile_urls : []).map(normalizeProfileUrl).filter(Boolean);
    const stmt = db.prepare("UPDATE people SET status = 'connected', updated_at = datetime('now') WHERE profile_url = ? AND status != 'connected'");
    let updated = 0;
    for (const u of urls) updated += stmt.run(u).changes;
    // Optional { profile_url: chat link } from connection cards' Message buttons.
    const link = db.prepare('UPDATE people SET message_url = ? WHERE profile_url = ?');
    for (const [u, m] of Object.entries(b.message_urls && typeof b.message_urls === 'object' ? b.message_urls : {})) {
      const pu = normalizeProfileUrl(u), mu = msgUrl(m);
      if (pu && mu) link.run(mu, pu);
    }
    return { updated };
  },
  'POST /api/import': (_, b) => {
    const groups = parseSheetCsv(String(b.csv || ''));
    let people = 0;
    db.exec('BEGIN');
    try {
      for (const g of groups) {
        const app = upsertApplication({ company: g.company, job_url: g.job_url });
        for (const u of g.profiles) { upsertPerson({ profile_url: u, application_id: app.id, status: 'requested' }); people++; }
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return { applications: groups.length, people };
  },
};

function match(method, pathname) {
  for (const key of Object.keys(routes)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const re = new RegExp('^' + pattern.replace(':id', '(\\d+)') + '$');
    const hit = pathname.match(re);
    if (hit) return { fn: routes[key], id: hit[1] };
  }
  return null;
}

// Only the dashboard (same origin), the extension, or no-origin tools like curl may call the API,
// so a random website can't read or write your data through localhost.
function allowedOrigin(origin) {
  return !origin || origin.startsWith('chrome-extension://') || origin === `http://localhost:${PORT}` || origin === `http://127.0.0.1:${PORT}`;
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (!allowedOrigin(origin)) return send(res, 403, { error: 'origin not allowed' });
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain');

  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && pathname === '/') {
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'index.html')), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && pathname === '/api/export.csv') {
      const rows = db.prepare(`SELECT COALESCE(p.company, a.company) AS company, a.job_url, p.name, p.profile_url, p.status, p.headline, p.updated_at
        FROM people p LEFT JOIN applications a ON a.id = p.application_id ORDER BY company, p.updated_at`).all();
      res.setHeader('Content-Disposition', 'attachment; filename="referrals.csv"');
      return send(res, 200, toCsv([['company', 'job_url', 'name', 'profile_url', 'status', 'headline', 'updated_at'],
        ...rows.map(r => [r.company, r.job_url, r.name, r.profile_url, r.status, r.headline, r.updated_at])]), 'text/csv; charset=utf-8');
    }
    const route = match(req.method, pathname);
    if (!route) return send(res, 404, { error: 'not found' });
    let body = {};
    if (req.method === 'POST' || req.method === 'PATCH') {
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw httpError(415, 'send application/json');
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 5e6) throw httpError(413, 'body too large'); }
      try { body = JSON.parse(raw || '{}'); } catch { throw httpError(400, 'invalid JSON'); }
    }
    send(res, 200, route.fn(route.id, body));
  } catch (e) {
    if (!e.status) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : 'server error' });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Referral tracker on http://localhost:${PORT}`));
