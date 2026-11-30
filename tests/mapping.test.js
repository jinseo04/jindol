const test = require('node:test');
const assert = require('node:assert/strict');
const { toGoogle, fromGoogle } = require('../src/google/mapping');

const timed = {
  id: 'l1', title: '회의', start: '2026-12-01T15:00:00+09:00', end: '2026-12-01T16:30:00+09:00',
  allDay: false, remindMinutes: 30, notes: '메모', googleId: null, readOnly: false,
};

test('시간 일정이 왕복 변환해도 같다', () => {
  const g = toGoogle(timed);
  assert.equal(g.summary, '회의');
  assert.equal(g.description, '메모');
  assert.deepEqual(g.start, { dateTime: '2026-12-01T15:00:00+09:00' });
  assert.deepEqual(g.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] });
  const back = fromGoogle({ ...g, id: 'g1', updated: '2026-11-30T00:00:00.000Z' });
  assert.equal(back.title, '회의');
  assert.equal(back.start, timed.start);
  assert.equal(back.end, timed.end);
  assert.equal(back.notes, '메모');
  assert.equal(back.remindMinutes, 30);
  assert.equal(back.googleId, 'g1');
  assert.equal(back.updatedAt, '2026-11-30T00:00:00.000Z');
  assert.equal(back.allDay, false);
});

test('종일 일정은 Google 쪽 end가 다음 날이고, 다시 읽으면 원래 끝 날짜로 돌아온다', () => {
  for (const [start, end, gEnd] of [
    ['2026-12-25', '2026-12-25', '2026-12-26'],
    ['2026-12-24', '2026-12-26', '2026-12-27'],
    ['2026-12-31', '2026-12-31', '2027-01-01'],
    ['2028-02-28', '2028-02-29', '2028-03-01'],
  ]) {
    const g = toGoogle({ ...timed, allDay: true, start, end });
    assert.deepEqual(g.start, { date: start });
    assert.deepEqual(g.end, { date: gEnd });
    const back = fromGoogle({ ...g, id: 'g', updated: '2026-11-30T00:00:00.000Z' });
    assert.equal(back.allDay, true);
    assert.equal(back.start, start);
    assert.equal(back.end, end);
  }
});

test('cancelled는 null', () => {
  assert.equal(fromGoogle({ id: 'g', status: 'cancelled' }), null);
});

test('recurringEventId가 있으면 readOnly:true, 없으면 false', () => {
  const base = { id: 'g', summary: 'x', start: { dateTime: '2026-12-01T10:00:00+09:00' }, end: { dateTime: '2026-12-01T11:00:00+09:00' }, updated: '2026-11-30T00:00:00.000Z' };
  assert.equal(fromGoogle({ ...base, recurringEventId: 'r' }).readOnly, true);
  assert.equal(fromGoogle(base).readOnly, false);
});

test('overrides가 없으면 remindMinutes 10', () => {
  const g = { id: 'g', summary: 'x', start: { dateTime: '2026-12-01T10:00:00+09:00' }, end: { dateTime: '2026-12-01T11:00:00+09:00' }, updated: '2026-11-30T00:00:00.000Z', reminders: { useDefault: true } };
  assert.equal(fromGoogle(g).remindMinutes, 10);
});

test("제목이 없으면 '(제목 없음)'", () => {
  const g = { id: 'g', start: { date: '2026-12-01' }, end: { date: '2026-12-02' }, updated: '2026-11-30T00:00:00.000Z' };
  assert.equal(fromGoogle(g).title, '(제목 없음)');
});

test('Google의 dateTime에 Z나 다른 오프셋이 붙어도 그대로 보존한다', () => {
  const g = { id: 'g', summary: 'x', start: { dateTime: '2026-12-01T01:00:00Z' }, end: { dateTime: '2026-12-01T02:00:00Z' }, updated: '2026-11-30T00:00:00.000Z' };
  const back = fromGoogle(g);
  assert.equal(back.start, '2026-12-01T01:00:00Z');
  assert.equal(back.end, '2026-12-01T02:00:00Z');
});
