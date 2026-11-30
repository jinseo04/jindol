const MISSED_AFTER_MS = 5 * 60 * 1000;

function parseLocalDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
}

function eventTrigger(e) {
  if (e.allDay) {
    const d = parseLocalDate(e.start);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  }
  return Date.parse(e.start) - e.remindMinutes * 60000;
}

function eventEnd(e) {
  if (e.allDay) return parseLocalDate(e.end).getTime() + 24 * 3600000;
  return Date.parse(e.end);
}

function formatBody(e) {
  if (e.allDay) return '오늘 종일 일정이에요';
  const d = new Date(e.start);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm} 시작`;
}

function createReminderEngine({ store, notify, now = () => new Date(), tickMs = 30000 }) {
  let timer = null;

  function tick() {
    const nowMs = now().getTime();

    for (const e of store.listEvents()) {
      if (e.firedAt) continue;
      const trigger = eventTrigger(e);
      if (trigger > nowMs) continue;
      if (eventEnd(e) <= nowMs) {
        store.markFired('event', e.id);
        continue;
      }
      store.markFired('event', e.id);
      notify({
        kind: 'event',
        id: e.id,
        title: e.title,
        body: formatBody(e),
        missed: nowMs - trigger > MISSED_AFTER_MS,
      });
    }

    for (const t of store.listTodos()) {
      if (t.firedAt || !t.due) continue;
      const trigger = Date.parse(t.due);
      if (trigger > nowMs) continue;
      store.markFired('todo', t.id);
      notify({
        kind: 'todo',
        id: t.id,
        title: t.title,
        body: '할 일 기한이 됐어요',
        missed: nowMs - trigger > MISSED_AFTER_MS,
      });
    }
  }

  return {
    tick,
    start() {
      if (timer) return;
      tick();
      timer = setInterval(tick, tickMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

module.exports = { createReminderEngine };
