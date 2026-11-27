# 돈까스 홀덤

작업 지시서: @HOLDEM_PLAN.md

## 명령
- `npm run dev` — 프론트 빌드 후 `wrangler dev` (http://localhost:8787)
- `npm test` — 단위 테스트 (Node 내장 테스트 러너, TS 직접 실행)
- `npm run check` — 타입 검사 + 테스트 + 빌드

## 규칙
- 게임 수치는 `shared/rules.ts` 한 곳에만 둔다.
- `shared/`의 코드는 순수 함수. 상대 카드·덱은 클라이언트 메시지와 봇 입력에 넣지 않는다.
- 덱 섞기에 `Math.random` 금지.
- 상대 경로 import에는 `.ts` 확장자를 붙인다 (Node가 TS를 직접 실행).
- 라이브러리 추가는 사용자 확인 후. 현재: vite, wrangler, typescript.
- 푸시와 배포는 사용자가 직접 한다.
- 프로토콜이 호환되지 않게 바뀌면 `shared/rules.ts`의 버전 값을 올린다.
