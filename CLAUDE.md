# docs-web
Retired: only moved/index.html is published, a notice with the new address. The rest is the earlier portal, kept but not published: start page of a private GitHub repository of numbered documents, and the approval view of its administrator. The approval view calls GitHub's API from the browser; there is no server.
Check: scripts/check
## Rules for this repository
- This repository is public and the documents repository is not. Never put real documents, document numbers, templates, organization lists, contact details, secrets or links to internal tools in code, tests, commits, branches, issues or pull requests. Tests use the made-up prefix DEMO. scripts/check looks for the common cases
- The first page can be read without signing in and is all that members see here; their forms and the upload are on GitHub. It says nothing about document types, codes, numbers or titles. Links into the documents repository go through GitHub's sign-in page. The project introduction and the partner names in web/about.js repeat the organization's public GitHub profile and nothing beyond it. Add a logo only when the maintainer has approved its use, and name its source in the README
- Document types, organizations and the number format are read from the documents repository at run time (tools/hwpx_meta.py, numbers.csv, register.json). When their format changes there, change web/lib/ledger.js or web/lib/hwpx.js here
- web/lib/hwpx.js must give the same result as tools/hwpx_meta.py. The test compares them on the real files when a clone of the documents repository is next to this one
- Text from people is only ever set as text in the page, never as HTML
- The user's token goes to https://api.github.com and nowhere else. Keep the content security policy in web/index.html that way, load no script from another site, and never write a token to a log, a file, a picture or an address
- GitHub's own permissions are the only real protection. The rules in web/lib/documents.js (own numbers only, approval by the administrator) keep honest users from mistakes and can be bypassed on GitHub
- Work on feat/, fix/ or doc/ branches with the task ID (feat/D23-topic) and merge through a pull request
