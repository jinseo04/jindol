const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/core/store');
const { createReminderEngine } = require('../src/core/reminders');

function setup(nowIso) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rem-'));
  const store = createStore(path.join(dir, 'store.json'));
  const sent = [];
  let current = new Date(nowIso);
  const engine = createReminderEngine({
    store,
    notify: (n) => sent.push(n),
    now: () => current,
  });
  return { store, sent, engine, setNow: (iso) => (current = new Date(iso)) };
}

test('일정은 start - remindMinutes 시각이 지나면 한 번만 알린다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T14:00:00+09:00');
  store.addEvent({ title: '회의', start: '2026-12-01T15:00:00+09:00' });
  engine.tick();
  assert.equal(sent.length, 0);
  setNow('2026-12-01T14:51:00+09:00');
  engine.tick();
  engine.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'event');
  assert.equal(sent[0].title, '회의');
  assert.equal(sent[0].missed, false);
});

test('remindMinutes가 0이면 시작 시각에 알린다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T14:50:00+09:00');
  store.addEvent({ title: 'X', start: '2026-12-01T15:00:00+09:00', remindMinutes: 0 });
  setNow('2026-12-01T14:59:00+09:00');
  engine.tick();
  assert.equal(sent.length, 0);
  setNow('2026-12-01T15:00:30+09:00');
  engine.tick();
  assert.equal(sent.length, 1);
});

test('종일 일정은 당일 09:00에 알린다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-25T08:00:00');
  store.addEvent({ title: '휴일', start: '2026-12-25', allDay: true });
  engine.tick();
  assert.equal(sent.length, 0);
  setNow('2026-12-25T09:01:00');
  engine.tick();
  assert.equal(sent.length, 1);
});

test('자정을 걸친 일정도 시작 기준으로 한 번만 알린다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T22:40:00+09:00');
  store.addEvent({ title: '야간', start: '2026-12-01T23:00:00+09:00', end: '2026-12-02T01:00:00+09:00' });
  setNow('2026-12-01T22:52:00+09:00');
  engine.tick();
  setNow('2026-12-02T00:30:00+09:00');
  engine.tick();
  assert.equal(sent.length, 1);
});

test('시간이 지난 지 5분을 넘긴 알림은 missed:true로 알린다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T10:00:00+09:00');
  store.addEvent({ title: '길다', start: '2026-12-01T15:00:00+09:00', end: '2026-12-01T17:00:00+09:00' });
  setNow('2026-12-01T15:30:00+09:00'); // 알림 시각(14:50)에서 40분 뒤, 일정은 진행 중
  engine.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].missed, true);
});

test('이미 끝난 일정은 알리지 않고 firedAt만 표시한다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T10:00:00+09:00');
  const e = store.addEvent({ title: '지난', start: '2026-12-01T11:00:00+09:00', end: '2026-12-01T12:00:00+09:00' });
  setNow('2026-12-01T20:00:00+09:00');
  engine.tick();
  assert.equal(sent.length, 0);
  assert.notEqual(store.listEvents().find((x) => x.id === e.id).firedAt, null);
});

test('할 일은 due가 지나고 done이 아닐 때 알린다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T10:00:00+09:00');
  store.addTodo({ title: '과제 제출', due: '2026-12-01T18:00:00+09:00' });
  engine.tick();
  assert.equal(sent.length, 0);
  setNow('2026-12-01T18:01:00+09:00');
  engine.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'todo');
});

test('done이거나 due가 null인 할 일은 알리지 않는다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T10:00:00+09:00');
  const t = store.addTodo({ title: '완료', due: '2026-12-01T11:00:00+09:00' });
  store.updateTodo(t.id, { done: true });
  store.addTodo({ title: '기한 없음' });
  setNow('2026-12-02T10:00:00+09:00');
  engine.tick();
  assert.equal(sent.length, 0);
});

test('일정의 start를 수정해서 firedAt이 초기화되면 다시 알린다', () => {
  const { store, sent, engine, setNow } = setup('2026-12-01T14:55:00+09:00');
  const e = store.addEvent({ title: '회의', start: '2026-12-01T15:00:00+09:00' });
  engine.tick();
  assert.equal(sent.length, 1);
  store.updateEvent(e.id, { start: '2026-12-01T17:00:00+09:00' });
  setNow('2026-12-01T16:55:00+09:00');
  engine.tick();
  assert.equal(sent.length, 2);
});

test('start()는 즉시 tick하고 stop()으로 멈춘다', () => {
  const { store, sent, engine } = setup('2026-12-01T14:55:00+09:00');
  store.addEvent({ title: '회의', start: '2026-12-01T15:00:00+09:00' });
  engine.start();
  engine.stop();
  assert.equal(sent.length, 1);
});
