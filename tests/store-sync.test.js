const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, ValidationError } = require('../src/core/store');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-')), 'store.json');
}
const base = { title: 'X', start: '2026-12-01T15:00:00+09:00', end: '2026-12-01T16:00:00+09:00' };
const fromG = (over = {}) => ({
  googleId: 'g1',
  title: 'G',
  start: '2026-12-01T10:00:00+09:00',
  end: '2026-12-01T11:00:00+09:00',
  allDay: false,
  remindMinutes: 10,
  notes: '',
  readOnly: false,
  updatedAt: '2026-11-30T01:00:00.000Z',
  ...over,
});

test('새 일정은 updatedAt이 있고 googleId는 null, syncedAt은 null, readOnly는 false', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent(base);
  assert.ok(Date.parse(e.updatedAt) > 0);
  assert.equal(e.googleId, null);
  assert.equal(e.syncedAt, null);
  assert.equal(e.readOnly, false);
});

test('updateEvent는 updatedAt을 갱신한다', () => {
  let t = new Date('2026-11-30T00:00:00Z');
  const s = createStore(tmpFile(), { now: () => t });
  const e = s.addEvent(base);
  t = new Date('2026-11-30T00:05:00Z');
  const u = s.updateEvent(e.id, { title: 'Y' });
  assert.equal(u.updatedAt, '2026-11-30T00:05:00.000Z');
});

test('markFired는 updatedAt을 바꾸지 않는다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent(base);
  s.markFired('event', e.id);
  assert.equal(s.listEvents()[0].updatedAt, e.updatedAt);
});

test('googleId가 있는 일정을 deleteEvent하면 pendingDeletes에 나오고 clear하면 사라진다', () => {
  const s = createStore(tmpFile());
  const e = s.upsertFromGoogle(fromG());
  s.deleteEvent(e.id);
  assert.deepEqual(s.listPendingDeletes(), ['g1']);
  s.clearPendingDelete('g1');
  assert.deepEqual(s.listPendingDeletes(), []);
});

test('googleId가 없는 일정은 pendingDeletes에 넣지 않는다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent(base);
  s.deleteEvent(e.id);
  assert.deepEqual(s.listPendingDeletes(), []);
});

test('upsertFromGoogle은 같은 googleId를 두 번 넣어도 일정이 하나다', () => {
  const s = createStore(tmpFile());
  s.upsertFromGoogle(fromG());
  s.upsertFromGoogle(fromG({ title: 'G2' }));
  assert.equal(s.listEvents().length, 1);
  assert.equal(s.listEvents()[0].title, 'G2');
});

test('upsertFromGoogle은 syncedAt을 updatedAt과 같게 둔다', () => {
  const s = createStore(tmpFile());
  const e = s.upsertFromGoogle(fromG());
  assert.equal(e.syncedAt, e.updatedAt);
  assert.equal(e.updatedAt, '2026-11-30T01:00:00.000Z');
});

test('upsertFromGoogle은 시작 시각이 바뀌면 firedAt을 초기화하고, 같으면 유지한다', () => {
  const s = createStore(tmpFile());
  const e = s.upsertFromGoogle(fromG());
  s.markFired('event', e.id);
  const same = s.upsertFromGoogle(fromG({ title: 'again' }));
  assert.notEqual(same.firedAt, null);
  const moved = s.upsertFromGoogle(fromG({ start: '2026-12-02T10:00:00+09:00', end: '2026-12-02T11:00:00+09:00' }));
  assert.equal(moved.firedAt, null);
});

test('readOnly 일정의 updateEvent/deleteEvent는 ValidationError', () => {
  const s = createStore(tmpFile());
  const e = s.upsertFromGoogle(fromG({ readOnly: true }));
  assert.throws(() => s.updateEvent(e.id, { title: 'z' }), ValidationError);
  assert.throws(() => s.deleteEvent(e.id), ValidationError);
});

test('markSynced는 updatedAt을 바꾸지 않는다', () => {
  const s = createStore(tmpFile());
  const e = s.addEvent(base);
  const m = s.markSynced(e.id, { googleId: 'gX', syncedAt: e.updatedAt });
  assert.equal(m.googleId, 'gX');
  assert.equal(m.updatedAt, e.updatedAt);
  assert.equal(m.syncedAt, e.updatedAt);
});

test('removeLocal은 pendingDeletes를 만들지 않는다', () => {
  const s = createStore(tmpFile());
  s.upsertFromGoogle(fromG());
  s.removeLocal('g1');
  assert.equal(s.listEvents().length, 0);
  assert.deepEqual(s.listPendingDeletes(), []);
});

test('setSyncState한 syncToken과 pendingDeletes를 새 store 인스턴스가 다시 읽는다', () => {
  const f = tmpFile();
  const s1 = createStore(f);
  s1.setSyncState({ syncToken: 'tok1' });
  const e = s1.upsertFromGoogle(fromG());
  s1.deleteEvent(e.id);
  const s2 = createStore(f);
  assert.equal(s2.getSyncState().syncToken, 'tok1');
  assert.deepEqual(s2.listPendingDeletes(), ['g1']);
});

test('동기화 필드가 없는 기존 데이터 파일을 읽어도 기본값이 채워진다', () => {
  const f = tmpFile();
  fs.writeFileSync(
    f,
    JSON.stringify({
      events: [{ id: 'old', title: 'old', start: '2026-12-01T15:00:00+09:00', end: '2026-12-01T16:00:00+09:00', allDay: false, remindMinutes: 10, notes: '', firedAt: null }],
      todos: [],
    })
  );
  const s = createStore(f);
  const e = s.listEvents()[0];
  assert.equal(e.googleId, null);
  assert.equal(e.readOnly, false);
  assert.ok(e.updatedAt);
  assert.equal(e.syncedAt, null);
  assert.equal(s.getSyncState().syncToken, null);
});
