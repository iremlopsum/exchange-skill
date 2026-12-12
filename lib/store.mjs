// Disk access for exchanges: one file per exchange, every write locked and version-checked
// so the CLI and the page can never overwrite each other.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmdirSync, statSync, readdirSync, existsSync, realpathSync, copyFileSync, openSync, readSync, closeSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename, resolve, extname } from 'node:path';
import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parse, serialize, ExchangeError, TEXT_EXTS } from './file.mjs';

export function exchangesDir() {
  const d = process.env.EXCHANGE_DIR || join(homedir(), '.claude', 'exchanges');
  mkdirSync(d, { recursive: true });
  return d;
}

// Every path is built from an id of makeId's shape, so no id from a URL or the command line
// can reach a file outside the exchanges folder.
export const ID_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;
function checkId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new ExchangeError('not_found', `No exchange with id "${id}"; an id looks like 2026-12-08-api-title.`);
  return id;
}

export const filePath = (id) => join(exchangesDir(), `${checkId(id)}.md`);

// ---- Attachments: images and text files ----

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_BYTES = 1024 * 1024;
export const attachmentsDir = (id) => resolve(exchangesDir(), checkId(id), 'files');
const pendingDir = (id) => join(attachmentsDir(id), '.pending');
const TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMAGE_EXTS = ['png', 'jpg', 'gif', 'webp'];

// The type is read from the leading bytes, never the name. SVG is left out because it can carry script.
export function imageType(buf) {
  const at = (i, hex) => buf.subarray(i, i + hex.length / 2).toString('hex') === hex;
  if (at(0, '89504e47')) return 'png';
  if (at(0, 'ffd8ff')) return 'jpg';
  if (at(0, '47494638')) return 'gif';
  if (at(0, '52494646') && at(8, '57454250')) return 'webp';
  return null;
}

const tooBig = (what) => `${what} is larger than 10 MB. Crop or shrink it, then attach it again.`;
const extList = `.${TEXT_EXTS.slice(0, -1).join(', .')} or .${TEXT_EXTS.at(-1)}`;

// A text file is judged by its name and its bytes: a listed extension, at most 1 MB, and UTF-8
// without NUL bytes, so a binary file can't pass as text. Returns the extension to save it under.
function textType(sourcePath, size) {
  const ext = extname(sourcePath).slice(1).toLowerCase();
  if (!TEXT_EXTS.includes(ext)) {
    throw new ExchangeError('bad_state', `${sourcePath} isn't a PNG, JPEG, GIF or WebP image, or a text file ending in ${extList}. Only those can be attached.`);
  }
  if (size > MAX_TEXT_BYTES) throw new ExchangeError('bad_state', `${sourcePath} is larger than 1 MB. Attach the part that matters instead.`);
  const buf = readFileSync(sourcePath);
  if (buf.includes(0) || !isUtf8(buf)) throw new ExchangeError('bad_state', `${sourcePath} isn't UTF-8 text, so it can't be attached as a .${ext} file.`);
  return ext;
}

// Copies an image or text file to <messageId>-<k>.<ext> in the exchange's files folder and
// returns that name.
export function saveAttachment(id, messageId, k, sourcePath) {
  const unreadable = () => new ExchangeError('bad_state', `Can't read ${sourcePath}; check the path.`);
  let st;
  try { st = statSync(sourcePath); } catch { throw unreadable(); }
  if (!st.isFile()) throw unreadable();
  if (st.size > MAX_IMAGE_BYTES) throw new ExchangeError('bad_state', tooBig(sourcePath));
  const head = Buffer.alloc(12);
  try {
    const fd = openSync(sourcePath, 'r');
    try { readSync(fd, head, 0, 12, 0); } finally { closeSync(fd); }
  } catch { throw unreadable(); }
  const ext = imageType(head) ?? textType(sourcePath, st.size);
  const name = `${messageId}-${k}.${ext}`;
  mkdirSync(attachmentsDir(id), { recursive: true });
  copyFileSync(sourcePath, join(attachmentsDir(id), name));
  return name;
}

export function removeAttachments(id, names) {
  for (const n of names) { try { unlinkSync(join(attachmentsDir(id), n)); } catch {} }
}

// Page uploads wait here until the note that carries them is saved; stale ones go after an hour.
export function savePending(id, buf) {
  const ext = imageType(buf);
  if (!ext) return null;
  const dir = pendingDir(id);
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) {
    try { if (Date.now() - statSync(join(dir, f)).mtimeMs > 3600_000) unlinkSync(join(dir, f)); } catch {}
  }
  const token = randomUUID();
  writeFileSync(join(dir, `${token}.${ext}`), buf);
  return token;
}

// The path of the pending upload `token`, or null when there is none.
export function pendingPath(id, token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  for (const ext of IMAGE_EXTS) {
    const p = join(pendingDir(id), `${token}.${ext}`);
    if (existsSync(p)) return p;
  }
  return null;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export function makeId({ starter, title, now = new Date() }) {
  return `${now.toISOString().slice(0, 10)}-${starter}-${slug(title).slice(0, 40).replace(/-+$/, '')}`;
}

export function nameFor(repoPath, taken = []) {
  const base = slug(basename(repoPath)) || 'repo';
  let name = base, i = 2;
  while (taken.includes(name) || name === 'developer') name = `${base}-${i++}`;
  return name;
}

export function readExchange(id) {
  const p = filePath(id);
  if (!existsSync(p)) throw new ExchangeError('not_found', `No exchange with id "${id}" in ${exchangesDir()}`);
  return parse(readFileSync(p, 'utf8'), p);
}

// Every write is parsed back first, so no input can leave a file the parser rejects.
function checked(doc) {
  const text = serialize(doc);
  try { parse(text); } catch (e) { throw new ExchangeError('bad_state', `This change would make the exchange file unreadable, so it was not saved: ${e.message}`); }
  return text;
}

export function writeAtomic(p, text) {
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, p);
}

export function createExchange(doc) {
  const p = filePath(doc.meta.id);
  if (existsSync(p)) throw new ExchangeError('bad_state', `An exchange with id "${doc.meta.id}" already exists`);
  writeAtomic(p, checked(doc));
  return p;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A crashed writer can leave its lock behind; 30 s is far longer than any real write.
// True when the lock is gone (broken here or released meanwhile), so the caller retries.
// Any other failure is false, so the caller gives up instead of retrying forever.
export function breakStaleLock(lock) {
  try {
    if (Date.now() - statSync(lock).mtimeMs <= 30_000) return false;
    rmdirSync(lock);
    return true;
  } catch (e) { return e.code === 'ENOENT'; }
}

async function withLock(id, fn) {
  const lock = `${filePath(id)}.lock`;
  const start = Date.now();
  for (;;) {
    try { mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (breakStaleLock(lock)) continue;
      if (Date.now() - start > 5000) throw new ExchangeError('bad_state', `locked: ${id} is being written by another process`);
      await sleep(50);
    }
  }
  try { return await fn(); } finally { try { rmdirSync(lock); } catch {} }
}

export async function mutate(id, fn, { expectVersion } = {}) {
  return withLock(id, async () => {
    const doc = readExchange(id);
    if (expectVersion !== undefined && expectVersion !== doc.meta.version) {
      throw new ExchangeError('stale', `The exchange changed since you read it (you read version ${expectVersion}, it is now ${doc.meta.version}). Re-read with show and write again.`);
    }
    const next = (await fn(doc)) ?? doc;
    next.meta.version = doc.meta.version + 1;
    writeAtomic(filePath(id), checked(next));
    return next;
  });
}

export function listExchanges() {
  const dir = exchangesDir();
  const rows = [];
  // migrate keeps each original as <id>.v4.md; those backups aren't exchanges.
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md') && !x.endsWith('.v4.md'))) {
    const p = join(dir, f);
    try {
      checkId(f.slice(0, -3));
      const d = parse(readFileSync(p, 'utf8'), p);
      rows.push({ id: d.meta.id, title: d.meta.title, mode: d.meta.mode, status: d.meta.status,
        participants: d.participants.map((x) => x.name), mtime: statSync(p).mtimeMs });
    } catch (e) {
      // A v4 file isn't broken, it waits for migrate, so it gets its own status.
      const status = e.code === 'old_format' ? 'old' : 'error';
      rows.push({ id: f.slice(0, -3), title: f.slice(0, -3), mode: null, status, participants: [], mtime: statSync(p).mtimeMs, error: e.message });
    }
  }
  const closed = (s) => s === 'closed';
  return rows.sort((a, b) => (closed(a.status) - closed(b.status)) || b.mtime - a.mtime);
}

const real = (p) => { try { return realpathSync(p); } catch { return p; } };

export function repoRoot(dir) {
  try { return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return dir; }
}

export const findGathering = () => listExchanges().filter((r) => r.status === 'gathering').map((r) => readExchange(r.id));

// With { left: true }, a repo that left still counts, so join can bring it back.
export function findForRepo(dir, { left = false } = {}) {
  const root = real(repoRoot(real(dir)));
  const found = [];
  for (const row of listExchanges()) {
    if (row.error || row.status === 'closed') continue;
    const doc = readExchange(row.id);
    // A repo that left is no longer in the exchange; one marked rejoin still is.
    const p = doc.participants.find((x) => real(x.path) === root && (left || x.state !== 'left'));
    if (p) found.push({ doc, name: p.name, state: p.state });
  }
  return found;
}
