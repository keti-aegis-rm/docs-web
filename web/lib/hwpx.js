// Reads and fills the "document information" table of an hwpx file (a zip of XML parts).
// Used unchanged by the page (fill in a template, check a file before upload) and by the
// function (check an uploaded file). The behavior follows tools/hwpx_meta.py of the
// documents repository: read_info, parse_info, validate and stamp.

const SECTION = /^Contents\/section(\d+)\.xml$/;
const INFO_KEYS = ['문서번호', '저장 경로']; // the table that has both rows is the information table
const STATUSES = ['작성중', '검토중', '승인', '등록'];
const SCOPES = ['AEGIS-RM', '공개'];
const VERSION = /^v(\d+)\.(\d+)$/;
export const MAX_SECTION_BYTES = 40 * 1024 * 1024;

export class HwpxError extends Error {}

// ---------------------------------------------------------------- zip

function readZip(bytes) {
  try {
    return zipEntries(bytes);
  } catch (e) {
    if (e instanceof RangeError) throw new HwpxError('hwpx 파일이 손상되었습니다');
    throw e;
  }
}

function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o) => view.getUint16(o, true);
  const u32 = (o) => view.getUint32(o, true);
  let end = bytes.length - 22;
  const stop = Math.max(0, end - 65535);
  while (end >= stop && u32(end) !== 0x06054b50) end--;
  if (end < stop || end < 0) throw new HwpxError('hwpx 파일이 아닙니다. 한글에서 hwpx로 다시 저장해 주세요');
  const count = u16(end + 10);
  let at = u32(end + 16);
  const names = new TextDecoder();
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (u32(at) !== 0x02014b50) throw new HwpxError('hwpx 파일의 목록이 손상되었습니다');
    const nameLen = u16(at + 28), extraLen = u16(at + 30), commentLen = u16(at + 32);
    const local = u32(at + 42), size = u32(at + 20);
    if (u32(local) !== 0x04034b50) throw new HwpxError('hwpx 파일의 항목이 손상되었습니다');
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (start + size > bytes.length) throw new HwpxError('hwpx 파일이 잘렸습니다');
    entries.push({
      name: names.decode(bytes.subarray(at + 46, at + 46 + nameLen)),
      flags: u16(at + 8), method: u16(at + 10), time: u16(at + 12), date: u16(at + 14),
      crc: u32(at + 16), size, rawSize: u32(at + 24), attrs: u32(at + 38),
      data: bytes.subarray(start, start + size),
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function pipe(bytes, transform, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new HwpxError('본문이 너무 커서 읽을 수 없습니다');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

async function entryText(entry) {
  if (entry.flags & 1) throw new HwpxError('암호가 걸린 파일은 올릴 수 없습니다');
  let raw;
  if (entry.method === 0) raw = entry.data;
  else if (entry.method === 8) {
    try {
      raw = await pipe(entry.data, new DecompressionStream('deflate-raw'), MAX_SECTION_BYTES);
    } catch (e) {
      throw e instanceof HwpxError ? e : new HwpxError('hwpx 본문의 압축을 풀 수 없습니다');
    }
  } else throw new HwpxError('지원하지 않는 압축 방식입니다');
  return new TextDecoder().decode(raw);
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function writeZip(entries) {
  const enc = new TextEncoder();
  const parts = [], directory = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const flags = e.flags & ~8; // sizes are in the local header, so there is no data descriptor
    const common = new DataView(new ArrayBuffer(26));
    [20, flags, e.method, e.time, e.date].forEach((v, i) => common.setUint16(i * 2, v, true));
    common.setUint32(10, e.crc, true);
    common.setUint32(14, e.data.length, true);
    common.setUint32(18, e.rawSize, true);
    common.setUint16(22, name.length, true);
    const head = new Uint8Array(common.buffer);
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), head, name, e.data);
    const tail = new DataView(new ArrayBuffer(14)); // comment length, disk, internal and external attributes, offset
    tail.setUint32(6, e.attrs, true);
    tail.setUint32(10, offset, true);
    directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), head, new Uint8Array(tail.buffer), name);
    offset += 30 + name.length + e.data.length;
  }
  const dirSize = directory.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...directory, new Uint8Array(end.buffer)];
  const out = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}

/** Builds a zip from [name, text] pairs. The first entry is stored, as hwpx requires for "mimetype". */
export async function buildZip(files) {
  const entries = [];
  for (const [i, [name, content]] of files.entries()) {
    const raw = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const method = i === 0 ? 0 : 8;
    const data = method ? await pipe(raw, new CompressionStream('deflate-raw')) : raw;
    entries.push({ name, flags: 0, method, time: 0, date: 0x21, crc: crc32(raw), rawSize: raw.length, attrs: 0, data });
  }
  return writeZip(entries);
}

const sections = (entries) => entries
  .filter((e) => SECTION.test(e.name))
  .sort((a, b) => SECTION.exec(a.name)[1] - SECTION.exec(b.name)[1]);

// ---------------------------------------------------------------- reading the table

function unescapeXml(s) {
  if (!s.includes('&')) return s;
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return s.replace(/&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|(\w+));/g, (all, hex, dec, name) => {
    if (name) return named[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** Returns the rows of the first table in document order that has every INFO_KEYS row, or null. */
function findInfo(xml) {
  const tag = /<(\/?)([^\s<>\/]+)[^<>]*?(\/?)>/g;
  const first = xml.indexOf('<hp:tbl');
  if (first < 0) return null;
  tag.lastIndex = first;
  const tables = []; // open tables, innermost last
  const stack = [];
  let textFrom = -1;
  let found = null; // {rows, index}: an outer table closes later but comes first in the document
  let index = 0;
  const addText = (s) => {
    for (const t of tables) if (t.cell) t.cell[t.cell.length - 1] += s;
  };
  for (let m; (m = tag.exec(xml));) {
    const [, close, name, selfClose] = m;
    if (name[0] === '?' || name[0] === '!') continue;
    if (textFrom >= 0) { // text up to the first child element, as ElementTree's .text
      addText(unescapeXml(xml.slice(textFrom, m.index)));
      textFrom = -1;
    }
    const table = tables[tables.length - 1];
    if (!close) {
      if (name === 'hp:tbl' && !selfClose) tables.push({ rows: {}, depth: stack.length, index: index++, tr: null, cell: null });
      else if (table) {
        const under = stack.length - table.depth;
        if (name === 'hp:tr' && under === 1) table.tr = [];
        else if (name === 'hp:tc' && under === 2 && table.tr) table.cell = [''];
        else if (name === 'hp:p') for (const t of tables) if (t.cell) t.cell.push('');
        if (name === 'hp:t' && !selfClose) textFrom = tag.lastIndex;
      }
      if (!selfClose) stack.push(name);
      continue;
    }
    if (stack.pop() !== name) return null;
    if (!table) continue;
    const under = stack.length - table.depth;
    if (name === 'hp:tc' && under === 2 && table.cell) {
      table.tr?.push(table.cell.slice(1).join('\n').trim());
      table.cell = null;
    } else if (name === 'hp:tr' && under === 1 && table.tr) {
      if (table.tr.length >= 2) table.rows[table.tr[0]] = table.tr[1];
      table.tr = null;
    } else if (name === 'hp:tbl') {
      tables.pop();
      if (INFO_KEYS.every((k) => k in table.rows) && (!found || table.index < found.index)) found = table;
      if (found && !tables.length) return found.rows;
      if (!tables.length) { // skip the text between tables
        const next = xml.indexOf('<hp:tbl', tag.lastIndex);
        if (next < 0) return null;
        tag.lastIndex = next;
        stack.length = 0;
      }
    }
  }
  return null;
}

/** Unpacks a section only as far as the information table, which is near the start of a document. */
async function findInfoIn(entry) {
  if (entry.method !== 8 || entry.flags & 1) return findInfo(await entryText(entry));
  const reader = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const decoder = new TextDecoder();
  let xml = '', total = 0, next = 128 * 1024;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return findInfo(xml + decoder.decode());
      total += value.length;
      if (total > MAX_SECTION_BYTES) throw new HwpxError('본문이 너무 커서 읽을 수 없습니다');
      xml += decoder.decode(value, { stream: true });
      if (total < next) continue;
      const rows = findInfo(xml);
      if (rows) return rows;
      next = total * 2; // each try starts over, so double the step
    }
  } catch (e) {
    throw e instanceof HwpxError ? e : new HwpxError('hwpx 본문의 압축을 풀 수 없습니다');
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Reads the information table as {row name: value}. Throws HwpxError when there is none. */
export async function readInfo(bytes) {
  for (const e of sections(readZip(bytes))) {
    const rows = await findInfoIn(e);
    if (rows) return rows;
  }
  throw new HwpxError('"문서 정보" 표를 찾지 못했습니다. 템플릿으로 작성하고 표의 왼쪽 칸 이름은 바꾸지 말아 주세요');
}

/** Turns the table rows into document fields. */
export function parseInfo(rows) {
  const get = (k) => (rows[k] ?? '').trim();
  const [version, ...status] = get('버전 / 상태').split('/');
  return {
    docid: get('문서번호'), title: get('문서명'),
    version: version.trim(), status: status.join('/').trim(),
    scope: get('배포 범위').split('(')[0].trim(),
  };
}

/** Format check of the parsed fields. Returns {errors, warnings}. */
export function validate(info, docid) {
  const errors = [], warnings = [];
  if (info.docid !== docid) errors.push(`파일의 문서번호는 "${info.docid}"인데 올리려는 번호는 "${docid}"입니다`);
  if (!info.title) errors.push('문서명이 비어 있습니다');
  if (!VERSION.test(info.version)) errors.push(`버전 형식 오류: "${info.version}" (v0.1, v1.0 형식)`);
  if (info.status && !STATUSES.includes(info.status)) warnings.push(`상태 값 확인: "${info.status}" (작성중/검토중/승인)`);
  if (!SCOPES.includes(info.scope)) warnings.push(`배포 범위 확인: "${info.scope}" (AEGIS-RM 또는 공개)`);
  return { errors, warnings };
}

/** Compares two versions such as v0.9 and v0.10. Returns a negative, zero or positive number. */
export function compareVersions(a, b) {
  const x = VERSION.exec(a), y = VERSION.exec(b);
  if (!x || !y) return NaN;
  return x[1] - y[1] || x[2] - y[2];
}

/** The path a new document gets: {type}/{docid}_{title without spaces and parentheses}.hwpx */
export function documentPath(docid, title) {
  const slug = title.replace(/\(.*?\)/g, '').replace(/[\s/\\:*?"<>|]+/g, '') || '문서';
  return `${docid.split('-')[1].toLowerCase()}/${docid}_${slug}.hwpx`;
}

// ---------------------------------------------------------------- filling in the table

const T = '<hp:t(?:\\s[^>]*)?>(.*?)</hp:t>|<hp:t\\s*/>';
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const plain = (s) => [...s.matchAll(new RegExp(T, 'gs'))].map((m) => m[1] ?? '').join('').replace(/<[^>]+>/g, '').trim();

/** Puts value in the first text piece of a cell and empties the others. */
function setCell(cell, value) {
  const pieces = [...cell.matchAll(new RegExp(T, 'gs'))];
  const text = `<hp:t>${escapeXml(value)}</hp:t>`;
  if (!pieces.length) {
    const run = /<hp:run charPrIDRef="(\d+)"\s*\/>/.exec(cell);
    if (!run) throw new HwpxError('값 칸의 구조를 알 수 없습니다');
    return `${cell.slice(0, run.index)}<hp:run charPrIDRef="${run[1]}">${text}</hp:run>${cell.slice(run.index + run[0].length)}`;
  }
  const keep = cell.includes('<hp:ctrl') || cell.includes('<hp:fieldBegin');
  let i = 0;
  return cell.replace(new RegExp(T, 'gs'), (piece) => (i++ === 0 ? text : keep ? piece : '<hp:t/>'));
}

/**
 * Returns a copy of the file with the given rows filled in, and the names of the rows it changed.
 * The document number is changed in every table that has the row (the cover too), other rows
 * only where they come first. The XML is edited in place, not serialized again.
 */
export async function stamp(bytes, values) {
  const done = new Set();
  const entries = readZip(bytes);
  for (const e of entries) {
    if (!SECTION.test(e.name)) continue;
    const xml = await entryText(e);
    const changed = xml.replace(/<hp:tr>.*?<\/hp:tr>/gs, (tr) => {
      const cells = [...tr.matchAll(/<hp:tc\b.*?<\/hp:tc>/gs)];
      if (cells.length < 2) return tr;
      const label = plain(cells[0][0]);
      if (!Object.hasOwn(values, label) || (done.has(label) && label !== '문서번호')) return tr;
      done.add(label);
      const c = cells[1];
      return tr.slice(0, c.index) + setCell(c[0], values[label]) + tr.slice(c.index + c[0].length);
    });
    if (changed === xml) continue;
    const raw = new TextEncoder().encode(changed);
    Object.assign(e, { method: 8, rawSize: raw.length, crc: crc32(raw), data: await pipe(raw, new CompressionStream('deflate-raw')) });
  }
  return { bytes: writeZip(entries), done: [...done] };
}

/** The values a template gets for a reserved number. */
export function templateValues({ docid, title, orgName, author, scope, date }) {
  return {
    문서번호: docid,
    문서명: title,
    작성: `${orgName} ${author} (작성일 ${date})`,
    '저장 경로': documentPath(docid, title),
    '등록 태그': `${docid}-v1.0`,
    '배포 범위': `${scope} (AEGIS-RM: 참여기관 한정 / 공개: 외부 공개 가능)`,
  };
}
