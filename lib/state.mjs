// The exchange state machine. Every function is pure: it takes a Doc, returns a new Doc,
// and throws ExchangeError when the move isn't allowed. Disk access lives in store.mjs.
import { ExchangeError, assertSafeBody, NAME_RE, MODES } from './file.mjs';
import { HOW_IT_WORKS } from './how-it-works.mjs';

const refuse = (code, msg) => { throw new ExchangeError(code, msg); };
const clone = (d) => structuredClone(d);
const currentBlock = (d) => d.blocks[d.blocks.length - 1];
const VIA_RE = /^(page|[a-z0-9][a-z0-9-]*-tab)$/;
const checkVia = (via) => { if (via !== null && via !== undefined && !VIA_RE.test(via)) refuse('bad_state', `"${via}" is not a valid source; use page or <name>-tab.`); };
const checkRounds = (r) => { if (r !== 'unlimited' && !(Number.isInteger(r) && r > 0)) refuse('bad_state', 'Rounds must be a positive number or "unlimited".'); };
const checkName = (n) => { if (!NAME_RE.test(n) || n === 'developer') refuse('bad_state', `"${n}" is not a valid participant name`); };
const participant = (d, name) => d.participants.find((p) => p.name === name) ?? refuse('bad_state', `"${name}" is not a participant in this exchange`);

export function newDoc({ id, title, mode, starter, body, maxRounds = 5, now = new Date() }) {
  if (!MODES.includes(mode)) refuse('bad_state', `Mode must be library or peer, not "${mode}".`);
  checkRounds(maxRounds);
  if (!title || /[\r\n]/.test(title)) refuse('bad_state', 'The title must be a single non-empty line.');
  checkName(starter.name);
  assertSafeBody(body);
  return {
    meta: { id, title, mode, status: 'gathering', phase: 'talk', block: 1, round: 1, max_rounds: maxRounds,
      resume_to: null, handling: null, version: 0, created: now.toISOString() },
    participants: [{ name: starter.name, path: starter.path, role: mode === 'peer' ? 'peer' : 'requester', joined: true }],
    howItWorks: HOW_IT_WORKS[mode],
    questions: [], reactions: [],
    blocks: [{ n: 1, entries: [{ id: `b1-r1-${starter.name}`, author: starter.name, tag: null, via: null, body }] }],
    threads: [], outcome: null,
    waitingOn: 'developer',
  };
}

export function nextName(doc, name) {
  const i = doc.participants.findIndex((p) => p.name === name);
  return doc.participants[(i + 1) % doc.participants.length].name;
}

// Joining appends to the turn order. The same repo joining again changes nothing.
export function join(doc, { name, path }) {
  const d = clone(doc);
  if (['agreed', 'closed'].includes(d.meta.status)) refuse('bad_state', `The exchange is ${d.meta.status}.`);
  if (d.participants.some((p) => p.path === path)) return d;
  checkName(name);
  if (d.participants.some((p) => p.name === name)) refuse('bad_state', `The name "${name}" is taken in this exchange; pick another with --name.`);
  d.participants.push({ name, path, role: d.meta.mode === 'peer' ? 'peer' : 'library', joined: true });
  return d;
}

export function begin(doc) {
  const d = clone(doc);
  if (d.meta.status !== 'gathering') refuse('bad_state', `The exchange already started; it is ${d.meta.status}.`);
  if (d.participants.length < 2) refuse('bad_state', 'Wait until at least one other repo has joined.');
  d.meta.status = 'open';
  d.waitingOn = d.participants[1].name;
  return d;
}

export const openQuestions = (doc) => doc.questions.filter((q) => q.state === 'open');

export function openProposal(doc) {
  const entries = currentBlock(doc).entries;
  const i = entries.findLastIndex((e) => e.tag === 'proposal');
  if (i < 0) return null;
  const accepted = [];
  for (const e of entries.slice(i + 1)) {
    if (e.author === 'developer' || e.tag === 'ack' || e.tag === 'pass') continue;
    if (e.tag === 'accept') accepted.push(e.author);
    else return null; // a reply or summary after a proposal counters it
  }
  return { entry: entries[i].id, author: entries[i].author, accepted };
}

const authorOf = (doc, entryId) => doc.blocks.flatMap((b) => b.entries).find((e) => e.id === entryId);

function startSummary(d) {
  d.meta.phase = 'summary';
  d.waitingOn = d.participants[0].name;
}

function nextSummary(d, from) {
  const done = new Set(currentBlock(d).entries.filter((e) => e.tag === 'summary').map((e) => e.author));
  let n = from;
  for (let i = 0; i < d.participants.length; i++) {
    n = nextName(d, n);
    if (!done.has(n)) { d.waitingOn = n; return; }
  }
  d.meta.status = 'questions';
  d.waitingOn = 'developer';
}

export function post(doc, { name, body = '', tag = null }) {
  const d = clone(doc);
  const p = participant(d, name);
  if (!p.joined) refuse('bad_state', `${name} hasn't joined yet. Run /exchange --join in that repo first.`);
  if (d.meta.status !== 'open') refuse('bad_state', `The exchange is ${d.meta.status}, so nobody can post right now.`);
  if (d.meta.handling) refuse('bad_state', `A 👎 on ${d.meta.handling} is being handled first.`);
  if (d.waitingOn !== name) refuse('not_your_turn', `It is not your turn; the exchange is waiting on ${d.waitingOn}.`);
  if (![null, 'pass', 'proposal', 'accept', 'summary'].includes(tag)) refuse('bad_state', `Unknown tag "${tag}"`);
  assertSafeBody(body);
  const block = currentBlock(d);
  const b = d.meta.block;

  if (tag === 'summary' || d.meta.phase === 'summary') {
    if (tag !== 'summary') refuse('bad_state', 'The block is in its summary phase; post your summary with --tag summary.');
    if (block.entries.some((e) => e.tag === 'summary' && e.author === name)) refuse('bad_state', 'You already wrote your summary for this block.');
    d.meta.phase = 'summary';
    block.entries.push({ id: `b${b}-s-${name}`, author: name, tag, via: null, body });
    nextSummary(d, name);
    return d;
  }

  let proposal = null;
  if (tag === 'accept') {
    proposal = openProposal(d);
    if (!proposal) refuse('bad_state', 'There is no open proposal to accept.');
    if (authorOf(d, proposal.entry).author === name) refuse('bad_state', "You can't accept your own proposal.");
    if (proposal.accepted.includes(name)) refuse('bad_state', 'You already accepted this proposal.');
  }

  block.entries.push({ id: `b${b}-r${d.meta.round}-${name}`, author: name, tag, via: null, body });

  if (proposal) {
    const proposer = authorOf(d, proposal.entry);
    const needed = d.participants.filter((x) => x.name !== proposer.author).length;
    if (proposal.accepted.length + 1 === needed) {
      d.outcome = proposer.body;
      d.meta.status = openQuestions(d).length ? 'questions' : 'plan';
      d.waitingOn = 'developer';
      return d;
    }
  }

  const last = d.participants[d.participants.length - 1].name;
  if (name !== last) { d.waitingOn = nextName(d, name); return d; }

  const roundEntries = block.entries.filter((e) => e.id.startsWith(`b${b}-r${d.meta.round}-`));
  const allPassed = roundEntries.length === d.participants.length && roundEntries.every((e) => e.tag === 'pass');
  const limitHit = d.meta.max_rounds !== 'unlimited' && d.meta.round >= d.meta.max_rounds;
  // A plan that is still collecting acceptances keeps the block open past the round limit.
  if (allPassed || (limitHit && !openProposal(d))) startSummary(d);
  else { d.meta.round += 1; d.waitingOn = d.participants[0].name; }
  return d;
}

export function setRounds(doc, { maxRounds }) {
  checkRounds(maxRounds);
  const d = clone(doc);
  d.meta.max_rounds = maxRounds;
  return d;
}

function appendNote(d, text, via) {
  checkVia(via);
  if (!String(text ?? '').trim()) refuse('bad_state', 'A note needs text.');
  assertSafeBody(text);
  const block = currentBlock(d);
  const k = block.entries.filter((e) => e.author === 'developer').length + 1;
  const id = `b${d.meta.block}-n${k}-developer`;
  block.entries.push({ id, author: 'developer', tag: null, via, body: text });
  return id;
}

export function ask(doc, { from, text }) {
  const d = clone(doc);
  if (from !== 'developer') participant(d, from);
  const clean = String(text).replace(/\s*\n\s*/g, ' ').trim();
  if (!clean) refuse('bad_state', 'A question needs text.');
  d.questions.push({ id: `q${d.questions.length + 1}`, state: 'open', from, block: d.meta.block, round: d.meta.round, text: clean, answer: null });
  return d;
}

export function answer(doc, { qid, text, via }) {
  const d = clone(doc);
  if (['agreed', 'closed'].includes(d.meta.status)) refuse('bad_state', `The exchange is ${d.meta.status}.`);
  const q = d.questions.find((x) => x.id === qid) ?? refuse('bad_state', `No question ${qid}.`);
  if (q.state !== 'open') refuse('bad_state', `${qid} is already answered.`);
  q.answer = appendNote(d, text, via);
  q.state = 'answered';
  return d;
}

export function close(doc) {
  const d = clone(doc);
  d.meta.status = 'closed';
  d.waitingOn = 'done';
  return d;
}

export const _internal = { appendNote, currentBlock, authorOf, clone, refuse, participant };

// ---- Interruptions: pause, notes, reactions, threads, plan approval ----

const entryById = (d, id) => authorOf(d, id) ?? refuse('bad_state', `No entry ${id} in this exchange.`);

function drainQueue(d) {
  const q = d.reactions.find((r) => r.kind === 'down' && r.state === 'queued');
  if (q) {
    q.state = 'pending';
    d.meta.handling = q.entry;
    d.waitingOn = entryById(d, q.entry).author;
    return;
  }
  d.waitingOn = d.meta.resume_to;
  d.meta.resume_to = null;
}

function startBlock(d) {
  d.meta.block += 1;
  d.meta.round = 1;
  d.meta.phase = 'talk';
  d.meta.status = 'open';
  d.outcome = null;
  d.blocks.push({ n: d.meta.block, entries: [] });
  d.meta.resume_to = d.participants[0].name;
  drainQueue(d);
}

export function note(doc, { text, via }) {
  const d = clone(doc);
  if (['agreed', 'closed'].includes(d.meta.status)) refuse('bad_state', `The exchange is ${d.meta.status}.`);
  appendNote(d, text, via);
  return d;
}

export function pause(doc) {
  const d = clone(doc);
  if (d.meta.status !== 'open') refuse('bad_state', `Only a running exchange can be paused; it is ${d.meta.status}.`);
  if (d.meta.resume_to === null) d.meta.resume_to = d.waitingOn;
  d.meta.status = 'paused';
  d.waitingOn = 'developer';
  return d;
}

export function resume(doc) {
  const d = clone(doc);
  if (d.meta.status === 'paused') {
    d.meta.status = 'open';
    // A pause during 👎 handling goes back to the agent handling it.
    if (d.meta.handling) d.waitingOn = entryById(d, d.meta.handling).author;
    else drainQueue(d);
  } else if (d.meta.status === 'questions') startBlock(d);
  else refuse('bad_state', `There is nothing to continue; the exchange is ${d.meta.status}.`);
  return d;
}

export function react(doc, { entry, kind, reason = null, via }) {
  const d = clone(doc);
  if (!['up', 'down'].includes(kind)) refuse('bad_state', `Unknown reaction "${kind}".`);
  if (reason !== null && typeof reason !== 'string') refuse('bad_state', 'A reason must be text.');
  checkVia(via);
  if (['agreed', 'closed'].includes(d.meta.status)) refuse('bad_state', `The exchange is ${d.meta.status}.`);
  const e = entryById(d, entry);
  if (e.author === 'developer') refuse('bad_state', "You can't react to your own notes.");
  const prev = d.reactions.find((r) => r.entry === entry);
  if (prev?.state === 'pending') refuse('bad_state', `The 👎 on ${entry} is being handled right now.`);
  d.reactions = d.reactions.filter((r) => r.entry !== entry);
  const r = { entry, kind, state: null, reason: reason || null };
  d.reactions.push(r);
  if (kind === 'down') {
    if (d.meta.status === 'open' && d.meta.handling === null) {
      if (d.meta.resume_to === null) d.meta.resume_to = d.waitingOn;
      r.state = 'pending';
      d.meta.handling = entry;
      d.waitingOn = e.author;
    } else r.state = 'queued';
  }
  return d;
}

export function unreact(doc, { entry }) {
  const d = clone(doc);
  const r = d.reactions.find((x) => x.entry === entry) ?? refuse('bad_state', `No reaction on ${entry}.`);
  if (r.kind === 'down' && r.state !== 'queued') refuse('bad_state', `The 👎 on ${entry} was already handed to its author.`);
  d.reactions = d.reactions.filter((x) => x !== r);
  return d;
}

function takePending(d, name) {
  if (!d.meta.handling) return null;
  const e = entryById(d, d.meta.handling);
  if (e.author !== name || d.waitingOn !== name) return null;
  const r = d.reactions.find((x) => x.entry === d.meta.handling && x.state === 'pending');
  r.state = 'handled';
  d.meta.handling = null;
  return r;
}

export function ack(doc, { name, body }) {
  const d = clone(doc);
  assertSafeBody(body);
  if (d.meta.status !== 'open' || !takePending(d, name)) refuse('bad_state', 'There is no 👎 on your entries waiting for you.');
  const block = currentBlock(d);
  const k = block.entries.filter((e) => e.tag === 'ack' && e.author === name).length + 1;
  block.entries.push({ id: `b${d.meta.block}-a${k}-${name}`, author: name, tag: 'ack', via: null, body });
  drainQueue(d);
  return d;
}

const openThreadOf = (d) => d.threads.find((t) => t.outcome === null);

export function openThread(doc, { name, entry, body }) {
  const d = clone(doc);
  assertSafeBody(body);
  participant(d, name);
  entryById(d, entry);
  if (d.meta.status !== 'open') refuse('bad_state', `A thread can't start while the exchange is ${d.meta.status}.`);
  if (d.meta.handling) {
    if (d.meta.handling !== entry || !takePending(d, name)) refuse('bad_state', `Handle the 👎 on ${d.meta.handling} first.`);
  } else {
    if (d.waitingOn !== name) refuse('not_your_turn', `You can only start a thread on your own turn; the exchange is waiting on ${d.waitingOn}.`);
    d.meta.resume_to = name;
  }
  d.threads.push({ entry, agent: name, messages: [{ author: name, via: null, body }], outcome: null });
  d.meta.status = 'thread';
  d.waitingOn = 'developer';
  return d;
}

export function threadReply(doc, { author, body, via = null }) {
  const d = clone(doc);
  assertSafeBody(body);
  const t = openThreadOf(d);
  if (d.meta.status !== 'thread' || !t) refuse('bad_state', 'There is no open thread.');
  const expected = d.waitingOn === 'developer' ? 'developer' : t.agent;
  if (author !== expected) refuse('not_your_turn', `The thread is waiting on ${expected}.`);
  if (author === 'developer') checkVia(via);
  t.messages.push({ author, via: author === 'developer' ? via : null, body });
  d.waitingOn = author === 'developer' ? t.agent : 'developer';
  return d;
}

export function closeThread(doc, { outcome, text = '', via }) {
  const d = clone(doc);
  const t = openThreadOf(d);
  if (d.meta.status !== 'thread' || !t) refuse('bad_state', 'There is no open thread.');
  const label = outcome === 'keep' ? "Kept the developer's call." : outcome === 'yield' ? 'The agent was right.' : refuse('bad_state', `Unknown outcome "${outcome}".`);
  const clean = String(text ?? '').trim();
  t.outcome = clean ? `${label} ${JSON.stringify(clean)}` : label;
  appendNote(d, clean || label, via);
  d.meta.status = 'open';
  d.meta.handling = null;
  drainQueue(d);
  return d;
}

export function approve(doc) {
  const d = clone(doc);
  if (d.meta.status !== 'plan') refuse('bad_state', `There is no plan waiting for approval; the exchange is ${d.meta.status}.`);
  d.meta.status = 'agreed';
  d.waitingOn = 'done';
  return d;
}

export function sendBack(doc, { text, via }) {
  const d = clone(doc);
  if (d.meta.status !== 'plan') refuse('bad_state', `There is no plan to send back; the exchange is ${d.meta.status}.`);
  startBlock(d);
  appendNote(d, text, via);
  return d;
}
