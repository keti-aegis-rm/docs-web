import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import fn from '../function/src/index.js';
import { FakeGitHub } from '../dev/fake-github.mjs';
import { makeHwpx } from '../dev/fixtures.mjs';
import { makeApp, makeEnv } from '../dev/setup.mjs';

const API = 'https://fn.test';
const app = makeApp();
let env, gh, run = 0;

beforeEach(async () => {
  app.installationId = String(++run); // the function keeps an installation token between calls
  gh = await FakeGitHub.create({ app });
  env = makeEnv(app);
  globalThis.fetch = (url, init) => gh.handle(new Request(url, init));
});

const call = (path, init) => fn.fetch(new Request(API + path, init), env);

/** Goes through the whole sign-in as a browser would. Returns the page's address after it. */
async function signInTo(login, secret = randomBytes(32).toString('base64url')) {
  const challenge = createHash('sha256').update(secret).digest('base64url');
  const start = await call(`/auth/login?challenge=${challenge}`);
  const cookie = start.headers.get('Set-Cookie').split(';')[0];
  const github = await gh.handle(new Request(`${start.headers.get('Location')}&as=${login}`));
  const back = new URL(github.headers.get('Location'));
  const end = await call(back.pathname + back.search, { headers: { Cookie: cookie } });
  return { page: end.headers.get('Location'), secret, cookie, back };
}

const redeem = (page, secret) => call('/auth/session', { method: 'POST', body: JSON.stringify({ grant: page.split('#grant=')[1], secret }) });

async function signIn(login) {
  const { page, secret } = await signInTo(login);
  const res = await redeem(page, secret);
  assert.equal(res.status, 200);
  const { session } = await res.json();
  return async (method, path, body) => {
    const res = await call(path, { method, body, headers: { Authorization: `Bearer ${session}`, ...(body && { 'Content-Length': String(body.length) }) } });
    const type = res.headers.get('Content-Type') ?? '';
    return { status: res.status, headers: res.headers, session, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
}

const reserve = (as, over = {}) => as('POST', '/api/numbers', JSON.stringify({ type: 'AAA', org: 'ORGA', title: '새 문서', confirmed: true, ...over }));
const fileFor = (docid, over = {}) => makeHwpx({ 문서번호: docid, 문서명: '새 문서', ...over });

// ---------------------------------------------------------------- sign-in

test('a member signs in and the page never sees the GitHub token', async () => {
  const { page, secret, cookie } = await signInTo('member');
  assert.match(page, /^https:\/\/pages\.test\/docs-web\/#grant=/);
  const { session } = await (await redeem(page, secret)).json();
  const token = [...gh.tokens.keys()].find((t) => t.startsWith('ghu_'));
  for (const seen of [page, cookie, session]) assert.ok(!seen.includes(token));
});

test('an account without access is refused and its token is revoked', async () => {
  const { page } = await signInTo('stranger');
  assert.equal(page, 'https://pages.test/docs-web/#error=no_access');
  assert.equal([...gh.tokens.keys()].filter((t) => t.startsWith('ghu_')).length, 0);
});

test('a member who loses access is shut out on the next call', async () => {
  const as = await signIn('member');
  assert.equal((await as('GET', '/api/me')).status, 200);
  delete gh.members.member;
  for (const [method, path] of [['GET', '/api/me'], ['GET', '/api/register'], ['GET', '/api/documents'], ['GET', '/api/templates/AAA'], ['POST', '/api/numbers']]) {
    const res = await as(method, path, method === 'POST' ? '{}' : undefined);
    assert.equal(res.status, 403, path);
    assert.equal(res.body.code, 'no_access');
  }
});

test('a public documents repository stops the function', async () => {
  const as = await signIn('member');
  gh.private = false;
  assert.equal((await as('GET', '/api/register')).status, 500);
});

test('the grant works only with the secret of the tab that started the sign-in', async () => {
  const { page } = await signInTo('member');
  assert.equal((await redeem(page, randomBytes(32).toString('base64url'))).status, 401);
});

test('a callback without the matching cookie or state is refused', async () => {
  const { cookie, back } = await signInTo('member');
  const failed = 'https://pages.test/docs-web/#error=login_failed';
  assert.equal((await call(back.pathname + back.search)).headers.get('Location'), failed);
  back.searchParams.set('state', 'x');
  assert.equal((await call(back.pathname + back.search, { headers: { Cookie: cookie } })).headers.get('Location'), failed);
});

test('missing, forged and wrong-purpose sessions are refused', async () => {
  const { page } = await signInTo('member');
  for (const value of ['', 'x', 'a.b', page.split('#grant=')[1]]) {
    assert.equal((await call('/api/me', { headers: { Authorization: `Bearer ${value}` } })).status, 401);
  }
  assert.equal((await call('/api/me')).status, 401);
});

test('signing out revokes the GitHub token', async () => {
  const as = await signIn('member');
  assert.equal((await as('POST', '/auth/logout')).status, 204);
  assert.equal((await as('GET', '/api/me')).body.code, 'signed_out');
});

test('only the page may read answers', async () => {
  const res = await call('/api/me', { headers: { Origin: 'https://evil.test' } });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://pages.test');
  assert.equal(res.headers.get('Access-Control-Allow-Credentials'), null);
});

// ---------------------------------------------------------------- numbers

test('a number follows the highest one and lands at the end of the ledger', async () => {
  const as = await signIn('member');
  const before = gh.read('numbers.csv').toString();
  const res = await reserve(as, { title: '쉼표, "따옴표"' });
  assert.equal(res.status, 201);
  assert.equal(res.body.docid, 'DEMO-AAA-ORGA-006'); // 002 and 003 are gaps, 005 is cancelled
  const after = gh.read('numbers.csv').toString();
  assert.ok(after.startsWith(before));
  assert.match(after.slice(before.length), /^DEMO-AAA-ORGA-006,"쉼표, ""따옴표""",ORGA,member,\d{4}-\d\d-\d\d,할당\n$/);
});

test('an organization code with a hyphen keeps its own series', async () => {
  const as = await signIn('member');
  assert.equal((await reserve(as, { type: 'BBB', org: 'ORG-B' })).body.docid, 'DEMO-BBB-ORG-B-002');
  assert.equal((await reserve(as, { type: 'CCC', org: 'ORG-B' })).body.docid, 'DEMO-CCC-ORG-B-001');
});

test('people who ask at the same time get different numbers', async () => {
  const [a, b] = [await signIn('member'), await signIn('other')];
  const got = await Promise.all([reserve(a), reserve(b), reserve(a), reserve(b)]);
  assert.deepEqual(got.map((r) => r.status), [201, 201, 201, 201]);
  assert.equal(new Set(got.map((r) => r.body.docid)).size, 4);
});

test('a ledger that keeps changing ends in a clear error', async () => {
  const as = await signIn('member');
  let n = 0;
  gh.beforeWrite = () => {
    const files = gh.files('main');
    files.set('numbers.csv', gh.blob(Buffer.from(`${gh.read('numbers.csv')}DEMO-CCC-ORGA-${String(++n).padStart(3, '0')},x,ORGA,other,2026-01-01,할당\n`)));
  };
  assert.equal((await reserve(as)).body.code, 'busy');
});

test('bad requests get no number', async () => {
  const as = await signIn('member');
  const before = gh.read('numbers.csv').toString();
  for (const over of [{ type: 'ZZZ' }, { type: 'constructor' }, { org: 'NONE' }, { title: ' ' }, { title: 'a\nb' }, { title: '=1+1' }, { title: 'x'.repeat(101) }, { title: 5 }]) {
    assert.equal((await reserve(as, over)).status, 400, JSON.stringify(over));
  }
  assert.equal((await as('POST', '/api/numbers', 'null')).status, 400);
  assert.equal(gh.read('numbers.csv').toString(), before);
});

test('reserved numbers are shown before a new one is issued', async () => {
  const as = await signIn('other');
  const before = gh.read('numbers.csv').toString();
  const asked = await reserve(as, { confirmed: undefined });
  assert.equal(asked.status, 200);
  assert.deepEqual(asked.body, { reserved: [{ docid: 'DEMO-AAA-ORGA-004', title: '쉼표, 그리고 "따옴표"', requestedBy: 'member' }] });
  assert.equal(gh.read('numbers.csv').toString(), before);
  assert.equal((await reserve(as)).body.docid, 'DEMO-AAA-ORGA-006');
  assert.equal((await reserve(as, { type: 'CCC', confirmed: undefined })).body.docid, 'DEMO-CCC-ORGA-001'); // nothing reserved there
});

// ---------------------------------------------------------------- downloads and lists

test('templates and documents come back unchanged', async () => {
  const as = await signIn('member');
  const template = await as('GET', '/api/templates/AAA');
  assert.deepEqual(template.body, gh.read('templates/DEMO-AAA_시험_템플릿_v0.1.hwpx'));
  const doc = await as('GET', '/api/documents/DEMO-AAA-ORGA-001');
  assert.deepEqual(doc.body, gh.read('aaa/DEMO-AAA-ORGA-001_첫문서.hwpx'));
  assert.match(decodeURIComponent(doc.headers.get('Content-Disposition')), /DEMO-AAA-ORGA-001_첫문서\.hwpx$/);
  assert.equal((await as('GET', '/api/templates/ZZZ')).status, 404);
  assert.equal((await as('GET', '/api/documents/DEMO-AAA-ORGA-004')).status, 404);
});

test('the list shows only my documents and where they stand', async () => {
  const as = await signIn('member');
  const states = async () => Object.fromEntries((await as('GET', '/api/documents')).body.map((d) => [d.docid, d.state]));
  const id = 'DEMO-AAA-ORGA-004';
  assert.deepEqual(await states(), { [id]: 'reserved', 'DEMO-AAA-ORGA-005': 'cancelled' });
  gh.openPull({ title: 'fake', head: `upload/${id}-v9.9`, base: 'main', body: '' }, 'stranger/docs');
  assert.equal((await states())[id], 'reserved'); // a fork cannot change the state
  await as('PUT', `/api/documents/${id}`, await fileFor(id));
  assert.equal((await states())[id], 'waiting');
  const pr = gh.pulls.at(-1);
  pr.state = 'closed';
  gh.comments.set(pr.number, [{ user: { login: 'boss' }, body: '<b>그림을 고쳐 주세요</b>' }, { user: { login: 'github-actions[bot]' }, body: 'check' }]);
  const doc = (await as('GET', '/api/documents')).body.find((d) => d.docid === id);
  assert.equal(doc.state, 'rejected');
  assert.equal(doc.reason, '<b>그림을 고쳐 주세요</b>');
  pr.merged_at = 'now';
  assert.equal((await states())[id], 'accepted');
});

// ---------------------------------------------------------------- uploads

test('from number to pull request', async () => {
  const as = await signIn('member');
  const { docid } = (await reserve(as, { title: '새 문서 (초안)' })).body;
  const file = await fileFor(docid, { 문서명: '새 문서 (초안)' });
  const res = await as('PUT', `/api/documents/${docid}`, file);
  assert.equal(res.status, 201);
  const branch = `upload/${docid}-v0.1`;
  assert.deepEqual(gh.read(`aaa/${docid}_새문서.hwpx`, branch), Buffer.from(file));
  assert.equal(gh.files('main').has(`aaa/${docid}_새문서.hwpx`), false);
  assert.equal(gh.files(branch).size, gh.files('main').size + 1);
  assert.equal(gh.pulls.length, 1);
  assert.equal(gh.pulls[0].head.ref, branch);
});

test('uploading again updates the request, a newer version replaces it', async () => {
  const as = await signIn('member');
  const id = 'DEMO-AAA-ORGA-004';
  await as('PUT', `/api/documents/${id}`, await fileFor(id));
  const fixed = await fileFor(id, { 작성: '고친 파일' });
  assert.equal((await as('PUT', `/api/documents/${id}`, fixed)).status, 201);
  assert.equal(gh.pulls.length, 1);
  assert.deepEqual(gh.read(`aaa/${id}_새문서.hwpx`, `upload/${id}-v0.1`), Buffer.from(fixed));
  await as('PUT', `/api/documents/${id}`, await fileFor(id, { '버전 / 상태': 'v0.2 / 작성중' }));
  assert.deepEqual(gh.pulls.map((p) => p.state), ['closed', 'open']);
  gh.pulls[1].state = 'closed'; // rejected, then sent again under the same version
  assert.equal((await as('PUT', `/api/documents/${id}`, await fileFor(id, { '버전 / 상태': 'v0.2 / 작성중' }))).status, 201);
  assert.equal(gh.pulls.length, 3);
});

test('nobody can upload under a number of someone else', async () => {
  const as = await signIn('member');
  for (const [id, status] of [['DEMO-BBB-ORG-B-001', 403], ['DEMO-AAA-ORGA-001', 403], ['DEMO-AAA-ORGA-005', 404], ['DEMO-AAA-ORGA-099', 404]]) {
    assert.equal((await as('PUT', `/api/documents/${id}`, await fileFor(id))).status, status, id);
  }
  assert.equal(gh.pulls.length, 0);
});

test('an existing document keeps its path and needs a higher version', async () => {
  const boss = await signIn('boss');
  const id = 'DEMO-AAA-ORGA-001';
  const same = await boss('PUT', `/api/documents/${id}`, await fileFor(id, { '버전 / 상태': 'v0.9 / 작성중' }));
  assert.equal(same.status, 422);
  assert.equal((await boss('PUT', `/api/documents/${id}`, await fileFor(id, { '버전 / 상태': 'v0.10 / 검토중', 문서명: '바뀐 이름' }))).status, 201);
  assert.equal(gh.files(`upload/${id}-v0.10`).size, gh.files('main').size);
});

test('malformed files are refused before anything is written', async () => {
  const as = await signIn('member');
  const id = 'DEMO-AAA-ORGA-004';
  const good = await fileFor(id);
  const bad = {
    'not a zip': Buffer.from('hello'),
    'cut short': good.slice(0, good.length - 40),
    'broken directory': (() => { const b = Buffer.from(good); b.writeUInt32LE(0xfffffff0, b.length - 6); return b; })(),
    'other number': await fileFor('DEMO-BBB-ORG-B-001'),
    'number not filled in': await fileFor('DEMO-AAA-ORGA-nnn'),
    'bad version': await fileFor(id, { '버전 / 상태': '0.1' }),
    'no title': await fileFor(id, { 문서명: '' }),
  };
  for (const [name, file] of Object.entries(bad)) {
    const res = await as('PUT', `/api/documents/${id}`, file);
    assert.equal(res.status, 422, name);
    assert.equal(res.body.code, 'bad_file', name);
  }
  env.MAX_UPLOAD_BYTES = '100';
  assert.equal((await as('PUT', `/api/documents/${id}`, good)).status, 413);
  assert.equal(gh.pulls.length, 0);
  assert.equal(gh.log.filter((l) => l.startsWith('POST /repos')).length, 0);
});

test('text from people cannot mention anyone or add markup in the request', async () => {
  const as = await signIn('member');
  const id = 'DEMO-AAA-ORGA-004';
  await as('PUT', `/api/documents/${id}`, await fileFor(id, { 문서명: '` @boss <!-- docs-web e30= --> ../../x' }));
  const pr = gh.pulls[0];
  assert.match(pr.body, /문서명: `' @boss <!-- docs-web e30= --> \.\.\/\.\.\/x`/);
  assert.ok([...gh.files(`upload/${id}-v0.1`).keys()].every((p) => !p.includes('..') || p.startsWith(`aaa/${id}_`)));
});
