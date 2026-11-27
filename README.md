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

## 개발자 메뉴

관리자 계정은 로비의 **개발자** 버튼에서 테이블, 유저, 시스템 설정을 볼 수 있습니다.

- **정지:** 로그인 세션을 끊고 앉아 있던 테이블에서 내보냅니다. 순위에서도 빠집니다. 해제할 수 있습니다.
- **삭제:** 계정과 개인 기록, 칩 이동 기록을 지웁니다. 되돌릴 수 없습니다.
- IP나 기기를 막지는 않으므로 정지된 사람이 새 계정을 만들 수 있습니다.

## 건의 사항

로비 아래의 **건의 사항 보내기**에서 버그·건의·기타 글을 보냅니다(하루 5개). 보낸 사람은 처리 상태와 답변을 볼 수 있고,
관리자는 개발자 메뉴의 **건의** 탭에서 답변·처리·삭제합니다. 새 글 알림은 없으니 가끔 확인하세요.

## 소리

배경음악과 효과음은 음원 파일 없이 브라우저에서 합성합니다(`web/audio/synth.ts`).
설정창(⚙)에서 각각 끄거나 음량을 바꿉니다. 브라우저 정책상 화면을 한 번 누른 뒤부터 소리가 납니다.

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
