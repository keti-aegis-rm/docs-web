// Copies web/ and the Pretendard font to dist/. A local run passes settings that replace the ones in
// web/config.js, for a test repository or a fake GitHub.
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../web/config.js';

const root = fileURLToPath(new URL('..', import.meta.url));

export async function build({ out = `${root}dist`, settings } = {}) {
  await rm(out, { recursive: true, force: true });
  await cp(`${root}web`, out, { recursive: true });
  // The font is served from the page's own site, so no visitor's address goes to a font service.
  // It comes in small parts, and a browser loads only the parts with the characters on screen.
  const font = `${root}node_modules/pretendard`;
  await cp(`${font}/dist/web/variable/woff2-dynamic-subset`, `${out}/fonts/woff2-dynamic-subset`, { recursive: true });
  await cp(`${font}/dist/web/variable/pretendardvariable-dynamic-subset.css`, `${out}/fonts/pretendard.css`);
  await cp(`${font}/dist/LICENSE.txt`, `${out}/fonts/LICENSE.txt`);
  if (settings) {
    const config = { ...CONFIG, ...settings };
    await writeFile(`${out}/config.js`, `export const CONFIG = ${JSON.stringify(config)};\n`);
    const page = await readFile(`${out}/index.html`, 'utf8');
    await writeFile(`${out}/index.html`, page.replace(`connect-src ${CONFIG.api}`, `connect-src ${config.api}`));
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await build());
