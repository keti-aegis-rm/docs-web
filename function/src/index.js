// The function behind the page: GitHub sign-in and the calls that need a secret.
//
// Sign-in state. The page and the function are on different sites, so browsers may block the
// function's cookies on calls from the page. The page therefore holds the session itself:
//   1. page  -> /auth/login?challenge=...   the page keeps the matching random value
//   2. function -> GitHub -> /auth/callback  state and PKCE verifier in a first-party cookie
//   3. function -> page#grant=...            a sealed value that is good for one minute
//   4. page  -> POST /auth/session           grant and random value give the session
// The random value ties the grant to the tab that started the sign-in, so a link that carries
// someone else's grant does not sign the visitor in to that account. The session is sealed:
// the page can send it but cannot read the GitHub token in it.

import { GitHub, HttpError, exchangeCode, revokeToken } from './github.js';
import { getCodes, isAdmin, listMine, listRegister, openDocument, openTemplate, reserveNumber, takeNumber, upload } from './documents.js';
import { open, randomId, seal, sha256 } from './seal.js';

const LOGIN_SECONDS = 600;
const GRANT_SECONDS = 60;
const RANDOM = /^[\w-]{43}$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': new URL(env.WEB_URL).origin,
      'Access-Control-Expose-Headers': 'Content-Disposition',
      Vary: 'Origin',
    };
    let res;
    try {
      if (request.method === 'OPTIONS') {
        res = new Response(null, {
          status: 204,
          headers: { 'Access-Control-Allow-Methods': 'GET, POST, PUT', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '3600' },
        });
      } else res = await route(request, env, url);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      res = e instanceof HttpError
        ? Response.json({ error: e.message, code: e.code }, { status: e.status })
        : Response.json({ error: '처리하지 못했습니다. 관리자에게 알려 주세요', code: 'internal' }, { status: 500 });
    }
    res = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'no-referrer');
    return res;
  },
};

async function route(request, env, url) {
  const call = `${request.method} ${url.pathname}`;
  if (call === 'GET /auth/login') return startLogin(env, url);
  if (call === 'GET /auth/callback') return finishLogin(request, env, url);
  if (call === 'POST /auth/session') return giveSession(request, env);
  if (!url.pathname.startsWith('/api/') && call !== 'POST /auth/logout') throw new HttpError(404, '없는 주소입니다', 'not_found');

  const session = await open(env.SESSION_KEY, 'session', /^Bearer (\S+)$/.exec(request.headers.get('Authorization') ?? '')?.[1] ?? '');
  if (!session) throw new HttpError(401, '로그인해 주세요', 'signed_out');
  if (call === 'POST /auth/logout') {
    await revokeToken(env, session.token);
    return new Response(null, { status: 204 });
  }
  const user = new GitHub(env, session.token);
  await checkAccess(user);
  const ctx = { env, user, login: session.login };

  if (call === 'GET /api/me') {
    const { types, orgs } = await getCodes(user);
    return Response.json({ login: session.login, admin: isAdmin(env, session.login), types, orgs, maxUploadBytes: Number(env.MAX_UPLOAD_BYTES) });
  }
  if (call === 'GET /api/register') return Response.json(await listRegister(ctx));
  if (call === 'GET /api/documents') return Response.json(await listMine(ctx));
  if (call === 'POST /api/numbers') {
    const answer = await reserveNumber(ctx, await readJson(request));
    return Response.json(answer, { status: answer.docid ? 201 : 200 });
  }
  const [, kind, id] = /^\/api\/(templates|documents|numbers)\/([A-Z0-9-]+)$/.exec(url.pathname) ?? [];
  if (kind === 'numbers' && request.method === 'POST') return Response.json(await takeNumber(ctx, id));
  if (kind && kind !== 'numbers' && request.method === 'GET') return download(await (kind === 'templates' ? openTemplate : openDocument)(ctx, id));
  if (kind === 'documents' && request.method === 'PUT') return Response.json(await upload(ctx, id, await readFile(request, env)), { status: 201 });
  throw new HttpError(404, '없는 주소입니다', 'not_found');
}

/** Asks GitHub on every call, so a person who loses access is shut out at once. */
async function checkAccess(user) {
  const res = await user.request('GET', user.repo, { allow: [403, 404] });
  const repo = await res.json();
  if (!res.ok) throw new HttpError(403, '문서 저장소에 접근할 수 없는 계정입니다. 관리자에게 초대를 요청해 주세요', 'no_access');
  // Anyone can read a public repository, so read access would no longer mean membership.
  if (!repo.private) throw new Error('the documents repository is not private');
}

async function readJson(request) {
  if (Number(request.headers.get('Content-Length')) > 10_000) throw new HttpError(413, '요청이 너무 큽니다', 'too_large');
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, '요청을 읽을 수 없습니다', 'bad_request');
  }
}

async function readFile(request, env) {
  const max = Number(env.MAX_UPLOAD_BYTES);
  const size = Number(request.headers.get('Content-Length'));
  if (!size) throw new HttpError(411, '파일이 비어 있습니다', 'empty');
  if (size > max) throw new HttpError(413, `파일은 ${Math.floor(max / 1024 / 1024)}MB까지 올릴 수 있습니다`, 'too_large');
  return new Uint8Array(await request.arrayBuffer());
}

function download({ name, body }) {
  return new Response(body, {
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` },
  });
}

// ---------------------------------------------------------------- sign-in

const cookieName = (url) => (url.protocol === 'https:' ? '__Host-login' : 'login'); // the prefix needs https
const cookie = (url, value, age) => `${cookieName(url)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${url.protocol === 'https:' ? '; Secure' : ''}`;
const callbackUrl = (url) => `${url.origin}/auth/callback`;

async function startLogin(env, url) {
  const challenge = url.searchParams.get('challenge') ?? '';
  if (!RANDOM.test(challenge)) throw new HttpError(400, '로그인을 화면에서 다시 시작해 주세요', 'bad_request');
  const state = randomId(), verifier = randomId();
  const to = new URL(`${env.GITHUB_WEB}/login/oauth/authorize`);
  to.search = new URLSearchParams({
    client_id: env.APP_CLIENT_ID, redirect_uri: callbackUrl(url), state,
    code_challenge: await sha256(verifier), code_challenge_method: 'S256', allow_signup: 'false',
  });
  const kept = await seal(env.SESSION_KEY, 'login', { state, verifier, challenge }, LOGIN_SECONDS);
  return new Response(null, { status: 302, headers: { Location: to.href, 'Set-Cookie': cookie(url, kept, LOGIN_SECONDS) } });
}

async function finishLogin(request, env, url) {
  const back = (part) => new Response(null, { status: 302, headers: { Location: `${env.WEB_URL}#${part}`, 'Set-Cookie': cookie(url, '', 0) } });
  const kept = (request.headers.get('Cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${cookieName(url)}=`));
  const login = await open(env.SESSION_KEY, 'login', kept?.slice(cookieName(url).length + 1) ?? '');
  const code = url.searchParams.get('code');
  if (!login || !code || url.searchParams.get('state') !== login.state) return back('error=login_failed');
  const granted = await exchangeCode(env, { code, verifier: login.verifier, redirectUri: callbackUrl(url) });
  if (!granted) return back('error=login_failed');
  const user = new GitHub(env, granted.token);
  try {
    await checkAccess(user);
  } catch (e) {
    if (e.code !== 'no_access') throw e;
    await revokeToken(env, granted.token);
    return back('error=no_access');
  }
  const { login: name } = await user.json('GET', '/user');
  const grant = await seal(env.SESSION_KEY, 'grant', { token: granted.token, login: name, until: Date.now() + granted.seconds * 1000, challenge: login.challenge }, GRANT_SECONDS);
  return back(`grant=${grant}`);
}

async function giveSession(request, env) {
  const { grant, secret } = await readJson(request) ?? {};
  const data = await open(env.SESSION_KEY, 'grant', String(grant));
  if (!data || (await sha256(String(secret))) !== data.challenge) throw new HttpError(401, '로그인이 끝나지 않았습니다. 다시 로그인해 주세요', 'signed_out');
  const session = await seal(env.SESSION_KEY, 'session', { token: data.token, login: data.login }, (data.until - Date.now()) / 1000);
  return Response.json({ session });
}
