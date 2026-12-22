// What a signed-in user can do with the documents repository.

import { Buffer } from 'node:buffer';
import { HwpxError, compareVersions, documentPath, parseInfo, readInfo, validate } from '../../web/lib/hwpx.js';
import { HttpError, appClient, encodePath } from './github.js';
import { CANCELLED, RESERVED, appendRow, changeRow, nextNumber, parseCodes, parseLedger } from './ledger.js';

const LEDGER = 'numbers.csv';
const ATTEMPTS = 6;
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10); // Korean date

let codes = null; // {repo, value, exp}, kept while the function instance lives

export async function getCodes(user) {
  if (codes?.repo !== user.repo || codes.exp < Date.now()) {
    codes = { repo: user.repo, value: parseCodes(await user.text('tools/hwpx_meta.py')), exp: Date.now() + 300_000 };
  }
  return codes.value;
}

const getRegister = async (user) => JSON.parse(await user.text('register.json'));

/** Pull requests the function opened, newest first. Requests from forks are ignored, because anyone can name a branch there. */
async function getUploads(user) {
  const found = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await user.json('GET', `${user.repo}/pulls?state=all&sort=created&direction=desc&per_page=100&page=${page}`);
    for (const pr of batch) {
      const m = /^upload\/(.+-\d{3})-(v\d+\.\d+)$/.exec(pr.head.ref);
      if (!m || pr.head.repo?.full_name !== pr.base.repo.full_name) continue;
      found.push({ docid: m[1], version: m[2], branch: pr.head.ref, number: pr.number, url: pr.html_url, open: pr.state === 'open', merged: !!pr.merged_at });
    }
    if (batch.length < 100) break;
  }
  return found;
}

// ---------------------------------------------------------------- numbers

function checkTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 100) throw new HttpError(400, '문서명을 100자 안으로 적어 주세요', 'bad_title');
  // A cell that starts with one of these is run as a formula when the ledger is opened in a spreadsheet.
  if (/^[=+\-@]/.test(title) || /\p{Cc}/u.test(title)) throw new HttpError(400, '문서명에 쓸 수 없는 문자가 있습니다', 'bad_title');
  return title;
}

/**
 * Changes the ledger. `decide` gets the current text and returns {answer} to stop, or
 * {answer, text, message} to write the new text. GitHub answers 409 when the file changed after
 * it was read; `decide` then runs again on the new text, so its checks always hold for what is written.
 */
async function changeLedger(env, decide) {
  const app = await appClient(env);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 100 * attempt + Math.random() * 200));
    const { text, sha } = await app.textWithSha(LEDGER);
    const change = await decide(text);
    if (change.text === undefined) return change.answer;
    const res = await app.request('PUT', `${app.repo}/contents/${LEDGER}`, {
      allow: [409],
      body: { message: change.message, content: Buffer.from(change.text).toString('base64'), sha, branch: env.DOCS_BRANCH },
    });
    await res.body?.cancel();
    if (res.ok) return change.answer;
  }
  throw new HttpError(409, '여러 사람이 동시에 신청하고 있습니다. 잠시 뒤 다시 해 주세요', 'busy');
}

const registeredIds = async (user) => new Set((await getRegister(user)).map((d) => d.docid));

/**
 * Issues the next number at once. When the same type and organization already has numbers that
 * are reserved but not used, the first call lists them instead, so that a planned document does
 * not get a second number. The call with `confirmed` issues the number.
 */
export async function reserveNumber({ env, user, login }, input) {
  const { prefix, types, orgs } = await getCodes(user);
  if (!Object.hasOwn(types, input?.type)) throw new HttpError(400, '문서 유형을 골라 주세요', 'bad_type');
  if (!Object.hasOwn(orgs, input?.org)) throw new HttpError(400, '기관을 골라 주세요', 'bad_org');
  const request = { title: checkTitle(input.title), org: input.org, requestedBy: login, requestedOn: today() };
  const series = `${prefix}-${input.type}-${input.org}`;
  const registered = await registeredIds(user);
  return changeLedger(env, (text) => {
    const ledger = parseLedger(text);
    // A row can still say reserved after its document was merged, so the register decides too.
    const reserved = ledger.filter((r) => r.status === RESERVED && r.docid.startsWith(`${series}-`) && !registered.has(r.docid));
    if (reserved.length && input.confirmed !== true) {
      return { answer: { reserved: reserved.map(({ docid, title, requestedBy }) => ({ docid, title, requestedBy })) } };
    }
    const docid = nextNumber(series, [...ledger.map((r) => r.docid), ...registered]);
    return {
      answer: { docid, title: request.title, org: request.org },
      text: appendRow(text, { docid, ...request }),
      message: `docs(numbers): reserve ${docid} (${login}) [skip ci]`,
    };
  });
}

/** Gives a planned number that has no requester yet to the user. */
export async function takeNumber({ env, user, login }, docid) {
  return changeLedger(env, async (text) => {
    const row = parseLedger(text).find((r) => r.docid === docid);
    if (!row) throw new HttpError(404, '할당된 문서번호가 아닙니다', 'no_number');
    if (row.requestedBy) throw new HttpError(409, '이미 신청자가 있는 번호입니다. 문서번호 받기를 다시 눌러 목록을 확인해 주세요', 'not_free');
    if (row.status !== RESERVED || (await registeredIds(user)).has(docid)) {
      throw new HttpError(409, '이미 쓰였거나 취소된 번호입니다. 문서번호 받기를 다시 눌러 목록을 확인해 주세요', 'not_free');
    }
    return {
      answer: { docid, title: row.title, org: row.org },
      text: changeRow(text, row, { requestedBy: login, requestedOn: today() }),
      message: `docs(numbers): assign planned ${docid} (${login}) [skip ci]`,
    };
  });
}

// ---------------------------------------------------------------- lists

/** The documents the user reserved a number for, with where each one stands. */
export async function listMine({ env, user, login }) {
  const mine = (name) => name.toLowerCase() === login.toLowerCase();
  const [ledger, register, uploads] = await Promise.all([
    user.text(LEDGER).then(parseLedger),
    getRegister(user),
    getUploads(user),
  ]);
  const docs = ledger.filter((r) => mine(r.requestedBy)).map((row) => {
    const doc = { docid: row.docid, title: row.title, org: row.org, requestedOn: row.requestedOn };
    const entry = register.find((d) => d.docid === row.docid);
    const last = uploads.find((u) => u.docid === row.docid);
    if (row.status === CANCELLED) return { ...doc, state: 'cancelled' };
    if (last && !last.merged) return { ...doc, state: last.open ? 'waiting' : 'rejected', version: last.version, url: last.url, pull: last.number };
    if (entry) return { ...doc, title: entry.title, state: entry.baselines?.length ? 'registered' : 'accepted', version: entry.version };
    return { ...doc, state: last ? 'accepted' : 'reserved', version: last?.version };
  });
  const rejected = docs.filter((d) => d.state === 'rejected').slice(0, 20); // the free plan allows 50 requests per call
  await Promise.all(rejected.map(async (d) => {
    const comments = await user.json('GET', `${user.repo}/issues/${d.pull}/comments?per_page=100`);
    d.reason = comments.filter((c) => isAdmin(env, c.user?.login)).at(-1)?.body ?? '';
  }));
  return docs.reverse();
}

export async function listRegister({ user }) {
  return (await getRegister(user)).map((d) => ({
    docid: d.docid, title: d.title, type: d.type_name, org: d.org_name, version: d.version,
    status: d.status_effective, updated: d.updated, registered: !!d.baselines?.length,
  }));
}

export const isAdmin = (env, login) => env.ADMIN_LOGINS.toLowerCase().split(',').includes(login?.toLowerCase());

// ---------------------------------------------------------------- downloads

export async function openTemplate({ user }, type) {
  const { prefix, types } = await getCodes(user);
  if (!Object.hasOwn(types, type)) throw new HttpError(404, '없는 문서 유형입니다', 'bad_type');
  const files = await user.json('GET', `${user.repo}/contents/templates`);
  const version = (f) => /_(v\d+\.\d+)\.hwpx$/.exec(f.name)?.[1] ?? 'v0.0';
  const file = files.filter((f) => f.name.startsWith(`${prefix}-${type}_`) && f.name.endsWith('.hwpx'))
    .sort((a, b) => compareVersions(version(b), version(a)))[0];
  if (!file) throw new HttpError(404, '템플릿이 없습니다', 'no_template');
  return { name: file.name, body: (await user.raw(file.path)).body };
}

export async function openDocument({ user }, docid) {
  const entry = (await getRegister(user)).find((d) => d.docid === docid);
  if (!entry) throw new HttpError(404, '문서 대장에 없는 문서입니다', 'no_document');
  return { name: entry.file.split('/').pop(), body: (await user.raw(entry.file)).body };
}

// ---------------------------------------------------------------- uploads

/** Checks an uploaded file and puts it in a pull request. */
export async function upload({ env, user, login }, docid, bytes) {
  const [ledger, register] = await Promise.all([user.text(LEDGER).then(parseLedger), getRegister(user)]);
  const row = ledger.find((r) => r.docid === docid);
  if (!row || row.status === CANCELLED) throw new HttpError(404, '할당된 문서번호가 아닙니다', 'no_number');
  if (row.requestedBy.toLowerCase() !== login.toLowerCase() && !isAdmin(env, login)) {
    throw new HttpError(403, '다른 사람이 할당받은 문서번호입니다', 'not_yours');
  }
  let info;
  try {
    info = parseInfo(await readInfo(bytes));
  } catch (e) {
    if (e instanceof HwpxError) throw new HttpError(422, e.message, 'bad_file');
    throw e;
  }
  const { errors, warnings } = validate(info, docid);
  const entry = register.find((d) => d.docid === docid);
  if (entry && compareVersions(info.version, entry.version) <= 0) {
    errors.push(`버전을 올려 주세요 (반영된 버전 ${entry.version}, 올린 파일 ${info.version})`);
  }
  if (info.title.length > 100 || /\p{Cc}/u.test(info.title)) errors.push('문서명은 100자 안에서 한 줄로 적어 주세요');
  if (errors.length) throw new HttpError(422, errors.join('\n'), 'bad_file');

  const app = await appClient(env);
  const path = entry?.file ?? documentPath(docid, info.title);
  const branch = `upload/${docid}-${info.version}`;
  const blob = await app.json('POST', `${app.repo}/git/blobs`, { body: blobRequest(bytes) });
  const commit = await makeCommit(app, `docs(upload): ${docid} ${info.version} (${login})`, { path, mode: '100644', type: 'blob', sha: blob.sha });
  const open = (await getUploads(app)).filter((u) => u.open && u.docid === docid);
  if (!(await createBranch(app, branch, commit))) {
    await app.json('PATCH', `${app.repo}/git/refs/heads/${encodePath(branch)}`, { body: { sha: commit, force: true } });
  }
  const url = open.find((u) => u.branch === branch)?.url
    ?? await openRequest(app, branch, `[문서 올리기] ${docid} ${info.version}`, { login, title: info.title, path });
  // A newer version replaces the one that is still waiting.
  for (const old of open.filter((u) => u.branch !== branch)) {
    await app.json('PATCH', `${app.repo}/pulls/${old.number}`, { body: { state: 'closed' } });
  }
  return { docid, version: info.version, url, warnings };
}

/**
 * The JSON body that stores a file, built as bytes. The free plan allows 10 ms of CPU time per
 * call, and JSON.stringify on a large file takes most of it. Base64 needs no JSON escaping.
 */
function blobRequest(bytes) {
  const head = '{"encoding":"base64","content":"', tail = '"}';
  const base64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  const body = Buffer.allocUnsafe(head.length + base64.length + tail.length);
  body.write(head, 0, 'latin1');
  body.write(base64, head.length, 'latin1');
  body.write(tail, head.length + base64.length, 'latin1');
  return body;
}

async function makeCommit(app, message, file) {
  const main = await app.json('GET', `${app.repo}/branches/${app.env.DOCS_BRANCH}`);
  const tree = await app.json('POST', `${app.repo}/git/trees`, { body: { base_tree: main.commit.commit.tree.sha, tree: [file] } });
  return (await app.json('POST', `${app.repo}/git/commits`, { body: { message, tree: tree.sha, parents: [main.commit.sha] } })).sha;
}

async function createBranch(app, branch, sha) {
  const res = await app.request('POST', `${app.repo}/git/refs`, { allow: [422], body: { ref: `refs/heads/${branch}`, sha } });
  await res.body?.cancel();
  return res.ok;
}

async function openRequest(app, branch, title, note) {
  const code = (s) => `\`${s.replace(/`/g, "'")}\``; // user text goes in code spans, so it cannot mention people or add markup
  const lines = [`- 올린 사람: ${code(note.login)}`, `- 문서명: ${code(note.title)}`, `- 저장 경로: ${code(note.path)}`];
  const pr = await app.json('POST', `${app.repo}/pulls`, {
    body: { title, head: branch, base: app.env.DOCS_BRANCH, body: lines.join('\n') },
  });
  return pr.html_url;
}
