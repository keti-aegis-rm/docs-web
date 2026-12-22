# docs-web

Web UI for a GitHub-hosted document repository: sign in with GitHub, reserve a document number, download a template with the number filled in, and upload a document for review.

The documents stay in a separate private repository. This public repository holds only the code.

## Status

| Part | State |
|---|---|
| Sign-in, access check, number assignment, taking over a planned number, template download, upload as a pull request | works on a local machine against a fake GitHub |
| Run against a real GitHub App and a private test repository | not done, waits for the GitHub App |
| Administrator screen (approve, reject, register) | not started |
| Deployment | not started |

## How it works

```
browser - page (web/, GitHub Pages) - function (function/, Cloudflare Workers) - GitHub App - documents repository
```

- **Page**: plain HTML and JavaScript without a library. The build only copies files. It fills in the template and checks a file before upload in the browser.
- **Function**: keeps the GitHub App's secrets, checks on every call that the signed-in account can read the documents repository, and writes with the App's token. Users need only read access. It stores nothing.
- **Documents repository**: holds the number ledger (`numbers.csv`), the register, the templates and the documents. An upload is a pull request on the branch `upload/{number}-{version}`.

### Sign-in state

The page and the function are on different sites, so browsers may block the function's cookies on calls from the page. The page therefore keeps the session in `sessionStorage` and sends it in the `Authorization` header. The session is encrypted, so the page cannot read the GitHub token in it, and it ends with the tab or after 8 hours. After GitHub sends the user back, the function passes the page a one-minute grant that works only together with a random value kept in the tab that started the sign-in. The comment at the top of `function/src/index.js` lists the steps.

All project pages of one GitHub organization share an origin and therefore `sessionStorage`. Only people who are trusted with this page should be able to publish Pages in the same organization.

### Numbers

A request gets its number at once; only uploaded documents need approval. When the same type and organization already has reserved numbers that no document uses yet, the page shows them first and asks before it issues another one.

A planned number that has no requester can be taken over from that list. The function fills in the requester and the date in that row and changes nothing else. It refuses a number that has a requester, is used or cancelled, or is already in the register, and it checks this again whenever the ledger changed in between. Only the administrator can undo it, for now by editing `numbers.csv`.

The next number is the highest one of the same type and organization plus one. The function adds the row at the end of `numbers.csv` and names the `sha` of the ledger it read. When someone else was faster GitHub answers 409, and the function reads the ledger again and works out a new number.

### Project introduction, logos and font

The sign-in page and the view 과제 안내 show an introduction of the project. `web/about.js` holds it and repeats only what the organization's [public GitHub profile](https://github.com/keti-aegis-rm) says.

| File in `web/logos` | Source |
|---|---|
| `aegis-rm.png`, `aegis-rm-icon.png` | the project's own logo |
| `keti.png` | Korean version of the KETI logo, from [KETI's CI page](https://www.keti.re.kr/introduce/ci.php), without the grid behind it |
| `snu.png` | emblem on [Seoul National University's symbol page](https://www.snu.ac.kr/about/symbol/ui), without the construction grid next to it |
| `enki.png` | logo in the header of [ENKI WhiteHat's site](https://www.enki.co.kr) |
| `roboworks.svg` | logo file, with a width and height added, of [RoboWorks' site](https://www.roboworks.co.kr) |
| `kyoungwoo.png` | logo file of [Kyoungwoo Precision's site](https://www.kyoungwoo.kr) |

The logos belong to their organizations and only name them as participants of the project.

To change a logo, put the file in `web/logos`, name it in `web/about.js` and `scripts/check_text.py`, and add its source here.

The page uses the font [Pretendard](https://github.com/orioncactus/pretendard) (SIL Open Font License 1.1). `npm run build` copies it from the package, so the page loads nothing from other sites.

## Run it locally

Needs Node 22 or later. No GitHub or Cloudflare account is needed, and nothing leaves the machine.

```bash
npm install
npm run dev
```

Open http://localhost:8000 and pick an account on the fake sign-in page: `member` and `other` can read the repository, `boss` is the administrator, `stranger` has no access.

### Against the real GitHub

This needs a private test repository, a GitHub App that is installed on it alone, and macOS, because the App's credentials are kept in the keychain. The callback address of the App is `http://localhost:8787/auth/callback`; the permissions are under Settings below.

```bash
npm run app:save -- owner/test-repo
npm run app -- owner/test-repo
```

The first command asks for the client ID, a client secret and the private key file, checks them with GitHub and saves them. The second one starts the page at http://localhost:8000. Both refuse the documents repository that `function/wrangler.toml` names.

## Checks

```bash
scripts/check
```

With a clone of the documents repository in `../docs` (or `DOCS_DIR` set), the tests also compare the template filling with its Python tool on every real file.

## CPU time of an upload

The free plan of Cloudflare Workers allows [10 ms of CPU time per request](https://developers.cloudflare.com/workers/platform/limits/). `npm run measure` runs uploads in the same runtime on the local machine. Result on an Apple M2 Pro, 20 requests each:

| Request | Function | Process |
|---|---|---|
| Account check only (GET /api/me) | 2.4 ms | 2.5 ms |
| Upload of 0.3 MB | 6.9 ms | 7.5 ms |
| Upload of 1.0 MB | 10.9 ms | 11.0 ms |
| Upload of 5.0 MB | 24.9 ms | 26.0 ms |
| Upload of 10.0 MB | 39.3 ms | 49.0 ms |
| Upload of 20.0 MB | 60.2 ms | 88.0 ms |

The function column comes from the runtime's profiler, the process column also counts wrangler's proxy and network work. These are local figures; the limit on Cloudflare's machines has to be confirmed after deployment.

## Settings

`function/wrangler.toml` holds the settings that are not secret. Secrets are set with `wrangler secret put` and never committed: `APP_CLIENT_SECRET`, `APP_PRIVATE_KEY`, `SESSION_KEY` (`openssl rand -base64 32`).

The GitHub App needs repository permissions Contents and Pull requests (read and write), the callback address `{function address}/auth/callback`, expiring user tokens, and an installation on the documents repository only. `API_ORIGIN={function address} npm run build` writes the page to `dist/`.
