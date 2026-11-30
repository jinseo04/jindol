const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createStore } = require('../src/core/store');
const { createApiServer, startApiServer } = require('../src/server/api');

const TOKEN = 'secret-token';

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
  const store = createStore(path.join(dir, 'store.json'));
  let changes = 0;
  const server = createApiServer({ store, token: TOKEN, onChange: () => changes++ });
  const connectionFile = path.join(dir, 'connection.json');
  const { port } = await startApiServer(server, { preferredPort: 0, connectionFile });
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  return { server, port, call, connectionFile, changes: () => changes };
}

test('토큰이 없거나 틀리면 401', async () => {
  const { server, call } = await boot();
  const wrong = await call('GET', '/events', undefined, { Authorization: 'Bearer nope' });
  const none = await call('GET', '/events', undefined, { Authorization: '' });
  assert.equal(wrong.status, 401);
  assert.equal(none.status, 401);
  server.close();
});

test('Host 헤더가 127.0.0.1/localhost가 아니면 403', async () => {
  const { server, port } = await boot();
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/events', headers: { Host: 'evil.example.com', Authorization: `Bearer ${TOKEN}` } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      }
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
  server.close();
});

test('POST /events 후 GET /events가 같은 일정을 돌려준다', async () => {
  const { server, call } = await boot();
  const created = await call('POST', '/events', { title: '회의', start: '2026-12-01T15:00:00+09:00' });
  assert.equal(created.status, 201);
  const list = await call('GET', '/events');
  assert.equal(list.status, 200);
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].title, '회의');
  server.close();
});

test('GET /events?from&to는 구간 필터를 적용한다', async () => {
  const { server, call } = await boot();
  await call('POST', '/events', { title: 'a', start: '2026-12-01T15:00:00+09:00' });
  await call('POST', '/events', { title: 'b', start: '2026-12-10T15:00:00+09:00' });
  const r = await call('GET', '/events?from=2026-12-10T00:00:00%2B09:00&to=2026-12-11T00:00:00%2B09:00');
  assert.deepEqual(r.json.map((e) => e.title), ['b']);
  server.close();
});

test('PATCH /events/:id, DELETE /events/:id가 동작하고 없는 id는 404', async () => {
  const { server, call } = await boot();
  const { json: e } = await call('POST', '/events', { title: 'x', start: '2026-12-01T15:00:00+09:00' });
  const patched = await call('PATCH', `/events/${e.id}`, { title: 'y' });
  assert.equal(patched.json.title, 'y');
  const del = await call('DELETE', `/events/${e.id}`);
  assert.equal(del.status, 200);
  assert.equal((await call('DELETE', `/events/${e.id}`)).status, 404);
  assert.equal((await call('PATCH', '/events/none', { title: 'z' })).status, 404);
  server.close();
});

test('todos 라우트가 동작한다', async () => {
  const { server, call } = await boot();
  const { json: t } = await call('POST', '/todos', { title: '과제' });
  await call('PATCH', `/todos/${t.id}`, { done: true });
  assert.equal((await call('GET', '/todos')).json.length, 0);
  assert.equal((await call('GET', '/todos?includeDone=1')).json.length, 1);
  assert.equal((await call('DELETE', `/todos/${t.id}`)).status, 200);
  server.close();
});

test('잘못된 JSON 본문과 검증 오류는 400이고 error 메시지를 담는다', async () => {
  const { server, port, call } = await boot();
  const bad = await call('POST', '/events', { title: '', start: '2026-12-01T15:00:00+09:00' });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.error);
  const res = await fetch(`http://127.0.0.1:${port}/events`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: '{not json',
  });
  assert.equal(res.status, 400);
  server.close();
});

test('변경 요청마다 onChange가 한 번 불리고 조회에서는 불리지 않는다', async () => {
  const { server, call, changes } = await boot();
  await call('GET', '/events');
  assert.equal(changes(), 0);
  const { json: e } = await call('POST', '/events', { title: 'x', start: '2026-12-01T15:00:00+09:00' });
  assert.equal(changes(), 1);
  await call('DELETE', `/events/${e.id}`);
  assert.equal(changes(), 2);
  server.close();
});

test('startApiServer는 connectionFile에 port와 token을 쓴다', async () => {
  const { server, port, connectionFile } = await boot();
  const conn = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
  assert.equal(conn.port, port);
  assert.equal(conn.token, TOKEN);
  server.close();
});
