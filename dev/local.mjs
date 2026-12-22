// Runs everything on this machine: a fake GitHub, the function in Cloudflare's own runtime
// (wrangler dev), and the page. No account, network access or real document is needed.
//   npm run dev            then open http://localhost:8000
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../scripts/build-web.mjs';
import { FakeGitHub } from './fake-github.mjs';
import { makeApp, makeEnv } from './setup.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORTS = { page: 8000, function: 8787, github: 8788 };
const at = (port) => `http://localhost:${port}`;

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

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

export const PAGE = at(PORTS.page);

/** Builds the page and serves it. */
export async function startPage(api) {
  const dist = await build(api);
  await listen(PORTS.page, async (request) => {
    const path = normalize(new URL(request.url).pathname).replace(/\/$/, '/index.html');
    const body = await readFile(join(dist, path)).catch(() => null);
    return body ? new Response(body, { headers: { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' } }) : new Response('not found', { status: 404 });
  });
}

/** Runs the function. The settings go to wrangler as environment variables, so no secret is written to a file. */
export async function startFunction(settings) {
  const wrangler = spawn(join(root, 'node_modules/.bin/wrangler'), ['dev', '--config', 'function/wrangler.toml', '--port', String(PORTS.function), '--show-interactive-dev-session=false'], {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true', ...settings },
  });
  process.once('exit', () => wrangler.kill());
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit());
  for (let i = 0; ; i++) {
    if (await fetch(at(PORTS.function)).then(() => true, () => false)) break;
    if (i > 120 || wrangler.exitCode !== null) throw new Error('the function did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
  return at(PORTS.function);
}

export async function start(over = {}) {
  const app = makeApp();
  const github = await FakeGitHub.create({ app });
  await listen(PORTS.github, (request) => github.handle(request));
  await startPage(at(PORTS.function));
  const api = await startFunction(makeEnv(app, { GITHUB_API: at(PORTS.github), GITHUB_WEB: at(PORTS.github), WEB_URL: `${PAGE}/`, ...over }));
  return { github, page: PAGE, api };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { page } = await start();
  console.log(`\nOpen ${page}`);
}
