const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');

// ---------- 날짜 변환 ----------
function offsetString(date) {
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
function toLocalISO(date) {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:00${offsetString(date)}`
  );
}
function toDateOnly(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function toInputValue(iso, allDay) {
  if (!iso) return '';
  if (allDay) return iso.slice(0, 10);
  const d = new Date(iso);
  return `${toDateOnly(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromInputValue(value, allDay) {
  if (!value) return '';
  if (allDay) return value.slice(0, 10);
  return toLocalISO(new Date(value));
}
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  return toDateOnly(d);
}

// ---------- 캘린더 ----------
// 일정마다 제목으로 색을 정해서 같은 제목은 늘 같은 색이 된다 (선명한 채도)
const EVENT_COLORS = ['#ff8a3d', '#2f9bff', '#2fcf6b', '#ff5c93', '#9b6bff', '#14b8c4'];
function colorFor(title) {
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return EVENT_COLORS[h % EVENT_COLORS.length];
}

function toCalendarEvent(e) {
  const color = colorFor(e.title);
  return {
    id: e.id,
    title: e.title,
    color,
    contrastColor: '#ffffff',
    start: e.start,
    // FullCalendar의 종일 일정 end는 포함하지 않는 날짜(다음 날)다
    end: e.allDay ? addDays(e.end, 1) : e.end,
    allDay: e.allDay,
    editable: !e.readOnly,
    classNames: e.readOnly ? ['pill', 'readonly'] : ['pill'],
    extendedProps: { raw: e },
  };
}

function patchFromCalendarEvent(ev) {
  if (ev.allDay) {
    const start = toDateOnly(ev.start);
    const end = ev.end ? addDays(toDateOnly(ev.end), -1) : start;
    return { allDay: true, start, end: end < start ? start : end };
  }
  const end = ev.end || new Date(ev.start.getTime() + 3600000);
  return { allDay: false, start: toLocalISO(ev.start), end: toLocalISO(end) };
}

const calendar = new FullCalendar.Calendar($('calendar'), {
  locale: 'ko',
  initialView: 'dayGridMonth',
  height: '100%',
  headerToolbar: {
    left: 'prev,next today',
    center: 'title',
    right: 'dayGridMonth,timeGridWeek,timeGridDay',
  },
  editable: true,
  nowIndicator: true,
  eventDisplay: 'block',
  views: { dayGridMonth: { displayEventTime: false } },
  dayMaxEvents: 3,
  dayHeaderContent: (arg) => ({ html: `<span class="dow dow-${arg.date.getDay()}">${arg.text}</span>` }),
  dayCellTopContent: (arg) => {
    const d = arg.date;
    const cls = ['day-num', `dow-${d.getDay()}`, arg.isToday ? 'today' : '', arg.isOther ? 'other' : ''].join(' ');
    return { html: `<span class="${cls}">${d.getDate()}</span>` };
  },
  events: async (info) => {
    const list = await window.app.listEvents({ from: info.startStr, to: info.endStr });
    return list.map(toCalendarEvent);
  },
  dateClick: (info) => openDialog({ start: info.dateStr, allDay: info.allDay }),
  eventClick: (info) => openDialog(info.event.extendedProps.raw),
  eventDrop: (info) => saveFromDrag(info),
  eventResize: (info) => saveFromDrag(info),
});

async function saveFromDrag(info) {
  try {
    await window.app.updateEvent(info.event.id, patchFromCalendarEvent(info.event));
  } catch (e) {
    info.revert();
    alert(e.message);
  }
}

// ---------- 일정 대화상자 ----------
let editingId = null;
const dlg = $('event-dialog');

function applyAllDay() {
  const allDay = $('ev-allday').checked;
  const type = allDay ? 'date' : 'datetime-local';
  const start = fromInputValue($('ev-start').value, !allDay);
  const end = fromInputValue($('ev-end').value, !allDay);
  $('ev-start').type = type;
  $('ev-end').type = type;
  $('ev-start').value = toInputValue(start, allDay);
  $('ev-end').value = toInputValue(end, allDay);
}

function openDialog(ev) {
  editingId = ev.id || null;
  $('dialog-title').textContent = editingId ? '일정 수정' : '새 일정';
  $('ev-title').value = ev.title || '';
  $('ev-allday').checked = Boolean(ev.allDay);
  $('ev-start').type = ev.allDay ? 'date' : 'datetime-local';
  $('ev-end').type = ev.allDay ? 'date' : 'datetime-local';
  let start = ev.start;
  if (!editingId && !ev.allDay && start && start.length === 10) start = `${start}T09:00:00`;
  $('ev-start').value = toInputValue(start, ev.allDay);
  $('ev-end').value = editingId ? toInputValue(ev.end, ev.allDay) : '';
  $('ev-remind').value = String(ev.remindMinutes ?? 10);
  $('ev-notes').value = ev.notes || '';
  $('ev-error').hidden = true;
  const readOnly = Boolean(ev.readOnly);
  $('ev-delete').hidden = !editingId || readOnly;
  $('ev-save').hidden = readOnly;
  $('ev-readonly').hidden = !readOnly;
  for (const el of $('event-form').querySelectorAll('input, select, textarea')) el.disabled = readOnly;
  dlg.showModal();
}

$('ev-allday').addEventListener('change', applyAllDay);
$('ev-cancel').addEventListener('click', () => dlg.close());

$('event-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const allDay = $('ev-allday').checked;
  const payload = {
    title: $('ev-title').value,
    allDay,
    start: fromInputValue($('ev-start').value, allDay),
    remindMinutes: Number($('ev-remind').value),
    notes: $('ev-notes').value,
  };
  const end = fromInputValue($('ev-end').value, allDay);
  if (end) payload.end = end;
  try {
    if (editingId) await window.app.updateEvent(editingId, payload);
    else await window.app.addEvent(payload);
    dlg.close();
    calendar.refetchEvents();
  } catch (err) {
    $('ev-error').textContent = cleanError(err);
    $('ev-error').hidden = false;
  }
});

$('ev-delete').addEventListener('click', async () => {
  if (!editingId || !confirm('이 일정을 삭제할까요?')) return;
  try {
    await window.app.deleteEvent(editingId);
    dlg.close();
    calendar.refetchEvents();
  } catch (err) {
    $('ev-error').textContent = cleanError(err);
    $('ev-error').hidden = false;
  }
});

function cleanError(err) {
  // IPC 오류 메시지에서 Electron 접두어를 제거한다
  return String(err.message || err).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');
}

// ---------- 할 일 ----------
async function renderTodos() {
  const todos = await window.app.listTodos();
  const ul = $('todo-list');
  ul.replaceChildren();
  const now = Date.now();
  for (const t of todos) {
    const li = document.createElement('li');
    if (t.due && Date.parse(t.due) < now) li.classList.add('overdue');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.addEventListener('change', () => window.app.updateTodo(t.id, { done: true }));

    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = t.title;
    if (t.due) {
      const due = document.createElement('span');
      due.className = 'due';
      const d = new Date(t.due);
      due.textContent = `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      label.appendChild(due);
    }

    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = '삭제';
    del.addEventListener('click', () => window.app.deleteTodo(t.id));

    li.append(cb, label, del);
    ul.appendChild(li);
  }
}

$('todo-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = { title: $('todo-title').value };
  if ($('todo-due').value) payload.due = toLocalISO(new Date($('todo-due').value));
  try {
    await window.app.addTodo(payload);
    $('todo-title').value = '';
    $('todo-due').value = '';
    $('todo-error').hidden = true;
  } catch (err) {
    $('todo-error').textContent = cleanError(err);
    $('todo-error').hidden = false;
  }
});

// ---------- 놓친 알림 ----------
async function renderMissed() {
  const list = await window.app.getMissed();
  $('missed').hidden = list.length === 0;
  $('missed-list').textContent = list.map((n) => n.title).join(', ');
}
$('missed-ok').addEventListener('click', async () => {
  await window.app.clearMissed();
  renderMissed();
});

// ---------- Google 동기화 상태 ----------
function timeAgo(iso) {
  if (!iso) return '아직 동기화 안 함';
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  return min < 1 ? '방금 동기화' : `${min}분 전 동기화`;
}

function renderSync(s) {
  const bar = $('sync-bar');
  bar.classList.toggle('error-state', Boolean(s.error));
  let text;
  if (!s.connected) text = s.error ? `Google: ${s.error}` : 'Google: 연결 안 됨 (폰 일정과 맞추려면 연결하세요)';
  else if (s.syncing) text = 'Google: 동기화 중...';
  else text = s.error ? `Google: ${s.error}` : `Google: 연결됨 · ${timeAgo(s.lastSyncAt)}`;
  $('sync-text').textContent = text;
  $('sync-connect').hidden = s.connected;
  $('sync-now').hidden = !s.connected;
  $('sync-now').disabled = s.syncing;
  $('sync-disconnect').hidden = !s.connected;
}

let lastSync = { connected: false, syncing: false, lastSyncAt: null, error: null };
function applySync(s) {
  lastSync = s;
  renderSync(s);
}
$('sync-connect').addEventListener('click', async () => {
  $('sync-text').textContent = 'Google: 브라우저에서 로그인을 마쳐 주세요...';
  try {
    await window.app.connectGoogle();
  } catch (err) {
    applySync({ ...lastSync, connected: false, error: cleanError(err) });
  }
});
$('sync-now').addEventListener('click', () => window.app.syncNow());
$('sync-disconnect').addEventListener('click', () => {
  if (confirm('Google 연결을 해제할까요? 앱에 있는 일정은 그대로 남아요.')) window.app.disconnectGoogle();
});
window.app.onSyncStatus(applySync);
window.app.getSyncStatus().then(applySync);
setInterval(() => renderSync(lastSync), 30000);

// ---------- 시작 ----------
function refreshAll() {
  calendar.refetchEvents();
  renderTodos();
  renderMissed();
}
window.app.onChange(refreshAll);
calendar.render();
renderTodos();
renderMissed();
setInterval(renderTodos, 60000);
