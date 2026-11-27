// End-to-end: sign in through a fake Procore, pick a project, sync contracts, track releases.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { loadConfig } from '../server/config.js';

// ---------- fake Procore ----------
const calls = [];
let tokenSeq = 0;
// Two Procore people: the code they sign in with decides who they are; their tokens remember it.
const PEOPLE = {
  'good-code': { id: 501, name: 'TEST User', login: 'test.user@example.com', template: 'Project Manager', job: 'PM', employee: true },
  'viewer-code': { id: 502, name: 'TEST Viewer', login: 'test.viewer@example.com', template: 'Read Only', job: 'Accountant', employee: true },
  // Not at an allowed email domain (ALLOWED_EMAIL_DOMAINS=example.com); the look-alike domain must not pass either.
  'outsider-code': { id: 503, name: 'TEST Outsider', login: 'test.outsider@example.com.other.test', template: 'Read Only', job: 'Sub', employee: false }
};
const tokenPerson = {};
const fake = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = ''; for await (const c of req) body += c;
  calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization, company: req.headers['procore-company-id'] });
  const send = (v, headers = {}) => { res.writeHead(200, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(v)); };
  if (url.pathname === '/oauth/token') {
    const p = new URLSearchParams(body);
    if (p.get('client_secret') !== 'test-secret') { res.writeHead(401); return res.end('{}'); }
    if (p.get('grant_type') === 'authorization_code' && !PEOPLE[p.get('code')]) { res.writeHead(400); return res.end('{}'); }
    tokenSeq++;
    tokenPerson['access-' + tokenSeq] = p.get('grant_type') === 'authorization_code' ? PEOPLE[p.get('code')] : tokenPerson[p.get('refresh_token').replace('refresh-', 'access-')];
    return send({ access_token: 'access-' + tokenSeq, refresh_token: 'refresh-' + tokenSeq, expires_in: 5400, token_type: 'bearer' });
  }
  if (url.pathname === '/oauth/revoke') return send({});
  if (!/^Bearer access-\d+$/.test(req.headers.authorization || '')) { res.writeHead(401); return res.end('{}'); }
  const who = tokenPerson[req.headers.authorization.slice(7)] || PEOPLE['good-code'];
  switch (url.pathname) {
    case '/rest/v1.0/me': return send({ id: who.id, name: who.name, login: who.login });
    case '/rest/v1.3/companies/9/me':
      return send({ id: who.id, name: who.name, job_title: who.job, is_employee: who.employee, email_address: who.login,
                    permission_template: { id: 1, name: who.template, category: 'internal' } });
    case '/rest/v1.0/companies': return send([{ id: 9, name: 'TEST Builders', is_active: true }]);
    // Company permission templates, and who has which in the company directory (read with an admin's token)
    case '/rest/v1.0/companies/9/permission_templates':
      if (url.searchParams.get('filters[type]') !== 'company_tools') { res.writeHead(400); return res.end('{}'); }
      return send([{ id: 1, name: 'Company Admin', type: 'company_tools' }, { id: 2, name: 'Accounting', type: 'company_tools' },
                   { id: 3, name: 'Field Staff', type: 'company_tools' }, { id: 4, name: 'Unused', type: 'company_tools' }]);
    case '/rest/v1.3/companies/9/users':
      return send([{ id: 501, name: 'TEST User', company_permission_template: { id: 1, name: 'Company Admin' } },
                   { id: 502, name: 'TEST Viewer', company_permission_template: { id: 2, name: 'Accounting' } },
                   { id: 777, name: 'TEST Field', company_permission_template: { id: 3, name: 'Field Staff' } },
                   { id: 778, name: 'TEST Nobody', company_permission_template: null }]);
    case '/rest/v1.1/projects': return send([{ id: 100, name: 'TEST Tower', address: '1 Test St', city: 'Toronto', state_code: 'ON', zip: 'M1M 1M1', active: true }]);
    case '/rest/v2.0/companies/9/projects/100/commitment_contracts':
      return send({ data: [{ id: 1, number: 'SC-001', title: 'Concrete', executed: true, contract_date: '2024-04-01', retainage_percent: 10, grand_total: '100000.00', vendor: { id: '77', name: 'TEST Concrete Ltd.' } }] });
    case '/rest/v1.1/requisitions':
      return send([
        { id: 11, number: 1, commitment_id: 1, status: 'approved', requisition_end: '2025-02-28', billing_date: '2025-03-05', invoice_type: 'progress', summary: { total_retainage: '4000.00' } },
        { id: 12, number: 2, commitment_id: 1, status: 'approved', requisition_end: '2025-03-31', billing_date: '2025-04-05', invoice_type: 'progress', summary: { total_retainage: '6000.00' } },
        { id: 13, number: 3, commitment_id: 1, status: 'draft', requisition_end: '2025-04-30', billing_date: '2025-05-05', invoice_type: 'progress', summary: { total_retainage: '8000.00' } },
        { id: 14, number: 4, commitment_id: 1, status: 'approved', requisition_end: '2025-06-30', billing_date: '2025-07-05', invoice_type: 'retainage_release', summary: { total_retainage: '1000.00' } }
      ], { Total: '4' });
    case '/rest/v1.1/requisitions/14':
      return send({ id: 14, items: [{ work_completed_retainage_released_this_period: '5000.00', materials_stored_retainage_released_this_period: '0.00' }] });
  }
  res.writeHead(404); res.end('{}');
});

// ---------- app under test ----------
let app, appUrl, dir, db;
const jar = {};
async function call(method, path, body) {
  const headers = { Cookie: Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ') };
  if (method !== 'GET') { headers.Origin = appUrl; headers['Content-Type'] = 'application/json'; }
  const res = await fetch(appUrl + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (v) jar[k] = v; else delete jar[k]; }
  return res;
}
const getJson = async (path) => { const r = await call('GET', path); return { status: r.status, body: await r.json() }; };

before(async () => {
  await new Promise(r => fake.listen(0, r));
  const procore = 'http://127.0.0.1:' + fake.address().port;
  dir = mkdtempSync(join(tmpdir(), 'form6-test-'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist', 'contracts.html'), '<!doctype html><title>contracts</title>');
  writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html><title>landing</title>');
  app = createServer((req, res) => handler(req, res));
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  appUrl = 'http://127.0.0.1:' + app.address().port;
  const config = loadConfig({
    PROCORE_CLIENT_ID: 'test-client', PROCORE_CLIENT_SECRET: 'test-secret', PROCORE_LOGIN_URL: procore, PROCORE_API_URL: procore,
    APP_URL: appUrl, SESSION_SECRET: 'x'.repeat(40), DATA_DIR: join(dir, 'data'), ADMIN_EMAILS: ' Test.User@example.com ',
    ALLOWED_EMAIL_DOMAINS: 'example.com'
  });
  db = openDb(config.dataDir);
  handler = createApp({ config, db, distDir: join(dir, 'dist') });
});
let handler;
after(() => { app.close(); fake.close(); db.flush(); rmSync(dir, { recursive: true, force: true }); });

test('API refuses requests before sign-in', async () => {
  const session = (await getJson('/api/session')).body;
  assert.deepEqual({ ...session, procoreWebUrl: undefined }, { procore: true, signedIn: false, user: null, role: null, noAccessMessage: '', canEdit: false, isAdmin: false,
                                                              companyId: null, projectId: null, procoreWebUrl: undefined });
  assert.match(session.procoreWebUrl, /^http/);
  assert.equal((await getJson('/api/contracts')).status, 401);
});

test('sign-in works when the browser also sends a stale cookie of the same name', async () => {
  const headers = sid => ({ Cookie: `form6_sid=stale-from-another-app; form6_sid=${sid}` });
  let res = await fetch(appUrl + '/auth/login?returnTo=/dashboard.html', { redirect: 'manual', headers: { Cookie: 'form6_sid=stale-from-another-app' } });
  const sid = res.headers.getSetCookie()[0].split(';')[0].split('=')[1];
  const state = new URL(res.headers.get('location')).searchParams.get('state');
  res = await fetch(appUrl + '/auth/callback?code=good-code&state=' + state, { redirect: 'manual', headers: headers(sid) });
  assert.equal(res.status, 302, 'the known session is found even when a stale cookie comes first');
  assert.equal(res.headers.get('location'), '/dashboard.html');
});

test('embedded in Procore: framing allowed, pop-up sign-in hands a one-time code to the frame', async () => {
  // Pages may be framed by Procore only.
  let res = await fetch(appUrl + '/');
  assert.equal(res.headers.get('x-frame-options'), null);
  assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'self' https://*.procore.com");

  // returnTo keeps the Procore company/project query through a normal sign-in.
  const own = {};
  const go = async (method, path, body) => {
    const headers = { Cookie: Object.entries(own).map(([k, v]) => k + '=' + v).join('; ') };
    if (method !== 'GET') { headers.Origin = appUrl; headers['Content-Type'] = 'application/json'; }
    const r = await fetch(appUrl + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (v) own[k] = v; else delete own[k]; }
    return r;
  };
  res = await go('GET', '/auth/login?returnTo=' + encodeURIComponent('/dashboard.html?comapyid=9&projectid=100'));
  let state = new URL(res.headers.get('location')).searchParams.get('state');
  res = await go('GET', '/auth/callback?code=good-code&state=' + state);
  assert.equal(res.headers.get('location'), '/dashboard.html?comapyid=9&projectid=100');
  res = await go('GET', '/auth/login?returnTo=' + encodeURIComponent('//evil.example/x.html'));
  state = new URL(res.headers.get('location')).searchParams.get('state');
  res = await go('GET', '/auth/callback?code=good-code&state=' + state);
  assert.equal(res.headers.get('location'), '/contracts.html', 'returnTo stays on this app');

  // Pop-up: the callback renders a page that posts a one-time code to its opener (this app's origin only).
  for (const k of Object.keys(own)) delete own[k];
  res = await go('GET', '/auth/login?popup=1');
  state = new URL(res.headers.get('location')).searchParams.get('state');
  res = await go('GET', '/auth/callback?code=good-code&state=' + state);
  assert.equal(res.status, 200);
  const html = await res.text();
  const m = html.match(/postMessage\((\{.*?\}), "(.*?)"\)/);
  assert.ok(m, 'callback page posts to its opener');
  assert.equal(m[2], new URL(appUrl).origin);
  const { type, code } = JSON.parse(m[1]);
  assert.equal(type, 'form6-sign-in');

  // The frame (its own cookie jar) trades the code for a session – once.
  const frame = async (body, origin = appUrl) => fetch(appUrl + '/auth/handoff', { method: 'POST', body: JSON.stringify(body),
    headers: { Origin: origin, 'Content-Type': 'application/json' } });
  assert.equal((await frame({ code }, 'https://evil.example')).status, 403, 'other sites cannot redeem a code');
  res = await frame({ code });
  assert.equal(res.status, 200);
  const sid = res.headers.getSetCookie()[0].split(';')[0].split('=')[1];
  const session = await (await fetch(appUrl + '/api/session', { headers: { Cookie: 'form6_sid=' + sid } })).json();
  assert.equal(session.signedIn, true);
  assert.equal((await frame({ code })).status, 400, 'a code works once');
  assert.equal((await frame({ code: 'made-up' })).status, 400);
});

test('session cookie works in a third-party frame on https', async () => {
  const cfg = loadConfig({ PROCORE_CLIENT_ID: 'c', PROCORE_CLIENT_SECRET: 's', APP_URL: 'https://holdback.example', SESSION_SECRET: 'y'.repeat(40),
                          DATA_DIR: join(dir, 'data-https') });
  const h = createApp({ config: cfg, db: openDb(cfg.dataDir), distDir: join(dir, 'dist') });
  const srv = createServer(h);
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/auth/login`, { redirect: 'manual' });
    assert.match(res.headers.getSetCookie()[0], /HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=/);
  } finally { srv.close(); }
});

test('only Procore logins at an allowed email domain can sign in', async () => {
  const cfg = loadConfig({ ALLOWED_EMAIL_DOMAINS: '' });
  assert.deepEqual(cfg.allowedEmailDomains, ['podiumdevelopments.com'], 'defaults to Podium Developments');

  const own = {};
  const go = async path => {
    const r = await fetch(appUrl + path, { redirect: 'manual', headers: { Cookie: Object.entries(own).map(([k, v]) => k + '=' + v).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (v) own[k] = v; else delete own[k]; }
    return r;
  };
  const revokesBefore = calls.filter(c => c.path === '/oauth/revoke').length;
  let res = await go('/auth/login?popup=1');
  const state = new URL(res.headers.get('location')).searchParams.get('state');
  res = await go('/auth/callback?code=outsider-code&state=' + state);
  assert.equal(res.status, 403);
  assert.match(await res.text(), /Only @example\.com Procore accounts can use this app\..*test\.outsider@example\.com\.other\.test/);
  assert.equal(calls.filter(c => c.path === '/oauth/revoke').length, revokesBefore + 1, 'their Procore access is revoked');
  assert.equal(db.data.users[503], undefined, 'nothing is kept about them');
  assert.equal((await (await go('/api/session')).json()).signedIn, false);

  // A session from before the rule, for someone outside the domains, no longer works.
  db.data.users[503] = { id: 503, login: 'someone@elsewhere.test', tokens: db.data.users[501].tokens, profile: {}, settings: {} };
  db.data.sessions['old-outsider-session'] = { createdAt: Date.now(), seenAt: Date.now(), userId: 503 };
  const old = path => fetch(appUrl + path, { headers: { Cookie: 'form6_sid=old-outsider-session' } });
  assert.equal((await (await old('/api/session')).json()).signedIn, false);
  assert.equal((await old('/api/companies')).status, 403);
  delete db.data.sessions['old-outsider-session']; delete db.data.users[503];
});

test('sign-in rejects a callback whose state does not match', async () => {
  await call('GET', '/auth/login?returnTo=/setup.html');
  const res = await call('GET', '/auth/callback?code=good-code&state=forged');
  assert.equal(res.status, 400);
});

test('full flow: sign in, choose project, sync, holdback data, releases', async () => {
  // 1. login redirects to Procore with a state tied to this browser
  let res = await call('GET', '/auth/login?returnTo=/setup.html');
  assert.equal(res.status, 302);
  const authorize = new URL(res.headers.get('location'));
  assert.equal(authorize.pathname, '/oauth/authorize');
  assert.equal(authorize.searchParams.get('client_id'), 'test-client');
  assert.equal(authorize.searchParams.get('redirect_uri'), appUrl + '/auth/callback');
  const sidBefore = jar.form6_sid;

  // 2. Procore redirects back; the server exchanges the code and starts a fresh session
  res = await call('GET', '/auth/callback?code=good-code&state=' + authorize.searchParams.get('state'));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/setup.html');
  assert.notEqual(jar.form6_sid, sidBefore);
  assert.equal((await getJson('/api/session')).body.signedIn, true);

  // tokens are not stored in plain text
  db.flush();
  const raw = readFileSync(join(dir, 'data', 'db.json'), 'utf8');
  assert.ok(!raw.includes('refresh-'), 'refresh token must be encrypted at rest');

  // 3. no project yet
  assert.equal((await getJson('/api/contracts')).status, 409);
  assert.deepEqual((await getJson('/api/companies')).body, [{ id: 9, name: 'TEST Builders' }]);
  assert.equal((await getJson('/api/projects?companyId=9')).body[0].name, 'TEST Tower');

  // can't select a project the user can't see
  assert.equal((await call('PUT', '/api/selection', { companyId: 9, projectId: 999 })).status, 403);
  assert.equal((await call('PUT', '/api/selection', { companyId: 9, projectId: 100 })).status, 200);

  // 4. project + overrides
  let project = (await getJson('/api/project')).body;
  assert.equal(project.premises, '1 Test St, Toronto, ON, M1M 1M1');
  await call('PUT', '/api/project', { owner: 'TEST Owner Inc.', lienOffice: 'TEST Land Registry Office', name: 'ignored' });
  project = (await getJson('/api/project')).body;
  assert.equal(project.owner, 'TEST Owner Inc.');
  assert.equal(project.name, 'TEST Tower');

  // 4b. Setup page: every project in the company, each set up ahead of time
  const setupList = (await getJson('/api/company-projects')).body;
  assert.deepEqual(setupList.map(p => [p.id, p.owner, p.active]), [[project.id, 'TEST Owner Inc.', true]]);
  assert.equal((await call('PUT', '/api/company-projects/' + project.id, { lienPremises: 'TEST PIN 01234-1234', name: 'ignored' })).status, 200);
  assert.equal((await call('PUT', '/api/company-projects/procore-project-999', { owner: 'X' })).status, 404);
  project = (await getJson('/api/project')).body;
  assert.deepEqual([project.owner, project.lienPremises, project.name], ['TEST Owner Inc.', 'TEST PIN 01234-1234', 'TEST Tower']);

  // 5. contracts: synced once, then served from cache
  const before = calls.filter(c => c.path.startsWith('/rest/')).length;
  const { body } = await getJson('/api/contracts');
  const [c] = body.contracts;
  assert.equal(c.contractor, 'TEST Concrete Ltd.');
  assert.equal(c.projectId, project.id);
  assert.deepEqual(c.procoreInvoices.map(i => [i.periodEnd, i.totalRetainage, i.retainageReleased]),
    [['2025-02-28', '4000.00', null], ['2025-03-31', '6000.00', null], ['2025-06-30', '1000.00', '5000.00']]);
  assert.equal(calls.filter(x => x.path === '/rest/v1.1/requisitions/14' && x.query.view === 'items').length, 1, 'line items fetched only for the release invoice');
  await getJson('/api/contracts');
  const procoreCalls = calls.filter(x => x.path.startsWith('/rest/')).slice(before);
  assert.equal(procoreCalls.filter(x => x.path.includes('commitment_contracts')).length, 1, 'second load uses the cache');
  assert.ok(procoreCalls.every(x => x.company === '9'), 'Procore-Company-Id header sent');

  // forced sync calls Procore again
  await call('POST', '/api/sync', {});
  assert.equal(calls.filter(x => x.path.includes('commitment_contracts')).length, 2);

  // a cache written by an older version of the sync is refreshed on the next load, not after 12 hours
  db.data.companies['9'].projects['100'].syncVersion = 1;
  await getJson('/api/contracts');
  assert.equal(calls.filter(x => x.path.includes('commitment_contracts')).length, 3, 'old-version cache re-synced');
  await getJson('/api/contracts');
  assert.equal(calls.filter(x => x.path.includes('commitment_contracts')).length, 3, 'then served from cache again');

  // 6. contract overrides
  await call('PUT', '/api/contracts/procore-1', { paymentDate: '2025-06-01', holdbackOverride: 5500, contractor: 'hacked' });
  const c2 = (await getJson('/api/contracts')).body.contracts[0];
  assert.deepEqual([c2.paymentDate, c2.holdbackOverride, c2.contractor], ['2025-06-01', 5500, 'TEST Concrete Ltd.']);
  assert.equal((await call('PUT', '/api/contracts/procore-404', { paymentDate: '2025-06-01' })).status, 404);

  // 7. releases
  assert.equal((await call('PATCH', '/api/releases', { key: 'procore-1|2025-04-01', patch: { processedAt: '2025-04-02T10:00:00Z' } })).status, 200);
  assert.equal((await call('PATCH', '/api/releases', { key: 'procore-999|2025-04-01', patch: { processedAt: '2025-04-02T10:00:00Z' } })).status, 400);
  let releases = (await getJson('/api/releases')).body;
  assert.equal(releases['procore-1|2025-04-01'].processedAt, '2025-04-02T10:00:00.000Z');
  assert.equal(releases['procore-1|2025-04-01'].by, 'TEST User');
  await call('PATCH', '/api/releases', { key: 'procore-1|2025-04-01', patch: { processedAt: null } });
  releases = (await getJson('/api/releases')).body;
  assert.deepEqual(releases, {});

  // 8. packages: one per project and month, saved in the data file, with release records attached
  let res2 = await call('POST', '/api/packages', { month: '2026-04', contractIds: ['procore-1', 'not-a-contract'] });
  let pkg = await res2.json();
  assert.equal(res2.status, 200);
  assert.deepEqual([pkg.month, pkg.contractIds, pkg.projectName, pkg.createdBy], ['2026-04', ['procore-1'], 'TEST Tower', 'TEST User']);
  const again = await (await call('POST', '/api/packages', { month: '2026-04', contractIds: ['procore-1'] })).json();
  assert.equal(again.id, pkg.id, 'same project and month updates the same package');
  assert.equal((await call('POST', '/api/packages', { month: '2026-13', contractIds: ['procore-1'] })).status, 400);
  pkg = await (await call('PATCH', '/api/packages/' + pkg.id, { items: [{ contractId: 'procore-1', contractor: 'TEST Concrete Ltd.', dueISO: '2026-04-01', amount: 1000, junk: 1 }], downloaded: true })).json();
  assert.deepEqual(pkg.items, [{ contractId: 'procore-1', contractor: 'TEST Concrete Ltd.', dueISO: '2026-04-01', amount: 1000 }]);
  assert.ok(pkg.downloadedAt);
  await call('PATCH', '/api/releases', { key: 'procore-1|2026-04-01', patch: { releasedAt: '2026-04-20T10:00:00Z' } });
  const list = (await getJson('/api/packages')).body;
  assert.equal(list.length, 1);
  assert.ok(list[0].releases['procore-1|2026-04-01'].releasedAt);
  assert.deepEqual(list[0].events.map(e => e.what), ['Created with 1 contract', 'Contracts updated (1)', 'Package downloaded']);
  // Open / Closed: closing records who and when, reopening clears it; anything else is refused
  let closed = await (await call('PATCH', '/api/packages/' + pkg.id, { status: 'closed' })).json();
  assert.ok(closed.closedAt && closed.closedBy);
  assert.equal((await call('PATCH', '/api/packages/' + pkg.id, { status: 'done' })).status, 400);
  closed = await (await call('PATCH', '/api/packages/' + pkg.id, { status: 'open' })).json();
  assert.equal(closed.closedAt, undefined);
  assert.deepEqual(closed.events.slice(-2).map(e => e.what), ['Closed', 'Reopened']);
  assert.equal((await getJson('/api/packages/nope')).status, 404);
  db.flush();
  assert.ok(JSON.parse(readFileSync(join(dir, 'data', 'db.json'), 'utf8')).companies['9'].packages[pkg.id], 'stored in the JSON data file');
  // catch-up releases are gone: a request for one is just a monthly package for its month
  const monthly = await (await call('POST', '/api/packages', { month: '2027-01', kind: 'catchup', releaseDate: '2027-01-01', contractIds: ['procore-1'] })).json();
  assert.deepEqual([monthly.kind, monthly.releaseDate, monthly.month], ['monthly', undefined, '2027-01']);
  await call('DELETE', '/api/packages/' + monthly.id, {});
  assert.equal((await call('DELETE', '/api/packages/' + pkg.id, {})).status, 200);
  assert.deepEqual((await getJson('/api/packages')).body, []);

  // 9. settings & profile
  await call('PUT', '/api/settings', { paymentDays: 45 });
  assert.equal((await getJson('/api/settings')).body.paymentDays, 45);
  await call('PUT', '/api/profile', { firstName: 'TEST', password: 'nope' });
  assert.deepEqual((await getJson('/api/profile')).body, { firstName: 'TEST' });

  // 9. pages are served; arbitrary files are not
  assert.equal((await call('GET', '/contracts.html')).status, 200);
  assert.match(await (await call('GET', '/')).text(), /landing/, 'the root is the landing page');
  assert.equal((await call('GET', '/../package.json')).status, 404);

  // 10. sign out revokes and ends the session
  assert.equal((await call('POST', '/auth/logout', {})).status, 200);
  assert.ok(calls.some(x => x.path === '/oauth/revoke'));
  const out = await call('GET', '/auth/signed-out');
  assert.equal(out.status, 302);
  assert.equal(out.headers.get('location'), '/?signedOut=1', 'old sign-out address goes to the landing page');
  assert.equal((await getJson('/api/contracts')).status, 401);
});

test('permissions: new users are view-only; admins (from ADMIN_EMAILS) see everyone, their Procore role, and set permissions', async () => {
  // Each person in their own browser (cookie jar).
  async function browser(code) {
    const cookies = {};
    const go = async (method, path, body) => {
      const headers = { Cookie: Object.entries(cookies).map(([k, v]) => k + '=' + v).join('; ') };
      if (method !== 'GET') { headers.Origin = appUrl; headers['Content-Type'] = 'application/json'; }
      const res = await fetch(appUrl + path, { method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body) });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); if (v) cookies[k] = v; else delete cookies[k]; }
      return res;
    };
    const state = new URL((await go('GET', '/auth/login')).headers.get('location')).searchParams.get('state');
    await go('GET', `/auth/callback?code=${code}&state=${state}`);
    await go('PUT', '/api/selection', { companyId: 9, projectId: 100 });
    return go;
  }
  const json = async res => ({ status: res.status, body: await res.json() });
  const viewer = await browser('viewer-code');
  const admin = await browser('good-code');

  // the viewer: view-only, can read, can't change packages, releases, contracts or the project, can't see the admin page
  const vs = (await json(await viewer('GET', '/api/session'))).body;
  assert.deepEqual([vs.role, vs.canEdit, vs.isAdmin], ['viewer', false, false]);
  assert.equal((await viewer('GET', '/api/contracts')).status, 200);
  assert.equal((await viewer('GET', '/api/packages')).status, 200);
  assert.equal((await viewer('POST', '/api/packages', { month: '2027-04', contractIds: ['procore-1'] })).status, 403);
  assert.equal((await viewer('PATCH', '/api/releases', { key: 'procore-1|2027-04-01', patch: { processedAt: '2027-04-02T10:00:00Z' } })).status, 403);
  assert.equal((await viewer('PUT', '/api/contracts/procore-1', { paymentDate: '2027-06-01' })).status, 403);
  assert.equal((await viewer('PUT', '/api/project', { owner: 'X' })).status, 403);
  assert.equal((await viewer('GET', '/api/company-projects')).status, 200);
  assert.equal((await viewer('PUT', '/api/company-projects/procore-project-100', { owner: 'X' })).status, 403);
  assert.equal((await viewer('GET', '/api/admin/users')).status, 403);
  assert.equal((await viewer('PUT', '/api/settings', { paymentDays: 30 })).status, 200, 'personal settings stay open');

  // the admin: sees both users with their Procore company permission templates
  const as = (await json(await admin('GET', '/api/session'))).body;
  assert.deepEqual([as.role, as.canEdit, as.isAdmin], ['admin', true, true]);
  let users = (await json(await admin('GET', '/api/admin/users'))).body;
  assert.equal(users.companyName, 'TEST Builders');
  const row = login => users.users.find(u => u.login === login);
  assert.deepEqual([row('test.user@example.com').role, row('test.user@example.com').fixedAdmin], ['admin', true]);
  assert.deepEqual([row('test.viewer@example.com').role, row('test.viewer@example.com').procoreTemplate], ['viewer', 'Accounting']);
  assert.ok(!JSON.stringify(users).includes('tokens'), 'no tokens in the user list');

  // Activity: sign-ins are counted (the first and the last are kept).
  const vid = row('test.viewer@example.com').id;
  assert.ok(row('test.viewer@example.com').signIns >= 1 && row('test.viewer@example.com').lastSignInAt && row('test.viewer@example.com').firstSignInAt);

  // A permission set for one person by an earlier version is ignored; there is no way to set one any more.
  db.data.users[vid].role = 'admin';
  assert.equal((await json(await viewer('GET', '/api/session'))).body.role, 'viewer');
  delete db.data.users[vid].role;
  assert.equal((await admin('PUT', '/api/admin/users/' + vid, { role: 'editor' })).status, 404);

  // The template rules make the viewer (Accounting) an editor: they can now create and delete packages,
  // and the activity log shows what they did.
  await admin('PUT', '/api/admin/access', { templates: { Accounting: 'editor' }, others: 'viewer' });
  const pkg = await json(await viewer('POST', '/api/packages', { month: '2027-04', contractIds: ['procore-1'] }));
  assert.equal(pkg.status, 200);
  users = (await json(await admin('GET', '/api/admin/users'))).body;
  assert.equal(row('test.viewer@example.com').packagesCreated, 1);
  assert.deepEqual([row('test.viewer@example.com').lastAction.what, row('test.viewer@example.com').lastAction.month], ['Created with 1 contract', '2027-04']);
  assert.equal(row('test.viewer@example.com').actions, 1);
  assert.equal((await viewer('DELETE', '/api/packages/' + pkg.body.id, {})).status, 200);
  assert.equal((await viewer('GET', '/api/admin/users')).status, 403, 'editors are not admins');
  // …or an admin.
  await admin('PUT', '/api/admin/access', { templates: { Accounting: 'admin' }, others: 'viewer' });
  assert.equal((await viewer('GET', '/api/admin/users')).status, 200);
  delete db.data.companies[9].templateAccess;

  // ---------- access by Procore company permission template ----------
  // With no rules yet, everyone is view only.
  users = (await json(await admin('GET', '/api/admin/users'))).body;
  assert.deepEqual([row('test.viewer@example.com').role, row('test.viewer@example.com').roleSource], ['viewer', 'default']);

  // The admin's Procore access read everyone's company permission templates (the company directory + the template list).
  assert.ok(calls.some(c => c.path === '/rest/v1.0/companies/9/permission_templates'), 'templates were listed');
  const adminToken = calls.filter(c => c.path === '/rest/v1.3/companies/9/users').at(-1).auth;
  assert.equal(tokenPerson[adminToken.slice(7)].login, 'test.user@example.com', 'synced with the admin\'s own token');
  users = (await json(await admin('GET', '/api/admin/users'))).body;
  assert.equal(users.access, null);
  assert.deepEqual(users.procoreTemplates, [{ name: 'Accounting', people: 1 }, { name: 'Company Admin', people: 1 }, { name: 'Field Staff', people: 1 }, { name: 'Unused', people: 0 }],
                   'every company template, with how many people have each');
  assert.match(users.sync.syncedBy, /TEST User/);
  assert.equal(users.sync.people, 3);
  assert.equal(row('test.viewer@example.com').procoreTemplate, 'Accounting');

  // Rules: Accounting → no access, everyone else → view only.
  let r = await json(await admin('PUT', '/api/admin/access', { templates: { Accounting: 'none', 'Company Admin': 'editor' }, others: 'viewer' }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.templates, { Accounting: 'none', 'Company Admin': 'editor' });
  const vs2 = (await json(await viewer('GET', '/api/session'))).body;
  assert.equal(vs2.role, 'none');
  assert.match(vs2.noAccessMessage, /don't have access to Annual Holdback Release in TEST Builders/);
  assert.equal((await viewer('GET', '/api/contracts')).status, 403, 'no access: data is refused');
  assert.equal((await viewer('GET', '/api/packages')).status, 403);
  assert.equal((await viewer('GET', '/api/companies')).status, 200, 'but they can still choose a company');
  users = (await json(await admin('GET', '/api/admin/users'))).body;
  assert.deepEqual([row('test.viewer@example.com').role, row('test.viewer@example.com').roleSource], ['none', 'procore']);
  assert.deepEqual([row('test.user@example.com').role, row('test.user@example.com').roleSource], ['admin', 'config'], 'ADMIN_EMAILS always wins');

  // Changes apply straight away.
  await admin('PUT', '/api/admin/access', { templates: { Accounting: 'editor' }, others: 'none' });
  assert.equal((await json(await viewer('GET', '/api/session'))).body.role, 'editor');
  assert.equal((await viewer('GET', '/api/contracts')).status, 200);

  // Sync again on request.
  const before = calls.length;
  await admin('GET', '/api/admin/users?sync=1');
  assert.ok(calls.slice(before).some(c => c.path === '/rest/v1.3/companies/9/users'));

  // Bad input is refused; non-admins can't change the rules.
  assert.equal((await admin('PUT', '/api/admin/access', { templates: { Accounting: 'owner' }, others: 'viewer' })).status, 400);
  assert.equal((await admin('PUT', '/api/admin/access', { templates: {} })).status, 400);
  assert.equal((await viewer('PUT', '/api/admin/access', { templates: {}, others: 'admin' })).status, 403);
  // Clean up for later tests.
  delete db.data.companies[9].templateAccess;
});

test('access rules can never leave the app without an admin', async () => {
  // Someone with no ADMIN_EMAILS entry who is an admin only through their Procore company permission template.
  const savedAccess = db.data.companies[9].templateAccess ?? null;
  const savedSync = JSON.parse(JSON.stringify(db.data.companies[9].templateSync));
  try {
    db.data.users[601] = { id: 601, login: 'a.admin@example.com', tokens: db.data.users[501].tokens, companyId: 9, projectId: 100, profile: {}, settings: {} };
    db.data.sessions['s601'] = { createdAt: Date.now(), seenAt: Date.now(), userId: 601 };
    db.data.companies[9].templateSync.users[601] = 'Executive';
    db.data.companies[9].templateAccess = { templates: { Executive: 'admin' }, others: 'viewer' };
    const fixed = db.data.users[501].login; db.data.users[501].login = 'not.configured@example.com';
    try {
      const put = (path, body) => fetch(appUrl + path, { method: 'PUT', body: JSON.stringify(body),
        headers: { Cookie: 'form6_sid=s601', Origin: appUrl, 'Content-Type': 'application/json' } });
      assert.equal((await put('/api/admin/access', { templates: { Executive: 'editor' }, others: 'viewer' })).status, 400);
      assert.equal((await put('/api/admin/access', { templates: { Executive: 'admin' }, others: 'none' })).status, 200);
    } finally { db.data.users[501].login = fixed; }
  } finally {
    delete db.data.users[601]; delete db.data.sessions['s601'];
    db.data.companies[9].templateSync = savedSync;
    if (savedAccess) db.data.companies[9].templateAccess = savedAccess; else delete db.data.companies[9].templateAccess;
  }
});

test('state-changing requests from another origin are refused', async () => {
  const res = await fetch(appUrl + '/api/settings', { method: 'PUT', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 403);
});
