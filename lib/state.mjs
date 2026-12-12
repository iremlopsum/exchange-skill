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
function checkVia(via) {
  if (via == null || via === '') refuse('bad_state', 'The source is missing; use page or <name>-tab.');
  if (!VIA_RE.test(via)) refuse('bad_state', `"${via}" is not a valid source; use page or <name>-tab.`);
}
const checkName = (n) => { if (!NAME_RE.test(n) || n === 'developer') refuse('bad_state', `"${n}" is not a valid participant name`); };
const participant = (d, name) => d.participants.find((p) => p.name === name) ?? refuse('bad_state', `"${name}" is not a participant in this exchange`);
const messageById = (d, id) => d.messages.find((m) => m.id === id);
const notClosed = (d) => { if (d.meta.status === 'closed') refuse('bad_state', 'The exchange is closed.'); };
const needText = (text, what) => {
  if (!String(text ?? '').trim()) refuse('bad_body', `${what} needs text.`);
  assertSafeBody(text);
};
const proposalRow = (d, id) => d.proposals.find((p) => p.entry === id) ?? refuse('bad_state', `${id} is not a proposal.`);
const openThreadOf = (d, agent) => d.threads.find((t) => t.agent === agent && t.outcome === null);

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

// The id the next message by `author` gets; the CLI and server name image files after it.
export const nextMessageId = (doc, author) => `m${doc.messages.length + 1}-${author}`;

function appendMessage(d, { author, body, tag = null, ref = null, via = null, attachments = [], now }) {
  const n = d.messages.length + 1;
  const m = { id: nextMessageId(d, author), n, author, tag, ref, via, at: stamp(now), v: nextV(d), attachments, body };
  d.messages.push(m);
  return m;
}

function appendNote(d, text, via, now, attachments = []) {
  checkVia(via);
  // A note may be just a picture.
  if (attachments.length) assertSafeBody(text);
  else needText(text, 'A note');
  return appendMessage(d, { author: 'developer', body: text, via, attachments, now }).id;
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
  notClosed(d);
  const p = participant(d, name);
  if (p.state === 'left') refuse('bad_state', `${name} already left this exchange.`);
  p.state = 'left';
  // Only those who haven't left since a proposal was posted are needed, so a rejoin doesn't count.
  for (const row of d.proposals) {
    if (row.state !== 'open' || !row.needs.includes(name)) continue;
    row.needs = row.needs.filter((n) => n !== name);
    row.v = nextV(d);
  }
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

export function post(doc, { name, body = '', tag = null, ref = null, attachments = [], now = new Date() }) {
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
  // A plain message may be just a picture; a proposal or counter is a plan, so it needs words.
  const empty = !String(body).trim() && !(tag === null && attachments.length);
  if ([null, 'proposal', 'counter'].includes(tag) && empty) refuse('bad_body', `A ${tag ?? 'message'} needs text.`);
  assertSafeBody(body);
  const p = tag === 'accept' || tag === 'counter' ? answerableProposal(d, ref, name, tag) : null;
  const m = appendMessage(d, { author: name, body, tag, ref, attachments, now });
  if (tag === 'proposal') {
    const needs = d.participants.filter((x) => x.name !== name && x.state !== 'left').map((x) => x.name);
    d.proposals.push({ entry: m.id, state: 'open', needs, accepted: [], by: null, v: m.v });
  } else if (tag === 'accept') {
    p.accepted.push(name);
    p.v = m.v;
  } else if (tag === 'counter') {
    Object.assign(p, { state: 'countered', by: m.id, v: m.v });
  }
  settleProposals(d);
  return d;
}

function answerableProposal(d, ref, name, tag) {
  const p = proposalRow(d, ref);
  if (messageById(d, ref).author === name) refuse('bad_state', `You can't ${tag} your own proposal; post a new proposal instead.`);
  // Countering a waiting proposal is still useful input; accepting one changes nothing.
  const ok = tag === 'accept' ? ['open'] : ['open', 'waiting'];
  if (!ok.includes(p.state)) refuse('bad_state', `${ref} is ${p.state}, so it can't be ${tag}ed.`);
  if (tag === 'accept' && p.accepted.includes(name)) refuse('bad_state', `You already accepted ${ref}.`);
  return p;
}

// Every write that can complete a proposal (an accept, a leave, a remove) goes through here.
// A leave has already dropped the leaver from `needs`.
export function settleProposals(d) {
  for (const p of d.proposals) {
    if (p.state !== 'open') continue;
    if (p.needs.every((n) => p.accepted.includes(n))) {
      p.state = 'waiting';
      p.v = nextV(d);
    }
  }
  return d;
}

function decide(doc, { entry, via, now }, tag, body) {
  const d = clone(doc);
  notClosed(d);
  checkVia(via);
  const p = proposalRow(d, entry);
  if (!['open', 'waiting'].includes(p.state)) refuse('bad_state', `${entry} is already ${p.state}.`);
  const m = appendMessage(d, { author: 'developer', body, tag, ref: entry, via, now });
  Object.assign(p, { state: tag === 'approve' ? 'approved' : 'sent-back', by: m.id, v: m.v });
  return d;
}

// The developer can decide before every acceptance is in; the exchange stays open either way.
export const approve = (doc, { entry, via, now = new Date() }) => decide(doc, { entry, via, now }, 'approve', '');

export function sendBack(doc, { entry, text, via, now = new Date() }) {
  needText(text, 'Sending back a proposal');
  return decide(doc, { entry, via, now }, 'send-back', text);
}

export function react(doc, { entry, kind, reason = null, via }) {
  const d = clone(doc);
  notClosed(d);
  checkVia(via);
  if (!['up', 'down'].includes(kind)) refuse('bad_state', `Unknown reaction "${kind}".`);
  if (reason !== null && typeof reason !== 'string') refuse('bad_state', 'A reason must be text.');
  const m = messageById(d, entry) ?? refuse('bad_state', `No message ${entry} in this exchange.`);
  if (m.author === 'developer') refuse('bad_state', "You can't react to your own notes.");
  // A new reaction replaces the old one, even a handled 👎: the developer can change their mind.
  const prev = d.reactions.find((r) => r.entry === entry);
  const r = { entry, kind, state: kind === 'down' ? 'pending' : null, reason: reason || null, v: nextV(d) };
  if (prev) d.reactions[d.reactions.indexOf(prev)] = r;
  else d.reactions.push(r);
  return d;
}

export function unreact(doc, { entry }) {
  const d = clone(doc);
  notClosed(d);
  const r = d.reactions.find((x) => x.entry === entry) ?? refuse('bad_state', `No reaction on ${entry}.`);
  if (r.state === 'handled') refuse('bad_state', `The 👎 on ${entry} was already handled.`);
  d.reactions = d.reactions.filter((x) => x !== r);
  return d;
}

// The 👎 on `entry` that `name` still has to answer, if any.
const pendingDown = (d, entry, name) =>
  d.reactions.find((r) => r.entry === entry && r.kind === 'down' && r.state === 'pending' && messageById(d, entry)?.author === name);

function markHandled(d, r) {
  if (!r) return;
  r.state = 'handled';
  r.v = nextV(d);
}

export function ack(doc, { name, entry, body, now = new Date() }) {
  const d = clone(doc);
  activeParticipant(d, name);
  if (d.meta.status !== 'open') refuse('bad_state', `The exchange is ${d.meta.status}, so nobody can post right now.`);
  const r = pendingDown(d, entry, name) ?? refuse('bad_state', `There is no 👎 on ${entry} waiting for you.`);
  needText(body, 'An ack');
  appendMessage(d, { author: name, body, tag: 'ack', ref: entry, now });
  markHandled(d, r);
  return d;
}

// Threads run beside the conversation: they don't pause it, and each agent has at most one open.
export function openThread(doc, { name, entry, body, now = new Date() }) {
  const d = clone(doc);
  activeParticipant(d, name);
  if (d.meta.status !== 'open') refuse('bad_state', `A thread can't start while the exchange is ${d.meta.status}.`);
  if (!messageById(d, entry)) refuse('bad_state', `No message ${entry} in this exchange.`);
  if (openThreadOf(d, name)) refuse('bad_state', `You already have an open thread on ${openThreadOf(d, name).entry}; wait until the developer closes it.`);
  needText(body, 'A thread');
  const v = nextV(d);
  d.threads.push({ entry, agent: name, outcome: null, v, messages: [{ author: name, via: null, at: stamp(now), v, body }] });
  // Opening a thread is how the author disagrees with a 👎, so the 👎 counts as answered.
  markHandled(d, pendingDown(d, entry, name));
  return d;
}

export function threadReply(doc, { agent = null, author, body, via = null, now = new Date() }) {
  const d = clone(doc);
  notClosed(d);
  let t;
  if (author === 'developer') {
    checkVia(via);
    if (!agent) refuse('bad_state', "Say which agent's thread to reply in.");
    t = openThreadOf(d, agent) ?? refuse('bad_state', `${agent} has no open thread.`);
  } else {
    activeParticipant(d, author);
    if (agent && agent !== author) refuse('bad_state', `You can only reply in your own thread, not ${agent}'s.`);
    t = openThreadOf(d, author) ?? refuse('bad_state', 'You have no open thread.');
  }
  needText(body, 'A thread reply');
  t.v = nextV(d);
  t.messages.push({ author, via: author === 'developer' ? via : null, at: stamp(now), v: t.v, body });
  return d;
}

const OUTCOMES = { keep: "Kept the developer's call.", yield: 'The agent was right.' };

export function closeThread(doc, { agent, outcome, text = '', via, now = new Date() }) {
  const d = clone(doc);
  notClosed(d);
  checkVia(via);
  const label = OUTCOMES[outcome] ?? refuse('bad_state', `Unknown outcome "${outcome}"; use keep or yield.`);
  const t = openThreadOf(d, agent) ?? refuse('bad_state', `${agent} has no open thread.`);
  // The developer's words are kept as typed, after the label that says which way it went.
  const words = String(text ?? '').trim() ? text : '';
  appendNote(d, words ? `${label}\n\n${words}` : label, via, now);
  t.outcome = words ? `${label} ${JSON.stringify(words)}` : label;
  t.v = nextV(d);
  markHandled(d, pendingDown(d, t.entry, agent));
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

export function note(doc, { text, via, attachments = [], now = new Date() }) {
  const d = clone(doc);
  notClosed(d);
  appendNote(d, text, via, now, attachments);
  return d;
}

const oneLine = (s) => String(s ?? '').replace(/\s*\n\s*/g, ' ').trim();
// "(a), (b) and (c)" for a question with three options.
export const optionLetters = (n) => {
  const xs = Array.from({ length: n }, (_, i) => `(${String.fromCharCode(97 + i)})`);
  return `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
};
const MAX_OPTIONS = 6;

// Options are optional; with them the developer picks one by letter instead of writing an
// answer an agent has to interpret.
export function ask(doc, { from, text, options = [] }) {
  const d = clone(doc);
  notClosed(d);
  if (from !== 'developer') activeParticipant(d, from);
  const clean = oneLine(text);
  if (!clean) refuse('bad_body', 'A question needs text.');
  const opts = options.map(oneLine);
  if (opts.length === 1 || opts.length > MAX_OPTIONS) refuse('bad_body', `A question takes 2 to ${MAX_OPTIONS} options, or none.`);
  if (opts.some((o) => !o)) refuse('bad_body', 'An option needs text.');
  d.questions.push({ id: `q${d.questions.length + 1}`, state: 'open', from, after: lastMessage(d), text: clean, options: opts, answer: null, choice: null });
  return d;
}

export function answer(doc, { qid, text, choice = null, via, now = new Date() }) {
  const d = clone(doc);
  notClosed(d);
  const q = d.questions.find((x) => x.id === qid) ?? refuse('bad_state', `No question ${qid}.`);
  if (q.state !== 'open') refuse('bad_state', `${qid} is already answered.`);
  let body = text;
  if (choice !== null) {
    if (!q.options.length) refuse('bad_state', `${qid} has no options; answer it in words.`);
    const i = /^[a-f]$/.test(choice) ? choice.charCodeAt(0) - 97 : -1;
    if (i < 0 || i >= q.options.length) refuse('bad_state', `${qid} offers ${optionLetters(q.options.length)}; "${choice}" isn't one of them.`);
    // The script writes which option was picked; the developer's own words follow unchanged.
    const words = String(text ?? '').trim() ? text : '';
    body = `Picked (${choice}) for ${qid}: ${q.options[i]}${words ? `\n\n${words}` : ''}`;
  }
  q.answer = appendNote(d, body, via, now);
  q.state = 'answered';
  q.choice = choice;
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
  // The row's version says when it turned waiting: on a post (not news to its author),
  // or on a leave or remove, which write no message.
  for (const p of doc.proposals) {
    if (p.state !== 'waiting' || !after(p.v)) continue;
    if (doc.messages.find((m) => m.v === p.v)?.author !== name) out.push(`approve-wait ${p.entry}`);
  }
  for (const p of doc.proposals) {
    if (p.state === 'open' && p.needs.includes(name) && !p.accepted.includes(name) && after(vOf(p.entry))) out.push(`accept-or-counter ${p.entry}`);
  }
  if (fromOthers.length) out.push(`new ${fromOthers.length}`);
  return out;
}
