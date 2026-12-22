// The project introduction. The page can be read without signing in, so this holds only what the
// organization's public GitHub profile (https://github.com/keti-aegis-rm) already says.

export const PROJECT = {
  name: '제조 핵심기술 보호를 위한 AI 로봇/휴머노이드의 지능보호 및 보안 실행 기술 개발',
  text: '제조 현장에 로봇 파운데이션 모델(RFM)과 VLA(Vision-Language-Action) 모델 같은 Physical AI가 들어오면서, 로봇 지능 안에 담긴 공정 노하우와 제조 데이터를 지키는 기술이 필요해졌습니다. AEGIS-RM은 산업 로봇의 AI 운용 전 주기에 걸쳐 지능을 보호하고 보안 실행을 지원하는 기술을 개발합니다.',
  facts: [
    ['사업', '산업통상부 로봇산업기술개발사업'],
    ['전문기관', '한국산업기술기획평가원(KEIT)'],
    ['기간', '2026년 8월 ~ 2029년 12월'],
  ],
  fields: [
    ['하드웨어 기반 보안', 'Secure Boot, Chain-of-Trust, TEE 기반 모델과 데이터 보호'],
    ['지능과 제어 분리', '판단 지능과 제어 지능의 분리, ROS 2와 컨테이너 보안, Zero Trust 접근 정책, Fail-Safe'],
    ['데이터와 모델 보호', '모델 워터마킹, 비가역 학습, 모델 유출 방지'],
    ['거동 기반 안전성', '사이버 접근과 로봇 오동작 이상 탐지, 설명 가능한 판단 근거'],
    ['Agentic AI 보안 운용', '보안 이벤트 수집과 관제, 지식베이스 기반 자율 보안 대응, 제조 현장 실증'],
  ],
};

// `logo` is a file in web/logos; without it the name is shown as text. `emblem` marks a logo that
// does not contain the name, so both are shown. The README lists where each file comes from.
export const PARTNERS = [
  { role: '주관', name: '한국전자기술연구원', url: 'https://www.keti.re.kr', logo: 'keti.png' },
  { role: '공동', name: '서울대학교', url: 'https://www.snu.ac.kr', logo: 'snu.png', emblem: true },
  { role: '공동', name: '(주)엔키화이트햇', url: 'https://www.enki.co.kr', logo: 'enki.png' },
  { role: '공동', name: '로보웍스(주)', url: 'https://www.roboworks.co.kr', logo: 'roboworks.svg' },
  { role: '수요기업', name: '(주)경우정밀', url: 'https://www.kyoungwoo.kr', logo: 'kyoungwoo.png' },
];
