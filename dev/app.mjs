// Runs the page and the function on this machine against the real GitHub, with a GitHub App and a
// private test repository. The credentials are kept in the macOS keychain, never in a file.
//   npm run app:save -- owner/test-repo    asks for the App's credentials, checks and keeps them
//   npm run app -- owner/test-repo         then open http://localhost:8000
import { execFileSync } from 'node:child_process';
import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PAGE, startFunction, startPage } from './local.mjs';

const SERVICE = 'docs-web-app';
const API = 'https://api.github.com';
const root = fileURLToPath(new URL('..', import.meta.url));

// The command goes through standard input, because other processes can see arguments.
const keep = (name, value) => execFileSync('security', ['-i'], { input: `add-generic-password -U -s ${SERVICE} -a ${name} -w ${Buffer.from(value).toString('base64')}\n`, stdio: ['pipe', 'ignore', 'pipe'] });
const kept = (name) => {
  try {
    return Buffer.from(execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'base64').toString();
  } catch {
    throw new Error(`no ${name} in the keychain, run "npm run app:save" first`);
  }
};

function ask(question, hidden = false) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) rl._writeToOutput = (text) => { if (text.includes(question)) process.stdout.write(question); };
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); if (hidden) console.log(); resolve(answer.trim()); }));
}

async function github(path, authorization, options = {}) {
  const res = await fetch(API + path, { ...options, headers: { Accept: 'application/vnd.github+json', Authorization: authorization, 'User-Agent': 'docs-web', 'X-GitHub-Api-Version': '2022-11-28' } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** Asks GitHub about the App and its installation. Throws with the setting that is wrong. */
async function checkApp({ clientId, clientSecret, key }, repo) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 300, iss: clientId })}`;
  const jwt = `Bearer ${text}.${sign('sha256', Buffer.from(text), createPrivateKey(key)).toString('base64url')}`;
  const app = await github('/app', jwt);
  if (app.status !== 200) throw new Error(`GitHub refused the client ID or the private key (${app.status})`);
  // For a token that does not exist GitHub answers 404 or 422 when the client secret is right.
  const secret = await github(`/applications/${clientId}/token`, `Basic ${btoa(`${clientId}:${clientSecret}`)}`, { method: 'POST', body: JSON.stringify({ access_token: 'none' }) });
  if (secret.status === 401) throw new Error('GitHub refused the client secret');
  const at = await github(`/repos/${repo}/installation`, jwt);
  if (at.status !== 200) throw new Error(`the App is not installed on ${repo} (${at.status})`);
  for (const name of ['contents', 'pull_requests']) {
    if (at.body.permissions[name] !== 'write') throw new Error(`the App needs write permission for ${name}`);
  }
  console.log(`App ${app.body.slug}, installed on ${at.body.repository_selection === 'all' ? 'ALL repositories, please limit it to the test repository' : 'selected repositories'}`);
  return String(at.body.id);
}

async function save(repo) {
  const clientId = await ask('Client ID: ');
  const clientSecret = await ask('Client secret (not shown): ', true);
  const file = (await ask('Private key file (drag the .pem file here): ')).replace(/^(['"])(.*)\1$/, '$2').replace(/\\(.)/g, '$1').replace(/^~/, homedir());
  const key = await readFile(file, 'utf8');
  await checkApp({ clientId, clientSecret, key }, repo);
  for (const [name, value] of Object.entries({ clientId, clientSecret, key })) {
    keep(name, value);
    if (kept(name) !== value) throw new Error(`the keychain did not keep ${name}`);
  }
  console.log(`Saved in the keychain. You can delete ${file} now.`);
}

async function run(repo) {
  const app = { clientId: kept('clientId'), clientSecret: kept('clientSecret'), key: kept('key') };
  const installationId = await checkApp(app, repo);
  const api = await startFunction({
    DOCS_REPO: repo, WEB_URL: `${PAGE}/`, SESSION_KEY: randomBytes(32).toString('base64'),
    APP_CLIENT_ID: app.clientId, APP_CLIENT_SECRET: app.clientSecret, APP_INSTALLATION_ID: installationId, APP_PRIVATE_KEY: app.key,
  });
  await startPage(api);
  console.log(`\nUsing ${repo} on GitHub. Open ${PAGE}`);
}

const [command, repo = ''] = process.argv.slice(2);
try {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !['save', 'run'].includes(command)) throw new Error('name the test repository: npm run app -- owner/test-repo');
  const live = /^DOCS_REPO = "(.+)"$/m.exec(await readFile(`${root}function/wrangler.toml`, 'utf8'))[1];
  if (repo.toLowerCase() === live.toLowerCase()) throw new Error(`${live} holds the real documents, use a test repository`);
  await (command === 'save' ? save : run)(repo);
} catch (e) {
  console.error(`Stopped: ${e.message}`);
  process.exit(1);
}
