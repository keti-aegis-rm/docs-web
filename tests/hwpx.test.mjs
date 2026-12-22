import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HwpxError, buildZip, compareVersions, documentPath, parseInfo, readInfo, stamp, templateValues, validate } from '../web/lib/hwpx.js';
import { INFO, makeHwpx } from '../dev/fixtures.mjs';

const values = templateValues({ docid: 'DEMO-AAA-ORGA-007', title: '이름 <a> & "b" (초안)', orgName: '가나 시험 기관', author: '홍길동', scope: '공개', date: '2026-01-02' });

test('a filled template reads back with the same values', async () => {
  const { bytes, done } = await stamp(await makeHwpx(), values);
  assert.deepEqual(done.sort(), Object.keys(values).sort());
  const rows = await readInfo(bytes);
  for (const [k, v] of Object.entries(values)) assert.equal(rows[k], v, k);
  assert.equal(rows['버전 / 상태'], INFO['버전 / 상태']);
  assert.deepEqual(validate(parseInfo(rows), 'DEMO-AAA-ORGA-007'), { errors: [], warnings: [] });
});

test('text split over runs, empty cells and nested tables are read', async () => {
  const run = (...t) => t.map((s) => `<hp:run charPrIDRef="1"><hp:t>${s}</hp:t></hp:run>`).join('');
  const row = (k, v) => `<hp:tr><hp:tc><hp:p>${k}</hp:p></hp:tc><hp:tc><hp:p>${v}</hp:p></hp:tc></hp:tr>`;
  const info = `<hp:tbl>${row(run('문서', '번호'), run('DEMO-AAA-', 'ORGA-001'))}${row(run('저장 경로'), '<hp:run charPrIDRef="3"/>')}${row(run('문서명'), run('A &amp; &#48148;'))}</hp:tbl>`;
  const outer = `<hp:tbl><hp:tr><hp:tc><hp:p><hp:run>${info}</hp:run></hp:p></hp:tc></hp:tr></hp:tbl>`;
  const file = await buildZip([['mimetype', 'x'], ['Contents/section0.xml', '<s/>'], ['Contents/section1.xml', `<s><hp:p>${outer}</hp:p></s>`]]);
  const rows = await readInfo(file);
  assert.equal(rows['문서번호'], 'DEMO-AAA-ORGA-001');
  assert.equal(rows['저장 경로'], '');
  assert.equal(rows['문서명'], 'A & 바');
  const filled = await readInfo((await stamp(file, { '저장 경로': 'a/b' })).bytes);
  assert.equal(filled['저장 경로'], 'a/b');
});

test('a file without the table is refused', async () => {
  await assert.rejects(readInfo(await buildZip([['mimetype', 'x'], ['Contents/section0.xml', '<s><hp:tbl><hp:tr></hp:tbl></s>']])), HwpxError);
  await assert.rejects(readInfo(new Uint8Array(0)), HwpxError);
});

test('text that unpacks to an extreme size is refused', async () => {
  const bomb = await buildZip([['mimetype', 'x'], ['Contents/section0.xml', new Uint8Array(45 * 1024 * 1024)]]);
  assert.ok(bomb.length < 100_000);
  await assert.rejects(readInfo(bomb), /너무 커서/);
});

test('versions compare by number and paths leave out what a file name cannot hold', () => {
  assert.ok(compareVersions('v0.10', 'v0.9') > 0);
  assert.ok(compareVersions('v1.0', 'v0.17') > 0);
  assert.equal(documentPath('DEMO-AAA-ORG-B-001', '이름 / 둘: (초안) ?'), 'aaa/DEMO-AAA-ORG-B-001_이름둘.hwpx');
  assert.equal(documentPath('DEMO-AAA-ORGA-001', '(초안)'), 'aaa/DEMO-AAA-ORGA-001_문서.hwpx');
});

// The real templates stay out of this repository. With a clone of the documents repository next to
// this one (or DOCS_DIR set), every file there must give the same result as tools/hwpx_meta.py.
const docs = process.env.DOCS_DIR ?? fileURLToPath(new URL('../../docs', import.meta.url));
const PYTHON = `
import json, sys, zipfile
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
import hwpx_meta as hm
src, ours, theirs, values = sys.argv[2], sys.argv[3], sys.argv[4], json.loads(sys.argv[5])
done = hm.stamp(src, theirs, values)
a, b = zipfile.ZipFile(ours), zipfile.ZipFile(theirs)
assert a.testzip() is None
print(json.dumps({'info': hm.read_info(src), 'done': done, 'names': a.namelist() == b.namelist(),
                  'different': [n for n in b.namelist() if a.read(n) != b.read(n)],
                  'mimetype_stored': a.infolist()[0].compress_type == 0}))
`;

test('same result as the Python tool on the real files', { skip: !existsSync(join(docs, 'tools/hwpx_meta.py')) && 'no clone of the documents repository' }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'docs-web-'));
  let count = 0;
  try {
    for (const dir of readdirSync(docs, { withFileTypes: true }).filter((d) => d.isDirectory() && !/^[._]/.test(d.name))) {
      for (const name of readdirSync(join(docs, dir.name)).filter((n) => n.endsWith('.hwpx'))) {
        const src = join(docs, dir.name, name), ours = join(work, 'ours.hwpx');
        const bytes = new Uint8Array(readFileSync(src));
        const { bytes: filled, done } = await stamp(bytes, values);
        writeFileSync(ours, filled);
        const py = JSON.parse(execFileSync('python3', ['-c', PYTHON, join(docs, 'tools'), src, ours, join(work, 'theirs.hwpx'), JSON.stringify(values)], { encoding: 'utf8' }));
        assert.deepEqual(await readInfo(bytes), py.info);
        assert.deepEqual({ done, names: py.names, different: py.different, stored: py.mimetype_stored }, { done: py.done, names: true, different: [], stored: true });
        count++;
      }
    }
  } finally {
    rmSync(work, { recursive: true });
  }
  console.log(`compared ${count} files`);
  assert.ok(count > 0);
});
