const fs = require('node:fs');
const path = require('node:path');
const { createGoogleClient, AuthError } = require('./client');
const oauth = require('./oauth');
const { createSync } = require('./sync');

const REAL_DEPS = {
  loadClientConfig: oauth.loadClientConfig,
  authorize: oauth.authorize,
  refreshAccessToken: oauth.refreshAccessToken,
  createGoogleClient,
};

function friendlyError(e) {
  if (e instanceof AuthError) return 'Google 인증이 만료됐어요. 다시 연결해 주세요';
  if (e instanceof TypeError || /ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|network/i.test(e.message)) {
    return 'Google에 연결할 수 없어요. 인터넷을 확인해 주세요 (변경 내용은 나중에 다시 시도해요)';
  }
  return e.message;
}

function createGoogleService({
  store,
  dataDir,
  crypto,
  openUrl,
  onStatus = () => {},
  onDataChanged = () => {},
  deps = {},
  syncIntervalMs = 5 * 60 * 1000,
  debounceMs = 5000,
  now = () => Date.now(),
}) {
  const d = { ...REAL_DEPS, ...deps };
  const clientFile = path.join(dataDir, 'google-client.json');
  const tokenStore = oauth.createTokenStore({
    file: path.join(dataDir, 'google-token.json'),
    encrypt: (s) => crypto.encrypt(s),
    decrypt: (b) => crypto.decrypt(b),
  });

  let tokens = crypto.isAvailable() ? tokenStore.load() : null;
  let syncing = null;
  let lastSyncAt = null;
  let error = null;
  if (!tokens && fs.existsSync(path.join(dataDir, 'google-token.json'))) {
    // 파일은 있는데 읽을 수 없다 (예: 다른 방식으로 암호화됐거나 손상됨)
    error = '저장된 Google 로그인 정보를 읽을 수 없어요. 다시 연결해 주세요';
  }
  let interval = null;
  let debounce = null;

  const getStatus = () => ({ connected: Boolean(tokens), syncing: Boolean(syncing), lastSyncAt, error });
  const emit = () => onStatus(getStatus());

  function startTimer() {
    if (interval) return;
    interval = setInterval(() => syncNow(), syncIntervalMs);
    if (interval.unref) interval.unref();
  }

  function stop() {
    if (interval) clearInterval(interval);
    if (debounce) clearTimeout(debounce);
    interval = null;
    debounce = null;
  }

  function buildClient(clientConfig) {
    const refresh = async () => {
      const r = await d.refreshAccessToken({ clientConfig, refreshToken: tokens.refreshToken });
      tokens = { ...tokens, ...r };
      tokenStore.save(tokens);
      return tokens.accessToken;
    };
    return d.createGoogleClient({
      getAccessToken: async () => (tokens.expiresAt - 60000 < now() ? refresh() : tokens.accessToken),
      refresh,
    });
  }

  function syncNow() {
    if (syncing) return syncing;
    if (!tokens) {
      error = 'Google에 연결되어 있지 않아요. 먼저 연결해 주세요';
      emit();
      return Promise.resolve(getStatus());
    }
    syncing = (async () => {
      emit();
      try {
        const clientConfig = d.loadClientConfig(clientFile);
        const result = await createSync({ store, client: buildClient(clientConfig) }).sync();
        lastSyncAt = new Date(now()).toISOString();
        error = null;
        if (result.pulled > 0 || result.resynced) onDataChanged();
      } catch (e) {
        if (e instanceof AuthError) {
          tokenStore.clear();
          tokens = null;
          stop();
        }
        error = friendlyError(e);
      } finally {
        syncing = null;
        emit();
      }
      return getStatus();
    })();
    return syncing;
  }

  return {
    getStatus,
    syncNow,
    stop,
    start() {
      if (!tokens) return;
      startTimer();
      syncNow();
    },
    scheduleSync() {
      if (!tokens) return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = null;
        syncNow();
      }, debounceMs);
      if (debounce.unref) debounce.unref();
    },
    async connect() {
      if (!crypto.isAvailable()) {
        throw new Error('이 PC에서는 토큰을 안전하게 저장할 수 없어서 연결할 수 없어요');
      }
      const clientConfig = d.loadClientConfig(clientFile);
      const got = await d.authorize({ clientConfig, openUrl });
      tokens = got;
      tokenStore.save(tokens);
      error = null;
      startTimer();
      emit();
      await syncNow();
      return getStatus();
    },
    async disconnect() {
      stop();
      tokenStore.clear();
      tokens = null;
      error = null;
      store.setSyncState({ syncToken: null });
      emit();
      return getStatus();
    },
  };
}

module.exports = { createGoogleService };
