const test = require('node:test');
const assert = require('node:assert/strict');
const { createGoogleClient, GoneError, AuthError } = require('../src/google/client');

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  };
  fn.calls = calls;
  return fn;
}
const mk = (responses, extra = {}) => {
  const fetch = fakeFetch(responses);
  let refreshed = 0;
  const client = createGoogleClient({
    getAccessToken: async () => 'tok',
    refresh: async () => {
      refreshed++;
      return 'tok2';
    },
    fetch,
    ...extra,
  });
  return { client, fetch, refreshed: () => refreshed };
};

test('listEvents는 Authorization 헤더와 primary 캘린더 URL, singleEvents=true를 보낸다', async () => {
  const { client, fetch } = mk([{ status: 200, body: { items: [{ id: 'a' }], nextSyncToken: 'n1' } }]);
  const r = await client.listEvents({ timeMin: '2026-09-01T00:00:00Z' });
  assert.equal(r.nextSyncToken, 'n1');
  const c = fetch.calls[0];
  assert.match(c.url, /calendars\/primary\/events\?/);
  assert.match(c.url, /singleEvents=true/);
  assert.match(c.url, /showDeleted=true/);
  assert.match(c.url, /timeMin=2026-09-01/);
  assert.equal(c.headers.Authorization, 'Bearer tok');
});

test('syncToken이 있으면 timeMin을 보내지 않는다', async () => {
  const { client, fetch } = mk([{ status: 200, body: { items: [] } }]);
  await client.listEvents({ syncToken: 'S', timeMin: '2026-09-01T00:00:00Z' });
  assert.match(fetch.calls[0].url, /syncToken=S/);
  assert.doesNotMatch(fetch.calls[0].url, /timeMin/);
});

test('pageToken을 그대로 전달한다', async () => {
  const { client, fetch } = mk([{ status: 200, body: { items: [] } }]);
  await client.listEvents({ pageToken: 'P1', timeMin: '2026-09-01T00:00:00Z' });
  assert.match(fetch.calls[0].url, /pageToken=P1/);
});

test('401이면 refresh 후 한 번 재시도하고 성공한다', async () => {
  const { client, fetch, refreshed } = mk([{ status: 401, body: {} }, { status: 200, body: { items: [] } }]);
  await client.listEvents({ timeMin: 'x' });
  assert.equal(refreshed(), 1);
  assert.equal(fetch.calls[1].headers.Authorization, 'Bearer tok2');
});

test('refresh 후에도 401이면 AuthError', async () => {
  const { client } = mk([{ status: 401, body: {} }, { status: 401, body: {} }]);
  await assert.rejects(() => client.listEvents({ timeMin: 'x' }), AuthError);
});

test('410이면 GoneError', async () => {
  const { client } = mk([{ status: 410, body: { error: { message: 'gone' } } }]);
  await assert.rejects(() => client.listEvents({ syncToken: 'old' }), GoneError);
});

test('deleteEvent는 404와 410을 성공으로 처리한다', async () => {
  const { client } = mk([{ status: 404, body: {} }, { status: 410, body: {} }, { status: 204 }]);
  await client.deleteEvent('a');
  await client.deleteEvent('b');
  await client.deleteEvent('c');
});

test('insertEvent는 JSON 본문을 보내고 응답 일정을 돌려준다', async () => {
  const { client, fetch } = mk([{ status: 200, body: { id: 'new', updated: 'u' } }]);
  const r = await client.insertEvent({ summary: 'x' });
  assert.equal(r.id, 'new');
  assert.equal(fetch.calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(fetch.calls[0].body), { summary: 'x' });
});

test('patchEvent는 PATCH로 해당 id를 갱신한다', async () => {
  const { client, fetch } = mk([{ status: 200, body: { id: 'e1', updated: 'u2' } }]);
  const r = await client.patchEvent('e1', { summary: 'y' });
  assert.equal(r.updated, 'u2');
  assert.equal(fetch.calls[0].method, 'PATCH');
  assert.match(fetch.calls[0].url, /events\/e1$/);
});

test('그 밖의 오류는 상태와 Google 메시지를 담는다', async () => {
  const { client } = mk([{ status: 403, body: { error: { message: 'Forbidden thing' } } }]);
  await assert.rejects(() => client.insertEvent({}), /403.*Forbidden thing/);
});

test('네트워크 오류(fetch reject)는 그대로 던져진다', async () => {
  const { client } = mk([new Error('ECONNRESET')]);
  await assert.rejects(() => client.listEvents({ timeMin: 'x' }), /ECONNRESET/);
});
