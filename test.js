// Self-check for the only non-trivial parsing. Run: node test.js
const assert = require('node:assert/strict');
const { normalizeProfileUrl: n, parseSheetCsv } = require('./server/lib');
const { guessCompany: g } = require('./extension/guess');

assert.equal(n('https://www.linkedin.com/in/Jane-Doe16/'), 'https://www.linkedin.com/in/jane-doe16/');
assert.equal(n('linkedin.com/in/john-smith42?miniProfileUrn=x'), 'https://www.linkedin.com/in/john-smith42/');
assert.equal(n('/in/alex-roe/details/experience/'), 'https://www.linkedin.com/in/alex-roe/');
assert.equal(n('https://in.linkedin.com/in/ab%C3%A9/'), 'https://www.linkedin.com/in/ab%C3%A9/');
assert.equal(n('https://evil.com/in/x'), null);
assert.equal(n('https://www.linkedin.com/company/x'), null);

assert.equal(g('https://jobs.lever.co/initech/c12742d'), 'Initech');
assert.equal(g('https://job-boards.greenhouse.io/globex/jobs/123'), 'Globex');
assert.equal(g('https://boards.greenhouse.io/embed/job_app?for=acme-labs'), 'Acme Labs');
assert.equal(g('https://jobs.ashbyhq.com/umbrella-corp/abc'), 'Umbrella Corp');
assert.equal(g('https://razorpay.wd3.myworkdayjobs.com/en-US/x'), 'Razorpay');
assert.equal(g('https://www.linkedin.com/jobs/view/1', '(3) SDE II | Globex | LinkedIn'), 'Globex');
assert.equal(g('https://www.linkedin.com/posts/someone_hiring-activity-123', 'We are hiring | LinkedIn'), '');
assert.equal(g('https://careers.swiggy.com/#/jobs'), 'Swiggy');
assert.equal(g('https://www.zepto.co.in/careers'), 'Zepto');

const sheet = [
  'applied on,refferal people,',
  ',,',
  'applied on acme,https://www.linkedin.com/in/jane-doe16/,https://www.linkedin.com/in/priya-k-/',
  ',https://www.linkedin.com/in/rahul-mehta/,https://www.linkedin.com/in/neha-sharma/',
  'globex,https://www.linkedin.com/in/arjun-patel-2a6775170/,https://www.linkedin.com/in/vikram-chauhan/',
  'https://job-boards.greenhouse.io/globex/jobs/1,https://www.linkedin.com/in/meera-nair-5a6880189/,',
  'Initech,,',
  'https://jobs.lever.co/initech/c12742d,https://www.linkedin.com/in/john-smith42/,',
  '"🚀 We\'re Hiring | SDE-II\n\nLocation: Bengaluru",,',
].join('\n');
const groups = parseSheetCsv(sheet);
assert.deepEqual(groups.map(x => [x.company, x.job_url, x.profiles.length]), [
  ['acme', null, 4],
  ['globex', 'https://job-boards.greenhouse.io/globex/jobs/1', 3],
  ['Initech', 'https://jobs.lever.co/initech/c12742d', 1],
]);
console.log('all checks passed');
