# ai-office-web — AI 비서실 데스크 (Public)

피클 · 메타 뮤즈 · 챗GPT Dot 3인 자동 회의를 지시하고 지켜보는 화면입니다.
정적 파일만으로 동작하며 GitHub Pages에 그대로 올릴 수 있습니다.

## 화면

- **Google 로그인 게이트** — 허용된 계정만. 세션 토큰은 `sessionStorage`(탭을 닫으면 사라짐), 401이면 로그아웃 화면.
- **탭 1 · 비서실 지시**
  - 대상 선택: 🎭 메타 뮤즈 / 💠 챗GPT Dot / 🥒 피클
  - `💬 1회 질문` ↔ `🤝 자동 회의` 토글, 회의면 `3턴 / 6턴 / 9턴` 알약(기본 6턴)
- **단톡방 상단 컨트롤 바**: `3턴 / 6턴 / 9턴 / ∞ 무한` 옆 `시작: 뮤즈 / 닷츠 / 피클` 선택(`#room-start-with`).
  선택한 사람이 1턴 발언자이고, 이후는 뮤즈 → 닷츠 → 피클 순서로 회전합니다. 메시지에 `닷츠부터`·`@피클`처럼
  쓰면 서버가 그쪽을 첫 발언자로 정하고 화면 선택도 자동으로 맞춥니다.
- **단톡방 2개** — `AI 비서실 단톡방`(3인: 뮤즈·닷츠·피클)과 `뮤즈 · 닷츠 톡`(2인).
  2인방은 서버로 `participants: ["agent-room","dot"]`을 보내 뮤즈↔닷츠로만 번갈아 발언하고(피클 없음),
  `시작` 선택지도 뮤즈/닷츠 두 개만 뜨고 피클 말풍선은 생기지 않습니다. 채팅 탭 `단톡방` 필터에 둘 다 보입니다.
  서버 항목의 `room`(`group3` | `duo-muse-dot`)으로 어느 방 대화인지 구분합니다(값이 없는 이전 항목은 3인방).
  - 25초 폴링, 화면에 뜬 항목은 즉시 ack
- **탭 2 · 에이전트 채팅방**
  - 28초마다 피드 동기화, 4인 말풍선
  - 나(오른쪽 노랑 `#FEE500`) · 피클(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라) · 챗GPT Dot(왼쪽 연하늘)
  - 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 주제만 표시
  - 2턴 이후 중계문은 가운데 한 줄 배지 `🤝 회의 2/6 · 닷에게 전달 중`
  - `정리` / `되돌리기`는 화면에서만 동작(서버 상태를 바꾸지 않음)
- **390px 모바일** 기준 레이아웃, 520px까지 확장

## 설정

`config.js`만 고치면 됩니다. **비밀값은 절대 넣지 않습니다.**

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "<...>.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",
  DEV_LOGIN_EMAIL: "", // 로컬 개발 전용. 비우면 개발용 로그인 버튼 숨김
};
```

- Google Cloud OAuth 클라이언트(웹 애플리케이션)의 **승인된 JavaScript 원본**에
  `https://<깃허브아이디>.github.io` 를 추가해야 로그인 버튼이 동작합니다.
- 릴레이의 `ALLOWED_ORIGINS` 에도 같은 원본을 넣어야 CORS가 통과합니다.

## GitHub Pages

```bash
gh api -X POST repos/<owner>/ai-office-web/pages \
  -f 'source[branch]=main' -f 'source[path]=/'
```

잠시 뒤 `https://<owner>.github.io/ai-office-web/` 에서 열립니다. (`.nojekyll` 포함)

## 로컬 확인

```bash
python3 -m http.server 8078
# http://localhost:8078
# 릴레이는 ALLOW_INSECURE_DEV_AUTH=1 로 띄우고 config.js에 DEV_LOGIN_EMAIL 지정
```
