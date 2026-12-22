// GitHub REST calls with the user's own token, so GitHub itself decides what the user may do.
// The token goes to CONFIG.api and nowhere else; the page's content security policy allows no
// other address.

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/** What went wrong, from the status and GitHub's message. */
function failure(status, text, limited) {
  if (status === 401) return new ApiError('토큰이 만료되었거나 폐기되었습니다. 새 토큰을 만들어 주세요', 'signed_out');
  if (status === 429 || limited || (status === 403 && /rate limit/i.test(text))) return new ApiError('GitHub가 요청을 잠시 받지 않습니다. 몇 분 뒤 다시 해 주세요', 'rate_limit');
  if (status === 403 && /not accessible by personal access token/i.test(text)) {
    return new ApiError('토큰에 필요한 권한이 없습니다. Contents와 Pull requests를 모두 "Read and write"로 한 새 토큰을 만들어 주세요', 'no_permission');
  }
  if (status === 403) return new ApiError(`GitHub가 요청을 거절했습니다. 관리자에게 알려 주세요 (${text})`, 'refused');
  if (status === 404) return new ApiError('문서 저장소에서 찾을 수 없습니다. 저장소에 접근할 수 있는지 관리자에게 확인해 주세요', 'not_found');
  return new ApiError(`GitHub 요청이 실패했습니다 (${status})`, 'github_failed');
}

export class GitHub {
  constructor(config, token) {
    this.config = config;
    this.token = token;
    this.repo = `/repos/${config.repo}`;
  }

  /** Sends a request. Statuses listed in `allow` are returned, other failures throw. */
  async request(method, path, { body, accept = 'application/vnd.github+json', allow = [] } = {}) {
    let res;
    try {
      res = await fetch(this.config.api + path, {
        method,
        cache: 'no-store', // GitHub lets a browser reuse an answer for a minute, which would hide new numbers
        headers: {
          Accept: accept,
          Authorization: `Bearer ${this.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
      });
    } catch {
      throw new ApiError('GitHub에 연결하지 못했습니다. 네트워크를 확인하고 다시 해 주세요', 'offline');
    }
    if (res.ok || allow.includes(res.status)) return res;
    const { message = '' } = await res.json().catch(() => ({}));
    throw failure(res.status, message, res.headers.get('X-RateLimit-Remaining') === '0');
  }

  async json(method, path, options) {
    return (await this.request(method, path, options)).json();
  }

  async raw(path, ref = this.config.branch) {
    return this.request('GET', `${this.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`, { accept: 'application/vnd.github.raw+json' });
  }

  async text(path) {
    return (await this.raw(path)).text();
  }

  async bytes(path, ref) {
    return new Uint8Array(await (await this.raw(path, ref)).arrayBuffer());
  }

  /** Reads a text file together with the sha that a later write must name. */
  async textWithSha(path) {
    const file = await this.json('GET', `${this.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(this.config.branch)}`);
    const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, '')), (c) => c.charCodeAt(0));
    // The byte order mark is kept, so that writing the text back does not drop it.
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), sha: file.sha };
  }
}

export const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

/** Base64 in pieces, because a call cannot take millions of arguments. */
export function toBase64(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 24573) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24573)))); // a multiple of 3
  return parts.join('');
}

/** The form for a new token with everything filled in that a link can fill in. */
export function newTokenLink({ repo }) {
  const [owner, name] = repo.split('/');
  const query = { name: `AEGIS-RM ${name}`, target_name: owner, expires_in: 366, contents: 'write', pull_requests: 'write' };
  return `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams(query)}`;
}

/**
 * Checks a token and returns the session {client, login}. Throws an ApiError that says what to do
 * when the token does not work or opens other private repositories too. `first` adds the check
 * whether a token that was just entered may write.
 */
export async function checkToken(config, token, { first = false } = {}) {
  if (/^gh[a-z]_/.test(token)) throw new ApiError('다른 저장소까지 열리는 종류의 토큰이라 받지 않습니다. 아래 안내대로 새 토큰을 만들어 주세요', 'bad_token');
  if (!/^github_pat_\w+$/.test(token)) throw new ApiError('토큰은 github_pat_로 시작합니다. 전체를 복사했는지 확인해 주세요', 'bad_token');
  const client = new GitHub(config, token);
  const { login } = await client.json('GET', '/user');
  const [owner, name] = config.repo.split('/');
  const res = await client.request('GET', client.repo, { allow: [403, 404] });
  const repo = await res.json();
  const others = async () => (await client.json('GET', '/user/repos?visibility=private&per_page=100')).filter((r) => r.full_name.toLowerCase() !== config.repo.toLowerCase());
  const narrow = `GitHub 토큰 목록에서 이 토큰을 열고 Edit을 눌러 Only select repositories로 ${name}만 고른 뒤, 다시 로그인을 눌러 주세요. 토큰 값은 그대로 쓸 수 있습니다.`;
  if (res.status === 403) throw failure(403, repo.message ?? '', false);
  if (res.status === 404) {
    if ((await others()).some((r) => r.owner.login.toLowerCase() === owner.toLowerCase())) {
      throw new ApiError(`토큰에서 ${name} 저장소를 고르지 않았습니다. ${narrow}`, 'not_selected');
    }
    throw new ApiError([
      `${login} 계정의 토큰으로 문서 저장소를 열 수 없습니다. 차례로 확인해 주세요.`,
      `1. 조직 초대를 수락했나요? https://github.com/orgs/${owner}/invitation 에서 수락한 뒤 토큰을 새로 만들어 주세요. 초대는 7일이 지나면 만료됩니다.`,
      `2. 토큰의 Resource owner가 ${owner}이고, 저장소로 ${name}를 골랐나요?`,
      '3. 토큰이 승인 대기(Pending) 상태이면 관리자의 승인을 기다려 주세요.',
    ].join('\n'), 'no_access');
  }
  // Anyone can read a public repository, so read access would no longer mean membership.
  if (!repo.private) throw new ApiError('문서 저장소가 비공개가 아닙니다. 관리자에게 알려 주세요', 'not_private');
  if ((await others()).length) throw new ApiError(`이 토큰은 ${name} 말고 다른 비공개 저장소도 엽니다. ${narrow}`, 'too_wide');
  if (!first) return { client, login };
  // GitHub checks the permission before the content, so an empty request tells whether the token
  // may write, and changes nothing: 422 with the permission, 403 without it.
  for (const path of ['git/refs', 'pulls']) await client.request('POST', `${client.repo}/${path}`, { body: {}, allow: [400, 422] });
  return { client, login };
}
