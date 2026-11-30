# Google 캘린더 동기화 (3단계) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 앱의 일정을 Google 캘린더(기본 캘린더)와 양방향으로 동기화해서 폰의 삼성 캘린더와 같은 일정을 보게 한다.

**Architecture:** 동기화 로직(`sync.js`)은 Google 호출을 `GoogleClient` 인터페이스 뒤에 두고, 테스트에서는 가짜 클라이언트를 쓴다. 실제 클라이언트는 `fetch`로 Google Calendar REST를 부르고(`googleapis` 라이브러리는 쓰지 않는다), OAuth는 시스템 브라우저 + 로컬 loopback + PKCE로 한다. 토큰은 Electron `safeStorage`로 암호화해 `data/`에 저장한다.

**Tech Stack:** 기존 앱(Electron, 순수 JS, `node:test`)에 의존성 추가 없음.

**Spec:** `docs/superpowers/specs/2026-11-30-calendar-assistant-design.md` (3단계). 이 계획의 아래 "결정" 절은 스펙의 3단계를 구체화한 것이다.

## 결정 (스펙을 구체화한 것, 제가 정한 부분)

- 동기화 대상은 Google의 **기본(primary) 캘린더의 일정**이다. 할 일(todo)은 로컬에만 둔다.
- OAuth 범위는 `https://www.googleapis.com/auth/calendar.events` 하나만 쓴다.
- 사용자가 Google Cloud에서 받은 클라이언트 JSON을 `data/google-client.json`에 둔다 (`docs/google-setup.md`로 안내).
- 동기화 시점은 앱 시작 시, 5분마다, 로컬 변경 5초 뒤(묶음), 그리고 수동("지금 동기화")이다.
- 충돌은 "더 나중에 수정된 쪽이 이긴다"이다. 비교는 로컬 `updatedAt`과 Google `updated`로 한다.
- 반복 일정은 `singleEvents=true`로 펼쳐서 받고, 로컬에서 `readOnly: true`로 표시한다. 읽기 전용 일정은 앱에서 수정/삭제/이동할 수 없고 Google로 올리지 않는다.
- 알림 매핑: 로컬 `remindMinutes` ↔ Google `reminders.overrides[0].minutes` (method `popup`). Google에 overrides가 없으면 10으로 읽는다.
- 첫 동기화는 `timeMin = 90일 전`으로 시작한다. 이후는 `syncToken`으로 증분 동기화하고, 410 응답이면 전체 재동기화한다.
- 오프라인이거나 실패하면 로컬 변경은 그대로 남겨 두고 다음 동기화에서 다시 시도한다.

## Global Constraints

- 기존 Global Constraints(한국어 UI, 로컬 토큰, 데이터는 `data/`, 반복 일정 로컬 생성 없음)를 그대로 따른다.
- 토큰, 클라이언트 비밀, `data/` 파일은 저장소에 커밋하지 않는다.
- 사용자 확인 없이 Google 쪽 일정을 지우지 않는다. 지우는 것은 앱에서 사용자가 직접 삭제한 일정과 Google에서 이미 삭제된 일정의 반영뿐이다.

## Review Focus

1. 같은 동기화를 두 번 돌려도 일정이 중복되지 않는다. (Task 5)
2. 앱에서 삭제한 일정이 다음 동기화에서 Google에서 되살아나지 않고, Google에서 지운 일정은 앱에서도 사라진다. (Task 1, 5)
3. 네트워크 오류나 401/410이 나도 로컬 데이터를 잃지 않는다. (Task 3, 5)
4. 종일 일정의 끝 날짜(Google은 끝 날짜를 포함하지 않음)가 하루씩 밀리지 않는다. (Task 2)
5. 연결 전, 연결 해제, 클라이언트 파일 없음 상태에서 앱이 죽지 않고 이유를 한국어로 알려준다. (Task 4, 6)

---

## 파일 구조

```
src/core/store.js           (수정) 동기화 필드와 API 추가
src/google/mapping.js       로컬 일정 <-> Google 일정 변환
src/google/client.js        fetch 기반 Google Calendar REST 클라이언트
src/google/oauth.js         PKCE, 인증 URL, 토큰 교환/갱신, 토큰 저장
src/google/sync.js          동기화 엔진
main.js, preload.js         (수정) 연결, 스케줄러, IPC
renderer/*                  (수정) 상태 표시, 읽기 전용 처리
docs/google-setup.md        Google Cloud 설정 안내
tests/*.test.js
```

---

### Task 1: store에 동기화 필드와 API 추가

**Files:**
- Modify: `src/core/store.js`
- Test: `tests/store-sync.test.js`

**Interfaces:**
- Consumes: 기존 `createStore` 시그니처
- Produces: 이벤트에 `googleId: string|null`, `updatedAt: string`(ISO, 추가/수정 때 갱신), `syncedAt: string|null`, `readOnly: boolean`(기본 false)이 생긴다. `Store`에 다음을 추가한다.
  - `getSyncState(): { syncToken: string|null }`, `setSyncState(state): void`
  - `listPendingDeletes(): string[]` (Google에서 지워야 할 googleId 목록), `clearPendingDelete(googleId): void`
  - `upsertFromGoogle(data: Omit<Event,'id'|'updatedAt'|'firedAt'> & { googleId: string, updatedAt: string }): Event` (googleId로 찾아 있으면 갱신, 없으면 추가. `syncedAt`을 `updatedAt`과 같게 두고 `firedAt`은 새 일정이면 null, 시작 시각이 바뀌면 null로 되돌린다)
  - `markSynced(id, { googleId, syncedAt }): Event` (`updatedAt`은 바꾸지 않는다)
  - `removeLocal(googleId): void` (tombstone 없이 로컬에서만 삭제)
  - `deleteEvent(id)`는 `googleId`가 있으면 그 id를 pendingDeletes에 넣는다. `readOnly` 일정의 `updateEvent`/`deleteEvent`는 `ValidationError('읽기 전용 일정이에요')`를 던진다.

- [ ] **Step 1: 실패하는 테스트 작성** (`tests/store-sync.test.js`)
  - `새 일정은 updatedAt이 있고 googleId는 null, syncedAt은 null`
  - `updateEvent는 updatedAt을 갱신한다`
  - `googleId가 있는 일정을 deleteEvent하면 listPendingDeletes에 그 id가 나온다`, `clearPendingDelete 후에는 사라진다`, `googleId가 없는 일정은 pendingDeletes에 넣지 않는다`
  - `upsertFromGoogle은 같은 googleId를 두 번 넣어도 일정이 하나다`
  - `upsertFromGoogle은 syncedAt을 updatedAt과 같게 둔다`
  - `readOnly 일정의 updateEvent/deleteEvent는 ValidationError`
  - `markSynced는 updatedAt을 바꾸지 않는다`
  - `removeLocal은 pendingDeletes를 만들지 않는다`
  - `setSyncState한 syncToken을 새 store 인스턴스가 다시 읽는다`
  - `기존 데이터 파일(동기화 필드가 없는 일정)을 읽어도 오류 없이 기본값이 채워진다`

- [ ] **Step 2: 실행해서 실패 확인** → `node --test tests/store-sync.test.js` → FAIL
- [ ] **Step 3: 구현** (`normalizeEvent`에 위 필드를 추가하고 `load()`에서 누락 필드를 채운다. 저장 파일에는 `pendingDeletes`, `syncState`를 함께 넣는다.)
- [ ] **Step 4: 전체 통과 확인** → `npm test` → 기존 44개와 새 테스트 모두 PASS
- [ ] **Step 5: Commit** → `git add src tests && git commit -m "feat: add sync fields and tombstones to store"`

---

### Task 2: 일정 매핑

**Files:**
- Create: `src/google/mapping.js`, `tests/mapping.test.js`

**Interfaces:**
- Consumes: Task 1의 이벤트 모양
- Produces:
  - `toGoogle(ev: Event): GoogleEventBody`: 시간 일정은 `{ summary, description, start:{dateTime}, end:{dateTime}, reminders:{useDefault:false, overrides:[{method:'popup', minutes}]} }`. 종일은 `start:{date}`, `end:{date: 끝 날짜 + 1일}`이다.
  - `fromGoogle(g: GoogleEvent): LocalEventData | null`: 삭제된 일정(`status:'cancelled'`)이면 `null`. 종일은 `end`에서 하루를 빼 포함 날짜로 바꾼다. `recurringEventId`가 있으면 `readOnly: true`. 제목이 없으면 `'(제목 없음)'`. `updatedAt`은 `g.updated`, `googleId`는 `g.id`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - `시간 일정이 왕복 변환해도 같다` (start/end/title/notes/remindMinutes)
  - `종일 일정은 Google 쪽 end가 다음 날이고, 다시 읽으면 원래 끝 날짜로 돌아온다` (1일짜리와 3일짜리, 월말 경계 `2026-12-31` 포함)
  - `cancelled는 null`
  - `recurringEventId가 있으면 readOnly:true, 없으면 false`
  - `overrides가 없으면 remindMinutes 10`
  - `제목이 없으면 '(제목 없음)'`
  - `Google의 dateTime에 Z나 다른 오프셋이 붙어도 그대로 보존한다`
- [ ] **Step 2: 실행해서 실패 확인** → FAIL
- [ ] **Step 3: 구현** (날짜 계산은 로컬 자정 기준 `Date`로 하고 월말/윤년을 `Date`에 맡긴다)
- [ ] **Step 4: 통과 확인** → `node --test tests/mapping.test.js` → PASS
- [ ] **Step 5: Commit** → `git commit -m "feat: add local/google event mapping"`

---

### Task 3: Google REST 클라이언트

**Files:**
- Create: `src/google/client.js`, `tests/client.test.js`

**Interfaces:**
- Produces:
  - `class GoneError extends Error` (410), `class AuthError extends Error` (갱신 후에도 401)
  - `createGoogleClient({ getAccessToken: () => Promise<string>, refresh: () => Promise<string>, fetch?: typeof fetch }): GoogleClient`
  - `GoogleClient.listEvents({ syncToken?: string, timeMin?: string, pageToken?: string }): Promise<{ items: GoogleEvent[], nextPageToken?: string, nextSyncToken?: string }>`: 기본 캘린더(`primary`), `singleEvents=true`, `showDeleted=true`, `maxResults=250`. `syncToken`이 있으면 `timeMin`은 보내지 않는다.
  - `insertEvent(body): Promise<GoogleEvent>`, `patchEvent(id, body): Promise<GoogleEvent>`, `deleteEvent(id): Promise<void>` (이미 삭제된 404/410은 성공으로 본다)
  - 모든 호출은 401이면 `refresh()`로 토큰을 한 번 갱신해 재시도하고, 그래도 401이면 `AuthError`를 던진다. 410은 `GoneError`, 그 밖의 오류는 상태와 Google 메시지를 담은 `Error`.

- [ ] **Step 1: 실패하는 테스트 작성** (가짜 `fetch`로 요청을 기록)
  - `listEvents는 Authorization 헤더와 primary 캘린더 URL, singleEvents=true를 보낸다`
  - `syncToken이 있으면 timeMin을 보내지 않는다`
  - `pageToken을 그대로 전달한다`
  - `401이면 refresh 후 한 번 재시도하고 성공한다`
  - `refresh 후에도 401이면 AuthError`
  - `410이면 GoneError`
  - `deleteEvent는 404와 410을 성공으로 처리한다`
  - `insertEvent는 JSON 본문을 보내고 응답 일정을 돌려준다`
  - `네트워크 오류(fetch reject)는 그대로 던져진다`
- [ ] **Step 2: 실행해서 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → `node --test tests/client.test.js` → PASS
- [ ] **Step 5: Commit** → `git commit -m "feat: add google calendar REST client"`

---

### Task 4: OAuth와 토큰 저장

**Files:**
- Create: `src/google/oauth.js`, `tests/oauth.test.js`

**Interfaces:**
- Produces:
  - `loadClientConfig(file: string): { clientId, clientSecret }`: `data/google-client.json`(Google이 주는 `installed` 형식)을 읽는다. 파일이 없거나 형식이 틀리면 `Error('Google 클라이언트 파일이 없어요: docs/google-setup.md를 보세요')` 같은 한국어 메시지.
  - `createPkce(): { verifier, challenge }` (S256, base64url)
  - `buildAuthUrl({ clientId, redirectUri, challenge, state }): string` (범위 `calendar.events`, `access_type=offline`, `prompt=consent`)
  - `exchangeCode({ clientConfig, code, verifier, redirectUri, fetch }): Promise<Tokens>`, `refreshAccessToken({ clientConfig, refreshToken, fetch }): Promise<{ accessToken, expiresAt }>`
  - `createTokenStore({ file, encrypt, decrypt }): { load(): Tokens|null, save(tokens): void, clear(): void }` (`encrypt`/`decrypt`는 주입: 운영에서는 `safeStorage`, 테스트에서는 가짜). 손상된 파일은 `null`로 읽는다.
  - `authorize({ clientConfig, openUrl, fetch, timeoutMs? }): Promise<Tokens>`: 임의 포트 loopback 서버를 열고 `openUrl(authUrl)`로 브라우저를 열어 `code`를 받는다. `state`가 다르면 거부하고, 시간이 지나면(기본 3분) 서버를 닫고 실패한다.
  - 타입 `Tokens = { accessToken, refreshToken, expiresAt: number }`

- [ ] **Step 1: 실패하는 테스트 작성**
  - `createPkce의 challenge는 verifier의 SHA-256 base64url이다`
  - `buildAuthUrl에 범위, state, code_challenge_method=S256, access_type=offline이 들어간다`
  - `loadClientConfig는 installed 형식을 읽고, 파일이 없거나 깨지면 한국어 오류`
  - `exchangeCode는 올바른 폼 본문을 token 엔드포인트에 보낸다` (가짜 fetch)
  - `refreshAccessToken은 refresh_token 방식으로 새 accessToken을 돌려준다`
  - `토큰 저장소는 encrypt를 거친 내용만 파일에 쓰고, 다시 읽으면 같은 값이다`, `손상된 파일은 null`, `clear 후 load는 null`
  - `authorize는 가짜 브라우저가 loopback으로 code를 보내면 토큰을 돌려준다`, `state가 틀리면 거부`, `시간 초과 시 서버를 닫고 실패`
- [ ] **Step 2: 실행해서 실패 확인** → FAIL
- [ ] **Step 3: 구현** (loopback 서버는 `127.0.0.1`에만 바인드하고 한 번 받으면 닫는다)
- [ ] **Step 4: 통과 확인** → `node --test tests/oauth.test.js` → PASS
- [ ] **Step 5: Commit** → `git commit -m "feat: add google oauth (pkce loopback) and token store"`

---

### Task 5: 동기화 엔진

**Files:**
- Create: `src/google/sync.js`, `tests/sync.test.js`

**Interfaces:**
- Consumes: Task 1 `Store`, Task 2 `toGoogle`/`fromGoogle`, Task 3 `GoogleClient`/`GoneError`
- Produces:
  - `createSync({ store, client, now?: () => Date }): { sync(): Promise<SyncResult> }`
  - `SyncResult = { pulled: number, pushed: number, deleted: number, resynced: boolean }`
  - 순서: ① 로컬 삭제 반영(pendingDeletes → `deleteEvent`) ② Google 변경 읽기(`syncToken`이 있으면 증분, 없으면 `timeMin = now - 90일`; 페이지 끝까지) ③ 각 항목 반영 ④ 로컬 변경 올리기(`readOnly`가 아니고 `updatedAt > syncedAt`이거나 `googleId`가 없는 일정) ⑤ `nextSyncToken` 저장.
  - 반영 규칙: Google의 `cancelled` → `removeLocal`. 같은 `googleId`가 로컬에도 있으면 로컬 `updatedAt > syncedAt`(로컬이 미반영 수정 있음)일 때 `google.updated`와 비교해 더 나중 쪽이 이긴다(동률은 Google). 로컬이 지는 경우 `upsertFromGoogle`로 덮고, 이기는 경우 올리기 단계로 넘긴다.
  - `GoneError`면 `syncToken`을 지우고 `timeMin` 방식으로 한 번 다시 받는다(`resynced: true`). 이때 Google에 없는 `googleId`의 로컬 일정(이미 올라간 적 있는 것)은 로컬에서 지워진 것으로 본다.
  - 어떤 단계에서든 클라이언트 오류가 나면 그 오류를 그대로 던지되, 이미 반영한 부분은 유지하고 `syncToken`은 저장하지 않는다.

- [ ] **Step 1: 실패하는 테스트 작성** (메모리 안의 가짜 `GoogleClient`와 실제 `store`)
  - `첫 동기화는 Google 일정을 로컬로 가져온다`
  - `로컬에서 새로 만든 일정은 올라가고 googleId가 채워진다`
  - `같은 동기화를 두 번 돌려도 로컬과 Google 모두 일정 수가 그대로다` (중복 없음)
  - `로컬에서 수정한 일정은 patch로 올라간다`
  - `로컬에서 삭제한 일정은 Google에서도 삭제되고 다시 되살아나지 않는다`
  - `Google에서 삭제(cancelled)된 일정은 로컬에서 사라진다`
  - `양쪽이 모두 수정되면 더 나중에 수정된 쪽이 이긴다` (두 방향 각각)
  - `readOnly(반복 인스턴스) 일정은 올라가지 않는다`
  - `종일 일정이 왕복해도 날짜가 밀리지 않는다`
  - `410이면 전체 재동기화하고 resynced:true`
  - `네트워크 오류가 나면 던지고, 로컬 변경은 남아 있으며 다음 동기화에서 올라간다`
  - `다음 동기화는 저장된 syncToken을 사용한다`
- [ ] **Step 2: 실행해서 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → `node --test tests/sync.test.js`, 이어서 `npm test` 전체 PASS
- [ ] **Step 5: Commit** → `git commit -m "feat: add bidirectional google calendar sync engine"`

---

### Task 6: Electron 연결, UI, 설정 안내

**Files:**
- Modify: `main.js`, `preload.js`, `renderer/index.html`, `renderer/renderer.js`, `renderer/style.css`
- Create: `docs/google-setup.md`

**Interfaces:**
- Consumes: Task 3~5의 모듈
- Produces: `window.app`에 `getSyncStatus(): Promise<{ connected: boolean, syncing: boolean, lastSyncAt: string|null, error: string|null }>`, `connectGoogle(): Promise<void>`, `disconnectGoogle(): Promise<void>`, `syncNow(): Promise<void>`를 추가한다. 상태가 바뀌면 `data-changed`와 같은 방식으로 `onSyncStatus(cb)`를 알린다.

- [ ] **Step 1: main.js 연결**
  - 토큰 저장은 `safeStorage`(`isEncryptionAvailable()`가 아니면 연결을 거부하고 한국어로 알린다). 파일은 `data/google-token.json`.
  - 동기화 스케줄: 시작 시 연결돼 있으면 즉시 한 번, 이후 5분마다, 로컬 변경 5초 뒤(변경이 이어지면 타이머 재설정), 수동 호출. 동시에 두 번 돌지 않게 한다. 오류는 `error`에 한국어로 담고 앱은 계속 돈다. `AuthError`면 토큰을 지우고 "다시 연결해 주세요"로 표시한다.
  - 트레이 메뉴에 "Google 연결/연결 해제"와 "지금 동기화"를 넣는다. 연결은 `shell.openExternal`로 브라우저를 연다.
- [ ] **Step 2: UI** — 캘린더 위쪽 툴바 옆에 "Google: 연결됨 · 방금 동기화 / 연결 안 됨 [연결] / 오류 메시지 [다시 시도]" 상태줄을 넣는다. `readOnly` 일정은 캘린더에서 드래그/리사이즈를 막고(`editable:false`), 클릭하면 대화상자를 읽기 전용(입력 비활성, 저장/삭제 숨김, "Google 캘린더의 반복 일정이라 여기서는 수정할 수 없어요" 안내)으로 연다.
- [ ] **Step 3: `docs/google-setup.md`** — Google Cloud 프로젝트 만들기, Calendar API 사용 설정, OAuth 동의 화면(외부, 테스트 사용자에 본인 계정 추가), "데스크톱 앱" 유형 OAuth 클라이언트 만들기, JSON 내려받아 `data/google-client.json`으로 저장하기를 한국어로 단계별로 적는다. 실제 키나 개인 정보는 쓰지 않는다.
- [ ] **Step 4: 수동 확인 (가능한 범위)**
  Run: `npm start` → Expected: `data/google-client.json`이 없을 때 연결 버튼을 누르면 "Google 클라이언트 파일이 없어요" 안내가 뜨고 앱은 정상이다. 상태줄과 읽기 전용 표시가 화면에 나온다(읽기 전용 일정은 `store`에 직접 넣어 확인). 실제 Google 연결과 동기화는 사용자의 클라이언트 파일이 필요해서 사용자가 확인한다.
- [ ] **Step 5: Commit** → `git commit -m "feat: wire google sync into app with status UI and setup guide"`

---

## Self-Review

- **스펙 커버리지**: 양방향 동기화(T5), Google 일정 ID로 중복 방지(T1, T5), 충돌 규칙(T5), 반복 일정 읽기 전용(T2, T6), 자동 시작 후 주기 동기화(T6), 한국어 오류 안내(T4, T6)를 모두 다룬다. 앱에서 만든 일정이 폰에 보이는 것은 실제 Google 계정으로만 확인할 수 있어 사용자 확인 항목이다.
- **타입 일관성**: `googleId`, `updatedAt`, `syncedAt`, `readOnly`, `GoneError`, `AuthError`의 이름이 Task 간에 같다.
- **Review Focus**: 5개 모두 해당 Task의 테스트 항목에 연결했다.
