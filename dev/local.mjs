// Serves the page on this machine.
//   npm run dev                       against a fake GitHub with made-up documents, no account needed
//   npm run try -- owner/test-repo    against the real GitHub and a private test repository
// then open http://localhost:8000, the administrator signs in at http://localhost:8000/#admin
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../scripts/build-web.mjs';
import { CONFIG } from '../web/config.js';
import { FakeGitHub } from './fake-github.mjs';

const at = (port) => `http://localhost:${port}`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const listen = (port, handler) => new Promise((resolve, reject) => {
  createServer(async (req, res) => {
    try {
      const answer = await handler(new Request(at(port) + req.url, { method: req.method, headers: req.headers, ...(!['GET', 'HEAD'].includes(req.method) && { body: req, duplex: 'half' }) }));
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
    } catch (e) {
      console.error(e);
      res.writeHead(500).end();
    }
  }).once('error', reject).listen(port, 'localhost', resolve);
});

/** Builds the page with these settings in a folder of its own, so dist/ only ever holds the real page. */
export async function startPage(settings, port = 8000) {
  const out = await build({ out: join(tmpdir(), `docs-web-${port}`), settings });
  await listen(port, async (request) => {
    const path = normalize(new URL(request.url).pathname).replace(/\/$/, '/index.html');
    const body = await readFile(join(out, path)).catch(() => null);
    return body ? new Response(body, { headers: { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' } }) : new Response('not found', { status: 404 });
  });
  return at(port);
}

export async function startFake(port = 8788) {
  const github = await FakeGitHub.create();
  await listen(port, (request) => github.answer(request));
  return { github, settings: { api: at(port), repo: github.repo, admins: ['boss'] } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.argv[2];
  if (repo === undefined) {
    const { github, settings } = await startFake();
    console.log(`Open ${await startPage(settings)}/#admin and sign in with one of these made-up tokens (only the administrator gets in):\n${[...github.tokens].map(([token, t]) => `  ${token}  ${t.note}`).join('\n')}`);
  } else if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.toLowerCase() === CONFIG.repo.toLowerCase()) {
    console.error(`Name a test repository as owner/name. ${CONFIG.repo} holds the real documents.`);
    process.exitCode = 1;
  } else console.log(`Using ${repo} on GitHub. Open ${await startPage({ repo })}, the administrator signs in at /#admin`);
}
