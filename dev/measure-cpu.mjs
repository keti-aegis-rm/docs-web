// Measures the CPU time of an upload in Cloudflare's runtime on this machine.
// Two figures per case:
//   function  time the function's own code was on the CPU, from the runtime's profiler. This is
//             the closest match to the CPU time that Cloudflare counts against its limit.
//   process   CPU time of the workerd processes, which adds the runtime's network work and
//             wrangler's proxy. The true figure is not above this on the same machine.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import WebSocket from 'ws'; // wrangler's inspector refuses the handshake of Node's own WebSocket
import { makeHwpx } from './fixtures.mjs';
import { start } from './local.mjs';

const MB = 1024 * 1024;
const ROUNDS = 20;
const { github, api } = await start({ MAX_UPLOAD_BYTES: String(100 * MB) });

const listener = Number(execFileSync('lsof', ['-nP', '-iTCP:8787', '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).split('\n')[0]);
const all = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' }).trim().split('\n').map((l) => /(\d+)\s+(\d+)\s+(.*)/.exec(l));
const family = (pid) => [pid, ...all.filter((p) => Number(p[2]) === pid).flatMap((p) => family(Number(p[1])))];
const root = (pid) => { const p = all.find((x) => Number(x[1]) === pid); return Number(p[2]) === process.pid ? pid : root(Number(p[2])); };
const workers = family(root(listener)).filter((pid) => all.find((p) => Number(p[1]) === pid)?.[3].endsWith('workerd'));
const cpu = () => execFileSync('ps', ['-o', 'time=', '-p', workers.join(',')], { encoding: 'utf8' }).trim().split('\n')
  .reduce((sum, t) => sum + t.trim().split(':').reduce((a, x) => a * 60 + Number(x), 0) * 1000, 0);

const secret = randomBytes(32).toString('base64url');
const login = await fetch(`${api}/auth/login?challenge=${createHash('sha256').update(secret).digest('base64url')}`, { redirect: 'manual' });
const consent = await fetch(`${login.headers.get('Location')}&as=member`, { redirect: 'manual' });
const back = await fetch(consent.headers.get('Location'), { redirect: 'manual', headers: { Cookie: login.headers.get('Set-Cookie').split(';')[0] } });
const { session } = await (await fetch(`${api}/auth/session`, { method: 'POST', body: JSON.stringify({ grant: back.headers.get('Location').split('#grant=')[1], secret }) })).json();
const headers = { Authorization: `Bearer ${session}` };

const [target] = await (await fetch('http://127.0.0.1:9229/json')).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let calls = 0;
const inspector = (method, params) => new Promise((resolve) => {
  const id = ++calls;
  const hear = ({ data }) => {
    const answer = JSON.parse(data);
    if (answer.id !== id) return;
    socket.removeEventListener('message', hear);
    resolve(answer.result);
  };
  socket.addEventListener('message', hear);
  socket.send(JSON.stringify({ id, method, params }));
});
await inspector('Profiler.enable');
await inspector('Profiler.setSamplingInterval', { interval: 100 });

/** Milliseconds in the profile that were not idle. */
function busy({ nodes, samples, timeDeltas }) {
  const idle = new Set(nodes.filter((n) => ['(idle)', '(root)'].includes(n.callFrame.functionName)).map((n) => n.id));
  const program = new Set(nodes.filter((n) => n.callFrame.functionName === '(program)').map((n) => n.id));
  let own = 0, native = 0;
  samples.forEach((id, i) => {
    if (program.has(id)) native += timeDeltas[i];
    else if (!idle.has(id)) own += timeDeltas[i];
  });
  return { own: own / 1000, native: native / 1000 };
}

async function measure(label, request) {
  for (let i = 0; i < 5; i++) await request(); // warm up
  const before = cpu();
  for (let i = 0; i < ROUNDS; i++) await request();
  const total = (cpu() - before) / ROUNDS;
  await inspector('Profiler.start');
  for (let i = 0; i < ROUNDS; i++) await request();
  const { own, native } = busy((await inspector('Profiler.stop')).profile);
  console.log(`${label}: function ${(own / ROUNDS).toFixed(1)} ms (outside JavaScript ${(native / ROUNDS).toFixed(1)} ms), process ${total.toFixed(1)} ms per request`);
}

console.log(`\nworkerd processes: ${workers.join(', ')}, ${ROUNDS} requests each`);
await measure('account check only (GET /api/me)', async () => { await (await fetch(`${api}/api/me`, { headers })).text(); });
const id = 'DEMO-AAA-ORGA-004';
for (const [size, paragraphs] of [[0.25, 500], [1, 3000], [5, 3000], [10, 3000], [20, 3000]]) {
  const file = await makeHwpx({ 문서번호: id, 문서명: '큰 문서' }, { padding: size * MB, paragraphs });
  await measure(`upload of ${(file.length / MB).toFixed(1)} MB`, async () => {
    const res = await fetch(`${api}/api/documents/${id}`, { method: 'PUT', headers, body: file });
    if (res.status !== 201) throw new Error(`${res.status} ${await res.text()}`);
    github.log.length = 0;
  });
}
process.exit();
