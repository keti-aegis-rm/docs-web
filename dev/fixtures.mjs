// Made-up documents and tables. Nothing here comes from the real documents repository.
import { buildZip } from '../web/lib/hwpx.js';

export const CODES = `# -*- coding: utf-8 -*-
ORG_CODES = 'ORGA|ORG-B'
DOCID_RE = re.compile(r'^DEMO-([A-Z]{3})-(%s)-(\\d{3})$' % ORG_CODES)
TYPES = {'AAA': '첫째 시험 문서', 'BBB': '둘째 시험 문서',
         'CCC': '셋째 시험 문서'}
ORGS = {'ORGA': '가나 시험 기관', 'ORG-B': '다라 시험 기관(주)'}
`;

export const LEDGER = `docid,title,org,requested_by,requested_on,status
DEMO-AAA-ORGA-001,첫 문서,ORGA,,,사용
DEMO-AAA-ORGA-004,"쉼표, 그리고 ""따옴표""",ORGA,member,2026-01-02,할당
DEMO-AAA-ORGA-005,취소한 문서,ORGA,member,2026-01-03,취소
DEMO-BBB-ORG-B-001,다른 사람 문서,ORG-B,other,2026-01-04,할당
DEMO-BBB-ORGA-001,"예정 문서, 하나",ORGA,,,할당
DEMO-BBB-ORGA-002,예정 문서 둘,ORGA,,,할당
DEMO-BBB-ORGA-003,신청한 문서,ORGA,other,2026-01-05,할당
DEMO-BBB-ORGA-004,취소한 예정 문서,ORGA,,,취소
DEMO-BBB-ORGA-005,쓰고 있는 문서,ORGA,,,사용
`;

export const REGISTER = JSON.stringify([{
  docid: 'DEMO-AAA-ORGA-001', title: '첫 문서', type: 'AAA', org: 'ORGA', version: 'v0.9', status: '작성중',
  file: 'aaa/DEMO-AAA-ORGA-001_첫문서.hwpx', status_effective: '작성중', baselines: [], updated: '2026-01-05',
  type_name: '첫째 시험 문서', org_name: '가나 시험 기관',
}]);

const cell = (text) => `<hp:tc name=""><hp:subList><hp:p id="0"><hp:run charPrIDRef="7">${text === null ? '' : `<hp:t>${text}</hp:t>`}</hp:run></hp:p></hp:subList><hp:cellSz width="1"/></hp:tc>`;
const table = (rows) => `<hp:p id="1"><hp:run charPrIDRef="1"><hp:tbl id="9">${rows.map((r) => `<hp:tr>${r.map(cell).join('')}</hp:tr>`).join('')}</hp:tbl></hp:run></hp:p>`;
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export const INFO = {
  문서번호: 'DEMO-AAA-ORGA-nnn', 문서명: '(문서명)', '버전 / 상태': 'v0.1 / 작성중', 작성: '(작성자)',
  '저장 경로': '(올리면 자동 기재)', '등록 태그': '(올리면 자동 기재)', '배포 범위': 'AEGIS-RM (참여기관 한정)',
};

/** An hwpx with a cover table, the information table and `padding` bytes that do not compress. */
export async function makeHwpx(values = {}, { padding = 0, paragraphs = 3, extra = [] } = {}) {
  const info = { ...INFO, ...values };
  const body = Array.from({ length: paragraphs }, (_, i) => `<hp:p id="${i + 10}"><hp:run charPrIDRef="1"><hp:t>본문 ${i} ${'가나다라 '.repeat(20)}</hp:t></hp:run></hp:p>`).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hs:sec xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section">`
    + `<hp:p id="0"><hp:run charPrIDRef="1"><hp:t>표지</hp:t></hp:run></hp:p>${table([['문서번호', escape(info['문서번호'])]])}`
    + `${table([['항목', '내용'], ...Object.entries(info).map(([k, v]) => [k, escape(v)])])}${body}</hs:sec>`;
  const files = [['mimetype', 'application/hwp+zip'], ['Contents/header.xml', '<head/>'], ['Contents/section0.xml', xml], ...extra];
  if (padding) {
    const noise = new Uint8Array(padding);
    for (let i = 0; i < padding; i += 65536) crypto.getRandomValues(noise.subarray(i, Math.min(i + 65536, padding)));
    files.push(['BinData/image1.png', noise]);
  }
  return buildZip(files);
}
