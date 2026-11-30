const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/core/store');
const { createApiServer, startApiServer } = require('../src/server/api');
const { runCli } = require('../src/cli/run');

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-'));
  const store = createStore(path.join(dir, 'store.json'));
  const server = createApiServer({ store, token: 't0k' });
  const connectionFile = path.join(dir, 'connection.json');
  await startApiServer(server, { preferredPort: 0, connectionFile });
  const run = async (...argv) => {
    const out = [];
    const err = [];
    const code = await runCli(argv, {
      connectionFile,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  return { server, run, connectionFile };
}

test('add-event 후 list-events가 그 일정을 출력한다', async () => {
  const { server, run } = await boot();
  const add = await run('add-event', '--title', '치과', '--start', '2026-12-01T15:00:00+09:00', '--remind', '30');
  assert.equal(add.code, 0);
  const created = JSON.parse(add.out);
  assert.equal(created.remindMinutes, 30);
  const list = await run('list-events');
  assert.equal(JSON.parse(list.out)[0].title, '치과');
  server.close();
});

test('update-event와 delete-event가 동작한다', async () => {
  const { server, run } = await boot();
  const created = JSON.parse((await run('add-event', '--title', 'a', '--start', '2026-12-01T15:00:00+09:00')).out);
  const upd = await run('update-event', created.id, '--title', 'b');
  assert.equal(JSON.parse(upd.out).title, 'b');
  const del = await run('delete-event', created.id);
  assert.equal(del.code, 0);
  assert.deepEqual(JSON.parse((await run('list-events')).out), []);
  server.close();
});

test('list-events는 --from/--to 구간을 적용한다', async () => {
  const { server, run } = await boot();
  await run('add-event', '--title', 'a', '--start', '2026-12-01T15:00:00+09:00');
  await run('add-event', '--title', 'b', '--start', '2026-12-10T15:00:00+09:00');
  const r = await run('list-events', '--from', '2026-12-10T00:00:00+09:00', '--to', '2026-12-11T00:00:00+09:00');
  assert.deepEqual(JSON.parse(r.out).map((e) => e.title), ['b']);
  server.close();
});

test('종일 일정은 --all-day로 만든다', async () => {
  const { server, run } = await boot();
  const r = await run('add-event', '--title', '휴일', '--start', '2026-12-25', '--all-day');
  assert.equal(JSON.parse(r.out).allDay, true);
  server.close();
});

test('add-todo 후 done-todo하면 list-todos에서 사라지고 --all에는 남는다', async () => {
  const { server, run } = await boot();
  const t = JSON.parse((await run('add-todo', '--title', '과제', '--due', '2026-12-01T18:00:00+09:00')).out);
  await run('done-todo', t.id);
  assert.deepEqual(JSON.parse((await run('list-todos')).out), []);
  assert.equal(JSON.parse((await run('list-todos', '--all')).out).length, 1);
  await run('delete-todo', t.id);
  assert.equal(JSON.parse((await run('list-todos', '--all')).out).length, 0);
  server.close();
});

test('연결 파일이 없으면 "앱을 켜 주세요"를 err로 출력하고 종료 코드 1', async () => {
  const err = [];
  const code = await runCli(['list-events'], {
    connectionFile: path.join(os.tmpdir(), 'no-such-dir-xyz', 'connection.json'),
    out: () => {},
    err: (s) => err.push(s),
  });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /앱을 켜 주세요/);
});

test('서버가 응답하지 않으면 "앱을 켜 주세요"를 err로 출력하고 종료 코드 1', async () => {
  const { server, run, connectionFile } = await boot();
  server.close();
  const r = await run('list-events');
  assert.equal(r.code, 1);
  assert.match(r.err, /앱을 켜 주세요/);
});

test('서버가 400을 돌려주면 그 error 메시지를 err로 출력하고 종료 코드 1', async () => {
  const { server, run } = await boot();
  const r = await run('add-event', '--title', 'x', '--start', '2026-12-01T15:00:00+09:00', '--end', '2026-12-01T14:00:00+09:00');
  assert.equal(r.code, 1);
  assert.match(r.err, /끝 시각/);
  server.close();
});

test('알 수 없는 명령은 사용법을 err로 출력하고 종료 코드 2', async () => {
  const { server, run } = await boot();
  const r = await run('nope');
  assert.equal(r.code, 2);
  assert.match(r.err, /사용법/);
  server.close();
});

test('필수 인자가 빠지면 종료 코드 2', async () => {
  const { server, run } = await boot();
  const r = await run('add-event', '--title', 'x');
  assert.equal(r.code, 2);
  server.close();
});
