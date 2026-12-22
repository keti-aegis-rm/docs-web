// The page. Text from people is only ever set as text, never as HTML.

import { PARTNERS, PROJECT } from './about.js';
import { call, finishLogin, getFile, getJson, signedIn, signOut, startLogin } from './api.js';
import { HwpxError, documentPath, parseInfo, readInfo, stamp, templateValues, validate } from './lib/hwpx.js';

const main = document.getElementById('main');
const AUTHOR = 'docs-web.author';
const SCOPES = ['AEGIS-RM', '공개'];
const STATES = {
  reserved: '할당됨', waiting: '승인 대기', rejected: '반려', accepted: '반영됨', registered: '공식 등록',
  cancelled: '취소됨',
};
let me = null;

/** Makes an element. Strings become text nodes, "on..." properties become listeners. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

let body = null; // the part of the page below the title

/** Shows a title and an empty page below it. */
function frame(title, lead) {
  body = el('div', { className: 'body' });
  main.replaceChildren(el('div', { className: 'head' }, el('h2', {}, title), lead && el('p', {}, lead)), body);
}

function show(...nodes) {
  if (!body) frame('문서 관리');
  body.replaceChildren(...nodes.filter(Boolean));
}
const message = (text = '', kind = '') => el('p', { className: `message ${kind}`, role: kind === 'bad' ? 'alert' : 'status' }, text);

/** Runs a task for a button: blocks a second click and puts any error in the message line. */
async function run(button, note, task) {
  button.disabled = true;
  note.className = 'message';
  note.textContent = '처리하고 있습니다';
  try {
    note.textContent = (await task()) ?? '';
    note.classList.add('ok');
  } catch (e) {
    if (e.code === 'signed_out' || e.code === 'no_access') return showLogin(e.message);
    if (!e.code && !(e instanceof HwpxError)) console.error(e);
    note.textContent = e.message;
    note.classList.add('bad');
  } finally {
    button.disabled = false;
  }
}

function save(name, bytes) {
  const link = el('a', { href: URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
const options = (entries, first) => [first && el('option', { value: '' }, first), ...entries.map(([v, t]) => el('option', { value: v }, t))];

async function downloadStamped({ docid, title, org, author, scope }) {
  const { bytes } = await getFile(`/api/templates/${docid.split('-')[1]}`);
  const filled = await stamp(bytes, templateValues({ docid, title, orgName: me.orgs[org], author, scope, date: today() }));
  save(documentPath(docid, title).split('/')[1], filled.bytes);
  return '템플릿을 내려받았습니다';
}

// ---------------------------------------------------------------- views

function showLogin(error) {
  me = null;
  document.getElementById('nav').hidden = document.getElementById('account').hidden = true;
  body = null;
  main.replaceChildren(el('div', { className: 'login' },
    el('div', {},
      el('h2', {}, 'AEGIS-RM 문서함'),
      el('p', {}, '문서 저장소에 접근할 수 있는 GitHub 계정으로 로그인해 주세요. 번호가 적힌 템플릿을 받아 작성하고, 올린 문서는 관리자가 승인합니다.'),
      el('button', { onclick: startLogin }, 'GitHub로 로그인'),
      error ? message(error, 'bad') : null),
    el('img', { src: 'sheet.svg', alt: '' })),
  el('div', { className: 'about' }, ...about()));
}

/** The project introduction and the participating organizations. */
function about() {
  return [
    el('section', { className: 'intro' },
      el('div', {},
        el('img', { className: 'wordmark', src: 'logos/aegis-rm.png', alt: 'AEGIS-RM' }),
        el('h3', {}, PROJECT.name),
        el('p', {}, PROJECT.text),
        el('dl', { className: 'facts' }, PROJECT.facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]))),
      el('dl', { className: 'fields' }, PROJECT.fields.map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v))))),
    el('section', {}, el('h3', {}, '참여기관'),
      el('ul', { className: 'partners' }, PARTNERS.map((p) => el('li', {}, el('a', { href: p.url, target: '_blank', rel: 'noopener' },
        el('div', {}, p.logo && el('img', { src: `logos/${p.logo}`, alt: p.emblem ? '' : p.name }), (p.emblem || !p.logo) && el('b', {}, p.name)), el('span', {}, p.role)))))),
  ];
}

const aboutView = () => show(el('div', { className: 'panel about' }, ...about()));

function newView() {
  const type = el('select', { required: true }, options(Object.entries(me.types).map(([k, v]) => [k, `${v} (${k})`]), '골라 주세요'));
  const org = el('select', { required: true }, options(Object.entries(me.orgs), '골라 주세요'));
  const title = el('input', { required: true, maxLength: 100, autocomplete: 'off' });
  const scope = el('select', {}, options([['AEGIS-RM', 'AEGIS-RM (참여기관 한정)'], ['공개', '공개 (외부 공개 가능)']]));
  const author = el('input', { required: true, maxLength: 50, autocomplete: 'name', value: localStorage.getItem(AUTHOR) ?? '' });
  const note = message();
  const button = el('button', {}, '문서번호 받기');
  const result = el('div');

  const request = (from, confirmed) => run(from, note, async () => {
    localStorage.setItem(AUTHOR, author.value.trim());
    const res = await call('POST', '/api/numbers', JSON.stringify({ type: type.value, org: org.value, title: title.value, confirmed }));
    const answer = await res.json();
    if (!answer.reserved) return showNumber(answer);
    showReserved(answer.reserved);
    return '아직 번호를 할당하지 않았습니다. 위의 목록을 확인해 주세요';
  });

  const showNumber = (answer) => {
    const made = { ...answer, author: author.value.trim(), scope: scope.value };
    title.value = '';
    const done = message();
    const get = el('button', { onclick: () => run(get, done, () => downloadStamped(made)) }, '번호가 적힌 템플릿 내려받기');
    result.replaceChildren(el('div', { className: 'panel issued' },
      el('div', { className: 'number' }, made.docid), el('div', { className: 'name' }, made.title), el('div', { className: 'actions' }, get), done));
    result.scrollIntoView({ block: 'nearest' });
    return '문서번호를 할당했습니다';
  };

  const showReserved = (rows) => {
    const more = el('button', { type: 'button', onclick: () => request(more, true) }, '새 번호 받기');
    result.replaceChildren(el('div', { className: 'panel' },
      el('p', { className: 'first' }, '같은 유형과 기관에 할당만 되고 아직 쓰지 않은 번호가 있습니다. 쓰려는 문서가 이 가운데 있으면 새 번호를 받지 마세요. 신청자가 없는 번호는 여기서 가져갈 수 있고, 본인 번호는 내 문서에 있습니다.'),
      el('ul', { className: 'reserved' }, rows.map((r) => el('li', {},
        el('div', {}, el('div', { className: 'name' }, r.title), el('div', { className: 'id' }, r.docid)),
        r.requestedBy ? el('span', { className: 'hint' }, `신청자 ${r.requestedBy}`) : el('button', { type: 'button', className: 'quiet', ariaLabel: `${r.docid} 이 번호 쓰기`, onclick: () => confirmTake(r, rows) }, '이 번호 쓰기')))),
      el('div', { className: 'actions' }, more)));
    result.scrollIntoView({ block: 'nearest' });
  };

  const confirmTake = (row, rows) => {
    note.textContent = '';
    const take = el('button', { type: 'button', onclick: () => run(take, note, async () => {
      try {
        return showNumber(await (await call('POST', `/api/numbers/${row.docid}`)).json());
      } catch (e) {
        if (e.code === 'not_free') result.replaceChildren(); // the list on screen is out of date
        throw e;
      }
    }) }, '이 번호로 받기');
    result.replaceChildren(el('div', { className: 'panel' },
      el('p', { className: 'first' }, '이 예정 번호를 본인 번호로 받을까요? 잘못 가져간 번호는 관리자만 되돌릴 수 있습니다.'),
      el('div', { className: 'number' }, row.docid),
      el('dl', { className: 'facts' }, el('dt', {}, '기관'), el('dd', {}, me.orgs[org.value]), el('dt', {}, '문서명'), el('dd', {}, row.title)),
      el('div', { className: 'actions' }, take, el('button', { type: 'button', className: 'quiet', onclick: () => showReserved(rows) }, '목록으로'))));
    take.focus();
  };
  const submit = (event) => {
    event.preventDefault();
    request(button, false);
  };
  // A list or number on screen belongs to the values it was made for.
  for (const field of [type, org]) field.addEventListener('change', () => result.replaceChildren());

  const blankNote = message();
  const blanks = Object.entries(me.types).map(([k, v]) => {
    const b = el('button', { className: 'quiet', onclick: () => run(b, blankNote, async () => {
      const f = await getFile(`/api/templates/${k}`);
      save(f.name, f.bytes);
      return '템플릿을 내려받았습니다';
    }) }, v);
    return el('li', {}, b);
  });

  const steps = [
    ['번호 받기', '유형과 기관을 고르면 바로 할당됩니다.'],
    ['템플릿에 작성하기', '번호가 적힌 hwpx를 받아 한글에서 씁니다.'],
    ['내 문서에서 올리기', '관리자가 승인하면 문서 대장에 반영됩니다.'],
  ];

  show(el('div', { className: 'columns' },
    el('div', {}, result,
      el('div', { className: 'panel' }, el('form', { onsubmit: submit },
        el('div', { className: 'pair' }, el('label', {}, '문서 유형', type), el('label', {}, '기관', org)),
        el('label', {}, '문서명', title),
        el('div', { className: 'pair' },
          el('label', {}, '작성자', author, el('span', { className: 'hint' }, '템플릿의 작성 칸에 적힙니다. 서버로 보내지 않습니다.')),
          el('label', {}, '배포 범위', scope)),
        el('div', {}, button)), note)),
    el('aside', {},
      el('section', { className: 'panel' }, el('h3', {}, '진행 순서'),
        el('ol', { className: 'steps' }, steps.map(([name, text]) => el('li', {}, el('b', {}, name), el('span', {}, text))))),
      el('details', { className: 'panel' }, el('summary', {}, '번호 없이 빈 템플릿만 받기'), el('ul', { className: 'templates' }, blanks), blankNote))));
}

async function mineView() {
  const docs = await getJson('/api/documents');
  if (location.hash !== '#mine') return;
  show(
    el('p', { className: 'warning' }, '제조 데이터, 개인정보, 계정 정보가 든 파일은 올리지 마세요. 반려된 파일도 저장소를 읽는 사람에게 보입니다.'),
    ...(docs.length ? docs.map(docCard) : [el('div', { className: 'panel' }, '할당받은 문서번호가 없습니다. ', el('a', { href: '#new' }, '새 문서'), '에서 번호를 받아 주세요.')]),
  );
}

/** How far a document has come: number, review, accepted, registered. */
function track(state) {
  const at = { reserved: 0, waiting: 1, rejected: 1, accepted: 2, registered: 3 }[state];
  const names = ['할당', state === 'rejected' ? '반려' : '승인 대기', '반영', '공식 등록'];
  return el('ol', { className: `track ${state}`, ariaLabel: '진행 단계' }, names.map((name, i) => el('li', {
    className: i < at ? 'done' : i === at ? 'now' : '', ...(i === at && { 'aria-current': 'step' }),
  }, name)));
}

function docCard(doc) {
  const note = message();
  const numbered = doc.state !== 'cancelled';
  const parts = [
    el('div', { className: 'top' },
      el('div', {}, el('div', { className: 'name' }, doc.title), el('div', { className: 'id' }, doc.docid)),
      el('span', { className: `state ${doc.state}` }, STATES[doc.state], doc.version ? ` ${doc.version}` : '')),
    numbered && track(doc.state),
  ];
  if (doc.reason !== undefined) parts.push(message(`반려 사유: ${doc.reason || '적힌 사유가 없습니다. 관리자에게 확인해 주세요'}`, 'bad'));
  if (doc.url) parts.push(el('a', { href: doc.url, target: '_blank', rel: 'noopener' }, 'GitHub에서 보기'));
  if (numbered) {
    const zone = dropZone(doc, note);
    parts.push(['reserved', 'rejected'].includes(doc.state) ? zone : el('details', {}, el('summary', {}, '고친 파일 올리기'), zone));
  }
  if (doc.state === 'reserved') parts.push(templateForm(doc));
  return el('section', { className: 'panel doc' }, ...parts, note);
}

function templateForm(doc) {
  const author = el('input', { required: true, maxLength: 50, value: localStorage.getItem(AUTHOR) ?? '' });
  const scope = el('select', {}, options(SCOPES.map((s) => [s, s])));
  const note = message();
  const button = el('button', { className: 'quiet' }, '템플릿 내려받기');
  const submit = (event) => {
    event.preventDefault();
    run(button, note, () => {
      localStorage.setItem(AUTHOR, author.value.trim());
      return downloadStamped({ ...doc, author: author.value.trim(), scope: scope.value });
    });
  };
  return el('details', {}, el('summary', {}, '번호가 적힌 템플릿 받기'),
    el('form', { onsubmit: submit }, el('div', { className: 'pair' }, el('label', {}, '작성자', author), el('label', {}, '배포 범위', scope)), el('div', {}, button)), note);
}

function dropZone(doc, note) {
  const input = el('input', { type: 'file', accept: '.hwpx', onchange: () => input.files[0] && send(input.files[0]) });
  const zone = el('label', {
    className: 'drop',
    ondragover: (e) => { e.preventDefault(); zone.classList.add('over'); },
    ondragleave: () => zone.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); zone.classList.remove('over'); if (e.dataTransfer.files[0] && !input.disabled) send(e.dataTransfer.files[0]); },
  }, doc.state === 'reserved' ? '작성한 hwpx를 끌어다 놓거나 눌러서 고르기' : '고친 hwpx를 끌어다 놓거나 눌러서 고르기', input);
  const send = (file) => run(input, note, async () => {
    if (!/\.hwpx$/i.test(file.name)) throw new HwpxError('hwpx 파일만 받습니다. hwp는 한글에서 "다른 이름으로 저장"으로 hwpx로 바꿔 주세요');
    if (file.size > me.maxUploadBytes) throw new HwpxError(`파일은 ${Math.floor(me.maxUploadBytes / 1024 / 1024)}MB까지 올릴 수 있습니다`);
    const { errors } = validate(parseInfo(await readInfo(new Uint8Array(await file.arrayBuffer()))), doc.docid);
    if (errors.length) throw new HwpxError(errors.join('\n'));
    const done = await (await call('PUT', `/api/documents/${doc.docid}`, file)).json();
    zone.closest('.doc').replaceWith(docCard({ ...doc, state: 'waiting', version: done.version, url: done.url, reason: undefined, uploaded: done.warnings }));
  }).finally(() => { input.value = ''; });
  if (doc.uploaded) {
    note.className = 'message ok';
    note.textContent = ['올렸습니다. 관리자가 승인하면 반영됩니다.', ...doc.uploaded].join('\n');
  }
  return zone;
}

async function registerView() {
  const docs = await getJson('/api/register');
  if (location.hash !== '#register') return;
  const note = message();
  const rows = el('tbody');
  const count = el('span', { className: 'hint', role: 'status' });
  const search = el('input', { type: 'search', placeholder: '문서번호, 문서명, 기관으로 찾기', ariaLabel: '문서 찾기', oninput: () => fill() });
  const fill = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = docs.filter((d) => words.every((w) => `${d.docid} ${d.title} ${d.type} ${d.org}`.toLowerCase().includes(w)));
    count.textContent = `${hits.length}건`;
    rows.replaceChildren(...(hits.length ? hits.map(row) : [el('tr', {}, el('td', { colSpan: 6 }, '찾는 문서가 없습니다'))]));
  };
  const row = (d) => {
    const get = el('button', { className: 'quiet', ariaLabel: `${d.docid} 내려받기`, onclick: () => run(get, note, async () => {
      const f = await getFile(`/api/documents/${d.docid}`);
      save(f.name, f.bytes);
      return `${d.docid} 파일을 내려받았습니다`;
    }) }, '내려받기');
    return el('tr', {},
      el('td', {}, el('div', { className: 'name' }, d.title), el('div', { className: 'id' }, d.docid)),
      el('td', { 'data-label': '기관' }, d.org),
      el('td', { className: 'fixed', 'data-label': '버전' }, d.version),
      el('td', { className: 'fixed', 'data-label': '상태' }, el('span', { className: `state ${d.registered ? 'registered' : ''}` }, d.registered ? '공식 등록' : d.status)),
      el('td', { className: 'fixed', 'data-label': '갱신일' }, d.updated), el('td', { className: 'fixed' }, get));
  };
  fill();
  show(el('div', { className: 'panel' }, el('div', { className: 'find' }, search, count), note, el('div', { className: 'table' }, el('table', {},
    el('thead', {}, el('tr', {}, ['문서', '기관', '버전', '상태', '갱신일', ''].map((h) => el('th', {}, h)))), rows))));
}

// ---------------------------------------------------------------- start

const VIEWS = {
  '#new': [newView, '새 문서', '문서번호를 받고, 번호가 적힌 템플릿을 내려받습니다.'],
  '#mine': [mineView, '내 문서', '받은 번호로 문서를 올리고 승인 상태를 확인합니다.'],
  '#register': [registerView, '문서 대장', '승인되어 저장소에 반영된 문서입니다.'],
  '#about': [aboutView, '과제 안내', 'AEGIS-RM이 하는 일과 참여기관입니다.'],
};

async function render() {
  if (!me) return;
  if (!VIEWS[location.hash]) history.replaceState(null, '', '#new');
  for (const a of document.querySelectorAll('#nav a')) {
    if (a.hash === location.hash) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const [view, title, lead] = VIEWS[location.hash];
  frame(title, lead);
  show(el('div', { className: 'panel' }, '불러오고 있습니다'));
  await guard(view);
}

async function guard(task) {
  try {
    await task();
  } catch (e) {
    if (!e.code) console.error(e);
    if (!signedIn()) return showLogin(e.message);
    show(el('div', { className: 'panel' }, message(e.message, 'bad'), el('div', { className: 'actions' }, el('button', { className: 'quiet', onclick: () => location.reload() }, '다시 시도'))));
  }
}

window.addEventListener('hashchange', render);
document.getElementById('logout').addEventListener('click', async () => {
  await signOut();
  showLogin();
});

await guard(async () => {
  await finishLogin();
  if (!signedIn()) return showLogin();
  me = await getJson('/api/me');
  document.getElementById('login').textContent = me.login;
  document.getElementById('nav').hidden = document.getElementById('account').hidden = false;
  await render();
});
