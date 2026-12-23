// What a signed-in user can do with the documents repository. Every function takes the session
// {client, login} first. The rules here keep honest users from mistakes; a member with write access
// could still go around them on GitHub.

import { HwpxError, compareVersions, documentPath, parseInfo, readInfo, validate } from './hwpx.js';
import { ApiError, encodePath, toBase64 } from './github.js';
import { CANCELLED, RESERVED, appendRow, changeRow, nextNumber, parseCodes, parseLedger } from './ledger.js';

const LEDGER = 'numbers.csv';
const ATTEMPTS = 6;
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10); // Korean date

export const getCodes = async ({ client }) => parseCodes(await client.text('tools/hwpx_meta.py'));

const getRegister = async (client) => JSON.parse(await client.text('register.json'));

/** Upload requests, newest first. Requests from forks are ignored, because anyone can name a branch there. */
async function getUploads(client) {
  const found = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await client.json('GET', `${client.repo}/pulls?state=all&sort=created&direction=desc&per_page=100&page=${page}`);
    for (const pr of batch) {
      const m = /^upload\/(.+-\d{3})-(v\d+\.\d+)$/.exec(pr.head.ref);
      if (!m || pr.head.repo?.full_name !== pr.base.repo.full_name) continue;
      found.push({ docid: m[1], version: m[2], branch: pr.head.ref, number: pr.number, url: pr.html_url, open: pr.state === 'open', merged: !!pr.merged_at, sha: pr.head.sha, by: uploader(pr), on: pr.created_at });
    }
    if (batch.length < 100) break;
  }
  return found;
}

/** Who uploaded. A request made by the workflow for uploads names the person in its text; '' when it does not. */
const uploader = (pr) => (pr.user?.login !== 'github-actions[bot]' ? pr.user?.login ?? ''
  : /^- 올린 사람: `([A-Za-z0-9-]+)`\r?$/m.exec(pr.body ?? '')?.[1] ?? '');

// ---------------------------------------------------------------- numbers

function checkTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 100) throw new ApiError('문서명을 100자 안으로 적어 주세요', 'bad_title');
  // A cell that starts with one of these is run as a formula when the ledger is opened in a spreadsheet.
  if (/^[=+\-@]/.test(title) || /\p{Cc}/u.test(title)) throw new ApiError('문서명에 쓸 수 없는 문자가 있습니다', 'bad_title');
  return title;
}

/**
 * Changes the ledger. `decide` gets the current text and returns {answer} to stop, or
 * {answer, text, message} to write the new text. GitHub answers 409 when the file changed after
 * it was read; `decide` then runs again on the new text, so its checks always hold for what is written.
 */
async function changeLedger(client, decide) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 100 * attempt + Math.random() * 200));
    const { text, sha } = await client.textWithSha(LEDGER);
    const change = await decide(text);
    if (change.text === undefined) return change.answer;
    const res = await client.request('PUT', `${client.repo}/contents/${LEDGER}`, {
      allow: [409],
      body: { message: change.message, content: toBase64(new TextEncoder().encode(change.text)), sha, branch: client.config.branch },
    });
    await res.body?.cancel();
    if (res.ok) return change.answer;
  }
  throw new ApiError('여러 사람이 동시에 신청하고 있습니다. 잠시 뒤 다시 해 주세요', 'busy');
}

const registeredIds = async (client) => new Set((await getRegister(client)).map((d) => d.docid));

/**
 * Issues the next number at once. When the same type and organization already has numbers that
 * are reserved but not used, the first call lists them instead, so that a planned document does
 * not get a second number. The call with `confirmed` issues the number.
 */
export async function reserveNumber({ client, login }, input) {
  const { prefix, types, orgs } = await getCodes({ client });
  if (!Object.hasOwn(types, input?.type)) throw new ApiError('문서 유형을 골라 주세요', 'bad_type');
  if (!Object.hasOwn(orgs, input?.org)) throw new ApiError('기관을 골라 주세요', 'bad_org');
  const request = { title: checkTitle(input.title), org: input.org, requestedBy: login, requestedOn: today() };
  const series = `${prefix}-${input.type}-${input.org}`;
  const registered = await registeredIds(client);
  return changeLedger(client, (text) => {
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

/** Gives a planned number that has no requester yet to the client. */
export async function takeNumber({ client, login }, docid) {
  return changeLedger(client, async (text) => {
    const row = parseLedger(text).find((r) => r.docid === docid);
    if (!row) throw new ApiError('할당된 문서번호가 아닙니다', 'no_number');
    if (row.requestedBy) throw new ApiError('이미 신청자가 있는 번호입니다. 문서번호 받기를 다시 눌러 목록을 확인해 주세요', 'not_free');
    if (row.status !== RESERVED || (await registeredIds(client)).has(docid)) {
      throw new ApiError('이미 쓰였거나 취소된 번호입니다. 문서번호 받기를 다시 눌러 목록을 확인해 주세요', 'not_free');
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
export async function listMine({ client, login }) {
  const mine = (name) => name.toLowerCase() === login.toLowerCase();
  const [ledger, register, uploads] = await Promise.all([
    client.text(LEDGER).then(parseLedger),
    getRegister(client),
    getUploads(client),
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
  const rejected = docs.filter((d) => d.state === 'rejected');
  await Promise.all(rejected.map(async (d) => {
    const comments = await client.json('GET', `${client.repo}/issues/${d.pull}/comments?per_page=100`);
    d.reason = comments.filter((c) => isAdmin(client.config, c.user?.login)).at(-1)?.body ?? '';
  }));
  return docs.reverse();
}

export async function listRegister({ client }) {
  return (await getRegister(client)).map((d) => ({
    docid: d.docid, title: d.title, type: d.type_name, org: d.org_name, version: d.version,
    status: d.status_effective, updated: d.updated, registered: !!d.baselines?.length,
  }));
}

export const isAdmin = (config, login) => config.admins.some((name) => name.toLowerCase() === login?.toLowerCase());

// ---------------------------------------------------------------- downloads

export async function openTemplate({ client }, type) {
  const { prefix, types } = await getCodes({ client });
  if (!Object.hasOwn(types, type)) throw new ApiError('없는 문서 유형입니다', 'bad_type');
  const files = await client.json('GET', `${client.repo}/contents/templates`);
  const version = (f) => /_(v\d+\.\d+)\.hwpx$/.exec(f.name)?.[1] ?? 'v0.0';
  const file = files.filter((f) => f.name.startsWith(`${prefix}-${type}_`) && f.name.endsWith('.hwpx'))
    .sort((a, b) => compareVersions(version(b), version(a)))[0];
  if (!file) throw new ApiError('템플릿이 없습니다', 'no_template');
  return { name: file.name, bytes: await client.bytes(file.path) };
}

export async function openDocument({ client }, docid) {
  const entry = (await getRegister(client)).find((d) => d.docid === docid);
  if (!entry) throw new ApiError('문서 대장에 없는 문서입니다', 'no_document');
  return { name: entry.file.split('/').pop(), bytes: await client.bytes(entry.file) };
}

// ---------------------------------------------------------------- uploads

/** Checks an uploaded file and puts it in a pull request. */
export async function upload({ client, login }, docid, bytes) {
  if (bytes.length > client.config.maxUploadBytes) throw new ApiError(`파일은 ${Math.floor(client.config.maxUploadBytes / 1024 / 1024)}MB까지 올릴 수 있습니다`, 'too_large');
  const [ledger, register] = await Promise.all([client.text(LEDGER).then(parseLedger), getRegister(client)]);
  const row = ledger.find((r) => r.docid === docid);
  if (!row || row.status === CANCELLED) throw new ApiError('할당된 문서번호가 아닙니다', 'no_number');
  if (row.requestedBy.toLowerCase() !== login.toLowerCase() && !isAdmin(client.config, login)) {
    throw new ApiError('다른 사람이 할당받은 문서번호입니다', 'not_yours');
  }
  let info;
  try {
    info = parseInfo(await readInfo(bytes));
  } catch (e) {
    if (e instanceof HwpxError) throw new ApiError(e.message, 'bad_file');
    throw e;
  }
  const { errors, warnings } = validate(info, docid);
  const entry = register.find((d) => d.docid === docid);
  if (entry && compareVersions(info.version, entry.version) <= 0) {
    errors.push(`버전을 올려 주세요 (반영된 버전 ${entry.version}, 올린 파일 ${info.version})`);
  }
  if (info.title.length > 100 || /\p{Cc}/u.test(info.title)) errors.push('문서명은 100자 안에서 한 줄로 적어 주세요');
  if (errors.length) throw new ApiError(errors.join('\n'), 'bad_file');

  const path = entry?.file ?? documentPath(docid, info.title);
  const branch = `upload/${docid}-${info.version}`;
  const blob = await client.json('POST', `${client.repo}/git/blobs`, { body: { encoding: 'base64', content: toBase64(bytes) } });
  const commit = await makeCommit(client, `docs(upload): ${docid} ${info.version} (${login})`, { path, mode: '100644', type: 'blob', sha: blob.sha });
  const open = (await getUploads(client)).filter((u) => u.open && u.docid === docid);
  if (!(await createBranch(client, branch, commit))) {
    await client.json('PATCH', `${client.repo}/git/refs/heads/${encodePath(branch)}`, { body: { sha: commit, force: true } });
  }
  const url = open.find((u) => u.branch === branch)?.url
    ?? await openRequest(client, branch, `[문서 올리기] ${docid} ${info.version}`, { login, title: info.title, path });
  // A newer version replaces the one that is still waiting.
  for (const old of open.filter((u) => u.branch !== branch)) {
    await client.json('PATCH', `${client.repo}/pulls/${old.number}`, { body: { state: 'closed' } });
  }
  return { docid, version: info.version, url, warnings };
}

async function makeCommit(client, message, file) {
  const main = await client.json('GET', `${client.repo}/branches/${client.config.branch}`);
  const tree = await client.json('POST', `${client.repo}/git/trees`, { body: { base_tree: main.commit.commit.tree.sha, tree: [file] } });
  return (await client.json('POST', `${client.repo}/git/commits`, { body: { message, tree: tree.sha, parents: [main.commit.sha] } })).sha;
}

async function createBranch(client, branch, sha) {
  const res = await client.request('POST', `${client.repo}/git/refs`, { allow: [422], body: { ref: `refs/heads/${branch}`, sha } });
  await res.body?.cancel();
  return res.ok;
}

async function openRequest(client, branch, title, note) {
  const code = (s) => `\`${s.replace(/`/g, "'")}\``; // user text goes in code spans, so it cannot mention people or add markup
  const lines = [`- 올린 사람: ${code(note.login)}`, `- 문서명: ${code(note.title)}`, `- 저장 경로: ${code(note.path)}`];
  const pr = await client.json('POST', `${client.repo}/pulls`, {
    body: { title, head: branch, base: client.config.branch, body: lines.join('\n') },
  });
  return pr.html_url;
}

// ---------------------------------------------------------------- approval

function mustBeAdmin({ client, login }) {
  if (!isAdmin(client.config, login)) throw new ApiError('관리자만 할 수 있습니다', 'not_admin');
}

/** The uploads that wait for a decision, oldest first, with the file each one would change. */
export async function listWaiting(session) {
  mustBeAdmin(session);
  const { client } = session;
  const [ledger, register, uploads] = await Promise.all([client.text(LEDGER).then(parseLedger), getRegister(client), getUploads(client)]);
  return Promise.all(uploads.filter((u) => u.open).reverse().map(async (u) => {
    const files = await client.json('GET', `${client.repo}/pulls/${u.number}/files?per_page=100`);
    const row = ledger.find((r) => r.docid === u.docid);
    const single = files.length === 1 && files[0].filename.split('/').pop().startsWith(`${u.docid}_`) && files[0].filename.endsWith('.hwpx') && ['added', 'modified'].includes(files[0].status);
    return {
      docid: u.docid, version: u.version, number: u.number, url: u.url, sha: u.sha, by: u.by, on: u.on,
      title: row?.title ?? '', org: row?.org ?? '', current: register.find((d) => d.docid === u.docid)?.version ?? '',
      file: single ? files[0].filename : null, // null: more than this document would change
    };
  }));
}

export async function openWaiting({ client }, { file, sha }) {
  return { name: file.split('/').pop(), bytes: await client.bytes(file, sha) };
}

/** Merges an upload. Naming the sha makes GitHub refuse when a newer file came in after the list was read. */
export async function approve(session, { docid, version, number, sha }) {
  mustBeAdmin(session);
  const { client } = session;
  const res = await client.request('PUT', `${client.repo}/pulls/${number}/merge`, { body: { sha, merge_method: 'merge' }, allow: [405, 409] });
  if (res.status === 409) throw new ApiError('목록을 연 뒤에 파일이 바뀌었습니다. 화면을 새로 고쳐 다시 확인해 주세요', 'changed');
  if (!res.ok) throw new ApiError(`${docid} ${version}을 반영할 수 없는 상태입니다. GitHub에서 확인해 주세요`, 'not_mergeable');
}

/** Leaves the reason as a comment, which the author sees under 내 문서, and closes the request. */
export async function reject(session, { number }, reason) {
  mustBeAdmin(session);
  const { client } = session;
  const text = reason.trim();
  if (!text) throw new ApiError('반려 사유를 적어 주세요', 'no_reason');
  await client.request('POST', `${client.repo}/issues/${number}/comments`, { body: { body: text } });
  await client.request('PATCH', `${client.repo}/pulls/${number}`, { body: { state: 'closed' } });
}
