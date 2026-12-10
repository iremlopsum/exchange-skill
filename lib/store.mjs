// Disk access for exchanges: one file per exchange, every write locked and version-checked
// so the CLI and the page can never overwrite each other.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmdirSync, statSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse, serialize, ExchangeError } from './file.mjs';

export function exchangesDir() {
  const d = process.env.EXCHANGE_DIR || join(homedir(), '.claude', 'exchanges');
  mkdirSync(d, { recursive: true });
  return d;
}

export const filePath = (id) => join(exchangesDir(), `${id}.md`);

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
export function breakStaleLock(lock) {
  try {
    if (Date.now() - statSync(lock).mtimeMs <= 30_000) return false;
    rmdirSync(lock);
    return true;
  } catch { return true; }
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
