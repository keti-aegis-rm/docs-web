// Copies web/ to dist/ and writes the address of the function into the page.
//   API_ORIGIN=https://docs-web.example.workers.dev node scripts/build-web.mjs
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export async function build(apiOrigin, out = `${root}dist`) {
  const url = new URL(apiOrigin);
  if (url.origin !== apiOrigin) throw new Error(`API_ORIGIN must be an origin without a path: ${apiOrigin}`);
  await rm(out, { recursive: true, force: true });
  await cp(`${root}web`, out, { recursive: true });
  const page = await readFile(`${out}/index.html`, 'utf8');
  await writeFile(`${out}/index.html`, page.replaceAll('__API_ORIGIN__', apiOrigin));
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.env.API_ORIGIN) throw new Error('set API_ORIGIN to the address of the function');
  console.log(await build(process.env.API_ORIGIN));
}
