const fs = require('node:fs');

const USAGE = `사용법: node cli.js <명령> [옵션]
  list-events [--from ISO] [--to ISO]
  add-event --title T --start ISO [--end ISO] [--all-day] [--remind N] [--notes T]
  update-event ID [--title T] [--start ISO] [--end ISO] [--remind N] [--notes T]
  delete-event ID
  list-todos [--all]
  add-todo --title T [--due ISO]
  done-todo ID
  delete-todo ID`;

const BOOLEAN_FLAGS = new Set(['all-day', 'all']);

class UsageError extends Error {}
class AppDownError extends Error {}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        if (i + 1 >= rest.length) throw new UsageError(`--${key} 값이 필요해요`);
        flags[key] = rest[++i];
      }
    } else {
      positional.push(a);
    }
  }
  return { command, flags, positional };
}

function requireFlag(flags, key) {
  if (flags[key] === undefined) throw new UsageError(`--${key} 가 필요해요`);
  return flags[key];
}

function requireId(positional) {
  if (!positional[0]) throw new UsageError('ID가 필요해요');
  return positional[0];
}

function eventPatch(flags) {
  const p = {};
  if (flags.title !== undefined) p.title = flags.title;
  if (flags.start !== undefined) p.start = flags.start;
  if (flags.end !== undefined) p.end = flags.end;
  if (flags.notes !== undefined) p.notes = flags.notes;
  if (flags.remind !== undefined) p.remindMinutes = Number(flags.remind);
  return p;
}

async function runCli(argv, { connectionFile, fetch: fetchImpl = fetch, out, err }) {
  try {
    const { command, flags, positional } = parseArgs(argv);

    const plan = (() => {
      switch (command) {
        case 'list-events': {
          const q = new URLSearchParams();
          if (flags.from) q.set('from', flags.from);
          if (flags.to) q.set('to', flags.to);
          return ['GET', `/events${q.toString() ? `?${q}` : ''}`];
        }
        case 'add-event': {
          const body = { title: requireFlag(flags, 'title'), start: requireFlag(flags, 'start'), ...eventPatch({ end: flags.end, notes: flags.notes, remind: flags.remind }) };
          if (flags['all-day']) body.allDay = true;
          return ['POST', '/events', body];
        }
        case 'update-event':
          return ['PATCH', `/events/${requireId(positional)}`, eventPatch(flags)];
        case 'delete-event':
          return ['DELETE', `/events/${requireId(positional)}`];
        case 'list-todos':
          return ['GET', `/todos${flags.all ? '?includeDone=1' : ''}`];
        case 'add-todo': {
          const body = { title: requireFlag(flags, 'title') };
          if (flags.due) body.due = flags.due;
          return ['POST', '/todos', body];
        }
        case 'done-todo':
          return ['PATCH', `/todos/${requireId(positional)}`, { done: true }];
        case 'delete-todo':
          return ['DELETE', `/todos/${requireId(positional)}`];
        default:
          throw new UsageError(command ? `알 수 없는 명령: ${command}` : '명령이 필요해요');
      }
    })();

    const [method, path, body] = plan;
    let conn;
    try {
      conn = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
    } catch {
      throw new AppDownError();
    }

    let res;
    try {
      res = await fetchImpl(`http://127.0.0.1:${conn.port}${path}`, {
        method,
        headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new AppDownError();
    }

    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      err(json && json.error ? json.error : `요청이 실패했어요 (${res.status})`);
      return 1;
    }
    out(JSON.stringify(json, null, 2));
    return 0;
  } catch (e) {
    if (e instanceof AppDownError) {
      err('앱을 켜 주세요 (일정 비서 앱이 실행 중이어야 해요)');
      return 1;
    }
    if (e instanceof UsageError) {
      err(`${e.message}\n${USAGE}`);
      return 2;
    }
    err(`오류: ${e.message}`);
    return 1;
  }
}

module.exports = { runCli };
