// Guess the company from a job posting URL / page title. Loaded by popup.html; also require()-able for tests.
function guessCompany(url, title) {
  const pretty = s => decodeURIComponent(s).replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();
  let u;
  try { u = new URL(url); } catch { return ''; }
  const host = u.hostname.toLowerCase(), seg = u.pathname.split('/').filter(Boolean);
  // ATS hosts where the first path segment is the company slug
  if (/(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|workable\.com|recruitee\.com|breezy\.hr|wellfound\.com)$/.test(host) && seg[0]) {
    if (host.endsWith('wellfound.com')) return seg[0] === 'company' && seg[1] ? pretty(seg[1]) : '';
    if (host.endsWith('greenhouse.io') && seg[0] === 'embed') return pretty(u.searchParams.get('for') || '');
    return pretty(seg[0]);
  }
  // <company>.wd5.myworkdayjobs.com, <company>.bamboohr.com, <company>.freshteam.com
  const sub = host.match(/^([^.]+)\.(?:wd\d+\.myworkdayjobs|bamboohr|freshteam|darwinbox|keka)\.(?:com|in)$/);
  if (sub) return pretty(sub[1]);
  // LinkedIn job page titles look like "Role | Company | LinkedIn"
  if (host.endsWith('linkedin.com') && title) {
    const parts = title.split('|').map(s => s.trim());
    if (parts.length >= 3) return parts[parts.length - 2];
  }
  if (host.endsWith('linkedin.com')) return ''; // posts: the URL names the author, not the company
  // careers.acme.com / acme.com/careers -> Acme
  const labels = host.replace(/^(www|careers|jobs|apply|join|hiring)\./, '').split('.');
  return labels.length >= 2 ? pretty(labels[labels.length - (/^(co|com|org|net)$/.test(labels.at(-2)) && labels.length > 2 ? 3 : 2)]) : '';
}
if (typeof module !== 'undefined') module.exports = { guessCompany };
