const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/core/store');
const { createSync } = require('../src/google/sync');
const { GoneError } = require('../src/google/client');

function world() {
  const clock = { t: new Date('2026-11-30T00:00:00.000Z') };
  clock.advance = (min) => (clock.t = new Date(clock.t.getTime() + min * 60000));
  const now = () => clock.t;
  const newStore = () => createStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sync-')), 'store.json'), { now });

  // 메모리 안의 가짜 Google 캘린더
  const events = new Map();
  let seq = 0;
  let counter = 0;
  const calls = [];
  const g = {
    events, calls, pageSize: 100, goneOnToken: false, failNext: null,
    add(body) {
      const id = `g${++counter}`;
      events.set(id, { ...body, id, seq: ++seq, updated: clock.t.toISOString() });
      return id;
    },
    edit(id, patch) {
      events.set(id, { ...events.get(id), ...patch, seq: ++seq, updated: clock.t.toISOString() });
    },
    remove(id) {
      events.set(id, { ...events.get(id), status: 'cancelled', seq: ++seq, updated: clock.t.toISOString() });
    },
    hardDelete(id) {
      events.delete(id);
    },
    live: () => [...events.values()].filter((e) => e.status !== 'cancelled'),
    async listEvents({ syncToken, timeMin, pageToken } = {}) {
      calls.push({ op: 'list', syncToken, timeMin, pageToken });
      if (syncToken && g.goneOnToken) throw new GoneError('gone');
      let items = [...events.values()];
      if (syncToken) {
        const n = Number(syncToken.slice(1));
        items = items.filter((e) => e.seq > n);
      } else {
        items = items.filter((e) => e.status !== 'cancelled');
      }
      const offset = pageToken ? Number(pageToken) : 0;
      const page = items.slice(offset, offset + g.pageSize);
      const out = { items: page };
      if (offset + g.pageSize < items.length) out.nextPageToken = String(offset + g.pageSize);
      else out.nextSyncToken = `T${seq}`;
      return out;
    },
    async insertEvent(body) {
      calls.push({ op: 'insert' });
      if (g.failNext) {
        const e = g.failNext;
        g.failNext = null;
        throw e;
      }
      const id = g.add(body);
      return events.get(id);
    },
    async patchEvent(id, body) {
      calls.push({ op: 'patch', id });
      g.edit(id, body);
      return events.get(id);
    },
    async deleteEvent(id) {
      calls.push({ op: 'delete', id });
      if (events.has(id)) g.remove(id);
    },
  };
  return { clock, now, newStore, g };
}
const gEvent = (summary, start = '2026-12-01T10:00:00+09:00', end = '2026-12-01T11:00:00+09:00') => ({
  summary, start: { dateTime: start }, end: { dateTime: end },
});
const local = { title: 'L', start: '2026-12-02T10:00:00+09:00', end: '2026-12-02T11:00:00+09:00' };
const count = (g, op) => g.calls.filter((c) => c.op === op).length;

test('첫 동기화는 Google 일정을 로컬로 가져온다', async () => {
  const w = world();
  w.g.add(gEvent('A'));
  w.g.add(gEvent('B'));
  const store = w.newStore();
  const r = await createSync({ store, client: w.g, now: w.now }).sync();
  assert.equal(store.listEvents().length, 2);
  assert.equal(r.pulled, 2);
});

test('페이지가 여러 개여도 모두 가져온다', async () => {
  const w = world();
  for (let i = 0; i < 5; i++) w.g.add(gEvent('E' + i));
  w.g.pageSize = 2;
  const store = w.newStore();
  await createSync({ store, client: w.g, now: w.now }).sync();
  assert.equal(store.listEvents().length, 5);
});

test('로컬에서 새로 만든 일정은 올라가고 googleId가 채워진다', async () => {
  const w = world();
  const store = w.newStore();
  store.addEvent(local);
  const r = await createSync({ store, client: w.g, now: w.now }).sync();
  assert.equal(r.pushed, 1);
  assert.equal(w.g.live().length, 1);
  assert.equal(store.listEvents()[0].googleId, w.g.live()[0].id);
});

test('같은 동기화를 두 번 돌려도 일정 수가 그대로고 불필요한 요청이 없다', async () => {
  const w = world();
  w.g.add(gEvent('A'));
  const store = w.newStore();
  store.addEvent(local);
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  const inserts = count(w.g, 'insert');
  w.clock.advance(5);
  await s.sync();
  await s.sync();
  assert.equal(store.listEvents().length, 2);
  assert.equal(w.g.live().length, 2);
  assert.equal(count(w.g, 'insert'), inserts);
  assert.equal(count(w.g, 'patch'), 0);
});

test('로컬에서 수정한 일정은 patch로 올라간다', async () => {
  const w = world();
  const store = w.newStore();
  const e = store.addEvent(local);
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  w.clock.advance(5);
  store.updateEvent(e.id, { title: '수정됨' });
  await s.sync();
  assert.equal(w.g.live()[0].summary, '수정됨');
  assert.equal(count(w.g, 'patch'), 1);
});

test('로컬에서 삭제한 일정은 Google에서도 삭제되고 다시 되살아나지 않는다', async () => {
  const w = world();
  const store = w.newStore();
  const e = store.addEvent(local);
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  store.deleteEvent(e.id);
  await s.sync();
  assert.equal(w.g.live().length, 0);
  await s.sync();
  assert.equal(store.listEvents().length, 0);
  assert.deepEqual(store.listPendingDeletes(), []);
});

test('Google에서 삭제된 일정은 로컬에서 사라진다', async () => {
  const w = world();
  const id = w.g.add(gEvent('A'));
  const store = w.newStore();
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  w.clock.advance(5);
  w.g.remove(id);
  await s.sync();
  assert.equal(store.listEvents().length, 0);
});

test('양쪽이 모두 수정되면 더 나중에 수정된 쪽이 이긴다 (로컬이 나중)', async () => {
  const w = world();
  const id = w.g.add(gEvent('A'));
  const store = w.newStore();
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  w.clock.advance(5);
  w.g.edit(id, { summary: 'G수정' });
  w.clock.advance(5);
  store.updateEvent(store.listEvents()[0].id, { title: 'L수정' });
  await s.sync();
  assert.equal(store.listEvents()[0].title, 'L수정');
  assert.equal(w.g.events.get(id).summary, 'L수정');
});

test('양쪽이 모두 수정되면 더 나중에 수정된 쪽이 이긴다 (Google이 나중)', async () => {
  const w = world();
  const id = w.g.add(gEvent('A'));
  const store = w.newStore();
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  w.clock.advance(5);
  store.updateEvent(store.listEvents()[0].id, { title: 'L수정' });
  w.clock.advance(5);
  w.g.edit(id, { summary: 'G수정' });
  await s.sync();
  assert.equal(store.listEvents()[0].title, 'G수정');
  assert.equal(w.g.events.get(id).summary, 'G수정');
});

test('readOnly(반복 인스턴스) 일정은 올라가지 않는다', async () => {
  const w = world();
  w.g.add({ ...gEvent('매주 회의'), recurringEventId: 'rec1' });
  const store = w.newStore();
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  assert.equal(store.listEvents()[0].readOnly, true);
  w.clock.advance(5);
  await s.sync();
  assert.equal(count(w.g, 'patch'), 0);
  assert.equal(count(w.g, 'insert'), 0);
});

test('종일 일정이 Google을 거쳐 다른 기기로 왕복해도 날짜가 밀리지 않는다', async () => {
  const w = world();
  const a = w.newStore();
  a.addEvent({ title: '여행', allDay: true, start: '2026-12-24', end: '2026-12-26' });
  await createSync({ store: a, client: w.g, now: w.now }).sync();
  assert.deepEqual(w.g.live()[0].end, { date: '2026-12-27' });
  const b = w.newStore();
  await createSync({ store: b, client: w.g, now: w.now }).sync();
  const e = b.listEvents()[0];
  assert.equal(e.start, '2026-12-24');
  assert.equal(e.end, '2026-12-26');
  assert.equal(e.allDay, true);
});

test('410이면 전체 재동기화하고 resynced:true, Google에서 사라진 일정은 로컬에서도 지운다', async () => {
  const w = world();
  const id = w.g.add(gEvent('A'));
  w.g.add(gEvent('B'));
  const store = w.newStore();
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  w.g.hardDelete(id);
  w.g.goneOnToken = true;
  const r = await s.sync();
  assert.equal(r.resynced, true);
  assert.deepEqual(store.listEvents().map((e) => e.title), ['B']);
});

test('네트워크 오류가 나면 던지고, 로컬 변경은 남아 있으며 다음 동기화에서 올라간다', async () => {
  const w = world();
  const store = w.newStore();
  store.addEvent(local);
  const s = createSync({ store, client: w.g, now: w.now });
  w.g.failNext = new Error('offline');
  await assert.rejects(() => s.sync(), /offline/);
  assert.equal(store.listEvents()[0].googleId, null);
  assert.equal(w.g.live().length, 0);
  await s.sync();
  assert.equal(w.g.live().length, 1);
});

test('다음 동기화는 저장된 syncToken을 사용한다', async () => {
  const w = world();
  w.g.add(gEvent('A'));
  const store = w.newStore();
  const s = createSync({ store, client: w.g, now: w.now });
  await s.sync();
  await s.sync();
  const lists = w.g.calls.filter((c) => c.op === 'list');
  assert.equal(lists[0].syncToken, undefined);
  assert.ok(lists[0].timeMin);
  assert.ok(lists[1].syncToken);
  assert.equal(lists[1].timeMin, undefined);
});

test('올리는 도중 사용자가 그 일정을 지우면 Google에 만들어진 일정도 정리한다', async () => {
  const w = world();
  const store = w.newStore();
  const e = store.addEvent(local);
  const original = w.g.insertEvent;
  w.g.insertEvent = async (body) => {
    const res = await original(body);
    store.deleteEvent(e.id);
    return res;
  };
  await createSync({ store, client: w.g, now: w.now }).sync();
  assert.equal(w.g.live().length, 0);
  assert.equal(store.listEvents().length, 0);
});
