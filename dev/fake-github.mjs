// An in-memory stand-in for the parts of GitHub's API that the page uses: fine-grained tokens with
// their repositories and permissions, one repository with git objects, and pull requests.
import { createHash, randomBytes } from 'node:crypto';
import { CODES, LEDGER, REGISTER, makeHwpx } from './fixtures.mjs';

const sha1 = (data) => createHash('sha1').update(data).digest('hex');
const id = () => randomBytes(12).toString('hex');
const reply = (status, body) => (body === undefined ? new Response(null, { status }) : Response.json(body, { status }));

export class FakeGitHub {
  constructor({ repo = 'demo/docs' } = {}) {
    Object.assign(this, { repo, private: true, log: [] });
    // An account that is missing here is not in the organization.
    this.members = { member: 'write', other: 'write', boss: 'write', reader: 'read' };
    const all = { contents: 'write', pulls: 'write' };
    this.tokens = new Map([
      ['github_pat_member', { login: 'member', repos: [repo], can: all, note: 'an author' }],
      ['github_pat_other', { login: 'other', repos: [repo], can: all, note: 'another author' }],
      ['github_pat_boss', { login: 'boss', repos: [repo], can: all, note: 'the administrator' }],
      ['github_pat_wide', { login: 'member', repos: [repo, 'demo/secret'], can: all, note: 'opens another private repository too' }],
      ['github_pat_elsewhere', { login: 'member', repos: ['demo/secret'], can: all, note: 'the wrong repository was chosen' }],
      ['github_pat_readonly', { login: 'member', repos: [repo], can: { contents: 'read', pulls: 'write' }, note: 'no write permission for contents' }],
      ['github_pat_nopulls', { login: 'member', repos: [repo], can: { contents: 'write', pulls: 'read' }, note: 'no write permission for pull requests' }],
      ['github_pat_pending', { login: 'member', repos: [], can: all, note: 'waits for approval, or no invitation accepted' }],
      ['github_pat_expired', { login: 'member', repos: [repo], can: all, expired: true, note: 'expired' }],
    ]);
    this.blobs = new Map(); this.trees = new Map(); this.commits = new Map(); this.refs = new Map();
    this.pulls = []; this.comments = new Map();
    this.beforeWrite = null; // test hook, called before a contents write is checked
  }

  static async create(options = {}) {
    const gh = new FakeGitHub(options);
    const files = {
      'numbers.csv': LEDGER, 'register.json': REGISTER, 'tools/hwpx_meta.py': CODES,
      'aaa/DEMO-AAA-ORGA-001_첫문서.hwpx': await makeHwpx({ 문서번호: 'DEMO-AAA-ORGA-001', 문서명: '첫 문서', '버전 / 상태': 'v0.9 / 작성중' }),
    };
    for (const t of ['AAA', 'BBB', 'CCC']) files[`templates/DEMO-${t}_시험_템플릿_v0.1.hwpx`] = await makeHwpx({ 문서번호: `DEMO-${t}-ORGA-nnn` });
    gh.refs.set('heads/main', gh.commit(gh.tree(null, Object.entries(files).map(([path, c]) => ({ path, sha: gh.blob(Buffer.from(c)) }))), [], 'start'));
    return gh;
  }

  blob(data) { const sha = sha1(data); this.blobs.set(sha, data); return sha; }
  tree(base, changes) {
    const files = new Map(base ? this.trees.get(base) : []);
    for (const c of changes) files.set(c.path, c.sha ?? this.blob(Buffer.from(c.content)));
    const sha = sha1(JSON.stringify([...files]));
    this.trees.set(sha, files);
    return sha;
  }
  commit(tree, parents, message) { const sha = id(); this.commits.set(sha, { tree, parents, message }); return sha; }
  files(ref) { return this.trees.get(this.commits.get(this.refs.get(`heads/${ref}`)).tree); }
  read(path, ref = 'main') { return this.blobs.get(this.files(ref).get(path)); }

  /** Answers a browser on another site, as GitHub does. */
  async answer(request) {
    const res = request.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await this.handle(request);
    res.headers.set('Access-Control-Allow-Origin', '*');
    res.headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE');
    res.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-GitHub-Api-Version');
    return res;
  }

  async handle(request) {
    const url = new URL(request.url);
    const text = request.body ? await request.text() : '';
    const body = text ? JSON.parse(text) : null;
    this.log.push(`${request.method} ${url.pathname}`);
    const who = this.tokens.get((request.headers.get('Authorization') ?? '').replace('Bearer ', ''));
    if (!who || who.expired) return reply(401, { message: 'Bad credentials' });
    if (url.pathname === '/user') return reply(200, { login: who.login });
    if (url.pathname === '/user/repos') {
      const repos = who.repos.map((r) => ({ full_name: r, private: !r.endsWith('-public'), owner: { login: r.split('/')[0] } }));
      return reply(200, repos.filter((r) => r.private || url.searchParams.get('visibility') !== 'private'));
    }
    const prefix = `/repos/${this.repo}`;
    if (!this.members[who.login] || !who.repos.includes(this.repo) || !(url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) return reply(404, { message: 'Not Found' });
    const path = decodeURIComponent(url.pathname.slice(prefix.length + 1));
    const needs = /^(pulls|issues)\b/.test(path) && !path.endsWith('/merge') ? 'pulls' : 'contents';
    if (request.method !== 'GET' && (who.can[needs] !== 'write' || this.members[who.login] !== 'write')) return reply(403, { message: 'Resource not accessible by personal access token' });
    return this.repository(request, url, path, body, who);
  }

  async repository(request, url, path, body, who) {
    const { method } = request;
    if (!path) return reply(200, { full_name: this.repo, private: this.private });
    let m;
    if ((m = /^contents\/(.+)$/.exec(path))) return this.contents(request, m[1], body, url.searchParams.get('ref'));
    if (path === 'git/blobs') return reply(201, { sha: this.blob(Buffer.from(body.content, body.encoding)) });
    if (path === 'git/trees') return reply(201, { sha: this.tree(body.base_tree, body.tree) });
    if (path === 'git/commits') return reply(201, { sha: this.commit(body.tree, body.parents, body.message) });
    if ((m = /^branches\/(.+)$/.exec(path))) {
      const sha = this.refs.get(`heads/${m[1]}`);
      return reply(200, { name: m[1], commit: { sha, commit: { tree: { sha: this.commits.get(sha).tree } } } });
    }
    if (['git/refs', 'pulls'].includes(path) && method === 'POST' && !Object.keys(body).length) return reply(422, { message: 'Invalid request' });
    if (path === 'git/refs') {
      const name = body.ref.replace(/^refs\//, '');
      if (this.refs.has(name)) return reply(422, { message: 'Reference already exists' });
      this.refs.set(name, body.sha);
      return reply(201, {});
    }
    if ((m = /^git\/refs\/(.+)$/.exec(path)) && method === 'PATCH') { this.refs.set(m[1], body.sha); return reply(200, {}); }
    if ((m = /^pulls\/(\d+)\/(files|merge)$/.exec(path))) return m[2] === 'files' ? reply(200, this.changed(this.pulls[m[1] - 1])) : this.merge(this.pulls[m[1] - 1], body);
    if (path === 'pulls' && method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? 1);
      return reply(200, [...this.pulls].reverse().slice((page - 1) * 100, page * 100).map((pr) => ({ ...pr, head: { ...pr.head, sha: this.refs.get(`heads/${pr.head.ref}`) } })));
    }
    if (path === 'pulls') return reply(201, this.openPull({ ...body, by: who.login }));
    if ((m = /^pulls\/(\d+)$/.exec(path)) && method === 'PATCH') { Object.assign(this.pulls[m[1] - 1], body); return reply(200, {}); }
    if ((m = /^issues\/(\d+)\/comments$/.exec(path)) && method === 'POST') {
      this.comments.set(Number(m[1]), [...(this.comments.get(Number(m[1])) ?? []), { user: { login: who.login }, body: body.body }]);
      return reply(201, {});
    }
    if ((m = /^issues\/(\d+)\/comments$/.exec(path))) return reply(200, this.comments.get(Number(m[1])) ?? []);
    return reply(404, { message: `not in the fake: ${method} ${path}` });
  }

  openPull({ title, head, base, body, by = 'member' }, from = this.repo) {
    const number = this.pulls.length + 1;
    const pr = {
      number, title, body, state: 'open', merged_at: null, created_at: new Date().toISOString(), user: { login: by }, html_url: `https://github.example/${this.repo}/pull/${number}`,
      head: { ref: head, repo: { full_name: from } }, base: { ref: base, repo: { full_name: this.repo } },
    };
    this.pulls.push(pr);
    return pr;
  }

  changed(pr) {
    const [main, branch] = [this.files(pr.base.ref), this.files(pr.head.ref)];
    return [...branch].filter(([path, sha]) => main.get(path) !== sha).map(([filename]) => ({ filename, status: main.has(filename) ? 'modified' : 'added' }));
  }

  merge(pr, { sha }) {
    if (pr.state !== 'open') return reply(405, { message: 'Pull Request is not mergeable' });
    if (this.refs.get(`heads/${pr.head.ref}`) !== sha) return reply(409, { message: 'Head branch was modified' });
    const parent = this.refs.get('heads/main');
    const changes = this.changed(pr).map(({ filename }) => ({ path: filename, sha: this.files(pr.head.ref).get(filename) }));
    this.refs.set('heads/main', this.commit(this.tree(this.commits.get(parent).tree, changes), [parent, sha], pr.title));
    Object.assign(pr, { state: 'closed', merged_at: new Date().toISOString() });
    return reply(200, { merged: true });
  }

  async contents(request, path, body, ref) {
    const files = this.commits.has(ref) ? this.trees.get(this.commits.get(ref).tree) : this.files('main');
    if (request.method === 'PUT') {
      await this.beforeWrite?.();
      if (this.files('main').get(path) !== body.sha) return reply(409, { message: 'does not match' });
      const parent = this.refs.get('heads/main');
      this.refs.set('heads/main', this.commit(this.tree(this.commits.get(parent).tree, [{ path, sha: this.blob(Buffer.from(body.content, 'base64')) }]), [parent], body.message));
      return reply(200, {});
    }
    if (files.has(path)) {
      const data = this.blobs.get(files.get(path));
      if (request.headers.get('Accept').includes('raw')) return new Response(data);
      return reply(200, { sha: files.get(path), content: data.toString('base64').replace(/.{60}/g, '$&\n') });
    }
    const inside = [...files.keys()].filter((f) => f.startsWith(`${path}/`));
    return inside.length ? reply(200, inside.map((f) => ({ name: f.split('/').pop(), path: f }))) : reply(404, { message: 'Not Found' });
  }
}
