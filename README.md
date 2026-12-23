# docs-web

Start page of a GitHub-hosted document repository. Members reserve a document number, get a template with the number filled in and upload the document on GitHub itself, with their usual GitHub login. The administrator approves or rejects uploads in this page.

The documents stay in a separate private repository. This public repository holds only the page. It uses GitHub and nothing else: no server, no outside service, no paid plan.

## Status

| Part | State |
|---|---|
| First page with the links to the forms on GitHub | works |
| Administrator: sign-in with a token, approval, register, own numbers and uploads | works |
| Run against the real GitHub with a private test repository | done on 2026-12-23 with files up to 20 MB, one administrator account |
| Publication on GitHub Pages | live since 2026-12-23 at https://keti-aegis-rm.github.io/docs-web/ |
| Official registration of a document | done on GitHub with a release, not in the page |

## How it works

```
member         page - github.com (sign-in, issue forms, upload page) - workflows of the documents repository
administrator  page - api.github.com - documents repository
```

- **Page**: plain HTML and JavaScript without a library. The build only copies files.
- **Members** need no token. The buttons open an issue form in the documents repository. Its workflow answers in the issue with the number, the filled-in template and an upload link, and turns an upload into a pull request. The forms and workflows are part of the documents repository.
- **The administrator** signs in at `#admin`. That part calls GitHub's API directly with the administrator's own token, so every change on GitHub carries that name.
- **Documents repository**: holds the number ledger (`numbers.csv`), the register, the templates and the documents. An upload is a pull request on the branch `upload/{number}-{version}`. The workflows there check it and update the register after it is merged.

The first page is public and says nothing about document types, codes, numbers or titles. Everything behind its buttons needs an account that is a member of the organization. GitHub answers 404 to a visitor who is not signed in, so the buttons go through GitHub's sign-in page (`github.com/login?return_to=...`), which sends a signed-in visitor straight on.

`web/config.js` names the repository, the administrators and the size limit.

### Sign-in of the administrator

GitHub's usual sign-in button needs a server that keeps a secret. Without one, the administrator makes a [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) once a year and enters it at `#admin`. The link there fills in the name, the organization, 366 days, and read and write access for Contents and Pull requests. The repository has to be chosen by hand, because a link cannot, and GitHub starts with "All repositories". The page refuses a token that opens any other private repository. The same token works once it is limited to the documents repository on GitHub; its value does not change.

- Accounts that `web/config.js` does not list as administrator are sent back to the first page.
- Only members of the organization can use such a token. It does not work for outside collaborators.
- Classic tokens are refused before they are sent anywhere, because they open every repository of the user.
- A refused token is not kept in the browser.
- The token is kept in `localStorage`, or in `sessionStorage` when the user turns off "이 브라우저에 기억하기". Signing out deletes it from the browser. To end a token itself, delete it in the GitHub settings.
- The content security policy lets the page connect to `https://api.github.com` only.
- All project pages of one GitHub organization share an origin and therefore this storage. Only people who are trusted with this page should be able to publish Pages in the same organization.

### What the page cannot enforce

GitHub decides what an account may do. That people take only their own numbers and that only the administrator approves are rules of the page and of the workflows. A member with write access could go around them on GitHub.

### Numbers

The administrator can also reserve numbers in the page. It follows the same rules as the workflow for the form. A request gets its number at once; only uploaded documents need approval. When the same type and organization already has reserved numbers that no document uses yet, the page shows them first and asks before it issues another one.

A planned number that has no requester can be taken over from that list. The page fills in the requester and the date in that row and changes nothing else. It refuses a number that has a requester, is used or cancelled, or is already in the register, and it checks this again whenever the ledger changed in between. Only the administrator can undo it, by editing `numbers.csv`.

The next number is the highest one of the same type and organization plus one. The page adds the row at the end of `numbers.csv` and names the `sha` of the ledger it read. When someone else was faster GitHub answers 409, and the page reads the ledger again and works out a new number.

### Approval

Accounts listed in `web/config.js` see the view 승인 대기. Approving merges the pull request, and only if the file is still the one that was listed. Rejecting leaves the reason as a comment and closes the request; a workflow passes the reason on to the issue of the person who uploaded. An upload that came through GitHub's upload page is opened by a workflow, so the name of the person is read from the text of the pull request, and the page says 확인 필요 when it is not there. A request that changes anything besides its one document cannot be approved there.

### Project introduction, logos and font

The first page shows an introduction of the project. `web/about.js` holds it and repeats only what the organization's [public GitHub profile](https://github.com/keti-aegis-rm) says.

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

`web/guide` holds pictures taken with made-up data. The first page and the guides of the project show them. Replace them when the page or GitHub changes: `1_start` (first page), `2_form` (form for a number), `3_reply` (answer with the links), `4_upload` (GitHub's upload page), `5_result` (answer after the approval), `7_approval` (approval view).

## Run it locally

Needs Node 22 or later. No account is needed, and nothing leaves the machine.

```bash
npm install
npm run dev
```

Open http://localhost:8000/#admin and sign in with one of the made-up tokens that the command lists.

To use the real GitHub, make a private test repository with the same layout and a token for that repository alone:

```bash
npm run try -- owner/test-repo
```

The command refuses the documents repository that `web/config.js` names.

## Checks

```bash
scripts/check
```

With a clone of the documents repository in `../docs` (or `DOCS_DIR` set), the tests also compare the template filling with its Python tool on every real file, and `scripts/check_text.py` makes sure that no document number, title or type code from that clone is in this repository.

## Publish

The workflow "Publish the page" runs the checks, builds `dist/` and puts it on GitHub Pages. It runs only when someone starts it from the Actions tab on `main`, so a merge does not publish anything. The administrator then approves the deployment in the run. Members of the organization cannot publish other Pages.
