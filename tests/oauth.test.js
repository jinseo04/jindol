const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  loadClientConfig, createPkce, buildAuthUrl, exchangeCode, refreshAccessToken, createTokenStore, authorize,
} = require('../src/google/oauth');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-'));
const clientConfig = { clientId: 'cid', clientSecret: 'sec' };

test('createPkce의 challenge는 verifier의 SHA-256 base64url이다', () => {
  const { verifier, challenge } = createPkce();
  const expected = crypto.createHash('sha256').update(verifier).digest('base64url');
  assert.equal(challenge, expected);
  assert.ok(verifier.length >= 43);
});

test('buildAuthUrl에 범위, state, code_challenge_method=S256, access_type=offline이 들어간다', () => {
  const u = new URL(buildAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1:1/oauth', challenge: 'CH', state: 'ST' }));
  assert.equal(u.hostname, 'accounts.google.com');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events');
  assert.equal(u.searchParams.get('state'), 'ST');
  assert.equal(u.searchParams.get('code_challenge'), 'CH');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('client_id'), 'cid');
});

test('loadClientConfig는 installed 형식을 읽는다', () => {
  const f = path.join(tmp(), 'c.json');
  fs.writeFileSync(f, JSON.stringify({ installed: { client_id: 'a', client_secret: 'b' } }));
  assert.deepEqual(loadClientConfig(f), { clientId: 'a', clientSecret: 'b' });
});

test('loadClientConfig는 파일이 없거나 깨지면 한국어 오류', () => {
  assert.throws(() => loadClientConfig(path.join(tmp(), 'none.json')), /Google 클라이언트 파일이 없어요/);
  const f = path.join(tmp(), 'bad.json');
  fs.writeFileSync(f, '{oops');
  assert.throws(() => loadClientConfig(f), /Google 클라이언트 파일/);
  fs.writeFileSync(f, JSON.stringify({ foo: 1 }));
  assert.throws(() => loadClientConfig(f), /Google 클라이언트 파일/);
});

test('exchangeCode는 올바른 폼 본문을 token 엔드포인트에 보낸다', async () => {
  let seen;
  const fetch = async (url, init) => {
    seen = { url, body: new URLSearchParams(init.body) };
    return new Response(JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_in: 3600 }), { status: 200 });
  };
  const t = await exchangeCode({ clientConfig, code: 'CODE', verifier: 'V', redirectUri: 'http://127.0.0.1:1/oauth', fetch });
  assert.equal(seen.url, 'https://oauth2.googleapis.com/token');
  assert.equal(seen.body.get('grant_type'), 'authorization_code');
  assert.equal(seen.body.get('code'), 'CODE');
  assert.equal(seen.body.get('code_verifier'), 'V');
  assert.equal(seen.body.get('client_secret'), 'sec');
  assert.equal(t.accessToken, 'A');
  assert.equal(t.refreshToken, 'R');
  assert.ok(t.expiresAt > Date.now());
});

test('refreshAccessToken은 refresh_token 방식으로 새 accessToken을 돌려준다', async () => {
  let body;
  const fetch = async (url, init) => {
    body = new URLSearchParams(init.body);
    return new Response(JSON.stringify({ access_token: 'A2', expires_in: 3600 }), { status: 200 });
  };
  const r = await refreshAccessToken({ clientConfig, refreshToken: 'R', fetch });
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'R');
  assert.equal(r.accessToken, 'A2');
});

test('refreshAccessToken은 invalid_grant이면 AuthError', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
  await assert.rejects(() => refreshAccessToken({ clientConfig, refreshToken: 'R', fetch }), { name: 'AuthError' });
});

test('토큰 저장소는 encrypt를 거친 내용만 파일에 쓰고 다시 읽으면 같은 값이다', () => {
  const file = path.join(tmp(), 't.json');
  const enc = (s) => Buffer.from(s.split('').reverse().join(''));
  const dec = (b) => b.toString().split('').reverse().join('');
  const store = createTokenStore({ file, encrypt: enc, decrypt: dec });
  const tokens = { accessToken: 'AAA', refreshToken: 'RRR', expiresAt: 123 };
  store.save(tokens);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('RRR'));
  assert.deepEqual(store.load(), tokens);
  store.clear();
  assert.equal(store.load(), null);
});

test('손상된 토큰 파일은 null', () => {
  const file = path.join(tmp(), 't.json');
  fs.writeFileSync(file, '%%%not-base64-or-json');
  const store = createTokenStore({ file, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() });
  assert.equal(store.load(), null);
});

function fakeBrowser(modify = (u) => u) {
  return async (authUrl) => {
    const u = new URL(authUrl);
    const redirect = new URL(u.searchParams.get('redirect_uri'));
    redirect.searchParams.set('code', 'THE_CODE');
    redirect.searchParams.set('state', modify(u.searchParams.get('state')));
    setTimeout(() => fetch(redirect).catch(() => {}), 20);
  };
}
const tokenFetch = async () => new Response(JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_in: 3600 }), { status: 200 });

test('authorize는 가짜 브라우저가 loopback으로 code를 보내면 토큰을 돌려준다', async () => {
  const t = await authorize({ clientConfig, openUrl: fakeBrowser(), fetch: tokenFetch });
  assert.equal(t.refreshToken, 'R');
});

test('authorize는 state가 틀리면 거부한다', async () => {
  await assert.rejects(() => authorize({ clientConfig, openUrl: fakeBrowser((s) => s + 'x'), fetch: tokenFetch }), /state|인증/);
});

test('authorize는 시간 초과 시 실패하고 서버를 닫는다', async () => {
  await assert.rejects(() => authorize({ clientConfig, openUrl: async () => {}, fetch: tokenFetch, timeoutMs: 100 }), /시간/);
});
