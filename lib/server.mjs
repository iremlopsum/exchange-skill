// Local web server for the exchange page. It is a second client of the same state machine
// and store as the CLI, reachable only from this machine.
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, extname, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ExchangeError } from './file.mjs';
import { readExchange, mutate, listExchanges } from './store.mjs';
import * as S from './state.mjs';

const DEFAULT_UI = fileURLToPath(new URL('../ui/', import.meta.url));
const BIN = fileURLToPath(new URL('../exchange.mjs', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

// With no agent named, a thread action goes to the only open thread; with several open,
// state.mjs refuses it, so a reply can never land in the wrong agent's thread.
function threadAgent(d, a) {
  if (a.agent) return a.agent;
  const open = d.threads.filter((t) => t.outcome === null);
  return open.length === 1 ? open[0].agent : null;
}
const refuse = (msg) => { throw new ExchangeError('bad_state', msg); };
const entryOf = (a) => a.entry || refuse('Say which proposal this is about.');

// A malformed request (not a page bug the developer can fix by retrying) gets a 400.
class BadRequest extends Error {}
function str(a, key, { optional = false } = {}) {
  if (optional && a[key] === undefined) return '';
  if (typeof a[key] !== 'string') throw new BadRequest(`"${key}" must be text.`);
  return a[key];
}

// Page writes carry no version: the developer acts on what the page shows, never stale-checked.
const ACTIONS = {
  note: (d, a) => S.note(d, { text: str(a, 'text'), via: 'page' }),
  answer: (d, a) => S.answer(d, { qid: a.qid, text: str(a, 'text'), via: 'page' }),
  pause: (d) => S.pause(d),
  continue: (d) => S.resume(d),
  react: (d, a) => S.react(d, { entry: a.entry, kind: a.kind, reason: a.reason ?? null, via: 'page' }),
  unreact: (d, a) => S.unreact(d, { entry: a.entry }),
  reply: (d, a) => S.threadReply(d, { agent: threadAgent(d, a), author: 'developer', body: str(a, 'body'), via: 'page' }),
  keep: (d, a) => S.closeThread(d, { agent: threadAgent(d, a), outcome: 'keep', text: str(a, 'text', { optional: true }), via: 'page' }),
  yield: (d, a) => S.closeThread(d, { agent: threadAgent(d, a), outcome: 'yield', text: str(a, 'text', { optional: true }), via: 'page' }),
  approve: (d, a) => S.approve(d, { entry: entryOf(a), via: 'page' }),
  sendback: (d, a) => S.sendBack(d, { entry: entryOf(a), text: str(a, 'text'), via: 'page' }),
  remove: (d, a) => S.remove(d, { name: a.name }),
  close: (d) => S.close(d),
  begin: (d) => S.begin(d),
};

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};

function serveFile(res, uiDir, rel) {
  let p;
  try { p = resolve(uiDir, decodeURIComponent(rel)); } catch { return send(res, 404, { error: 'not found' }); }
  if (!p.startsWith(resolve(uiDir) + sep) || !existsSync(p) || !statSync(p).isFile()) return send(res, 404, { error: 'not found' });
  send(res, 200, readFileSync(p), TYPES[extname(p)] ?? 'application/octet-stream');
}

function readBody(req) {
  return new Promise((ok, fail) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1_000_000) { fail(new ExchangeError('bad_state', 'Request too large')); req.destroy(); } });
    req.on('end', () => ok(data));
  });
}

function events(req, res, id) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  res.write(': connected\n\n');
  let last = null;
  try { last = readExchange(id).meta.version; } catch {}
  const timer = setInterval(() => {
    try {
      const v = readExchange(id).meta.version;
      if (v !== last) { last = v; res.write(`event: change\ndata: ${JSON.stringify({ version: v })}\n\n`); }
    } catch { /* a write in progress or a broken file; the page shows errors on fetch */ }
  }, 1000);
  req.on('close', () => clearInterval(timer));
}

export function startServer({ port, host = '127.0.0.1', uiDir = DEFAULT_UI } = {}) {
  const server = http.createServer(async (req, res) => {
    const actual = server.address().port;
    // Host and Origin checks stop other websites (DNS rebinding, cross-site POSTs) from driving exchanges.
    if (![`127.0.0.1:${actual}`, `localhost:${actual}`].includes(req.headers.host)) return send(res, 403, { error: 'forbidden host' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;
    const rawPath = req.url.split('?')[0];
    try {
      if (req.method === 'GET') {
        if (path === '/health') return send(res, 200, { app: 'exchange' });
        if (path === '/') return serveFile(res, uiDir, 'index.html');
        if (/^\/x\/[^/]+$/.test(path)) return serveFile(res, uiDir, 'exchange.html');
        if (rawPath.startsWith('/ui/')) return serveFile(res, uiDir, rawPath.slice(4));
        if (path === '/api/exchanges') return send(res, 200, listExchanges());
        let m = /^\/api\/x\/([^/]+)$/.exec(path);
        if (m) return send(res, 200, readExchange(decodeURIComponent(m[1])));
        m = /^\/api\/x\/([^/]+)\/events$/.exec(path);
        if (m) return events(req, res, decodeURIComponent(m[1]));
      }
      if (req.method === 'POST') {
        const m = /^\/api\/x\/([^/]+)\/action$/.exec(path);
        if (m) {
          const origin = req.headers.origin;
          if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 403, { error: 'JSON only' });
          if (origin && origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'forbidden origin' });
          const a = JSON.parse(await readBody(req) || '{}');
          if (a === null || typeof a !== 'object' || Array.isArray(a)) return send(res, 400, { ok: false, code: 'bad_request', message: 'The request body must be a JSON object.' });
          const fn = Object.hasOwn(ACTIONS, a.action) ? ACTIONS[a.action] : null;
          if (!fn) return send(res, 400, { ok: false, code: 'bad_action', message: `Unknown action "${a.action}"` });
          const doc = await mutate(decodeURIComponent(m[1]), (d) => fn(d, a));
          return send(res, 200, { ok: true, doc });
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof ExchangeError) return send(res, e.code === 'not_found' ? 404 : 409, { ok: false, code: e.code, message: e.message });
      if (e instanceof BadRequest) return send(res, 400, { ok: false, code: 'bad_request', message: e.message });
      if (e instanceof SyntaxError) return send(res, 400, { ok: false, code: 'bad_json', message: e.message });
      send(res, 500, { ok: false, code: 'error', message: String(e.message || e) });
    }
  });
  return new Promise((ok, fail) => { server.once('error', fail); server.listen(port, host, () => ok(server)); });
}

function health(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d).app === 'exchange' ? 'ours' : 'other'); } catch { resolve('other'); } });
    });
    req.on('error', () => resolve('none'));
    req.on('timeout', () => { req.destroy(); resolve('other'); });
  });
}

export async function ensureServer(port = Number(process.env.EXCHANGE_PORT || 4747)) {
  const h = await health(port);
  if (h === 'ours') return 'running';
  if (h === 'other') throw new ExchangeError('bad_state', `port ${port} is used by another program; set EXCHANGE_PORT`);
  spawn(process.execPath, [BIN, 'serve', '--foreground'], { detached: true, stdio: 'ignore', env: { ...process.env, EXCHANGE_PORT: String(port) } }).unref();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if ((await health(port)) === 'ours') return 'started';
  }
  throw new ExchangeError('bad_state', `the page server did not start on port ${port}`);
}
