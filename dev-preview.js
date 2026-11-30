// 개발용 미리보기 서버: 실행 중인 일정 비서 앱의 화면을 브라우저 창에서 볼 수 있게 한다.
// - renderer/ 와 fullcalendar 파일만 127.0.0.1에서 서빙한다.
// - 앱의 window.app 대신 쓰이는 shim을 주입하고, 실제 앱의 로컬 API(data/connection.json)를 서버 쪽에서 호출한다. (토큰은 브라우저로 나가지 않는다.)
// - Google 연결/동기화 버튼은 미리보기에서는 동작하지 않는다 (상태 표시만 흉내).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const PORT = Number(process.env.PREVIEW_PORT || 5173);
const ALLOWED = [path.join(ROOT, 'artifact'), path.join(ROOT, 'renderer'), path.join(ROOT, 'node_modules', 'fullcalendar')];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const SHIM = `
(() => {
  const call = async (name, ...args) => {
    const res = await fetch('/__call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, args }) });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || '요청이 실패했어요');
    return json.result;
  };
  const listeners = [];
  let last = '';
  setInterval(async () => {
    try {
      const snap = JSON.stringify([await call('listEvents'), await call('listTodos')]);
      if (last && snap !== last) listeners.forEach((cb) => cb());
      last = snap;
    } catch {}
  }, 3000);
  window.app = {
    listEvents: (r) => call('listEvents', r), addEvent: (x) => call('addEvent', x),
    updateEvent: (id, p) => call('updateEvent', id, p), deleteEvent: (id) => call('deleteEvent', id),
    listTodos: (o) => call('listTodos', o), addTodo: (x) => call('addTodo', x),
    updateTodo: (id, p) => call('updateTodo', id, p), deleteTodo: (id) => call('deleteTodo', id),
    getMissed: async () => [], clearMissed: async () => {},
    getSyncStatus: async () => ({ connected: true, syncing: false, lastSyncAt: new Date().toISOString(), error: null }),
    connectGoogle: async () => {}, disconnectGoogle: async () => {}, syncNow: async () => {},
    onSyncStatus: () => {}, onChange: (cb) => listeners.push(cb),
  };
})();
`;

function api(method, pathname, body) {
  const conn = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'connection.json'), 'utf8'));
  return fetch(`http://127.0.0.1:${conn.port}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function handleCall({ name, args = [] }) {
  const q = (o) => (o ? `?${new URLSearchParams(o)}` : '');
  const [a, b] = args;
  const map = {
    listEvents: () => api('GET', `/events${q(a)}`),
    addEvent: () => api('POST', '/events', a),
    updateEvent: () => api('PATCH', `/events/${a}`, b),
    deleteEvent: () => api('DELETE', `/events/${a}`),
    listTodos: () => api('GET', `/todos${a && a.includeDone ? '?includeDone=1' : ''}`),
    addTodo: () => api('POST', '/todos', a),
    updateTodo: () => api('PATCH', `/todos/${a}`, b),
    deleteTodo: () => api('DELETE', `/todos/${a}`),
  };
  if (!Object.hasOwn(map, name)) return { status: 404, body: { error: `지원하지 않는 호출: ${name}` } };
  const res = await map[name]();
  const json = await res.json();
  return res.ok ? { status: 200, body: { result: json } } : { status: res.status, body: json };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/__call') {
      let raw = '';
      for await (const c of req) raw += c;
      const { status, body } = await handleCall(JSON.parse(raw || '{}'));
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      return;
    }
    if (url.pathname === '/__shim.js') {
      res.writeHead(200, { 'Content-Type': MIME['.js'] }).end(SHIM);
      return;
    }
    if (url.pathname === '/') {
      // 상대 경로(style.css, ../node_modules)가 맞게 풀리도록 실제 위치로 보낸다
      res.writeHead(302, { Location: '/renderer/index.html' }).end();
      return;
    }
    const rel = decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(ROOT, rel));
    if (!ALLOWED.some((dir) => file.startsWith(dir + path.sep))) {
      res.writeHead(404).end('not found');
      return;
    }
    let data = fs.readFileSync(file);
    if (file.endsWith('index.html')) {
      data = Buffer.from(data.toString('utf8').replace('<script src="renderer.js">', '<script src="/__shim.js"></script>\n  <script src="renderer.js">'));
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
  } catch (e) {
    const noApp = e.code === 'ENOENT' && String(e.path || '').endsWith('connection.json');
    res.writeHead(noApp ? 503 : 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: noApp ? '앱을 켜 주세요' : e.message }));
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`미리보기: http://127.0.0.1:${PORT}`));
