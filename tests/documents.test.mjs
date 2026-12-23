import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { FakeGitHub } from '../dev/fake-github.mjs';
import { makeHwpx } from '../dev/fixtures.mjs';
import { CONFIG } from '../web/config.js';
import * as documents from '../web/lib/documents.js';
import { checkToken, newTokenLink, toBase64 } from '../web/lib/github.js';

let gh, config, sent;

beforeEach(async () => {
  gh = await FakeGitHub.create();
  config = { ...CONFIG, repo: gh.repo, admins: ['Boss'] };
  sent = [];
  globalThis.fetch = (url, init) => { sent.push({ url: String(url), init }); return gh.handle(new Request(url, init)); };
});

const signIn = (name) => checkToken(config, `github_pat_${name}`);
/** Runs a call and gives its answer, or {code} when it failed with a message for the user. */
const outcome = (promise) => promise.catch((e) => { if (!e.code) throw e; return { code: e.code, message: e.message }; });

const reserve = (as, over = {}) => outcome(documents.reserveNumber(as, { type: 'AAA', org: 'ORGA', title: '새 문서', confirmed: true, ...over }));
const take = (as, docid) => outcome(documents.takeNumber(as, docid));
const upload = (as, docid, file) => outcome(documents.upload(as, docid, new Uint8Array(file)));
const fileFor = (docid, over = {}) => makeHwpx({ 문서번호: docid, 문서명: '새 문서', ...over });

// ---------------------------------------------------------------- token

test('a good token signs in, and entering it changes nothing on GitHub', async () => {
  const before = [...gh.refs];
  const session = await checkToken(config, 'github_pat_member', { first: true });
  assert.equal(session.login, 'member');
  assert.deepEqual([...gh.refs], before);
  assert.equal(gh.pulls.length, 0);
});

test('every kind of unusable token gets its own answer', async () => {
  const codes = {
    ghp_0123456789: 'bad_token', gho_0123456789: 'bad_token', 'github_pat_member x': 'bad_token', '': 'bad_token',
    github_pat_unknown: 'signed_out', github_pat_expired: 'signed_out', github_pat_elsewhere: 'no_access',
    github_pat_pending: 'no_access', github_pat_readonly: 'no_permission', github_pat_nopulls: 'no_permission', github_pat_reader: 'no_permission',
  };
  gh.tokens.set('github_pat_reader', { ...gh.tokens.get('github_pat_member'), login: 'reader' });
  gh.tokens.get('github_pat_elsewhere').repos = ['someone/private'];
  for (const [token, code] of Object.entries(codes)) assert.equal((await outcome(checkToken(config, token, { first: true }))).code, code, token);
  gh.tokens.get('github_pat_elsewhere').repos = ['demo/secret'];
  assert.equal((await outcome(checkToken(config, 'github_pat_elsewhere'))).code, 'not_selected');
});

test('a classic token is never sent anywhere', async () => {
  await outcome(checkToken(config, 'ghp_0123456789'));
  assert.equal(sent.length, 0);
});

test('a token that opens other private repositories is refused until it is limited', async () => {
  const before = gh.log.length;
  for (const first of [true, false]) assert.equal((await outcome(checkToken(config, 'github_pat_wide', { first }))).code, 'too_wide');
  assert.ok(gh.log.slice(before).every((line) => line.startsWith('GET ')));
  gh.tokens.get('github_pat_wide').repos = [gh.repo, 'demo/website-public'];
  assert.equal((await checkToken(config, 'github_pat_wide', { first: true })).login, 'member');
});

test('a public documents repository stops the sign-in', async () => {
  gh.private = false;
  assert.equal((await outcome(signIn('member'))).code, 'not_private');
});

test('a member who loses access is shut out', async () => {
  const as = await signIn('member');
  delete gh.members.member;
  assert.equal((await reserve(as)).code, 'not_found');
  gh.tokens.delete('github_pat_member');
  assert.equal((await reserve(as)).code, 'signed_out');
});

test('requests go to GitHub alone and are never answered from the browser cache', async () => {
  const as = await signIn('member');
  await reserve(as);
  await documents.listMine(as);
  assert.ok(sent.every((r) => r.url.startsWith(`${CONFIG.api}/`) && r.init.cache === 'no-store'));
  assert.equal(CONFIG.api, 'https://api.github.com');
});

test('refusals by GitHub are told apart', async () => {
  const as = await signIn('member');
  const answers = [
    [403, 'API rate limit exceeded', {}, 'rate_limit'], [403, 'x', { 'X-RateLimit-Remaining': '0' }, 'rate_limit'], [429, 'x', {}, 'rate_limit'],
    [403, 'The organization forbids access via a fine-grained token', {}, 'refused'], [500, 'x', {}, 'github_failed'],
  ];
  for (const [status, message, headers, code] of answers) {
    globalThis.fetch = async () => Response.json({ message }, { status, headers });
    assert.equal((await outcome(documents.listRegister(as))).code, code, message);
  }
  globalThis.fetch = async () => { throw new TypeError('failed'); };
  assert.equal((await outcome(documents.listRegister(as))).code, 'offline');
});

test('the link for a new token names the organization and the permissions', () => {
  const link = new URL(newTokenLink(CONFIG));
  assert.equal(link.origin + link.pathname, 'https://github.com/settings/personal-access-tokens/new');
  assert.deepEqual(Object.fromEntries(link.searchParams), { name: 'AEGIS-RM docs', target_name: 'keti-aegis-rm', expires_in: '366', contents: 'write', pull_requests: 'write' });
});

test('base64 is the same as Node makes it', () => {
  for (const n of [0, 1, 2, 24573, 24574, 100_001]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 7) % 256);
    assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'));
  }
});

// ---------------------------------------------------------------- numbers

test('a number follows the highest one and lands at the end of the ledger', async () => {
  const as = await signIn('member');
  const before = gh.read('numbers.csv').toString();
  const res = await reserve(as, { title: '쉼표, "따옴표"' });
  assert.equal(res.docid, 'DEMO-AAA-ORGA-006'); // 002 and 003 are gaps, 005 is cancelled
  const after = gh.read('numbers.csv').toString();
  assert.ok(after.startsWith(before));
  assert.match(after.slice(before.length), /^DEMO-AAA-ORGA-006,"쉼표, ""따옴표""",ORGA,member,\d{4}-\d\d-\d\d,할당\n$/);
});

test('an organization code with a hyphen keeps its own series', async () => {
  const as = await signIn('member');
  assert.equal((await reserve(as, { type: 'BBB', org: 'ORG-B' })).docid, 'DEMO-BBB-ORG-B-002');
  assert.equal((await reserve(as, { type: 'CCC', org: 'ORG-B' })).docid, 'DEMO-CCC-ORG-B-001');
});

test('people who ask at the same time get different numbers', async () => {
  const [a, b] = [await signIn('member'), await signIn('other')];
  const got = await Promise.all([reserve(a), reserve(b), reserve(a), reserve(b)]);
  assert.equal(new Set(got.map((r) => r.docid).filter(Boolean)).size, 4);
});

test('a ledger that keeps changing ends in a clear error', async () => {
  const as = await signIn('member');
  let n = 0;
  gh.beforeWrite = () => {
    const files = gh.files('main');
    files.set('numbers.csv', gh.blob(Buffer.from(`${gh.read('numbers.csv')}DEMO-CCC-ORGA-${String(++n).padStart(3, '0')},x,ORGA,other,2026-01-01,할당\n`)));
  };
  assert.equal((await reserve(as)).code, 'busy');
});

test('bad requests get no number', async () => {
  const as = await signIn('member');
  const before = gh.read('numbers.csv').toString();
  for (const over of [{ type: 'ZZZ' }, { type: 'constructor' }, { org: 'NONE' }, { title: ' ' }, { title: 'a\nb' }, { title: '=1+1' }, { title: 'x'.repeat(101) }, { title: 5 }]) {
    assert.match((await reserve(as, over)).code, /^bad_/, JSON.stringify(over));
  }
  assert.equal(gh.read('numbers.csv').toString(), before);
});

test('reserved numbers are shown before a new one is issued', async () => {
  const as = await signIn('other');
  const before = gh.read('numbers.csv').toString();
  const asked = await reserve(as, { confirmed: undefined });
  assert.deepEqual(asked, { reserved: [{ docid: 'DEMO-AAA-ORGA-004', title: '쉼표, 그리고 "따옴표"', requestedBy: 'member' }] });
  assert.equal(gh.read('numbers.csv').toString(), before);
  assert.equal((await reserve(as)).docid, 'DEMO-AAA-ORGA-006');
  assert.equal((await reserve(as, { type: 'CCC', confirmed: undefined })).docid, 'DEMO-CCC-ORGA-001'); // nothing reserved there
});

/** Changes the ledger or the register behind the page's back, as another writer would. */
const put = (path, text) => gh.files('main').set(path, gh.blob(Buffer.from(text)));
const ledger = () => gh.read('numbers.csv').toString();
const register = (docid) => put('register.json', JSON.stringify([...JSON.parse(gh.read('register.json')), { docid }]));

test('a planned number without a requester can be taken, and only its row changes', async () => {
  const as = await signIn('member');
  const id = 'DEMO-BBB-ORGA-001';
  const before = ledger();
  const res = await take(as, id);
  assert.deepEqual(res, { docid: id, title: '예정 문서, 하나', org: 'ORGA' });
  const date = /,member,(\d{4}-\d\d-\d\d),할당\n/.exec(ledger().slice(before.indexOf(id)))[1];
  assert.equal(ledger(), before.replace(`${id},"예정 문서, 하나",ORGA,,,할당`, `${id},"예정 문서, 하나",ORGA,member,${date},할당`));
  assert.equal((await documents.listMine(as)).find((d) => d.docid === id).state, 'reserved');
  assert.equal((await upload(as, id, await fileFor(id))).version, 'v0.1');
});

test('taking a number keeps the byte order mark and line endings of the other rows', async () => {
  const as = await signIn('member');
  const before = `\uFEFF${ledger().replace(/\n/g, '\r\n')}`;
  put('numbers.csv', before);
  assert.equal((await take(as, 'DEMO-BBB-ORGA-002')).docid, 'DEMO-BBB-ORGA-002');
  const [a, b] = [before.split('\r\n'), ledger().split('\r\n')];
  assert.equal(b.length, a.length);
  assert.deepEqual(b.filter((l, i) => l !== a[i]).map((l) => l.slice(0, 17)), ['DEMO-BBB-ORGA-002']);
});

test('only one of two people who take a number at the same time gets it', async () => {
  const people = [await signIn('member'), await signIn('other')];
  // Holds the first write until the second is there too, so that both have read the free row.
  let waiting = 0, release;
  const both = new Promise((resolve) => { release = resolve; });
  gh.beforeWrite = () => { if (++waiting === 2) release(); return both; };
  const got = await Promise.all(people.map((as) => take(as, 'DEMO-BBB-ORGA-001')));
  assert.equal(waiting, 2);
  assert.deepEqual(got.map((r) => r.code ?? 'got it').sort(), ['got it', 'not_free']);
  const winner = got[0].docid ? 'member' : 'other';
  assert.match(ledger(), new RegExp(`DEMO-BBB-ORGA-001,"예정 문서, 하나",ORGA,${winner},`));
});

test('an unrelated change to the ledger does not stop a taker or get lost', async () => {
  const as = await signIn('member');
  gh.beforeWrite = () => { gh.beforeWrite = null; put('numbers.csv', `${ledger()}DEMO-CCC-ORGA-001,x,ORGA,other,2026-01-01,할당\n`); };
  assert.equal((await take(as, 'DEMO-BBB-ORGA-001')).docid, 'DEMO-BBB-ORGA-001');
  assert.match(ledger(), /DEMO-BBB-ORGA-001,.*,member,/);
  assert.match(ledger(), /DEMO-CCC-ORGA-001,x,ORGA,other/);
});

test('a number that is registered while it is being taken is refused', async () => {
  const as = await signIn('member');
  gh.beforeWrite = () => { gh.beforeWrite = null; register('DEMO-BBB-ORGA-001'); put('numbers.csv', `${ledger()}DEMO-CCC-ORGA-001,x,ORGA,other,2026-01-01,할당\n`); };
  assert.equal((await take(as, 'DEMO-BBB-ORGA-001')).code, 'not_free');
  assert.doesNotMatch(ledger(), /DEMO-BBB-ORGA-001,.*,member,/);
});

test('numbers that are not free cannot be taken', async () => {
  const as = await signIn('member');
  register('DEMO-BBB-ORGA-002');
  const before = ledger();
  for (const [n, code] of [['003', 'not_free'], ['004', 'not_free'], ['005', 'not_free'], ['002', 'not_free'], ['099', 'no_number']]) {
    assert.equal((await take(as, `DEMO-BBB-ORGA-${n}`)).code, code, n);
  }
  assert.equal(ledger(), before);
});

test('a registered number is not listed as unused', async () => {
  const as = await signIn('member');
  const ids = async () => (await reserve(as, { type: 'BBB', confirmed: undefined })).reserved.map((r) => r.docid.slice(-3));
  assert.deepEqual(await ids(), ['001', '002', '003']);
  register('DEMO-BBB-ORGA-002');
  assert.deepEqual(await ids(), ['001', '003']);
  assert.equal((await reserve(as, { type: 'BBB' })).docid, 'DEMO-BBB-ORGA-006');
});

// ---------------------------------------------------------------- downloads and lists

test('templates and documents come back unchanged', async () => {
  const as = await signIn('member');
  const template = await documents.openTemplate(as, 'AAA');
  assert.deepEqual(Buffer.from(template.bytes), gh.read('templates/DEMO-AAA_시험_템플릿_v0.1.hwpx'));
  const doc = await documents.openDocument(as, 'DEMO-AAA-ORGA-001');
  assert.deepEqual(Buffer.from(doc.bytes), gh.read('aaa/DEMO-AAA-ORGA-001_첫문서.hwpx'));
  assert.equal(doc.name, 'DEMO-AAA-ORGA-001_첫문서.hwpx');
  assert.equal((await outcome(documents.openTemplate(as, 'ZZZ'))).code, 'bad_type');
  assert.equal((await outcome(documents.openDocument(as, 'DEMO-AAA-ORGA-004'))).code, 'no_document');
});

test('the list shows only my documents and where they stand', async () => {
  const as = await signIn('member');
  const states = async () => Object.fromEntries((await documents.listMine(as)).map((d) => [d.docid, d.state]));
  const id = 'DEMO-AAA-ORGA-004';
  assert.deepEqual(await states(), { [id]: 'reserved', 'DEMO-AAA-ORGA-005': 'cancelled' });
  gh.openPull({ title: 'fake', head: `upload/${id}-v9.9`, base: 'main', body: '' }, 'stranger/docs');
  assert.equal((await states())[id], 'reserved'); // a fork cannot change the state
  await upload(as, id, await fileFor(id));
  assert.equal((await states())[id], 'waiting');
  const pr = gh.pulls.at(-1);
  pr.state = 'closed';
  gh.comments.set(pr.number, [{ user: { login: 'boss' }, body: '<b>그림을 고쳐 주세요</b>' }, { user: { login: 'github-actions[bot]' }, body: 'check' }]);
  const doc = (await documents.listMine(as)).find((d) => d.docid === id);
  assert.equal(doc.state, 'rejected');
  assert.equal(doc.reason, '<b>그림을 고쳐 주세요</b>');
  pr.merged_at = 'now';
  assert.equal((await states())[id], 'accepted');
});

// ---------------------------------------------------------------- uploads

test('from number to pull request', async () => {
  const as = await signIn('member');
  const { docid } = await reserve(as, { title: '새 문서 (초안)' });
  const file = await fileFor(docid, { 문서명: '새 문서 (초안)' });
  const res = await upload(as, docid, file);
  assert.ok(res.url);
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
  await upload(as, id, await fileFor(id));
  const fixed = await fileFor(id, { 작성: '고친 파일' });
  assert.ok((await upload(as, id, fixed)).url);
  assert.equal(gh.pulls.length, 1);
  assert.deepEqual(gh.read(`aaa/${id}_새문서.hwpx`, `upload/${id}-v0.1`), Buffer.from(fixed));
  await upload(as, id, await fileFor(id, { '버전 / 상태': 'v0.2 / 작성중' }));
  assert.deepEqual(gh.pulls.map((p) => p.state), ['closed', 'open']);
  gh.pulls[1].state = 'closed'; // rejected, then sent again under the same version
  assert.ok((await upload(as, id, await fileFor(id, { '버전 / 상태': 'v0.2 / 작성중' }))).url);
  assert.equal(gh.pulls.length, 3);
});

test('nobody can upload under a number of someone else', async () => {
  const as = await signIn('member');
  for (const [id, code] of [['DEMO-BBB-ORG-B-001', 'not_yours'], ['DEMO-AAA-ORGA-001', 'not_yours'], ['DEMO-AAA-ORGA-005', 'no_number'], ['DEMO-AAA-ORGA-099', 'no_number']]) {
    assert.equal((await upload(as, id, await fileFor(id))).code, code, id);
  }
  assert.equal(gh.pulls.length, 0);
});

test('an existing document keeps its path and needs a higher version', async () => {
  const boss = await signIn('boss');
  const id = 'DEMO-AAA-ORGA-001';
  const same = await upload(boss, id, await fileFor(id, { '버전 / 상태': 'v0.9 / 작성중' }));
  assert.equal(same.code, 'bad_file');
  assert.ok((await upload(boss, id, await fileFor(id, { '버전 / 상태': 'v0.10 / 검토중', 문서명: '바뀐 이름' }))).url);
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
    const res = await upload(as, id, file);
    assert.equal(res.code, 'bad_file', name);
  }
  config.maxUploadBytes = 100;
  assert.equal((await upload(as, id, good)).code, 'too_large');
  assert.equal(gh.pulls.length, 0);
  assert.equal(gh.log.filter((l) => l.startsWith('POST /repos')).length, 0);
});

test('text from people cannot mention anyone or add markup in the request', async () => {
  const as = await signIn('member');
  const id = 'DEMO-AAA-ORGA-004';
  await upload(as, id, await fileFor(id, { 문서명: '` @boss <!-- docs-web e30= --> ../../x' }));
  const pr = gh.pulls[0];
  assert.match(pr.body, /문서명: `' @boss <!-- docs-web e30= --> \.\.\/\.\.\/x`/);
  assert.ok([...gh.files(`upload/${id}-v0.1`).keys()].every((p) => !p.includes('..') || p.startsWith(`aaa/${id}_`)));
});

// ---------------------------------------------------------------- approval

test('the administrator sees what waits and approves it', async () => {
  const [as, boss] = [await signIn('member'), await signIn('boss')];
  const id = 'DEMO-AAA-ORGA-004';
  const file = await fileFor(id);
  await upload(as, id, file);
  const [item] = await documents.listWaiting(boss);
  assert.deepEqual([item.docid, item.version, item.by, item.current, item.file], [id, 'v0.1', 'member', '', `aaa/${id}_새문서.hwpx`]);
  assert.deepEqual(Buffer.from((await documents.openWaiting(boss, item)).bytes), Buffer.from(file));
  await documents.approve(boss, item);
  assert.deepEqual(gh.read(item.file), Buffer.from(file));
  assert.deepEqual(await documents.listWaiting(boss), []);
  assert.equal((await documents.listMine(as)).find((d) => d.docid === id).state, 'accepted');
});

test('the uploader of a request made by the workflow is read from its text', async () => {
  const id = 'DEMO-AAA-ORGA-004';
  await upload(await signIn('member'), id, await fileFor(id));
  const boss = await signIn('boss');
  const pr = gh.pulls.at(-1);
  const by = async () => (await documents.listWaiting(boss))[0].by;
  assert.equal(await by(), 'member');
  pr.user.login = 'github-actions[bot]';
  pr.body = '- 올린 사람: `some-one`\n- 문서명: `x`';
  assert.equal(await by(), 'some-one');
  for (const body of ['', null, '- 올린 사람: some-one', '- 올린 사람: `a b`']) {
    pr.body = body;
    assert.equal(await by(), '');
  }
});

test('a file that changed after the list was read is not approved', async () => {
  const [as, boss] = [await signIn('member'), await signIn('boss')];
  const id = 'DEMO-AAA-ORGA-004';
  await upload(as, id, await fileFor(id));
  const [item] = await documents.listWaiting(boss);
  await upload(as, id, await fileFor(id, { 작성: '고친 파일' }));
  assert.equal((await outcome(documents.approve(boss, item))).code, 'changed');
  assert.equal(gh.pulls[0].state, 'open');
});

test('a rejection needs a reason, and the author sees it', async () => {
  const [as, boss] = [await signIn('member'), await signIn('boss')];
  const id = 'DEMO-AAA-ORGA-004';
  await upload(as, id, await fileFor(id));
  const [item] = await documents.listWaiting(boss);
  assert.equal((await outcome(documents.reject(boss, item, ' \n'))).code, 'no_reason');
  assert.equal(gh.pulls[0].state, 'open');
  await documents.reject(boss, item, '<b>표를 넣어 주세요</b>');
  const doc = (await documents.listMine(as)).find((d) => d.docid === id);
  assert.deepEqual([doc.state, doc.reason], ['rejected', '<b>표를 넣어 주세요</b>']);
  assert.equal((await outcome(documents.approve(boss, item))).code, 'not_mergeable');
});

test('a request that changes anything else has no file to approve', async () => {
  const [as, boss] = [await signIn('member'), await signIn('boss')];
  const id = 'DEMO-AAA-ORGA-004';
  await upload(as, id, await fileFor(id));
  gh.files(`upload/${id}-v0.1`).set('numbers.csv', gh.blob(Buffer.from('x')));
  assert.equal((await documents.listWaiting(boss))[0].file, null);
});

test('only the administrator can list, approve and reject', async () => {
  const as = await signIn('member');
  const id = 'DEMO-AAA-ORGA-004';
  await upload(as, id, await fileFor(id));
  const item = { docid: id, version: 'v0.1', number: 1, sha: gh.refs.get(`heads/upload/${id}-v0.1`) };
  for (const task of [documents.listWaiting(as), documents.approve(as, item), documents.reject(as, item, 'x')]) assert.equal((await outcome(task)).code, 'not_admin');
  assert.equal(gh.pulls[0].state, 'open');
});
