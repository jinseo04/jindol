// 아티팩트 미리보기용 window.app: 서버 없이 브라우저 메모리에 예시 데이터를 두고 앱과 같은 API를 흉내 낸다.
(() => {
  const pad = (n) => String(n).padStart(2, '0');
  const off = (d) => {
    const o = -d.getTimezoneOffset();
    return `${o >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(o) / 60))}:${pad(Math.abs(o) % 60)}`;
  };
  const iso = (dayOffset, h, m = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(h, m, 0, 0);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(h)}:${pad(m)}:00${off(d)}`;
  };
  const dateOnly = (dayOffset) => iso(dayOffset, 0).slice(0, 10);
  let seq = 0;
  const id = () => `ex${++seq}`;
  const ev = (title, start, end, extra = {}) => ({
    id: id(), title, start, end, allDay: false, remindMinutes: 10, notes: '', firedAt: null,
    googleId: null, syncedAt: null, readOnly: false, updatedAt: new Date().toISOString(), ...extra,
  });

  const events = [
    ev('오전근무', iso(2, 8), iso(2, 9)),
    ev('헬스', iso(1, 17), iso(1, 18)),
    ev('팀 회의', iso(0, 15), iso(0, 16), { remindMinutes: 30 }),
    ev('치과', iso(3, 14), iso(3, 15), { notes: '스케일링' }),
    ev('매주 스터디 (반복)', iso(4, 19), iso(4, 21), { readOnly: true }),
    ev('종강', dateOnly(9), dateOnly(9), { allDay: true }),
    ev('튜터링', iso(-2, 17), iso(-2, 18)),
  ];
  const todos = [
    { id: id(), title: '과제 제출', due: iso(0, 18), done: false, firedAt: null },
    { id: id(), title: '교수님께 메일 보내기', due: null, done: false, firedAt: null },
    { id: id(), title: '약 챙기기', due: iso(0, 9), done: false, firedAt: null },
  ];

  let syncCb = null;
  const listeners = [];
  const changed = () => listeners.forEach((cb) => cb());
  const fail = (msg) => Promise.reject(new Error(msg));
  const parse = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`).getTime() : Date.parse(v));
  const bounds = (e) => [parse(e.start), e.allDay ? parse(e.end) + 86400000 : parse(e.end)];

  window.confirm = () => true; // 뷰어에서는 확인 창이 뜨지 않는다
  window.alert = (m) => {
    const t = document.getElementById('sync-text');
    if (t) t.textContent = m;
  };

  window.app = {
    listEvents: async ({ from, to } = {}) =>
      events
        .filter((e) => {
          if (!from && !to) return true;
          const [s, en] = bounds(e);
          return s < (to ? parse(to) : Infinity) && en > (from ? parse(from) : -Infinity);
        })
        .map((e) => ({ ...e }))
        .sort((a, b) => parse(a.start) - parse(b.start)),
    addEvent: async (input) => {
      if (!input.title || !input.title.trim()) return fail('제목이 필요해요');
      const startMs = parse(input.start);
      if (Number.isNaN(startMs)) return fail('시작 시각 형식이 올바르지 않아요');
      const end = input.end || (input.allDay ? input.start : new Date(startMs + 3600000).toISOString());
      if (parse(end) < startMs) return fail('끝 시각이 시작 시각보다 빠를 수 없어요');
      const e = ev(input.title.trim(), input.start, end, {
        allDay: Boolean(input.allDay), remindMinutes: input.remindMinutes ?? 10, notes: input.notes || '',
      });
      events.push(e);
      changed();
      return { ...e };
    },
    updateEvent: async (eid, patch) => {
      const i = events.findIndex((e) => e.id === eid);
      if (i < 0) return fail('찾을 수 없어요');
      const old = events[i];
      if (old.readOnly) return fail('읽기 전용 일정이에요');
      const next = { ...old, ...patch };
      if (patch.start && !patch.end) next.end = new Date(parse(patch.start) + (parse(old.end) - parse(old.start))).toISOString();
      if (parse(next.end) < parse(next.start)) return fail('끝 시각이 시작 시각보다 빠를 수 없어요');
      events[i] = next;
      changed();
      return { ...next };
    },
    deleteEvent: async (eid) => {
      const i = events.findIndex((e) => e.id === eid);
      if (i < 0) return fail('찾을 수 없어요');
      if (events[i].readOnly) return fail('읽기 전용 일정이에요');
      events.splice(i, 1);
      changed();
    },
    listTodos: async ({ includeDone = false } = {}) => todos.filter((t) => includeDone || !t.done).map((t) => ({ ...t })),
    addTodo: async ({ title, due } = {}) => {
      if (!title || !title.trim()) return fail('제목이 필요해요');
      const t = { id: id(), title: title.trim(), due: due || null, done: false, firedAt: null };
      todos.push(t);
      changed();
      return { ...t };
    },
    updateTodo: async (tid, patch) => {
      const t = todos.find((x) => x.id === tid);
      if (!t) return fail('찾을 수 없어요');
      Object.assign(t, patch);
      changed();
      return { ...t };
    },
    deleteTodo: async (tid) => {
      const i = todos.findIndex((x) => x.id === tid);
      if (i < 0) return fail('찾을 수 없어요');
      todos.splice(i, 1);
      changed();
    },
    getMissed: async () => [],
    clearMissed: async () => {},
    getSyncStatus: async () => ({ connected: true, syncing: false, lastSyncAt: new Date().toISOString(), error: null }),
    connectGoogle: async () => {},
    disconnectGoogle: async () => {},
    syncNow: async () => {
      // 미리보기: 누르면 잠깐 "동기화 중"으로 바뀌었다가 끝난다
      const base = { connected: true, error: null };
      if (syncCb) syncCb({ ...base, syncing: true, lastSyncAt: new Date().toISOString() });
      setTimeout(() => syncCb && syncCb({ ...base, syncing: false, lastSyncAt: new Date().toISOString() }), 900);
    },
    onSyncStatus: (cb) => (syncCb = cb),
    onChange: (cb) => listeners.push(cb),
  };
})();
