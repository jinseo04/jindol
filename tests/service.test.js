const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/core/store');
const { createGoogleService } = require('../src/google/service');
const { AuthError } = require('../src/google/client');

const fakeCrypto = (available = true) => ({
  isAvailable: () => available,
  encrypt: (s) => Buffer.from(Buffer.from(s).toString('hex')),
  decrypt: (b) => Buffer.from(b.toString(), 'hex').toString(),
});

function setup(over = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  const store = createStore(path.join(dataDir, 'store.json'));
  const state = { lists: 0, refreshes: 0, statuses: [], changed: 0, listImpl: null };
  const deps = {
    loadClientConfig: () => ({ clientId: 'c', clientSecret: 's' }),
    authorize: async () => ({ accessToken: 'AT', refreshToken: 'SECRET-REFRESH', expiresAt: Date.now() + 3600000 }),
    refreshAccessToken: async () => {
      state.refreshes++;
      return { accessToken: 'AT2', expiresAt: Date.now() + 3600000 };
    },
    createGoogleClient: ({ getAccessToken }) => ({
      async listEvents() {
        state.lists++;
        await getAccessToken();
        if (state.listImpl) return state.listImpl();
        return { items: [], nextSyncToken: 'T1' };
      },
      insertEvent: async () => ({ id: 'g' }),
      patchEvent: async () => ({ id: 'g' }),
      deleteEvent: async () => {},
    }),
    ...over.deps,
  };
  const service = createGoogleService({
    store,
    dataDir,
    crypto: over.crypto || fakeCrypto(),
    openUrl: async () => {},
    onStatus: (s) => state.statuses.push(s),
    onDataChanged: () => state.changed++,
    deps,
    syncIntervalMs: 1e9,
    debounceMs: 20,
  });
  return { service, store, dataDir, state };
}

test('클라이언트 파일이 없으면 connect는 한국어 오류로 거부하고 앱 상태는 그대로다', async () => {
  const { service } = setup({ deps: { loadClientConfig: require('../src/google/oauth').loadClientConfig } });
  await assert.rejects(() => service.connect(), /Google 클라이언트 파일이 없어요/);
  assert.equal(service.getStatus().connected, false);
});

test('안전한 저장소를 쓸 수 없으면 connect를 거부한다', async () => {
  const { service } = setup({ crypto: fakeCrypto(false) });
  await assert.rejects(() => service.connect(), /안전하게/);
});

test('connect 성공 후 연결됨 상태이고 첫 동기화가 끝나며 토큰 파일에 평문 토큰이 없다', async () => {
  const { service, dataDir } = setup();
  await service.connect();
  const s = service.getStatus();
  assert.equal(s.connected, true);
  assert.equal(s.error, null);
  assert.ok(s.lastSyncAt);
  const tokenFile = fs.readFileSync(path.join(dataDir, 'google-token.json'), 'utf8');
  assert.ok(!tokenFile.includes('SECRET-REFRESH'));
});

test('연결되지 않은 상태의 syncNow는 오류를 알리되 던지지 않는다', async () => {
  const { service, state } = setup();
  const s = await service.syncNow();
  assert.equal(s.connected, false);
  assert.match(s.error, /연결/);
  assert.equal(state.lists, 0);
});

test('동기화 중 AuthError가 나면 토큰을 지우고 다시 연결하라고 알린다', async () => {
  const { service, state } = setup();
  await service.connect();
  state.listImpl = async () => {
    throw new AuthError('x');
  };
  const s = await service.syncNow();
  assert.equal(s.connected, false);
  assert.match(s.error, /다시 연결/);
});

test('네트워크 오류가 나도 연결은 유지되고 로컬 일정은 남는다', async () => {
  const { service, store, state } = setup();
  await service.connect();
  store.addEvent({ title: '로컬', start: '2026-12-02T10:00:00+09:00' });
  state.listImpl = async () => {
    throw new TypeError('fetch failed');
  };
  const s = await service.syncNow();
  assert.equal(s.connected, true);
  assert.match(s.error, /Google에 연결할 수 없어요/);
  assert.equal(store.listEvents().length, 1);
});

test('동기화가 동시에 두 번 호출돼도 한 번만 돈다', async () => {
  const { service, state } = setup();
  await service.connect();
  state.lists = 0;
  await Promise.all([service.syncNow(), service.syncNow(), service.syncNow()]);
  assert.equal(state.lists, 1);
});

test('만료된 accessToken은 요청 전에 갱신한다', async () => {
  const { service, state } = setup({
    deps: { authorize: async () => ({ accessToken: 'OLD', refreshToken: 'R', expiresAt: Date.now() - 1000 }) },
  });
  await service.connect();
  assert.ok(state.refreshes >= 1);
});

test('scheduleSync는 짧은 시간 안의 여러 호출을 한 번의 동기화로 묶는다', async () => {
  const { service, state } = setup();
  await service.connect();
  state.lists = 0;
  service.scheduleSync();
  service.scheduleSync();
  service.scheduleSync();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(state.lists, 1);
});

test('disconnect하면 연결 해제 상태가 되고 토큰 파일이 없어진다', async () => {
  const { service, dataDir } = setup();
  await service.connect();
  await service.disconnect();
  assert.equal(service.getStatus().connected, false);
  assert.ok(!fs.existsSync(path.join(dataDir, 'google-token.json')));
});

test('앱을 다시 시작해도 저장된 토큰으로 연결 상태를 이어받는다', async () => {
  const a = setup();
  await a.service.connect();
  const b = createGoogleService({
    store: a.store,
    dataDir: a.dataDir,
    crypto: fakeCrypto(),
    openUrl: async () => {},
    onStatus: () => {},
    onDataChanged: () => {},
    deps: {
      loadClientConfig: () => ({ clientId: 'c', clientSecret: 's' }),
      createGoogleClient: () => ({ listEvents: async () => ({ items: [], nextSyncToken: 'T' }) }),
    },
    syncIntervalMs: 1e9,
    debounceMs: 20,
  });
  assert.equal(b.getStatus().connected, true);
  b.stop();
  a.service.stop();
});

test('저장된 토큰 파일을 읽을 수 없으면 연결 안 됨으로 시작하고 다시 연결하라고 알린다', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-bad-'));
  fs.writeFileSync(path.join(dataDir, 'google-token.json'), 'garbage-not-decryptable');
  const store = createStore(path.join(dataDir, 'store.json'));
  const service = createGoogleService({
    store, dataDir, crypto: fakeCrypto(), openUrl: async () => {}, onStatus: () => {}, onDataChanged: () => {},
    deps: {}, syncIntervalMs: 1e9, debounceMs: 20,
  });
  const s = service.getStatus();
  assert.equal(s.connected, false);
  assert.match(s.error, /다시 연결/);
  service.stop();
});
