const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ValidationError, NotFoundError } = require('../core/store');

const MAX_BODY = 1024 * 1024;
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(400, '요청이 너무 커요'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, '잘못된 JSON이에요'));
      }
    });
    req.on('error', reject);
  });
}

function tokenMatches(header, token) {
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(header || '');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function createApiServer({ store, token, onChange = () => {} }) {
  function send(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(text);
  }

  async function route(req, url) {
    const [, resource, id] = url.pathname.split('/');
    const method = req.method;
    const isEvents = resource === 'events';
    const isTodos = resource === 'todos';
    if (!isEvents && !isTodos) throw new HttpError(404, '없는 주소예요');

    if (method === 'GET' && !id) {
      if (isEvents) {
        const from = url.searchParams.get('from') || undefined;
        const to = url.searchParams.get('to') || undefined;
        return { status: 200, body: store.listEvents({ from, to }) };
      }
      return { status: 200, body: store.listTodos({ includeDone: url.searchParams.get('includeDone') === '1' }) };
    }
    if (method === 'POST' && !id) {
      const body = await readBody(req);
      const created = isEvents ? store.addEvent(body) : store.addTodo(body);
      onChange();
      return { status: 201, body: created };
    }
    if (method === 'PATCH' && id) {
      const body = await readBody(req);
      const updated = isEvents ? store.updateEvent(id, body) : store.updateTodo(id, body);
      onChange();
      return { status: 200, body: updated };
    }
    if (method === 'DELETE' && id) {
      if (isEvents) store.deleteEvent(id);
      else store.deleteTodo(id);
      onChange();
      return { status: 200, body: { ok: true } };
    }
    throw new HttpError(404, '없는 주소예요');
  }

  const server = http.createServer(async (req, res) => {
    try {
      const host = (req.headers.host || '').split(':')[0];
      if (!ALLOWED_HOSTS.has(host)) throw new HttpError(403, '허용되지 않은 호스트예요');
      if (!tokenMatches(req.headers.authorization, token)) throw new HttpError(401, '인증이 필요해요');
      const url = new URL(req.url, 'http://127.0.0.1');
      const { status, body } = await route(req, url);
      send(res, status, body);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof ValidationError) return send(res, 400, { error: e.message });
      if (e instanceof NotFoundError) return send(res, 404, { error: e.message });
      send(res, 500, { error: '서버 오류가 발생했어요' });
    }
  });
  server.apiToken = token;
  return server;
}

function listenOn(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve(server.address().port);
    });
  });
}

async function startApiServer(server, { preferredPort = 47821, connectionFile }) {
  let port;
  try {
    port = await listenOn(server, preferredPort);
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    port = await listenOn(server, 0);
  }
  fs.mkdirSync(path.dirname(connectionFile), { recursive: true });
  fs.writeFileSync(connectionFile, JSON.stringify({ port, token: server.apiToken }));
  return { port };
}

module.exports = { createApiServer, startApiServer };
