# docs-web
Web UI and sign-in function for a private GitHub repository of numbered documents.
Check: scripts/check
## Rules for this repository
- This repository is public and the documents repository is not. Never put real documents, document numbers, templates, organization lists, contact details, secrets or links to internal tools in code, tests, commits, branches, issues or pull requests. Tests use the made-up prefix DEMO. scripts/check looks for the common cases
- The page can be read without signing in. The project introduction and the partner names in web/about.js repeat the organization's public GitHub profile and nothing beyond it. Add a logo only when the maintainer has approved its use, and name its source in the README
- Document types, organizations and the number format are read from the documents repository at run time (tools/hwpx_meta.py, numbers.csv, register.json). When their format changes there, change function/src/ledger.js or web/lib/hwpx.js here
- web/lib/hwpx.js must give the same result as tools/hwpx_meta.py. The test compares them on the real files when a clone of the documents repository is next to this one
- Text from people is only ever set as text in the page, never as HTML
- Reads use the user's token, writes use the GitHub App's token. Every permission check is made in the function, the page only repeats it for a faster answer
- Work on feat/, fix/ or doc/ branches with the task ID (feat/D23-topic) and merge through a pull request
