# 한걸음 배포 구조

## 운영 사이트

한걸음의 운영 주소는 [onestep.dayess.win](https://onestep.dayess.win/)이며 Cloudflare Worker `onestep`에서 제공한다. GitHub `2608-art/walking_travel`의 `main`이 Workers Builds에 연결돼 있다.

1. 최신 `main`에서 수정하고 `npm run sync:preview`, `npm run build`, `npm test`와 변경 기능에 맞는 검사를 실행한다.
2. 원본과 추적 중인 배포·미리보기 산출물을 같은 PR로 올리고 `main`에 병합한다.
3. 병합 커밋의 `Workers Builds: onestep` 검사를 확인하고, 운영 주소에서 해당 변경이 실제로 동작하는지 확인한다. 자동 빌드가 실패하면 원인을 해결해 재시도한다. 수동 배포가 필요하면 같은 커밋으로 빌드하고, `wrangler.toml`의 기존 Worker와 운영 계정을 확인한 후 `wrangler deploy --keep-vars`를 사용한다.

## 구글 로그인과 내 숙소

- 한걸음 전용 Google Auth Platform 웹 클라이언트는 운영 주소를 승인된 자바스크립트 원본으로 사용한다. Worker는 `GOOGLE_AUTH_ORIGIN`과 `GOOGLE_CLIENT_ID`에 해당하는 로그인만 검증한다. 클라이언트 ID는 웹 버튼에서 사용하는 공개 식별자다.
- 배포 전 D1의 `0002_account_lodgings.sql`을 적용한다. 운영 DB는 기존 경로 테이블을 별도 절차로 이미 만들었으므로, 이전 SQL을 재실행하지 않고 새 마이그레이션만 적용한다. 이후 기록이 비어 있는 환경은 먼저 테이블과 마이그레이션 이력을 확인한다.
- 대전 장소의 내 상세정보를 배포하기 전에 D1에 `0003_account_place_details.sql`을 적용한다. 기존 운영 DB에서 초기 경로 테이블이 이미 존재하면 새 SQL만 적용한다.
- `npm test`에서 구글 응답 서명 검증, 일회용 로그인 확인값, 세션 종료, 계정별 숙소와 장소 상세정보 분리 및 요청 검증을 검사한다.

## 기존 ChatGPT Sites 배포 이력

2026-10-04에 기존 정적 배포를 같은 Site ID의 Worker 배포로 전환했다. 이 섹션의 Sites 배포 이력과 당시 운영 구조는 참고용이다.

- `public/`: 화면·데이터·마스코트·서비스 워커의 기준 원본. `한걸음/travel-app/dist/`는 로컬 Python 미리보기용 복사본이며 `npm run sync:preview`로 갱신한다. 오래된 로컬 복사본을 `public/`에 덮어쓰지 않는다.
- `worker/index.js`: 배포용 주소 검색, 도보/대중교통 API 중계. 로컬 `한걸음/travel-app/server.py`의 동작을 Worker 환경에 맞게 옮겼다. 키는 서버 비밀값 `KAKAO_REST_API_KEY`로만 읽는다.
- `db/schema.ts`, `drizzle/`: 등록 구간 캐시와 일별 API 사용량의 D1 스키마/마이그레이션. 개인 계획표는 기존 기기 저장 흐름을 유지한다.
- `scripts/build.mjs`: 최신 장소 데이터의 등록 ID·좌표를 서버 코드에 넣고 `dist/server/index.js`, `dist/client/`, `dist/.openai/hosting.json`을 생성한다.
- `scripts/verify-worker.mjs`: 실제 SQLite에 마이그레이션을 적용하고 API 대역으로 등록 구간 저장, 임의 주소 제외, 중복·일일 한도·정적 파일 전달을 검사한다.

등록 장소 사이의 방향별 구간만 D1에 저장한다. 임의 주소·현재 위치·좌표 불일치 구간은 저장하거나 읽지 않는다. 동일 Worker의 동시 조회는 합치며 다른 Worker 간에도 기본키로 중복 행을 방지한다. 주소 요청 자체는 저장하지 않고 일별 API 횟수만 센다. 일일 안전 한도는 주소 검색·키워드 검색·도보·대중교통 각각 200회이며, 실제 외부 요청당 센다. 내 숙소에서는 입력에 맞는 검색을 먼저 실행하고 결과가 있으면 추가 조회를 생략한다. 도보 API 한도 이후에도 이미 저장된 등록 구간은 재사용한다.

업데이트 순서: GitHub `walking_travel`에서 `public/` 수정 → `npm run sync:preview`로 로컬 화면 갱신 → 서버 변경이 있으면 Worker에도 반영 → 스키마 변경 시 `drizzle-kit generate`와 SQL 검사 → `npm run build` → `npm test` → 기존 Site 소스를 열고 검증된 배포 파일을 동기화 → Sites workflow로 소스·아카이브 저장 → 기존 접근 범위로 배포 → 공식 배포 상태 성공 확인. GitHub 병합만으로 사이트가 자동 배포되지는 않는다.

배포 아카이브에는 `.env`, 로컬 SQLite, 사용자 계획, 시험 로그를 넣지 않는다. 이미 적용한 마이그레이션은 수정하지 않고 새 파일로 추가한다. 데이터는 새 지역이 늘 때 지역 데이터와 함께 갱신하며, 모든 외부 주소 주변의 관광 정보를 자동 조사하는 기능은 아니다.
