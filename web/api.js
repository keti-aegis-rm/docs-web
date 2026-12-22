// Sign-in and calls to the function. The session stays in sessionStorage, so it ends with the tab.

const ORIGIN = document.querySelector('meta[name="api-origin"]').content;
const SESSION = 'docs-web.session';
const SECRET = 'docs-web.login-secret';

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const base64Url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const signedIn = () => sessionStorage.getItem(SESSION) !== null;

export async function startLogin() {
  const secret = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  sessionStorage.setItem(SECRET, secret);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  location.assign(`${ORIGIN}/auth/login?challenge=${base64Url(new Uint8Array(hash))}`);
}

/** Finishes a sign-in when the function sent the browser back here. Throws when it failed. */
export async function finishLogin() {
  const back = new URLSearchParams(location.hash.slice(1));
  const grant = back.get('grant'), error = back.get('error');
  if (!grant && !error) return;
  history.replaceState(null, '', location.pathname);
  const secret = sessionStorage.getItem(SECRET);
  sessionStorage.removeItem(SECRET);
  if (error === 'no_access') throw new ApiError('이 GitHub 계정은 문서 저장소에 접근할 수 없습니다. 관리자에게 초대를 요청하거나, 받은 초대를 수락한 뒤 다시 로그인해 주세요.', error);
  if (error || !secret) throw new ApiError('로그인을 마치지 못했습니다. 다시 시도해 주세요.', 'login_failed');
  const { session } = await (await call('POST', '/auth/session', JSON.stringify({ grant, secret }))).json();
  sessionStorage.setItem(SESSION, session);
}

export async function signOut() {
  const done = call('POST', '/auth/logout').catch(() => {}); // the session is dropped here even when the call fails
  sessionStorage.removeItem(SESSION);
  await done;
}

export async function call(method, path, body) {
  const session = sessionStorage.getItem(SESSION);
  let res;
  try {
    res = await fetch(ORIGIN + path, { method, body, headers: session ? { Authorization: `Bearer ${session}` } : {} });
  } catch {
    throw new ApiError('서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도해 주세요.', 'offline');
  }
  if (res.ok) return res;
  const { error, code } = await res.json().catch(() => ({ error: `요청이 실패했습니다 (${res.status})` }));
  if (code === 'signed_out' || code === 'no_access') sessionStorage.removeItem(SESSION);
  throw new ApiError(error, code);
}

export const getJson = async (path) => (await call('GET', path)).json();

/** Fetches a file. Returns its bytes and the name the function gave it. */
export async function getFile(path) {
  const res = await call('GET', path);
  const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'document.hwpx');
  return { name, bytes: new Uint8Array(await res.arrayBuffer()) };
}
