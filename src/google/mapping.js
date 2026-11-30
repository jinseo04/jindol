const DEFAULT_REMIND = 10;

// 날짜 문자열(YYYY-MM-DD)에 일수를 더한다. UTC로 계산해서 서머타임 영향이 없다.
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  const pad = (x) => String(x).padStart(2, '0');
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

function toGoogle(ev) {
  const body = {
    summary: ev.title,
    description: ev.notes || '',
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: ev.remindMinutes }] },
  };
  if (ev.allDay) {
    body.start = { date: ev.start.slice(0, 10) };
    body.end = { date: addDays(ev.end.slice(0, 10), 1) };
  } else {
    body.start = { dateTime: ev.start };
    body.end = { dateTime: ev.end };
  }
  return body;
}

function fromGoogle(g) {
  if (g.status === 'cancelled') return null;
  const allDay = Boolean(g.start && g.start.date);
  const start = allDay ? g.start.date : g.start.dateTime;
  let end;
  if (allDay) {
    end = g.end && g.end.date ? addDays(g.end.date, -1) : start;
    if (end < start) end = start;
  } else {
    end = g.end && g.end.dateTime ? g.end.dateTime : start;
  }
  const overrides = g.reminders && g.reminders.overrides;
  return {
    googleId: g.id,
    title: g.summary || '(제목 없음)',
    start,
    end,
    allDay,
    remindMinutes: overrides && overrides.length ? overrides[0].minutes : DEFAULT_REMIND,
    notes: g.description || '',
    readOnly: Boolean(g.recurringEventId),
    updatedAt: g.updated,
  };
}

module.exports = { toGoogle, fromGoogle };
