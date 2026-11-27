# 돈까스 홀덤

텍사스 홀덤(노리밋) 웹 게임. AI 대전과 방 게임(방 만들기·입장, 선택 비밀번호)을 지원합니다.
칩은 게임 안에서만 쓰는 가상 화폐이며 현금 충전·환전·거래 기능은 없습니다.

## 로컬 실행

Node 22.18 이상.

```sh
npm install
npm run dev      # http://localhost:8787
npm run check    # 타입 검사 + 테스트 + 빌드
```

관리자 기능을 로컬에서 쓰려면 저장소 루트에 `.dev.vars`를 만듭니다(커밋되지 않음).

```
ADMIN_KEY=12자이상의아무문자열
```

혼자서 방 입장을 시험할 때는 일반 창과 시크릿 창처럼 쿠키가 분리된 창을 사용하세요.

## 배포 (Cloudflare Workers Builds)

1. 저장소를 GitHub에 푸시합니다.
2. Cloudflare 대시보드 → Workers & Pages → Create → **Import a repository** → `NEMNEM1123/Dongatsu_Holdem`
   - Worker 이름: `dongatsu-holdem` (`wrangler.toml`의 `name`과 같아야 합니다)
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
3. 관리자 키를 설정합니다. 길고 추측하기 어려운 값을 쓰세요.
   ```sh
   npx wrangler secret put ADMIN_KEY
   ```
4. 배포된 주소에서 가입한 뒤 `/#/admin`에 키를 입력하면 그 계정이 관리자가 됩니다.

이후에는 `main`에 푸시하면 자동으로 배포됩니다.

## 버전 올리기

서버와 호환되지 않게 화면 쪽을 바꿨다면 `shared/rules.ts`의 `CLIENT_VERSION`과
`MIN_CLIENT_VERSION`을 함께 올립니다. 이전 화면을 열어 둔 사람에게 새로고침 안내가 뜹니다.

## 점검

관리자 화면에서 점검 모드를 켜면 새 게임이 막히고, 진행 중인 테이블은 이번 핸드가 끝난 뒤 닫힙니다.
Durable Object를 쓰는 서버는 배포할 때 접속이 끊길 수 있으니(자동으로 다시 연결됩니다),
큰 변경은 점검 모드를 켠 뒤 푸시하는 것이 안전합니다.
Durable Object 저장 구조(SQLite 테이블, 테이블 상태 모양)를 바꿀 때는 기존 데이터와의 호환을 먼저 확인하세요.

## 구조

| 위치 | 역할 |
|---|---|
| `shared/` | 카드, 족보, 핸드 상태 머신, 봇, 수치(`rules.ts`), 메시지 타입 |
| `worker/room.ts` | 테이블 운영(착석, 타이머, 이탈, 재연결). Cloudflare 비의존 |
| `worker/table.ts` | 테이블 Durable Object: 저장, WebSocket, 알람 |
| `worker/lobby.ts`, `records.ts` | 계정, 칩 이동, 방 목록, 기록, 리더보드 |
| `web/` | 화면 (Vite + TypeScript, 프레임워크 없음) |
