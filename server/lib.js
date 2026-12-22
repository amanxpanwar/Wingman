// Pure helpers, shared by server.js and test.js.

// Any linkedin profile link -> https://www.linkedin.com/in/<slug>/ ; null if not a profile link.
function normalizeProfileUrl(input) {
  if (!input) return null;
  let s = String(input).trim();
  if (!/^https?:\/\//i.test(s)) s = s.startsWith('/') ? 'https://www.linkedin.com' + s : 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/in\/([^/?#]+)/i);
  if (!m) return null;
  let slug;
  try { slug = decodeURIComponent(m[1]); } catch { slug = m[1]; }
  return `https://www.linkedin.com/in/${encodeURIComponent(slug.toLowerCase())}/`;
}

// Minimal RFC 4180 CSV parser (quotes, escaped quotes, newlines inside quotes).
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// The hand-made sheet: any row with a text (non-URL) cell starts a new company group, a non-linkedin URL is its job link,
// linkedin /in/ URLs anywhere in the following rows are its people. Groups with no job and no people are dropped.
function parseSheetCsv(text) {
  const groups = [];
  let cur = null;
  for (const row of parseCsv(text)) {
    const cells = row.map(c => c.trim()).filter(Boolean);
    if (!cells.length) continue;
    const profiles = cells.map(normalizeProfileUrl).filter(Boolean);
    const jobs = cells.filter(c => /^https?:\/\//i.test(c) && !normalizeProfileUrl(c));
    const label = cells.find(c => !/^https?:\/\//i.test(c));
    if (label) {
      cur = { company: label.replace(/^applied on\s+/i, '').split('\n')[0].trim(), job_url: null, profiles: [] };
      groups.push(cur);
    }
    if (!cur) continue;
    if (jobs.length && !cur.job_url) cur.job_url = jobs[0];
    cur.profiles.push(...profiles);
  }
  return groups.filter(g => g.job_url || g.profiles.length);
}

function toCsv(rows) {
  const esc = v => {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map(r => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

module.exports = { normalizeProfileUrl, parseCsv, parseSheetCsv, toCsv };
