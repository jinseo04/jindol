const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, ValidationError, NotFoundError } = require('../src/core/store');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  return path.join(dir, 'store.json');
}

test('addEvent 후 listEvents가 시작순으로 돌려준다', () => {
  const s = createStore(tmpFile());
  s.addEvent({ title: 'B', start: '2026-12-01T15:00:00+09:00' });
  s.addEvent({ title: 'A', start: '2026-12-01T09:00:00+09:00' });
  assert.deepEqual(s.listEvents().map((e) => e.title), ['A', 'B']);
});

test('addEvent는 end가 없으면 start+1시간, remindMinutes는 10을 기본값으로 한다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent({ title: 'X', start: '2026-12-01T15:00:00+09:00' });
  assert.equal(Date.parse(e.end) - Date.parse(e.start), 3600000);
  assert.equal(e.remindMinutes, 10);
  assert.equal(e.firedAt, null);
  assert.equal(e.allDay, false);
});

test('addEvent는 end가 start보다 이르면 ValidationError', () => {
  const s = createStore(tmpFile());
  assert.throws(
    () => s.addEvent({ title: 'X', start: '2026-12-01T15:00:00+09:00', end: '2026-12-01T14:00:00+09:00' }),
    ValidationError
  );
});

test('제목이 빈 문자열이면 ValidationError', () => {
  const s = createStore(tmpFile());
  assert.throws(() => s.addEvent({ title: '  ', start: '2026-12-01T15:00:00+09:00' }), ValidationError);
  assert.throws(() => s.addTodo({ title: '' }), ValidationError);
});

test('날짜가 잘못되면 ValidationError', () => {
  const s = createStore(tmpFile());
  assert.throws(() => s.addEvent({ title: 'X', start: 'not-a-date' }), ValidationError);
  assert.throws(() => s.addTodo({ title: 'X', due: 'nope' }), ValidationError);
});

test('listEvents({from,to})는 구간과 겹치는 일정만 돌려준다 (자정 걸친 일정 포함)', () => {
  const s = createStore(tmpFile());
  s.addEvent({ title: 'overnight', start: '2026-12-01T23:00:00+09:00', end: '2026-12-02T01:00:00+09:00' });
  s.addEvent({ title: 'later', start: '2026-12-05T10:00:00+09:00' });
  const day2 = s.listEvents({ from: '2026-12-02T00:00:00+09:00', to: '2026-12-03T00:00:00+09:00' });
  assert.deepEqual(day2.map((e) => e.title), ['overnight']);
});

test('종일 일정은 YYYY-MM-DD로 저장되고 해당 날짜 구간에서 조회된다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent({ title: '휴일', start: '2026-12-25', allDay: true });
  assert.equal(e.end, '2026-12-25');
  const r = s.listEvents({ from: '2026-12-25T00:00:00+09:00', to: '2026-12-26T00:00:00+09:00' });
  assert.equal(r.length, 1);
});

test('updateEvent는 start를 바꾸면 firedAt을 null로 되돌린다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent({ title: 'X', start: '2026-12-01T15:00:00+09:00' });
  s.markFired('event', e.id);
  assert.notEqual(s.listEvents()[0].firedAt, null);
  const u = s.updateEvent(e.id, { start: '2026-12-01T16:00:00+09:00' });
  assert.equal(u.firedAt, null);
});

test('없는 id의 updateEvent/deleteEvent는 NotFoundError', () => {
  const s = createStore(tmpFile());
  assert.throws(() => s.updateEvent('nope', { title: 'x' }), NotFoundError);
  assert.throws(() => s.deleteEvent('nope'), NotFoundError);
  assert.throws(() => s.updateTodo('nope', { done: true }), NotFoundError);
  assert.throws(() => s.deleteTodo('nope'), NotFoundError);
});

test('deleteEvent는 일정을 지운다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent({ title: 'X', start: '2026-12-01T15:00:00+09:00' });
  s.deleteEvent(e.id);
  assert.equal(s.listEvents().length, 0);
});

test('listTodos는 기본으로 완료된 것을 숨긴다', () => {
  const s = createStore(tmpFile());
  const t = s.addTodo({ title: 'a' });
  s.addTodo({ title: 'b', due: '2026-12-01T10:00:00+09:00' });
  s.updateTodo(t.id, { done: true });
  assert.deepEqual(s.listTodos().map((x) => x.title), ['b']);
  assert.equal(s.listTodos({ includeDone: true }).length, 2);
});

test('새 store 인스턴스가 같은 파일에서 데이터를 다시 읽는다', () => {
  const f = tmpFile();
  const s1 = createStore(f);
  s1.addEvent({ title: 'persist', start: '2026-12-01T15:00:00+09:00' });
  s1.addTodo({ title: 'todo' });
  const s2 = createStore(f);
  assert.equal(s2.listEvents()[0].title, 'persist');
  assert.equal(s2.listTodos()[0].title, 'todo');
});

test('파일이 손상된 JSON이면 <파일>.bak으로 옮기고 빈 상태로 시작한다', () => {
  const f = tmpFile();
  fs.writeFileSync(f, '{ broken json');
  const s = createStore(f);
  assert.equal(s.listEvents().length, 0);
  assert.ok(fs.existsSync(f + '.bak'));
  assert.equal(fs.readFileSync(f + '.bak', 'utf8'), '{ broken json');
});

test('저장은 임시 파일에 쓴 뒤 rename한다 (.tmp가 남지 않는다)', () => {
  const f = tmpFile();
  const s = createStore(f);
  s.addEvent({ title: 'X', start: '2026-12-01T15:00:00+09:00' });
  const files = fs.readdirSync(path.dirname(f));
  assert.deepEqual(files, ['store.json']);
});

test('updateEvent로 start만 옮기면 일정 길이를 유지해 end도 같이 이동한다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent({ title: 'X', start: '2026-12-01T15:00:00+09:00', end: '2026-12-01T16:30:00+09:00' });
  const u = s.updateEvent(e.id, { start: '2026-12-01T17:00:00+09:00' });
  assert.equal(Date.parse(u.end) - Date.parse(u.start), 90 * 60000);
});
