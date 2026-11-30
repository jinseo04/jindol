const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { AuthError } = require('./client');

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const SETUP_HINT = 'docs/google-setup.md를 보세요';

function loadClientConfig(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error(`Google 클라이언트 파일이 없어요: ${SETUP_HINT}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Google 클라이언트 파일을 읽을 수 없어요 (JSON이 아니에요): ${SETUP_HINT}`);
  }
  const c = parsed.installed;
  if (!c || !c.client_id || !c.client_secret) {
    throw new Error(`Google 클라이언트 파일 형식이 달라요 ("데스크톱 앱" 유형이어야 해요): ${SETUP_HINT}`);
  }
  return { clientId: c.client_id, clientSecret: c.client_secret };
}

function createPkce() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function buildAuthUrl({ clientId, redirectUri, challenge, state }) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent',
  });
  return `${AUTH_ENDPOINT}?${q}`;
}

async function postToken(body, fetchImpl) {
  const res = await fetchImpl(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (json.error === 'invalid_grant') throw new AuthError('Google 인증이 만료됐어요. 다시 연결해 주세요');
    throw new Error(`Google 토큰 요청이 실패했어요 (${res.status}) ${json.error_description || json.error || ''}`.trim());
  }
  return json;
}

async function exchangeCode({ clientConfig, code, verifier, redirectUri, fetch: fetchImpl = fetch }) {
  const j = await postToken(
    {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      client_id: clientConfig.clientId,
      client_secret: clientConfig.clientSecret,
    },
    fetchImpl
  );
  return { accessToken: j.access_token, refreshToken: j.refresh_token, expiresAt: Date.now() + j.expires_in * 1000 };
}

async function refreshAccessToken({ clientConfig, refreshToken, fetch: fetchImpl = fetch }) {
  const j = await postToken(
    {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientConfig.clientId,
      client_secret: clientConfig.clientSecret,
    },
    fetchImpl
  );
  return { accessToken: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 };
}

function createTokenStore({ file, encrypt, decrypt }) {
  return {
    load() {
      try {
        const buf = Buffer.from(fs.readFileSync(file, 'utf8'), 'base64');
        const tokens = JSON.parse(decrypt(buf));
        return tokens && tokens.refreshToken ? tokens : null;
      } catch {
        return null;
      }
    },
    save(tokens) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, encrypt(JSON.stringify(tokens)).toString('base64'));
    },
    clear() {
      try {
        fs.unlinkSync(file);
      } catch {}
    },
  };
}

const DONE_PAGE = '<!doctype html><meta charset="utf-8"><title>연결 완료</title><body style="font-family:sans-serif;text-align:center;margin-top:20vh"><h2>Google 연결이 끝났어요</h2><p>이 창은 닫아도 돼요.</p></body>';

function authorize({ clientConfig, openUrl, fetch: fetchImpl = fetch, timeoutMs = 180000 }) {
  return new Promise((resolve, reject) => {
    const { verifier, challenge } = createPkce();
    const state = crypto.randomBytes(16).toString('hex');
    let redirectUri = '';
    let settled = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      fn(value);
    };

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/oauth') {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get('error');
      if (error) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<meta charset="utf-8">연결이 취소됐어요.');
        return finish(reject, new Error(`Google 인증이 취소됐거나 실패했어요 (${error})`));
      }
      if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('잘못된 요청이에요');
        return finish(reject, new Error('인증 응답의 state가 달라서 거부했어요'));
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(DONE_PAGE);
      try {
        const tokens = await exchangeCode({
          clientConfig,
          code: url.searchParams.get('code'),
          verifier,
          redirectUri,
          fetch: fetchImpl,
        });
        finish(resolve, tokens);
      } catch (e) {
        finish(reject, e);
      }
    });

    const timer = setTimeout(() => finish(reject, new Error('연결 시간이 지났어요. 다시 시도해 주세요')), timeoutMs);

    server.on('error', (e) => finish(reject, e));
    server.listen(0, '127.0.0.1', async () => {
      redirectUri = `http://127.0.0.1:${server.address().port}/oauth`;
      try {
        await openUrl(buildAuthUrl({ clientId: clientConfig.clientId, redirectUri, challenge, state }));
      } catch (e) {
        finish(reject, e);
      }
    });
  });
}

module.exports = {
  loadClientConfig,
  createPkce,
  buildAuthUrl,
  exchangeCode,
  refreshAccessToken,
  createTokenStore,
  authorize,
};
