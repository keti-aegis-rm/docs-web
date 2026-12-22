// GitHub REST calls. Reads use the signed-in user's token, so GitHub itself decides what the
// user may see. Writes use the GitHub App's installation token, so users need only read access.

import { toBase64Url } from './seal.js';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class GitHub {
  constructor(env, token) {
    this.env = env;
    this.token = token;
    this.repo = `/repos/${env.DOCS_REPO}`;
  }

  /** Sends a request. Statuses listed in `allow` are returned, other failures throw. */
  async request(method, path, { body, accept = 'application/vnd.github+json', allow = [] } = {}) {
    const res = await fetch(this.env.GITHUB_API + path, {
      method,
      headers: {
        Accept: accept,
        Authorization: `Bearer ${this.token}`,
        'User-Agent': 'docs-web',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && !(body instanceof Uint8Array) ? JSON.stringify(body) : body,
    });
    if (res.ok || allow.includes(res.status)) return res;
    await res.body?.cancel();
    if (res.status === 401 && this.token === installation?.token) {
      installation = null; // revoked early, so the next call asks for a new one
      throw new HttpError(502, 'GitHub App 인증에 실패했습니다. 잠시 뒤 다시 해 주세요', 'app_auth');
    }
    if (res.status === 401) throw new HttpError(401, '로그인이 만료되었습니다. 다시 로그인해 주세요', 'signed_out');
    if (res.status === 403 || res.status === 429) throw new HttpError(503, 'GitHub가 요청을 받지 않았습니다. 잠시 뒤 다시 해 주세요', 'github_refused');
    throw new HttpError(502, `GitHub 요청이 실패했습니다 (${res.status})`, 'github_failed');
  }

  async json(method, path, options) {
    return (await this.request(method, path, options)).json();
  }

  /** Opens a file as a stream. */
  async raw(path) {
    return this.request('GET', `${this.repo}/contents/${encodePath(path)}`, { accept: 'application/vnd.github.raw+json' });
  }

  async text(path) {
    return (await this.raw(path)).text();
  }

  /** Reads a text file together with the sha that a later write must name. */
  async textWithSha(path) {
    const file = await this.json('GET', `${this.repo}/contents/${encodePath(path)}`);
    const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, '')), (c) => c.charCodeAt(0));
    // The byte order mark is kept, so that writing the text back does not drop it.
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), sha: file.sha };
  }
}

export const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

// ---------------------------------------------------------------- GitHub App sign-in

let installation = null; // {key, token, exp}, kept while the function instance lives

/** A client that acts as the GitHub App, limited to the documents repository. */
export async function appClient(env) {
  const key = `${env.GITHUB_API} ${env.APP_CLIENT_ID} ${env.APP_INSTALLATION_ID} ${env.DOCS_REPO}`;
  if (installation?.key !== key || installation.exp < Date.now() + 60_000) {
    const app = new GitHub(env, await appJwt(env));
    const made = await app.json('POST', `/app/installations/${env.APP_INSTALLATION_ID}/access_tokens`, {
      body: { repositories: [env.DOCS_REPO.split('/')[1]], permissions: { contents: 'write', pull_requests: 'write' } },
    }).catch((e) => {
      console.error('installation token failed', e.status);
      throw new HttpError(502, 'GitHub App 인증에 실패했습니다. 관리자에게 알려 주세요', 'app_auth');
    });
    installation = { key, token: made.token, exp: Date.parse(made.expires_at) };
  }
  return new GitHub(env, installation.token);
}

async function appJwt(env) {
  const enc = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => toBase64Url(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: env.APP_CLIENT_ID })}`;
  const key = await crypto.subtle.importKey('pkcs8', pkcs8(env.APP_PRIVATE_KEY), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  return `${unsigned}.${toBase64Url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned))))}`;
}

/** GitHub issues PKCS#1 keys, WebCrypto reads only PKCS#8, so the key is wrapped when needed. */
function pkcs8(pem) {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\\n|\s/g, '')), (c) => c.charCodeAt(0));
  if (!pem.includes('BEGIN RSA PRIVATE KEY')) return der;
  const sized = (tag, ...parts) => {
    const n = parts.reduce((sum, p) => sum + p.length, 0);
    return Uint8Array.from([tag, 0x82, n >> 8, n & 255, ...parts.flatMap((p) => [...p])]);
  };
  const rsa = [0x30, 13, 6, 9, 0x2a, 0x86, 0x48, 0x86, 0xf7, 13, 1, 1, 1, 5, 0]; // rsaEncryption, NULL
  return sized(0x30, [2, 1, 0], rsa, sized(4, der));
}

/** Exchanges the sign-in code for the user's token. */
export async function exchangeCode(env, { code, verifier, redirectUri }) {
  const res = await fetch(`${env.GITHUB_WEB}/login/oauth/access_token`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'docs-web' },
    body: JSON.stringify({
      client_id: env.APP_CLIENT_ID, client_secret: env.APP_CLIENT_SECRET,
      code, code_verifier: verifier, redirect_uri: redirectUri,
    }),
  });
  const data = res.ok ? await res.json() : {};
  return data.access_token ? { token: data.access_token, seconds: data.expires_in ?? 28800 } : null;
}

/** Makes GitHub forget the user's token (sign-out). */
export async function revokeToken(env, token) {
  await fetch(`${env.GITHUB_API}/applications/${env.APP_CLIENT_ID}/token`, {
    method: 'DELETE',
    headers: {
      Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'docs-web',
      Authorization: `Basic ${btoa(`${env.APP_CLIENT_ID}:${env.APP_CLIENT_SECRET}`)}`,
    },
    body: JSON.stringify({ access_token: token }),
  });
}
