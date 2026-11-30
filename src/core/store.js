const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseTime(value, label) {
  if (typeof value !== 'string' || !value) throw new ValidationError(`${label}이(가) 필요해요`);
  // 날짜만 있는 값은 로컬 자정으로 해석한다
  const t = DATE_ONLY.test(value) ? new Date(`${value}T00:00:00`).getTime() : Date.parse(value);
  if (Number.isNaN(t)) throw new ValidationError(`${label} 형식이 올바르지 않아요: ${value}`);
  return t;
}

function requireTitle(title) {
  if (typeof title !== 'string' || !title.trim()) throw new ValidationError('제목이 필요해요');
  return title.trim();
}

function endOfDay(value) {
  return parseTime(value, '날짜') + 24 * 3600000;
}

function createStore(filePath, opts = {}) {
  const idGen = opts.idGen || (() => crypto.randomUUID());
  const nowIso = () => (opts.now ? opts.now() : new Date()).toISOString();
  const emptyData = () => ({ events: [], todos: [], pendingDeletes: [], syncState: { syncToken: null } });
  let data = load();

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return emptyData();
      throw e;
    }
    try {
      const parsed = JSON.parse(raw);
      const loaded = emptyData();
      loaded.events = (parsed.events || []).map(withSyncDefaults);
      loaded.todos = parsed.todos || [];
      loaded.pendingDeletes = parsed.pendingDeletes || [];
      loaded.syncState = { syncToken: null, ...(parsed.syncState || {}) };
      return loaded;
    } catch {
      fs.writeFileSync(filePath + '.bak', raw);
      fs.unlinkSync(filePath);
      return emptyData();
    }
  }

  function withSyncDefaults(e) {
    return {
      googleId: null,
      syncedAt: null,
      readOnly: false,
      updatedAt: nowIso(),
      ...e,
    };
  }

  function save() {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, filePath);
  }

  function normalizeEvent(input, existing) {
    const merged = { ...(existing || {}), ...input };
    const title = requireTitle(merged.title);
    const allDay = Boolean(merged.allDay);
    const startMs = parseTime(merged.start, '시작 시각');
    let end = merged.end;
    if (!end) {
      end = allDay ? merged.start : new Date(startMs + 3600000).toISOString();
    }
    const endMs = parseTime(end, '끝 시각');
    if (endMs < startMs) throw new ValidationError('끝 시각이 시작 시각보다 빠를 수 없어요');
    const remind = merged.remindMinutes === undefined ? 10 : Number(merged.remindMinutes);
    if (!Number.isFinite(remind) || remind < 0) throw new ValidationError('알림 시간(분)이 올바르지 않아요');
    return {
      id: existing ? existing.id : idGen(),
      title,
      start: merged.start,
      end,
      allDay,
      remindMinutes: remind,
      notes: merged.notes || '',
      firedAt: merged.firedAt === undefined ? null : merged.firedAt,
      googleId: existing ? existing.googleId : null,
      syncedAt: existing ? existing.syncedAt : null,
      readOnly: existing ? existing.readOnly : false,
      updatedAt: nowIso(),
    };
  }

  function eventBounds(e) {
    const s = parseTime(e.start, '시작 시각');
    const en = e.allDay ? endOfDay(e.end) : parseTime(e.end, '끝 시각');
    return [s, en];
  }

  function findIndex(list, id) {
    const i = list.findIndex((x) => x.id === id);
    if (i === -1) throw new NotFoundError(`찾을 수 없어요: ${id}`);
    return i;
  }

  return {
    listEvents({ from, to } = {}) {
      let list = data.events;
      if (from || to) {
        const f = from ? parseTime(from, 'from') : -Infinity;
        const t = to ? parseTime(to, 'to') : Infinity;
        list = list.filter((e) => {
          const [s, en] = eventBounds(e);
          return s < t && en > f;
        });
      }
      return [...list].sort((a, b) => parseTime(a.start, '') - parseTime(b.start, ''));
    },
    addEvent(input) {
      const e = normalizeEvent(input, null);
      data.events.push(e);
      save();
      return e;
    },
    updateEvent(id, patch) {
      const i = findIndex(data.events, id);
      const old = data.events[i];
      if (old.readOnly) throw new ValidationError('읽기 전용 일정이에요');
      const input = { ...patch };
      if (patch.start !== undefined && patch.end === undefined) {
        // start만 옮기면 일정 길이를 유지한다
        const duration = parseTime(old.end, '끝 시각') - parseTime(old.start, '시작 시각');
        const shifted = parseTime(patch.start, '시작 시각') + duration;
        if (old.allDay || patch.allDay) {
          const d = new Date(shifted);
          const pad = (n) => String(n).padStart(2, '0');
          input.end = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        } else {
          input.end = new Date(shifted).toISOString();
        }
      }
      const next = normalizeEvent(input, old);
      if (patch.start !== undefined || patch.remindMinutes !== undefined) {
        if (patch.firedAt === undefined) next.firedAt = null;
      }
      data.events[i] = next;
      save();
      return next;
    },
    deleteEvent(id) {
      const i = findIndex(data.events, id);
      const old = data.events[i];
      if (old.readOnly) throw new ValidationError('읽기 전용 일정이에요');
      if (old.googleId && !data.pendingDeletes.includes(old.googleId)) data.pendingDeletes.push(old.googleId);
      data.events.splice(i, 1);
      save();
    },
    listPendingDeletes() {
      return [...data.pendingDeletes];
    },
    clearPendingDelete(googleId) {
      data.pendingDeletes = data.pendingDeletes.filter((g) => g !== googleId);
      save();
    },
    getSyncState() {
      return { ...data.syncState };
    },
    setSyncState(state) {
      data.syncState = { ...data.syncState, ...state };
      save();
    },
    upsertFromGoogle(g) {
      const i = data.events.findIndex((e) => e.googleId === g.googleId);
      const old = i === -1 ? null : data.events[i];
      const next = {
        id: old ? old.id : idGen(),
        title: g.title,
        start: g.start,
        end: g.end,
        allDay: Boolean(g.allDay),
        remindMinutes: g.remindMinutes === undefined ? 10 : g.remindMinutes,
        notes: g.notes || '',
        firedAt: old && old.start === g.start && old.remindMinutes === g.remindMinutes ? old.firedAt : null,
        googleId: g.googleId,
        syncedAt: g.updatedAt,
        readOnly: Boolean(g.readOnly),
        updatedAt: g.updatedAt,
      };
      if (old) data.events[i] = next;
      else data.events.push(next);
      save();
      return next;
    },
    markSynced(id, { googleId, syncedAt }) {
      const i = findIndex(data.events, id);
      data.events[i] = { ...data.events[i], googleId, syncedAt };
      save();
      return data.events[i];
    },
    removeLocal(googleId) {
      data.events = data.events.filter((e) => e.googleId !== googleId);
      save();
    },
    listTodos({ includeDone = false } = {}) {
      const list = includeDone ? data.todos : data.todos.filter((t) => !t.done);
      return [...list];
    },
    addTodo({ title, due } = {}) {
      const t = { id: idGen(), title: requireTitle(title), due: null, done: false, firedAt: null };
      if (due) {
        parseTime(due, '기한');
        t.due = due;
      }
      data.todos.push(t);
      save();
      return t;
    },
    updateTodo(id, patch) {
      const i = findIndex(data.todos, id);
      const old = data.todos[i];
      const next = { ...old };
      if (patch.title !== undefined) next.title = requireTitle(patch.title);
      if (patch.done !== undefined) next.done = Boolean(patch.done);
      if (patch.due !== undefined) {
        if (patch.due) parseTime(patch.due, '기한');
        next.due = patch.due || null;
        next.firedAt = null;
      }
      data.todos[i] = next;
      save();
      return next;
    },
    deleteTodo(id) {
      const i = findIndex(data.todos, id);
      data.todos.splice(i, 1);
      save();
    },
    markFired(kind, id) {
      const list = kind === 'event' ? data.events : data.todos;
      const i = findIndex(list, id);
      list[i] = { ...list[i], firedAt: (opts.now ? opts.now() : new Date()).toISOString() };
      save();
    },
  };
}

module.exports = { createStore, ValidationError, NotFoundError };
