// An in-memory stand-in for the parts of GitHub that the function uses: sign-in with PKCE,
// permissions of user and app tokens, one repository with git objects, and pull requests.
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { CODES, LEDGER, REGISTER, makeHwpx } from './fixtures.mjs';

const sha1 = (data) => createHash('sha1').update(data).digest('hex');
const id = () => randomBytes(12).toString('hex');
const reply = (status, body) => (body === undefined ? new Response(null, { status }) : Response.json(body, { status }));

export class FakeGitHub {
  constructor({ repo = 'demo/docs', app }) {
    Object.assign(this, { repo, app, private: true, codes: new Map(), tokens: new Map(), log: [] });
    // read: may read the repository, no write access. An account that is missing here has no access.
    this.members = { member: 'read', other: 'read', boss: 'write' };
    this.blobs = new Map(); this.trees = new Map(); this.commits = new Map(); this.refs = new Map();
    this.pulls = []; this.comments = new Map();
    this.beforeWrite = null; // test hook, called before a contents write is checked
  }

  static async create(options) {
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

  /** Answers a request to github.com or api.github.com. */
  async handle(request) {
    const url = new URL(request.url);
    const text = request.body ? await request.text() : '';
    const body = text ? JSON.parse(text) : null;
    this.log.push(`${request.method} ${url.pathname}`);
    const auth = request.headers.get('Authorization') ?? '';
    if (url.pathname === '/login/oauth/authorize') return this.authorize(url);
    if (url.pathname === '/login/oauth/access_token') return this.exchange(body);
    if (url.pathname === `/applications/${this.app.clientId}/token`) {
      if (auth !== `Basic ${btoa(`${this.app.clientId}:${this.app.clientSecret}`)}`) return reply(401, {});
      this.tokens.delete(body.access_token);
      return reply(204);
    }
    if (url.pathname === `/app/installations/${this.app.installationId}/access_tokens`) return this.installationToken(auth);
    const who = this.tokens.get(auth.replace('Bearer ', ''));
    if (!who) return reply(401, { message: 'Bad credentials' });
    if (url.pathname === '/user') return reply(200, { login: who.login });
    const access = who.app ? 'write' : this.members[who.login];
    const prefix = `/repos/${this.repo}`;
    if (!access || !(url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) return reply(404, { message: 'Not Found' });
    if (request.method !== 'GET' && access !== 'write') return reply(403, { message: 'Resource not accessible' });
    return this.repository(request, url, decodeURIComponent(url.pathname.slice(prefix.length + 1)), body);
  }

  /** The sign-in page. `as` stands for the account that is signed in to GitHub in the browser. */
  authorize(url) {
    const q = url.searchParams;
    if (!q.get('as')) {
      const links = [...Object.keys(this.members), 'stranger'].map((n) => {
        q.set('as', n);
        return `<li><a href="?${q.toString().replace(/&/g, '&amp;')}">${n}</a></li>`;
      });
      return new Response(`<!DOCTYPE html><meta charset="utf-8"><title>Fake GitHub</title><h1>Fake GitHub sign-in</h1><ul>${links.join('')}</ul>`, { headers: { 'Content-Type': 'text/html' } });
    }
    const code = id();
    this.codes.set(code, { login: q.get('as'), challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
    const to = new URL(q.get('redirect_uri'));
    to.searchParams.set('code', code);
    to.searchParams.set('state', q.get('state'));
    return new Response(null, { status: 302, headers: { Location: to.href } });
  }

  exchange(b) {
    const kept = this.codes.get(b.code);
    this.codes.delete(b.code);
    const challenge = createHash('sha256').update(b.code_verifier ?? '').digest('base64url');
    if (!kept || kept.challenge !== challenge || kept.redirect !== b.redirect_uri || b.client_id !== this.app.clientId || b.client_secret !== this.app.clientSecret) {
      return reply(200, { error: 'bad_verification_code' });
    }
    const token = `ghu_${id()}`;
    this.tokens.set(token, { login: kept.login });
    return reply(200, { access_token: token, expires_in: 28800 });
  }

  installationToken(auth) {
    const [head, claims, signature] = auth.replace('Bearer ', '').split('.');
    const ok = signature && verify('sha256', Buffer.from(`${head}.${claims}`), createPublicKey(this.app.publicKey), Buffer.from(signature, 'base64url'));
    if (!ok || JSON.parse(Buffer.from(claims, 'base64url')).iss !== this.app.clientId) return reply(401, { message: 'bad JWT' });
    const token = `ghs_${id()}`;
    this.tokens.set(token, { login: 'demo-app[bot]', app: true });
    return reply(201, { token, expires_at: new Date(Date.now() + 3600_000).toISOString() });
  }

  async repository(request, url, path, body) {
    const { method } = request;
    if (!path) return reply(200, { full_name: this.repo, private: this.private });
    let m;
    if ((m = /^contents\/(.+)$/.exec(path))) return this.contents(request, m[1], body);
    if (path === 'git/blobs') return reply(201, { sha: this.blob(Buffer.from(body.content, body.encoding)) });
    if (path === 'git/trees') return reply(201, { sha: this.tree(body.base_tree, body.tree) });
    if (path === 'git/commits') return reply(201, { sha: this.commit(body.tree, body.parents, body.message) });
    if ((m = /^branches\/(.+)$/.exec(path))) {
      const sha = this.refs.get(`heads/${m[1]}`);
      return reply(200, { name: m[1], commit: { sha, commit: { tree: { sha: this.commits.get(sha).tree } } } });
    }
    if (path === 'git/refs') {
      const name = body.ref.replace(/^refs\//, '');
      if (this.refs.has(name)) return reply(422, { message: 'Reference already exists' });
      this.refs.set(name, body.sha);
      return reply(201, {});
    }
    if ((m = /^git\/refs\/(.+)$/.exec(path)) && method === 'PATCH') { this.refs.set(m[1], body.sha); return reply(200, {}); }
    if (path === 'pulls' && method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? 1);
      return reply(200, [...this.pulls].reverse().slice((page - 1) * 100, page * 100));
    }
    if (path === 'pulls') return reply(201, this.openPull(body));
    if ((m = /^pulls\/(\d+)$/.exec(path)) && method === 'PATCH') { Object.assign(this.pulls[m[1] - 1], body); return reply(200, {}); }
    if ((m = /^issues\/(\d+)\/comments$/.exec(path))) return reply(200, this.comments.get(Number(m[1])) ?? []);
    return reply(404, { message: `not in the fake: ${method} ${path}` });
  }

  openPull({ title, head, base, body }, from = this.repo) {
    const number = this.pulls.length + 1;
    const pr = {
      number, title, body, state: 'open', merged_at: null, html_url: `https://github.example/${this.repo}/pull/${number}`,
      head: { ref: head, repo: { full_name: from } }, base: { ref: base, repo: { full_name: this.repo } },
    };
    this.pulls.push(pr);
    return pr;
  }

  async contents(request, path, body) {
    const files = this.files('main');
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
