// Local web server for the exchange page. It is a second client of the same state machine
// and store as the CLI, reachable only from this machine.
import http from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync, renameSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, extname, sep } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { ExchangeError, ATTACHMENT_RE } from './file.mjs';
import { readExchange, mutate, listExchanges, filePath, attachmentsDir, savePending, pendingPath, MAX_IMAGE_BYTES } from './store.mjs';
import * as S from './state.mjs';

const DEFAULT_UI = fileURLToPath(new URL('../ui/', import.meta.url));
const BIN = fileURLToPath(new URL('../exchange.mjs', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

// A fingerprint of the server code on disk. A running server reports the one it started with,
// so after an update ensureServer can tell that it runs older code.
export function buildId() {
  const lib = fileURLToPath(new URL('./', import.meta.url));
  const h = createHash('sha256');
  for (const f of readdirSync(lib).filter((x) => x.endsWith('.mjs')).sort()) h.update(`${f}\0`).update(readFileSync(join(lib, f))).update('\0');
  return h.digest('hex').slice(0, 12);
}
const BUILD = buildId();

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

// Moves the note's uploads from the pending area to <message id>-<k>.<ext>. Each move is
// recorded in `moved` so a refused write can put the files back.
function claimUploads(d, a, ctx) {
  if (a.attachments === undefined) return { names: [], moves: [] };
  if (!Array.isArray(a.attachments) || new Set(a.attachments).size !== a.attachments.length) throw new BadRequest('"attachments" must be a list of different upload tokens.');
  const from = a.attachments.map((t) => pendingPath(ctx.id, t) ?? (() => { throw new BadRequest('An image upload was not found; add the image again.'); })());
  const mid = S.nextMessageId(d, 'developer');
  const names = from.map((p, i) => `${mid}-${i + 1}${extname(p)}`);
  return { names, moves: from.map((p, i) => [p, join(attachmentsDir(ctx.id), names[i])]) };
}

function noteAction(d, a, ctx) {
  const text = str(a, 'text');
  const { names, moves } = claimUploads(d, a, ctx);
  const next = S.note(d, { text, via: 'page', attachments: names });
  for (const [from, to] of moves) { renameSync(from, to); ctx.moved.push([from, to]); }
  return next;
}

// Page writes carry no version: the developer acts on what the page shows, never stale-checked.
const ACTIONS = {
  note: noteAction,
  answer: (d, a) => {
    const choice = a.choice === undefined ? null : str(a, 'choice');
    return S.answer(d, { qid: a.qid, text: str(a, 'text', { optional: choice !== null }), choice, via: 'page' });
  },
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

// A name from a URL that is safe to use as one path segment.
const segment = (s) => { try { const v = decodeURIComponent(s); return v && !/[/\\\0]/.test(v) && !v.startsWith('.') ? v : null; } catch { return null; } };

function serveAttachment(res, rawId, rawName) {
  const id = segment(rawId), name = segment(rawName);
  if (!id || !name || !ATTACHMENT_RE.test(name) || !existsSync(filePath(id))) return send(res, 404, { error: 'not found' });
  const p = join(attachmentsDir(id), name);
  if (!existsSync(p) || !statSync(p).isFile()) return send(res, 404, { error: 'not found' });
  // nosniff and the CSP keep a file from ever running as a page, whatever its bytes.
  // ATTACHMENT_RE allows only images and text files, so anything that isn't an image is text.
  const type = IMAGE_TYPES[extname(name)] ?? 'text/plain; charset=utf-8';
  res.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'", 'cache-control': 'private, max-age=3600' });
  res.end(readFileSync(p));
}

// ---- Code references: `api@a1b2c3d:src/notes.ts:42` on the page links here ----

const MAX_CODE_BYTES = 2 * 1024 * 1024;
const CONTEXT = 10;
const CODE_PATH_RE = /^[\w.@+-][\w.@+/-]*$/;
const PLAIN = { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cache-control': 'no-store' };

// A participant's file at a commit, or in its working tree. The path stays inside the repo,
// .git is off limits, and only UTF-8 text comes back; anything else is null.
function readCode(root, path, at) {
  if (!CODE_PATH_RE.test(path) || path.split('/').some((x) => ['', '.', '..', '.git'].includes(x))) return null;
  let buf;
  try {
    if (at !== null) {
      // cat-file prints file contents only: a folder or an unknown commit fails instead.
      buf = execFileSync('git', ['-C', root, 'cat-file', 'blob', `${at}:${path}`], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: MAX_CODE_BYTES, timeout: 5000 });
    } else {
      // A symlink in the repo can point anywhere, so the resolved path must still be inside it.
      const real = realpathSync(join(root, path));
      const st = statSync(real);
      if (!real.startsWith(realpathSync(root) + sep) || !st.isFile() || st.size > MAX_CODE_BYTES) return null;
      buf = readFileSync(real);
    }
  } catch { return null; }
  return buf.includes(0) || !isUtf8(buf) ? null : buf.toString('utf8');
}

// The file numbered, or with `lines` just that range and 10 lines around it, marked with ">".
function codeView(ref, text, lines, at) {
  const all = text.replace(/\n$/, '').split('\n');
  const [a, b] = lines ?? [1, all.length];
  const from = lines ? Math.max(1, Math.min(a, all.length) - CONTEXT) : 1;
  const to = lines ? Math.min(all.length, b + CONTEXT) : all.length;
  const w = String(to).length;
  const what = lines ? `${a === b ? `line ${a}` : `lines ${a}-${b}`} of ${all.length}` : `${all.length} line${all.length === 1 ? '' : 's'}`;
  const body = all.slice(from - 1, to).map((l, i) => {
    const n = from + i;
    return `${lines && n >= a && n <= b ? '>' : ' '} ${String(n).padStart(w)}  ${l}`;
  });
  return [`${ref}, ${what}${at === null ? ', as it is now in the working tree' : ''}`, '', ...body].join('\n');
}

function serveCode(res, rawId, rawName, q) {
  const send404 = (msg) => { res.writeHead(404, PLAIN); res.end(msg); };
  const id = segment(rawId), name = segment(rawName);
  let p;
  try { p = id && name && existsSync(filePath(id)) ? readExchange(id).participants.find((x) => x.name === name) : null; } catch { p = null; }
  if (!p) return send404('No such exchange or participant.');
  const path = q.get('path') ?? '', at = q.get('at'), range = q.get('lines');
  const lm = range === null ? null : /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(range);
  const lines = lm ? [+lm[1], +(lm[2] ?? lm[1])] : null;
  const ref = `${name}${at ? `@${at}` : ''}:${path}`;
  const text = (range !== null && (!lines || lines[1] < lines[0])) || (at !== null && !/^[0-9a-f]{7,40}$/.test(at)) ? null : readCode(p.path, path, at);
  if (text === null) return send404(`Can't show ${ref}: the file isn't there, isn't UTF-8 text, or is outside the repo.`);
  res.writeHead(200, PLAIN);
  res.end(codeView(ref, text, lines, at));
}

// Reads raw image bytes, answering 413 as soon as they pass the cap.
function readImage(req, res) {
  return new Promise((ok) => {
    const tooLarge = () => {
      send(res, 413, { ok: false, code: 'too_large', message: 'The image is larger than 10 MB. Crop or shrink it, then add it again.' });
      res.on('finish', () => req.destroy());
      ok(null);
    };
    if (Number(req.headers['content-length']) > MAX_IMAGE_BYTES) return tooLarge();
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_IMAGE_BYTES) { req.removeAllListeners('data'); req.pause(); tooLarge(); } else chunks.push(c);
    });
    req.on('end', () => { if (size <= MAX_IMAGE_BYTES) ok(Buffer.concat(chunks)); });
    req.on('close', () => ok(null)); // an aborted upload; after 'end' this changes nothing
  });
}

async function upload(req, res, rawId) {
  const id = segment(rawId);
  if (!id || !existsSync(filePath(id))) return send(res, 404, { ok: false, code: 'not_found', message: 'No such exchange.' });
  if (!/^image\/(png|jpeg|gif|webp)$/.test(String(req.headers['content-type'] || '').split(';')[0].trim())) {
    return send(res, 415, { ok: false, code: 'bad_type', message: 'Only PNG, JPEG, GIF and WebP images can be added.' });
  }
  const buf = await readImage(req, res);
  if (!buf) return;
  const token = savePending(id, buf);
  if (!token) return send(res, 400, { ok: false, code: 'bad_image', message: "That file isn't a PNG, JPEG, GIF or WebP image." });
  send(res, 200, { ok: true, token });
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
        if (path === '/health') return send(res, 200, { app: 'exchange', format: 5, build: BUILD, pid: process.pid });
        if (path === '/') return serveFile(res, uiDir, 'index.html');
        if (/^\/x\/[^/]+$/.test(path)) return serveFile(res, uiDir, 'exchange.html');
        if (rawPath.startsWith('/ui/')) return serveFile(res, uiDir, rawPath.slice(4));
        if (path === '/api/exchanges') return send(res, 200, listExchanges());
        let m = /^\/api\/x\/([^/]+)$/.exec(path);
        if (m) return send(res, 200, readExchange(decodeURIComponent(m[1])));
        m = /^\/api\/x\/([^/]+)\/events$/.exec(path);
        if (m) return events(req, res, decodeURIComponent(m[1]));
        m = /^\/x\/([^/]+)\/files\/([^/]+)$/.exec(rawPath);
        if (m) return serveAttachment(res, m[1], m[2]);
        m = /^\/x\/([^/]+)\/code\/([^/]+)$/.exec(rawPath);
        if (m) return serveCode(res, m[1], m[2], url.searchParams);
      }
      if (req.method === 'POST') {
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'forbidden origin' });
        const up = /^\/api\/x\/([^/]+)\/upload$/.exec(rawPath);
        if (up) return await upload(req, res, up[1]);
        const m = /^\/api\/x\/([^/]+)\/action$/.exec(path);
        if (m) {
          if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 403, { error: 'JSON only' });
          const a = JSON.parse(await readBody(req) || '{}');
          if (a === null || typeof a !== 'object' || Array.isArray(a)) return send(res, 400, { ok: false, code: 'bad_request', message: 'The request body must be a JSON object.' });
          const fn = Object.hasOwn(ACTIONS, a.action) ? ACTIONS[a.action] : null;
          if (!fn) return send(res, 400, { ok: false, code: 'bad_action', message: `Unknown action "${a.action}"` });
          const ctx = { id: decodeURIComponent(m[1]), moved: [] };
          try {
            const doc = await mutate(ctx.id, (d) => fn(d, a, ctx));
            return send(res, 200, { ok: true, doc });
          } catch (e) {
            for (const [from, to] of ctx.moved) { try { renameSync(to, from); } catch {} }
            throw e;
          }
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

// What answers /health on `port`: nothing, another program, or an exchange page server
// with the format, build and pid it reports.
function health(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try {
          const h = JSON.parse(d);
          resolve(h.app === 'exchange' ? { kind: 'exchange', format: h.format, build: h.build, pid: h.pid } : { kind: 'other' });
        } catch { resolve({ kind: 'other' }); }
      });
    });
    req.on('error', () => resolve({ kind: 'none' }));
    req.on('timeout', () => { req.destroy(); resolve({ kind: 'other' }); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const olderServer = (port) => new ExchangeError('old_server', `An older exchange page server is running on port ${port}. Stop it and run \`exchange.mjs serve\`.`);

async function stopServer(port, pid) {
  try { process.kill(pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') throw olderServer(port); }
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    if ((await health(port)).kind === 'none') return;
  }
  throw olderServer(port);
}

export async function ensureServer(port = Number(process.env.EXCHANGE_PORT || 4747)) {
  const want = buildId();
  const ours = (h) => h.kind === 'exchange' && h.format === 5 && h.build === want;
  const h = await health(port);
  if (ours(h)) return 'running';
  if (h.kind === 'other') throw new ExchangeError('bad_state', `port ${port} is used by another program; set EXCHANGE_PORT`);
  if (h.kind === 'exchange') {
    // An older build may not read files this one writes, so it's replaced. A v4 server, or a v5
    // one from before servers reported their pid, can't be stopped from here.
    if (h.format !== 5 || !Number.isInteger(h.pid)) throw olderServer(port);
    await stopServer(port, h.pid);
  }
  spawn(process.execPath, [BIN, 'serve', '--foreground'], { detached: true, stdio: 'ignore', env: { ...process.env, EXCHANGE_PORT: String(port) } }).unref();
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    if (ours(await health(port))) return 'started';
  }
  throw new ExchangeError('bad_state', `the page server did not start on port ${port}`);
}
