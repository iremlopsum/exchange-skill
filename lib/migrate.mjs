// Converts v4 exchange files (blocks, rounds, turns) to the v5 message layout. Only the
// `migrate` command calls this; nothing migrates a file on its own.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, rmdirSync, linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseV4 } from './file-v4.mjs';
import { parse, serialize, isV4, ExchangeError } from './file.mjs';
import { writeAtomic, breakStaleLock } from './store.mjs';
import { HOW_IT_WORKS } from './how-it-works.mjs';

const STATUS = { gathering: 'gathering', open: 'open', thread: 'open', questions: 'open', plan: 'open', paused: 'paused', agreed: 'closed', closed: 'closed' };
const OLD_ID = /^b(\d+)-(?:r(\d+)|n\d+|a\d+|s)-/;

function minute(created) {
  const t = new Date(created);
  if (Number.isNaN(t.getTime())) throw new ExchangeError('bad_file', `created "${created}" is not a date`);
  return `${t.toISOString().slice(0, 16)}Z`;
}

export function migrateDoc(v4) {
  const v = v4.meta.version + 1;
  const at = minute(v4.meta.created);
  const status = STATUS[v4.meta.status];
  const closed = status === 'closed';
  const participants = v4.participants.map((p) => ({
    name: p.name, path: p.path, role: p.role,
    state: !p.joined ? 'left' : closed ? 'joined' : 'rejoin',
  }));

  // Every entry in file order, passes included: a pass still marks where its round began.
  const all = v4.blocks.flatMap((b) => b.entries.map((e) => {
    const m = OLD_ID.exec(e.id);
    return { ...e, block: b.n, round: m?.[2] ? Number(m[2]) : null };
  }));
  const ids = new Map();
  let n = 0;
  for (const e of all) if (e.tag !== 'pass') ids.set(e.id, `m${++n}-${e.author}`);
  const pos = new Map(all.map((e, i) => [e.id, i]));
  const authorOf = new Map(all.map((e) => [e.id, e.author]));

  // v4 named no target on an ack: it answered the 👎 being handled. Handled 👎s on the
  // author's entries, minus those answered with a thread, pair with its acks in order.
  const threaded = new Set(v4.threads.map((t) => t.entry));
  const unpaired = v4.reactions.filter((r) => r.kind === 'down' && r.state === 'handled' && !threaded.has(r.entry) && ids.has(r.entry));
  const ackRef = (e) => {
    const i = unpaired.findIndex((r) => authorOf.get(r.entry) === e.author && pos.get(r.entry) < pos.get(e.id));
    return i < 0 ? null : ids.get(unpaired.splice(i, 1)[0].entry);
  };

  // v4's open proposal was the last one in the block, until anything other than an accept,
  // an ack, a pass or a developer note answered it; that answer countered it.
  const proposals = [];
  const messages = [];
  let open = null;
  let block = null;
  for (const e of all) {
    if (e.block !== block) { block = e.block; open = null; }
    if (e.tag === 'pass') continue;
    const id = ids.get(e.id);
    let tag = null, ref = null;
    if (e.tag === 'proposal') {
      if (open) open.by = id;
      open = { entry: id, author: e.author, block: e.block, accepted: [], by: null };
      proposals.push(open);
      tag = 'proposal';
    } else if (e.tag === 'accept' && open) {
      if (!open.accepted.includes(e.author)) open.accepted.push(e.author);
      tag = 'accept'; ref = open.entry;
    } else if (e.tag === 'ack') {
      ref = ackRef(e);
      if (ref) tag = 'ack';
    } else if (e.author !== 'developer' && open) {
      open.by = id;
      open = null;
    }
    messages.push({ id, n: messages.length + 1, author: e.author, tag, ref, via: e.via, at, v, body: e.body });
  }

  const lastBlock = v4.blocks.at(-1)?.n;
  const plan = ['plan', 'agreed'].includes(v4.meta.status) ? proposals.at(-1) : null;
  if (['plan', 'agreed'].includes(v4.meta.status) && !plan) {
    throw new ExchangeError('bad_file', `the status is ${v4.meta.status} but no entry is tagged proposal`);
  }
  const rows = proposals.map((p) => {
    const needs = participants.filter((x) => x.name !== p.author && x.state !== 'left').map((x) => x.name);
    let state;
    if (p === plan) state = v4.meta.status === 'agreed' ? 'approved' : 'waiting';
    // A proposal whose block ended unanswered was replaced by the next block's talk.
    else if (p.by || p.block !== lastBlock) state = 'countered';
    else state = needs.every((x) => p.accepted.includes(x)) ? 'waiting' : 'open';
    return { entry: p.entry, state, needs, accepted: p.accepted, by: p === plan ? null : p.by, v };
  });

  // A question remembers its block and round; it came after every entry of earlier rounds,
  // and before the note that answered it.
  const questions = v4.questions.map((q) => {
    let end = all.findIndex((e) => e.block > q.block || (e.block === q.block && e.round !== null && e.round >= q.round));
    if (end < 0) end = all.length;
    if (q.answer && pos.has(q.answer)) end = Math.min(end, pos.get(q.answer));
    const before = all.slice(0, end).findLast((e) => e.tag !== 'pass');
    const answer = q.answer ? ids.get(q.answer) ?? null : null;
    return { id: q.id, state: answer ? q.state : 'open', from: q.from, after: before ? ids.get(before.id) : null, text: q.text, options: [], answer, choice: null };
  });

  // Reactions and threads on a pass have nothing left to point at, so they are dropped.
  const reactions = v4.reactions.filter((r) => ids.has(r.entry)).map((r) => ({
    entry: ids.get(r.entry), kind: r.kind, state: r.state === 'queued' ? 'pending' : r.state, reason: r.reason, v,
  }));
  const threads = v4.threads.filter((t) => ids.has(t.entry)).map((t) => ({
    entry: ids.get(t.entry), agent: t.agent, outcome: t.outcome, v,
    messages: t.messages.map((m) => ({ author: m.author, via: m.via, at, v, body: m.body })),
  }));

  return {
    meta: { id: v4.meta.id, title: v4.meta.title, mode: v4.meta.mode, format: 5, status, status_v: v, version: v, created: v4.meta.created },
    participants, howItWorks: HOW_IT_WORKS[v4.meta.mode], questions, reactions, proposals: rows, messages, threads,
  };
}

// The copy appears whole or not at all, and linkSync fails rather than replace an existing one.
function keepOriginal(kept, text) {
  const tmp = `${kept}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    linkSync(tmp, kept);
  } catch (e) {
    if (e.code === 'EEXIST' && existsSync(kept)) throw new ExchangeError('bad_state', `${kept} already exists; move it away and run migrate again`);
    throw e;
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

function migrateFile(dir, id) {
  const p = join(dir, `${id}.md`);
  const kept = join(dir, `${id}.v4.md`);
  const lock = `${p}.lock`;
  for (;;) {
    try { mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (breakStaleLock(lock)) continue;
      return { id, result: 'error', message: `${lock} is held by another command; run migrate again when it is done` };
    }
  }
  try {
    const text = readFileSync(p, 'utf8');
    if (!isV4(text)) return { id, result: 'already-v5' };
    if (existsSync(kept)) return { id, result: 'error', message: `${kept} already exists; move it away and run migrate again` };
    const out = serialize(migrateDoc(parseV4(text, p)));
    parse(out, p);
    keepOriginal(kept, text);
    try { writeAtomic(p, out); } catch (e) {
      // The original is still in place, so the copy goes too and a rerun starts clean.
      try { unlinkSync(kept); } catch {}
      throw e;
    }
    return { id, result: 'migrated' };
  } finally {
    try { rmdirSync(lock); } catch {}
  }
}

// One row per exchange file in `dir`, sorted by id. The kept `<id>.v4.md` files are skipped.
export function migrateAll(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.md') && !f.endsWith('.v4.md')).sort();
  return files.map((f) => {
    const id = f.slice(0, -3);
    try { return migrateFile(dir, id); } catch (e) { return { id, result: 'error', message: e.message }; }
  });
}
