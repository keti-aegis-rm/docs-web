// The number ledger (numbers.csv in the documents repository) and the code tables.
// Format rules come from tools/number_ledger.py there: new rows go at the end, a number is
// never issued twice, and a cancelled number stays blocked.

const FIELDS = 'docid,title,org,requested_by,requested_on,status';
export const RESERVED = '할당';
export const CANCELLED = '취소';

/** Parses the ledger. A broken ledger is an error, because numbering without it could reuse a number. */
export function parseLedger(text) {
  const records = parseCsv(text);
  if (records.shift()?.cells.join(',') !== FIELDS) throw new Error('numbers.csv: unexpected header');
  return records.map(({ cells, start, end }, i) => {
    if (cells.length !== 6) throw new Error(`numbers.csv: wrong number of columns in row ${i + 1}`);
    const [docid, title, org, requestedBy, requestedOn, status] = cells;
    return { docid, title, org, requestedBy, requestedOn, status, start, end };
  });
}

/** Splits the text into rows. `start` and `end` say where a row is in the text, without its line ending. */

function parseCsv(text) {
  const rows = [];
  const cell = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/y;
  cell.lastIndex = text.startsWith('\uFEFF') ? 1 : 0;
  let row = [], start = cell.lastIndex;
  while (cell.lastIndex < text.length || row.length) {
    const m = cell.exec(text);
    if (!m) throw new Error('numbers.csv: cannot be parsed');
    row.push(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]);
    if (m[3] !== ',') {
      if (row.length > 1 || row[0]) rows.push({ cells: row, start, end: cell.lastIndex - m[3].length });
      row = [];
      start = cell.lastIndex;
      if (!m[3]) break;
    }
  }
  return rows;
}

const quote = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

const line = (r) => [r.docid, r.title, r.org, r.requestedBy, r.requestedOn, r.status].map(quote).join(',');

/** Adds a row at the end and leaves every other byte as it was. */
export function appendRow(text, row) {
  return `${text}${text.endsWith('\n') ? '' : '\n'}${line({ ...row, status: RESERVED })}\n`;
}

/** Changes fields of a row from parseLedger(text) and leaves every other row as it was. */
export function changeRow(text, row, fields) {
  return text.slice(0, row.start) + line({ ...row, ...fields }) + text.slice(row.end);
}

/** The highest number in use for the prefix plus one. */
export function nextNumber(prefix, docids) {
  let max = 0;
  for (const id of docids) {
    if (id.startsWith(`${prefix}-`) && /^\d{3}$/.test(id.slice(prefix.length + 1))) max = Math.max(max, Number(id.slice(-3)));
  }
  if (max >= 999) throw new Error(`${prefix}: no numbers left`);
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

/**
 * Reads the document types and organizations from tools/hwpx_meta.py, where the documents
 * repository defines them. This public repository must not hold a copy.
 */
export function parseCodes(source) {
  const table = (name) => {
    const body = new RegExp(`^${name} = \\{([^}]*)\\}`, 'm').exec(source)?.[1] ?? '';
    return Object.fromEntries([...body.matchAll(/'([A-Z-]+)':\s*'([^']*)'/g)].map((m) => [m[1], m[2]]));
  };
  const prefix = /^DOCID_RE = re\.compile\(r'\^([A-Z]+)-/m.exec(source)?.[1];
  const types = table('TYPES'), orgs = table('ORGS');
  if (!prefix || !Object.keys(types).length || !Object.keys(orgs).length) throw new Error('hwpx_meta.py: code tables not found');
  return { prefix, types, orgs };
}
