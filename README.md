# docs-web

Web page for a GitHub-hosted document repository: reserve a document number, download a template with the number filled in, upload a document for review, and approve or reject uploads.

The documents stay in a separate private repository. This public repository holds only the page. It uses GitHub and nothing else: no server, no outside service, no paid plan.

## Status

| Part | State |
|---|---|
| Token sign-in, numbers, templates, upload, my documents, register, approval | works |
| Run against the real GitHub with a private test repository | done on 2026-12-22 with files up to 20 MB, one administrator account |
| Publication on GitHub Pages | prepared, not started |
| Official registration of a document | done on GitHub with a release, not in the page |

## How it works

```
browser - page (web/, GitHub Pages) - api.github.com - documents repository
```

- **Page**: plain HTML and JavaScript without a library. The build only copies files. The page calls GitHub's API directly with the user's own token, so every change on GitHub carries the user's name.
- **Documents repository**: holds the number ledger (`numbers.csv`), the register, the templates and the documents. An upload is a pull request on the branch `upload/{number}-{version}`. The workflows there check it and update the register after it is merged.

`web/config.js` names the repository, the administrators and the size limit.

### Sign-in with a token

GitHub's usual sign-in button needs a server that keeps a secret. Without one, each user makes a [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) once a year and enters it in the page. The first screen has a link that fills in the name, the organization, 366 days, and read and write access for Contents and Pull requests. The user has to choose the repository, because a link cannot, and GitHub starts with "All repositories". The page refuses a token that opens any other private repository. The same token works once it is limited to the documents repository on GitHub; its value does not change.

- Only members of the organization can use such a token. It does not work for outside collaborators.
- Classic tokens are refused before they are sent anywhere, because they open every repository of the user.
- A refused token is not kept in the browser.
- The token is kept in `localStorage`, or in `sessionStorage` when the user turns off "이 브라우저에 기억하기". Signing out deletes it from the browser. To end a token itself, delete it in the GitHub settings.
- The content security policy lets the page connect to `https://api.github.com` only.
- All project pages of one GitHub organization share an origin and therefore this storage. Only people who are trusted with this page should be able to publish Pages in the same organization.

### What the page cannot enforce

GitHub decides what a token may do. That users take only their own numbers and that only the administrator approves are rules of the page. A member with write access could go around them on GitHub.

### Numbers

A request gets its number at once; only uploaded documents need approval. When the same type and organization already has reserved numbers that no document uses yet, the page shows them first and asks before it issues another one.

A planned number that has no requester can be taken over from that list. The page fills in the requester and the date in that row and changes nothing else. It refuses a number that has a requester, is used or cancelled, or is already in the register, and it checks this again whenever the ledger changed in between. Only the administrator can undo it, by editing `numbers.csv`.

The next number is the highest one of the same type and organization plus one. The page adds the row at the end of `numbers.csv` and names the `sha` of the ledger it read. When someone else was faster GitHub answers 409, and the page reads the ledger again and works out a new number.

### Approval

Accounts listed in `web/config.js` see the view 승인 대기. Approving merges the pull request, and only if the file is still the one that was listed. Rejecting leaves the reason as a comment and closes the request; the author sees the reason under 내 문서. A request that changes anything besides its one document cannot be approved there.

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

### Pictures for the user guides

`web/guide` holds pictures of the page with made-up data, so that the guides of the project can show them. Replace them when the page changes: `1_login`, `1_token`, `2_number`, `3_template`, `4_upload`, `5_waiting`, `6_register`, `7_approval`.

## Run it locally

Needs Node 22 or later. No account is needed, and nothing leaves the machine.

```bash
npm install
npm run dev
```

Open http://localhost:8000 and sign in with one of the made-up tokens that the command lists.

To use the real GitHub, make a private test repository with the same layout and a token for that repository alone:

```bash
npm run try -- owner/test-repo
```

The command refuses the documents repository that `web/config.js` names.

## Checks

```bash
scripts/check
```

With a clone of the documents repository in `../docs` (or `DOCS_DIR` set), the tests also compare the template filling with its Python tool on every real file.

## Publish

The workflow "Publish the page" runs the checks, builds `dist/` and puts it on GitHub Pages. It runs only when someone starts it from the Actions tab on `main`, so a merge does not publish anything. Before the first run, set the source under Settings, Pages to "GitHub Actions".
