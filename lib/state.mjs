// The exchange state machine. Every function is pure: it takes a Doc, returns a new Doc,
// and throws ExchangeError when the move isn't allowed. Disk access lives in store.mjs,
// which bumps meta.version on every write, so anything written here gets version + 1.
import { ExchangeError, assertSafeBody, NAME_RE, MODES, TAGS } from './file.mjs';
import { HOW_IT_WORKS } from './how-it-works.mjs';

const refuse = (code, msg) => { throw new ExchangeError(code, msg); };
const clone = (d) => structuredClone(d);
const nextV = (d) => d.meta.version + 1;
const stamp = (now) => `${now.toISOString().slice(0, 16)}Z`;
const VIA_RE = /^(page|[a-z0-9][a-z0-9-]*-tab)$/;
const checkVia = (via) => { if (!VIA_RE.test(via ?? '')) refuse('bad_state', `"${via}" is not a valid source; use page or <name>-tab.`); };
const checkName = (n) => { if (!NAME_RE.test(n) || n === 'developer') refuse('bad_state', `"${n}" is not a valid participant name`); };
const participant = (d, name) => d.participants.find((p) => p.name === name) ?? refuse('bad_state', `"${name}" is not a participant in this exchange`);
const messageById = (d, id) => d.messages.find((m) => m.id === id);
const notClosed = (d) => { if (d.meta.status === 'closed') refuse('bad_state', 'The exchange is closed.'); };

function setStatus(d, status) {
  d.meta.status = status;
  d.meta.status_v = nextV(d);
}

// A participant marked rejoin is still running the old instructions, so it gets its own code.
function activeParticipant(d, name) {
  const p = participant(d, name);
  if (p.state === 'rejoin') refuse('rejoin', `This exchange moved to a new format. Ask the developer to run /exchange --join ${d.meta.id} in this tab, then follow the new instructions.`);
  if (p.state === 'left') refuse('bad_state', `${name} left this exchange. Run /exchange --join ${d.meta.id} to join again.`);
  return p;
}

function appendMessage(d, { author, body, tag = null, ref = null, via = null, now }) {
  const n = d.messages.length + 1;
  const m = { id: `m${n}-${author}`, n, author, tag, ref, via, at: stamp(now), v: nextV(d), body };
  d.messages.push(m);
  return m;
}

function appendNote(d, text, via, now) {
  checkVia(via);
  if (!String(text ?? '').trim()) refuse('bad_body', 'A note needs text.');
  assertSafeBody(text);
  return appendMessage(d, { author: 'developer', body: text, via, now }).id;
}

export const lastMessage = (doc) => doc.messages.at(-1)?.id ?? null;
export const openQuestions = (doc) => doc.questions.filter((q) => q.state === 'open');

export function newDoc({ id, title, mode, starter, body, now = new Date() }) {
  if (!MODES.includes(mode)) refuse('bad_state', `Mode must be library or peer, not "${mode}".`);
  if (!title || /[\r\n]/.test(title)) refuse('bad_state', 'The title must be a single non-empty line.');
  checkName(starter.name);
  assertSafeBody(body);
  // The file is created at version 1 without a store bump, so it starts from version 0.
  const d = {
    meta: { id, title, mode, format: 5, status: 'gathering', status_v: 1, version: 0, created: now.toISOString() },
    participants: [{ name: starter.name, path: starter.path, role: mode === 'peer' ? 'peer' : 'requester', state: 'joined' }],
    howItWorks: HOW_IT_WORKS[mode],
    questions: [], reactions: [], proposals: [], messages: [], threads: [],
  };
  appendMessage(d, { author: starter.name, body, now });
  d.meta.version = 1;
  return d;
}

// The same repo joining again changes nothing, unless it had left or must rejoin.
export function join(doc, { name, path }) {
  const d = clone(doc);
  notClosed(d);
  const same = d.participants.find((p) => p.path === path);
  if (same) {
    same.state = 'joined';
    return d;
  }
  checkName(name);
  if (d.participants.some((p) => p.name === name)) refuse('bad_state', `The name "${name}" is taken in this exchange; pick another with --name.`);
  d.participants.push({ name, path, role: d.meta.mode === 'peer' ? 'peer' : 'library', state: 'joined' });
  return d;
}

function markLeft(doc, name) {
  const d = clone(doc);
  const p = participant(d, name);
  if (p.state === 'left') refuse('bad_state', `${name} already left this exchange.`);
  p.state = 'left';
  settleProposals(d);
  return d;
}

export const leave = (doc, { name }) => markLeft(doc, name);
export const remove = (doc, { name }) => markLeft(doc, name);

export function begin(doc) {
  const d = clone(doc);
  if (d.meta.status !== 'gathering') refuse('bad_state', `The exchange already started; it is ${d.meta.status}.`);
  if (d.participants.filter((p) => p.state === 'joined').length < 2) refuse('bad_state', 'Wait until at least one other repo has joined.');
  setStatus(d, 'open');
  return d;
}

export function post(doc, { name, body = '', tag = null, ref = null, now = new Date() }) {
  const d = clone(doc);
  activeParticipant(d, name);
  if (d.meta.status !== 'open') refuse('bad_state', `The exchange is ${d.meta.status}, so nobody can post right now.`);
  if (tag !== null && !TAGS.includes(tag)) refuse('bad_state', `Unknown tag "${tag}".`);
  if (tag === 'ack') refuse('bad_state', 'Answer a 👎 with the ack command, not with post.');
  if (tag === 'approve' || tag === 'send-back') refuse('bad_state', 'Only the developer approves or sends back a proposal.');
  if (tag === 'proposal' && ref !== null) refuse('bad_state', 'A proposal takes no reference.');
  if (tag !== null && tag !== 'proposal' && ref === null) refuse('bad_state', `A ${tag} post needs the message it refers to.`);
  if (tag === null && ref !== null) refuse('bad_state', 'A reference needs a tag.');
  if (ref !== null && !messageById(d, ref)) refuse('bad_state', `No message ${ref} in this exchange.`);
  if (tag === null && !String(body).trim()) refuse('bad_body', 'A message needs text.');
  assertSafeBody(body);
  appendMessage(d, { author: name, body, tag, ref, now });
  settleProposals(d);
  return d;
}

// Proposal rows and their acceptance rules come with the proposal tags; until then this
// is the single place every write that can complete a proposal goes through.
export function settleProposals(d) {
  return d;
}

export function contextFor(doc, { name, since, around }) {
  const i = doc.messages.findIndex((m) => m.id === around);
  if (i < 0) refuse('bad_state', `No message ${around} in this exchange.`);
  const crossed = doc.messages.filter((m) => m.author !== name && m.v > since && m.id !== around);
  // A crossed message is news, not context, so `before` skips it and reaches further back.
  const before = doc.messages.slice(0, i).filter((m) => !crossed.includes(m)).slice(-3);
  return { before, crossed };
}

export function note(doc, { text, via, now = new Date() }) {
  const d = clone(doc);
  notClosed(d);
  appendNote(d, text, via, now);
  return d;
}

export function ask(doc, { from, text }) {
  const d = clone(doc);
  notClosed(d);
  if (from !== 'developer') activeParticipant(d, from);
  const clean = String(text ?? '').replace(/\s*\n\s*/g, ' ').trim();
  if (!clean) refuse('bad_body', 'A question needs text.');
  d.questions.push({ id: `q${d.questions.length + 1}`, state: 'open', from, after: lastMessage(d), text: clean, answer: null });
  return d;
}

export function answer(doc, { qid, text, via, now = new Date() }) {
  const d = clone(doc);
  notClosed(d);
  const q = d.questions.find((x) => x.id === qid) ?? refuse('bad_state', `No question ${qid}.`);
  if (q.state !== 'open') refuse('bad_state', `${qid} is already answered.`);
  q.answer = appendNote(d, text, via, now);
  q.state = 'answered';
  return d;
}

export function pause(doc) {
  const d = clone(doc);
  if (d.meta.status !== 'open') refuse('bad_state', `Only a running exchange can be paused; it is ${d.meta.status}.`);
  setStatus(d, 'paused');
  return d;
}

export function resume(doc) {
  const d = clone(doc);
  if (d.meta.status !== 'paused') refuse('bad_state', `There is nothing to continue; the exchange is ${d.meta.status}.`);
  setStatus(d, 'open');
  return d;
}

export function close(doc) {
  const d = clone(doc);
  notClosed(d);
  setStatus(d, 'closed');
  return d;
}

const mentions = (body, name) => new RegExp(`(^|[^\\w@.-])@${name}(?![\\w-])`).test(body);

// What `name` should read after version `since`, most urgent first. Its own writes never count.
export function changesFor(doc, name, since) {
  const out = [];
  const after = (v) => v > since;
  const fromOthers = doc.messages.filter((m) => m.author !== name && after(m.v));
  const vOf = (id) => messageById(doc, id)?.v ?? 0;

  if (after(doc.meta.status_v) && doc.meta.status !== 'gathering') out.push(doc.meta.status);
  for (const t of doc.threads) {
    if (t.agent !== name) continue;
    const replied = t.messages.some((m) => m.author !== name && after(m.v));
    if (replied || (t.outcome !== null && after(t.v))) out.push(`thread-reply ${t.entry}`);
  }
  for (const r of doc.reactions) {
    if (r.kind === 'down' && r.state === 'pending' && after(r.v) && messageById(doc, r.entry)?.author === name) out.push(`handle-reaction ${r.entry}`);
  }
  for (const m of fromOthers) if (mentions(m.body, name)) out.push(`mention ${m.id}`);
  for (const p of doc.proposals) if (p.state === 'approved' && after(vOf(p.by))) out.push(`approved ${p.entry}`);
  for (const p of doc.proposals) if (p.state === 'sent-back' && after(vOf(p.by))) out.push(`sent-back ${p.entry}`);
  // A proposal turns waiting on its last accept, so that accept says when and by whom.
  for (const p of doc.proposals) {
    if (p.state !== 'waiting') continue;
    const last = doc.messages.findLast((m) => m.tag === 'accept' && m.ref === p.entry);
    if (last && last.author !== name && after(last.v)) out.push(`approve-wait ${p.entry}`);
  }
  for (const p of doc.proposals) {
    if (p.state === 'open' && p.needs.includes(name) && !p.accepted.includes(name) && after(vOf(p.entry))) out.push(`accept-or-counter ${p.entry}`);
  }
  if (fromOthers.length) out.push(`new ${fromOthers.length}`);
  return out;
}
