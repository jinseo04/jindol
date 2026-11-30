# 일정 비서 앱 (1~2단계) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 캘린더가 메인 화면인 Electron 앱(일정, 할 일, 트레이 상주 알림)과, Claude 대화창이 그 앱의 일정을 다루는 로컬 연결(CLI)을 만든다.

**Architecture:** 데이터는 Electron main 프로세스의 `store`(JSON 파일)가 단독으로 쓴다. UI는 preload IPC로, Claude는 127.0.0.1 HTTP 서버를 감싼 `cli.js`로 같은 `store`를 호출한다. 알림은 main 프로세스의 `reminders` 엔진이 타이머로 처리한다. 코어(`store`, `reminders`, `api`, `cli`)는 Electron 없이 `node:test`로 테스트한다.

**Tech Stack:** Electron, 순수 JavaScript(CommonJS, 번들러 없음), FullCalendar(`fullcalendar` npm 패키지의 `index.global.min.js`), Node 내장 `node:test`, Node v24.

**Spec:** `docs/superpowers/specs/2026-11-30-calendar-assistant-design.md` (이 계획은 1~2단계만 구현한다. 3단계 Google 동기화는 별도 계획.)

## Global Constraints

- 플랫폼은 Windows 11이고 Node v24 / npm 11을 쓴다.
- UI 문구는 한국어, 시간대는 Asia/Seoul(기계의 로컬 시간대)을 쓴다.
- 앱 안 채팅과 Claude API 키는 만들지 않는다.
- 로컬 연결은 127.0.0.1에서만 받고 토큰 파일로 인증한다.
- 앱이 꺼져 있으면 CLI는 "앱을 켜 주세요"라고 알리고 끝낸다. 앱 없이 데이터를 직접 고치지 않는다.
- 리마인더 기본값은 일정 10분 전이고 일정별로 바꿀 수 있다.
- 놓친 알림은 앱이 다시 켜질 때 모아서 보여준다.
- 반복 일정은 이번 계획에서 만들지 않는다.
- Claude는 삭제 전에 항상 사용자에게 확인한다 (`CLAUDE.md`에 규칙으로 쓴다).
- 토큰과 데이터 파일(`data/`)은 `.gitignore`에 넣는다.

## Review Focus

1. 자정을 넘기는 일정, 종일 일정의 알림 시각: 종일 일정은 당일 09:00에 알리고, 자정 걸친 일정도 시작 기준으로 한 번만 알린다. (Task 2)
2. 끝이 시작보다 빠르거나 제목이 비었거나 날짜가 잘못된 입력: 저장하지 않고 이유를 알려준다. (Task 1)
3. 토큰 없는 요청과 브라우저가 보낸 다른 Host 요청: 거부한다. (Task 3)
4. 데이터 파일이 손상되었거나 없을 때: 앱이 죽지 않고, 손상 파일은 `.bak`으로 남기고 빈 상태로 시작한다. (Task 1)
5. 앱 두 번 실행, 그리고 UI와 Claude가 동시에 쓰는 경우: 단일 실행 잠금과 원자적 파일 쓰기로 데이터가 깨지지 않는다. (Task 1, Task 5)

---

## 파일 구조

```
package.json, .gitignore, CLAUDE.md
main.js                 Electron main: 창, 트레이, 알림, 서버/엔진 연결
preload.js              renderer에 window.app 노출 (IPC)
cli.js                  Claude용 명령 도구 (진입점)
src/core/store.js       일정/할 일 저장소 (JSON 파일, 원자적 쓰기)
src/core/reminders.js   리마인더 엔진
src/server/api.js       로컬 HTTP API + 연결 파일
src/cli/run.js          CLI 로직 (테스트 가능하게 분리)
renderer/index.html, renderer.js, style.css
assets/tray.png
tests/*.test.js
```

---

### Task 1: 프로젝트 골격과 store

**Files:**
- Create: `package.json`, `.gitignore`, `src/core/store.js`, `tests/store.test.js`

**Interfaces:**
- Produces:
  - `class ValidationError extends Error`, `class NotFoundError extends Error` (둘 다 `store.js`에서 export)
  - `createStore(filePath: string, opts?: { now?: () => Date, idGen?: () => string }): Store`
  - 타입 `Event = { id, title, start, end, allDay, remindMinutes, notes, firedAt }`. `start`/`end`는 오프셋 포함 ISO 문자열이고, 종일 일정은 `YYYY-MM-DD`이다. `remindMinutes` 기본값은 10, `firedAt`은 `string|null`이다.
  - 타입 `Todo = { id, title, due, done, firedAt }`. `due`는 ISO 문자열 또는 `null`이다.
  - `Store`: `listEvents({from?, to?}): Event[]`(구간과 겹치는 것만, 시작순, 인자 없으면 전부), `addEvent(input): Event`, `updateEvent(id, patch): Event`, `deleteEvent(id): void`, `listTodos({includeDone?}): Todo[]`, `addTodo({title, due?}): Todo`, `updateTodo(id, patch): Todo`, `deleteTodo(id): void`, `markFired(kind: 'event'|'todo', id): void`

- [ ] **Step 1: `package.json` 작성 후 `npm install --save-dev electron` 및 `npm install fullcalendar`**
  scripts는 `"start": "electron ."`, `"test": "node --test tests/"`. `main`은 `main.js`. `.gitignore`에는 `node_modules/`, `data/`를 넣는다.

- [ ] **Step 2: 실패하는 테스트 작성** (`tests/store.test.js`, 임시 폴더의 파일 경로 사용)
  - `addEvent 후 listEvents가 시작순으로 돌려준다`
  - `addEvent는 end가 없으면 start+1시간, remindMinutes는 10을 기본값으로 한다`
  - `addEvent는 end가 start보다 이르면 ValidationError`, `제목이 빈 문자열이면 ValidationError`, `날짜가 잘못되면 ValidationError`
  - `listEvents({from,to})는 구간과 겹치는 일정만 돌려준다` (자정을 걸친 일정이 다음 날 구간에도 나온다)
  - `updateEvent는 start를 바꾸면 firedAt을 null로 되돌린다`
  - `없는 id의 updateEvent/deleteEvent는 NotFoundError`
  - `addTodo/updateTodo(done:true)/listTodos는 기본으로 완료된 것을 숨긴다`
  - `새 store 인스턴스가 같은 파일에서 데이터를 다시 읽는다`
  - `파일이 손상된 JSON이면 <파일>.bak으로 옮기고 빈 상태로 시작한다`
  - `저장은 임시 파일에 쓴 뒤 rename한다` (저장 중 `.tmp`가 남지 않는지 확인)

- [ ] **Step 3: 실행해서 실패 확인**
  Run: `node --test tests/store.test.js` → Expected: FAIL (모듈 없음)

- [ ] **Step 4: `src/core/store.js` 구현**
  메모리에 `{events, todos}`를 들고 변경마다 같은 폴더의 `.tmp`에 쓰고 `fs.renameSync`로 교체한다. id는 `crypto.randomUUID()`. 날짜 검증은 `Date.parse`가 NaN이면 오류.

- [ ] **Step 5: 통과 확인**
  Run: `node --test tests/store.test.js` → Expected: 모든 테스트 PASS

- [ ] **Step 6: Commit**
  `git add package.json package-lock.json .gitignore src tests && git commit -m "feat: add store with validation and atomic writes"`

---

### Task 2: 리마인더 엔진

**Files:**
- Create: `src/core/reminders.js`, `tests/reminders.test.js`

**Interfaces:**
- Consumes: Task 1의 `Store` (`listEvents`, `listTodos`, `markFired`)
- Produces:
  - `createReminderEngine({ store, notify, now?: () => Date, tickMs?: number }): { tick(): void, start(): void, stop(): void }` (`tickMs` 기본 30000)
  - `notify(n: { kind: 'event'|'todo', id: string, title: string, body: string, missed: boolean }): void`

- [ ] **Step 1: 실패하는 테스트 작성** (가짜 `now`와 가짜 `notify` 사용)
  - `일정은 start - remindMinutes 시각이 지나면 한 번만 알린다` (같은 tick을 두 번 불러도 notify는 1회)
  - `remindMinutes가 0이면 시작 시각에 알린다`
  - `종일 일정은 당일 09:00에 알린다`
  - `자정을 걸친 일정도 시작 기준으로 한 번만 알린다`
  - `시간이 지난 지 5분을 넘긴 알림은 missed:true로 알린다`
  - `이미 끝난 일정은 알리지 않고 firedAt만 표시한다`
  - `할 일은 due가 지나고 done이 아닐 때 알린다`, `done이거나 due가 null이면 알리지 않는다`
  - `일정의 start를 수정해서 firedAt이 초기화되면 다시 알린다`

- [ ] **Step 2: 실행해서 실패 확인**
  Run: `node --test tests/reminders.test.js` → Expected: FAIL

- [ ] **Step 3: `createReminderEngine` 구현**
  트리거 시각은 일정이면 `start - remindMinutes분`(종일은 당일 로컬 09:00), 할 일이면 `due`이다. `trigger <= now`이고 `firedAt`이 비어 있으면 알리고 `markFired`한다. `start()`는 즉시 한 번 `tick()`하고 `setInterval(tick, tickMs)`를 건다.

- [ ] **Step 4: 통과 확인**
  Run: `node --test tests/reminders.test.js` → Expected: PASS

- [ ] **Step 5: Commit**
  `git add src tests && git commit -m "feat: add reminder engine with missed-notification handling"`

---

### Task 3: 로컬 HTTP API

**Files:**
- Create: `src/server/api.js`, `tests/api.test.js`

**Interfaces:**
- Consumes: Task 1 `Store`와 두 오류 클래스
- Produces:
  - `createApiServer({ store, token: string, onChange?: () => void }): http.Server` (아직 listen하지 않음)
  - `startApiServer(server, { preferredPort?: number, connectionFile: string }): Promise<{ port: number }>`: 기본 선호 포트는 47821이고 사용 중이면 임의 포트를 쓴다. `127.0.0.1`에만 바인드한다. 성공하면 `connectionFile`에 `{ "port": number, "token": string }` JSON을 쓴다.
  - 라우트(모두 `Authorization: Bearer <token>` 필요, JSON 입출력):
    `GET /events?from&to`, `POST /events`, `PATCH /events/:id`, `DELETE /events/:id`, `GET /todos?includeDone=1`, `POST /todos`, `PATCH /todos/:id`, `DELETE /todos/:id`
  - 오류 응답은 `{ "error": "<메시지>" }`이고 상태 코드는 401(토큰), 403(Host), 404(없음), 400(검증/잘못된 JSON)이다.

- [ ] **Step 1: 실패하는 테스트 작성** (임의 포트로 실제 서버를 띄우고 `fetch` 사용)
  - `토큰이 없거나 틀리면 401`
  - `Host 헤더가 127.0.0.1/localhost가 아니면 403`
  - `POST /events 후 GET /events가 같은 일정을 돌려준다`
  - `PATCH /events/:id, DELETE /events/:id가 동작하고 없는 id는 404`
  - `잘못된 JSON 본문과 검증 오류는 400이고 error 메시지를 담는다`
  - `변경 요청마다 onChange가 한 번 불린다`, `조회에서는 불리지 않는다`
  - `startApiServer는 connectionFile에 port와 token을 쓴다`

- [ ] **Step 2: 실행해서 실패 확인** → `node --test tests/api.test.js` → FAIL

- [ ] **Step 3: `src/server/api.js` 구현** (Node `http` 모듈만 사용, 외부 의존성 없음)

- [ ] **Step 4: 통과 확인** → `node --test tests/api.test.js` → PASS

- [ ] **Step 5: Commit** → `git add src tests && git commit -m "feat: add local HTTP API with token and host checks"`

---

### Task 4: Claude용 CLI

**Files:**
- Create: `cli.js`, `src/cli/run.js`, `tests/cli.test.js`

**Interfaces:**
- Consumes: Task 3의 API 라우트와 연결 파일 형식
- Produces:
  - `runCli(argv: string[], deps: { connectionFile: string, fetch?: typeof fetch, out: (s: string) => void, err: (s: string) => void }): Promise<number>` (종료 코드를 돌려준다)
  - 명령(성공 시 stdout에 JSON 한 덩어리를 출력):
    `list-events [--from ISO] [--to ISO]`, `add-event --title T --start ISO [--end ISO] [--all-day] [--remind N] [--notes T]`, `update-event ID [--title ..] [--start ..] [--end ..] [--remind N] [--notes ..]`, `delete-event ID`, `list-todos [--all]`, `add-todo --title T [--due ISO]`, `done-todo ID`, `delete-todo ID`
  - `cli.js`는 `runCli(process.argv.slice(2), {connectionFile: <앱 폴더>/data/connection.json, ...})`를 부르고 `process.exitCode`를 설정한다.

- [ ] **Step 1: 실패하는 테스트 작성** (Task 3 서버를 임의 포트로 띄워 연결)
  - `add-event 후 list-events가 그 일정을 출력한다`
  - `delete-event는 해당 일정을 지운다`
  - `add-todo 후 done-todo하면 list-todos에서 사라지고 list-todos --all에는 남는다`
  - `연결 파일이 없거나 서버가 응답하지 않으면 "앱을 켜 주세요"를 err로 출력하고 종료 코드 1`
  - `서버가 400을 돌려주면 그 error 메시지를 err로 출력하고 종료 코드 1`
  - `알 수 없는 명령은 사용법을 err로 출력하고 종료 코드 2`

- [ ] **Step 2: 실행해서 실패 확인** → `node --test tests/cli.test.js` → FAIL

- [ ] **Step 3: `runCli` 구현** (인자 파싱은 직접 작성하고 외부 라이브러리는 쓰지 않는다)

- [ ] **Step 4: 통과 확인** → `node --test tests/cli.test.js` → PASS. 이어서 전체 `npm test` 통과 확인.

- [ ] **Step 5: Commit** → `git add cli.js src tests && git commit -m "feat: add CLI for Claude to manage events and todos"`

---

### Task 5: Electron 셸 (창, 트레이, 알림, 연결)

**Files:**
- Create: `main.js`, `preload.js`, `assets/tray.png`, `renderer/index.html` (임시 빈 페이지)

**Interfaces:**
- Consumes: Task 1 `createStore`, Task 2 `createReminderEngine`, Task 3 `createApiServer`/`startApiServer`
- Produces:
  - `window.app` (preload): `listEvents(range?)`, `addEvent(input)`, `updateEvent(id, patch)`, `deleteEvent(id)`, `listTodos(opts?)`, `addTodo(input)`, `updateTodo(id, patch)`, `deleteTodo(id)`, `getMissed(): Notification[]`, `onChange(cb: () => void): void`. 모두 Promise를 돌려주며 오류는 reject한다.
  - 데이터 위치: `<앱 폴더>/data/store.json`, `<앱 폴더>/data/connection.json`

- [ ] **Step 1: `main.js` 구현**
  - `app.requestSingleInstanceLock()`에 실패하면 즉시 종료하고, 이미 실행 중인 앱의 `second-instance` 이벤트에서 창을 보여준다.
  - 시작할 때 토큰을 `crypto.randomBytes(24).toString('hex')`로 만들고 store, API 서버, 엔진을 연결한다. 데이터 변경(IPC와 API 모두)이 일어나면 renderer에 `data-changed`를 보낸다.
  - 창의 닫기(X)는 종료 대신 `hide()`한다. 종료는 트레이 메뉴의 "종료"로만 한다.
  - 트레이 메뉴: "열기", "Windows 시작 시 자동 실행"(체크, `app.setLoginItemSettings`), "종료".
  - 알림은 `notify`에서 Electron `Notification`으로 띄운다. 클릭하면 창을 보여준다. `missed:true`인 알림은 메모리 목록에도 쌓아 `getMissed`로 돌려준다.
- [ ] **Step 2: `preload.js`에서 `contextBridge.exposeInMainWorld('app', {...})`로 위 API를 IPC(`ipcRenderer.invoke`)에 연결한다.** `contextIsolation: true`, `nodeIntegration: false`.
- [ ] **Step 3: `assets/tray.png`** 는 단색 32x32 PNG를 일회성 스크립트로 만들어 둔다.
- [ ] **Step 4: 수동 확인**
  Run: `npm start` → Expected: 빈 창이 뜨고 트레이 아이콘이 보인다. X를 눌러도 트레이에 남는다. 두 번째 `npm start`는 새 창을 만들지 않고 기존 창을 보여준다. `data/connection.json`이 생기고, 다른 터미널의 `node cli.js add-todo --title "테스트"` 후 `node cli.js list-todos`가 JSON을 출력한다.
- [ ] **Step 5: Commit** → `git add main.js preload.js assets renderer && git commit -m "feat: add electron shell with tray, notifications and local api"`

---

### Task 6: 캘린더 화면과 할 일 패널

**Files:**
- Create/Modify: `renderer/index.html`, `renderer/renderer.js`, `renderer/style.css`

**Interfaces:**
- Consumes: Task 5의 `window.app`

- [ ] **Step 1: `index.html`** 은 `node_modules/fullcalendar/index.global.min.js`를 상대 경로로 불러온다. 레이아웃은 좌측 캘린더(월/주/일 전환), 우측 "오늘 할 일" 패널, 상단 "놓친 알림" 배너(없으면 숨김)이다.
- [ ] **Step 2: 캘린더 동작**
  - `events` 소스는 `window.app.listEvents({from, to})`로 채운다. 한국어 로케일, 월요일 시작이 아닌 일요일 시작이다.
  - 날짜/시간 칸을 클릭하면 제목, 시작, 끝, 종일, 알림(분 전), 메모를 받는 대화상자를 연다. 저장하면 `addEvent`, 일정을 클릭하면 같은 대화상자로 수정/삭제(삭제는 확인 후)를 한다.
  - 드래그로 이동/크기 조절하면 `updateEvent`를 부른다. 서버 오류는 대화상자 안에 한국어 메시지로 보여준다.
  - `window.app.onChange`가 오면 캘린더와 할 일을 다시 불러온다.
- [ ] **Step 3: 할 일 패널**: 입력창에 제목과 선택 시간을 넣으면 `addTodo`, 체크박스로 `updateTodo(done)`, 삭제 버튼으로 `deleteTodo`. 시간이 지난 미완료 항목은 강조 표시한다.
- [ ] **Step 4: 놓친 알림 배너**: 시작 시 `getMissed()`가 비어 있지 않으면 목록을 보여주고 "확인" 버튼으로 숨긴다.
- [ ] **Step 5: 수동 확인**
  Run: `npm start` → Expected: 캘린더가 월/주/일로 전환된다. 일정을 추가하고 드래그해서 옮기면 유지된다. 앱을 재시작해도 남아 있다. 터미널에서 `node cli.js add-event --title "CLI 일정" --start 2026-12-01T15:00:00+09:00`을 실행하면 앱이 새로고침 없이 그 일정을 표시한다. 일정 시작 1분 전으로 알림 시간을 설정하면 Windows 알림이 뜬다.
- [ ] **Step 6: Commit** → `git add renderer && git commit -m "feat: add calendar view, todo panel and missed-notification banner"`

---

### Task 7: Claude 사용법 문서와 마무리

**Files:**
- Create: `CLAUDE.md`

- [ ] **Step 1: `CLAUDE.md` 작성** (한국어). 내용:
  - 이 폴더의 Claude는 일정 비서이고, 일정/할 일은 `node cli.js ...` 명령으로만 다룬다는 것, 각 명령의 사용 예.
  - 날짜/시간은 항상 `+09:00` 오프셋이 붙은 ISO로 만들고, "오늘/내일/오후" 같은 말은 현재 시각을 확인해서 변환한다.
  - 시간이나 날짜가 모호하면 추가 전에 되묻는다.
  - 삭제는 항상 대상(제목과 시각)을 보여주고 사용자의 "응"을 받은 뒤에만 실행한다.
  - `앱을 켜 주세요` 오류가 나면 그대로 사용자에게 전하고 데이터 파일을 직접 고치지 않는다.
  - "오늘 뭐 있지?" 질문에는 `list-events`(오늘 범위)와 `list-todos`를 함께 보여준다.
- [ ] **Step 2: 전체 확인**
  Run: `npm test` → Expected: 모든 테스트 PASS. 이어서 `npm start`로 앱을 켜고, 새 Claude 대화를 이 폴더에서 열어 "내일 오후 3시에 치과 일정 추가하고 알려줘"라고 말해 일정이 앱에 나타나는지 확인한다.
- [ ] **Step 3: Commit** → `git add CLAUDE.md && git commit -m "docs: add assistant instructions for Claude"`

---

## Self-Review 결과

- **Spec 커버리지**: 캘린더 월/주/일(T6), 알림과 트레이(T2, T5), 할 일(T1, T6), Claude 연결과 삭제 확인 규칙(T3, T4, T7), 앱 꺼짐 처리(T4), 놓친 알림(T2, T6), 자동 실행 토글(T5), 3단계 Google 동기화는 의도적으로 제외했다.
- **타입 일관성**: `Store` 메서드, `notify` 인자, `window.app` 이름이 Task 간에 같다.
- **Review Focus**: 5개 모두 해당 Task의 테스트 항목 또는 수동 확인에 연결했다.
