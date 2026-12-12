#!/usr/bin/env node
// Command-line entry point for /exchange. Agents and the page both change exchanges only
// through these commands, so every write is locked and validated.
import { parseArgs } from 'node:util';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ExchangeError } from './lib/file.mjs';
import { makeId, nameFor, createExchange, readExchange, mutate, listExchanges, findForRepo, findGathering, filePath, repoRoot, exchangesDir, attachmentsDir, saveAttachment, removeAttachments } from './lib/store.mjs';
import { migrateAll } from './lib/migrate.mjs';
import * as S from './lib/state.mjs';
import { waitFor, formatWait } from './lib/wait.mjs';
import { formatShow, formatMessages, formatProposal } from './lib/show.mjs';

const PORT = Number(process.env.EXCHANGE_PORT || 4747);
const REFUSALS = new Set(['bad_state', 'bad_body', 'ambiguous']);

const OPTIONS = {
  title: { type: 'string' }, mode: { type: 'string' }, starter: { type: 'string' }, name: { type: 'string' },
  body: { type: 'string' }, 'body-file': { type: 'string' }, text: { type: 'string' }, dir: { type: 'string' },
  as: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, tag: { type: 'string' },
  on: { type: 'string' }, entry: { type: 'string' }, qid: { type: 'string' }, via: { type: 'string' },
  kind: { type: 'string' }, reason: { type: 'string' }, since: { type: 'string' }, after: { type: 'string' },
  timeout: { type: 'string' }, poll: { type: 'string' }, debounce: { type: 'string' },
  // Agents still on the v4 instructions pass --version; accepting it lets them reach the rejoin message.
  version: { type: 'string' },
  attach: { type: 'string', multiple: true }, option: { type: 'string', multiple: true }, choice: { type: 'string' },
  json: { type: 'boolean' }, foreground: { type: 'boolean' },
};

const refuse = (msg) => { throw new ExchangeError('bad_state', msg); };
const need = (v, flag) => v ?? refuse(`Missing --${flag}`);
function count(v, flag) {
  const n = Number(v);
  if (v === '' || !Number.isInteger(n) || n < 0) refuse(`--${flag} must be a whole number, not "${v}"`);
  return n;
}
const since = (o) => count(o.since ?? refuse('Missing --since <version>: the version you last read, which show, post and wait print.'), 'since');
const ms = (o, flag, fallback) => (o[flag] === undefined ? fallback : count(o[flag], flag));
// --entry is the v4 name for the message a command is about.
const target = (o) => o.on ?? o.entry ?? refuse('Missing --on <message>');

// Text comes from --body, --text or, to avoid shell quoting, --body-file (- for stdin).
function text(o, { required = true } = {}) {
  if (o.body !== undefined) return o.body;
  if (o.text !== undefined) return o.text;
  if (o['body-file'] !== undefined) return readFileSync(o['body-file'] === '-' ? 0 : o['body-file'], 'utf8').replace(/\n+$/, '');
  if (required) refuse('Missing --body-file (use --body-file - to read stdin)');
  return '';
}

const abs = (p) => { try { return realpathSync(p); } catch { return p; } };

async function startServer() {
  if (process.env.EXCHANGE_NO_SERVE) return;
  try {
    const { ensureServer } = await import('./lib/server.mjs');
    await ensureServer();
  } catch (e) {
    console.error(`page server not started: ${e.message}`);
  }
}

// Without an id, join the open exchange this repo is already in (joined, left or marked
// rejoin), else the only one still gathering participants.
function pickToJoin(root) {
  const mine = findForRepo(root, { left: true }).map((f) => f.doc);
  const candidates = mine.length ? mine : findGathering();
  if (candidates.length === 1) return candidates[0].meta.id;
  if (candidates.length > 1) {
    throw new ExchangeError('ambiguous', `Several exchanges could be meant: ${candidates.map((d) => d.meta.id).join(', ')}. Run /exchange --join <id>.`);
  }
  throw new ExchangeError('not_found', 'No exchange is waiting for participants. Ask the developer for the join line.');
}

// Writes a message with the --attach images. Its id is known only inside the lock, so the
// files are copied there, and removed again if the write is refused.
async function withImages(o, id, author, write) {
  const saved = [];
  try {
    return await mutate(id, (x) => {
      const mid = S.nextMessageId(x, author);
      for (const [i, p] of (o.attach ?? []).entries()) saved.push(saveAttachment(id, mid, i + 1, p));
      return write(x, [...saved]);
    });
  } catch (e) {
    removeAttachments(id, saved);
    throw e;
  }
}

const status = (d) => `status: ${d.meta.status}\nversion: ${d.meta.version}`;

// What still waits on `name` when it joins, which no later wait would report: its pending 👎,
// proposals it must answer or that wait for the developer, and a developer reply in its open
// thread. Past approvals, closed threads and the status aren't waiting on anyone.
function waitingFor(d, name) {
  const openReply = (entry) => d.threads.some((t) => t.agent === name && t.entry === entry && t.outcome === null && t.messages.at(-1).author !== name);
  return S.changesFor(d, name, 0).filter((l) => {
    const [kind, ref] = l.split(' ');
    return ['handle-reaction', 'accept-or-counter', 'approve-wait'].includes(kind) || (kind === 'thread-reply' && openReply(ref));
  });
}

const commands = {
  async start(o) {
    const starterPath = abs(repoRoot(o.starter ?? process.cwd()));
    const starter = { name: o.name ?? nameFor(starterPath, []), path: starterPath };
    const title = need(o.title, 'title');
    const doc = S.newDoc({ id: makeId({ starter: starter.name, title, now: new Date() }), title, mode: need(o.mode, 'mode'), starter, body: text(o) });
    const file = createExchange(doc);
    await startServer();
    console.log(`id: ${doc.meta.id}\nfile: ${file}\nurl: http://127.0.0.1:${PORT}/x/${doc.meta.id}\nversion: ${doc.meta.version}\njoin: /exchange --join ${doc.meta.id}`);
  },
  find(o) {
    for (const r of listExchanges().filter((x) => x.error)) console.error(`can't read ${r.id}: ${r.error}`);
    const found = findForRepo(o.dir ?? process.cwd());
    console.log(found.length ? found.map((f) => `${f.doc.meta.id} ${f.name}${f.state === 'rejoin' ? ' (rejoin)' : ''}`).join('\n') : 'none');
  },
  async join(o, id) {
    const root = abs(repoRoot(o.dir ?? process.cwd()));
    id ??= pickToJoin(root);
    const d = await mutate(id, (x) => {
      // The same repo joining again keeps its name and stored path, so state.join recognizes it.
      const existing = x.participants.find((p) => abs(p.path) === root);
      if (existing) return S.join(x, { name: existing.name, path: existing.path });
      return S.join(x, { name: nameFor(o.name ?? root, x.participants.map((p) => p.name)), path: root });
    });
    const me = d.participants.find((p) => abs(p.path) === root);
    const waiting = waitingFor(d, me.name);
    console.log([`id: ${id}\nname: ${me.name}\n${status(d)}\nparticipants: ${d.participants.map((p) => p.name).join(', ')}`,
      ...(waiting.length ? ['', 'waiting for you:', ...waiting] : [])].join('\n'));
  },
  async leave(o, id) { await mutate(id, (d) => S.leave(d, { name: need(o.as, 'as') })); console.log('left'); },
  async remove(o, id) {
    const name = need(o.name, 'name');
    need(o.via, 'via');
    await mutate(id, (d) => S.remove(d, { name }));
    console.log(`removed ${name}`);
  },
  async begin(o, id) { console.log(`started\n${status(await mutate(id, S.begin))}`); },
  list() {
    const rows = listExchanges();
    console.log(rows.length ? rows.map((r) => (r.status === 'old' ? `${r.id}  old  ${r.error}`
      : r.error ? `${r.id}  can't be read: ${r.error}` : `${r.id}  ${r.status}  (${r.participants.join(', ')})`)).join('\n') : 'none');
  },
  show(o, id) {
    const doc = readExchange(id);
    console.log(o.json ? JSON.stringify({ file: filePath(id), doc }, null, 2) : formatShow(doc, { after: o.after, filePath: filePath(id), filesDir: attachmentsDir(id) }));
  },
  async post(o, id) {
    const name = need(o.as, 'as');
    const ref = o.on ?? o.entry ?? null;
    const tag = o.tag ?? (ref === null ? null : 're');
    const body = text(o, { required: false });
    let seen;
    const d = await withImages(o, id, name, (x, attachments) => {
      const next = S.post(x, { name, body, tag, ref, attachments });
      // Checked after S.post, so an agent on the v4 instructions (no --since) is told to rejoin.
      seen = since(o);
      return next;
    });
    const m = d.messages.at(-1);
    const { before, crossed } = S.contextFor(d, { name, since: seen, around: m.id });
    const filesDir = attachmentsDir(id);
    // An accept that completes a proposal doesn't wake the agent who accepted, so the output says where it stands.
    const row = d.proposals.find((p) => p.entry === (m.tag === 'proposal' ? m.id : m.ref));
    const proposal = ['proposal', 'accept', 'counter'].includes(m.tag) && row ? [formatProposal(row)] : [];
    // The agent's next wait starts after this post, so changes since --since that aren't messages
    // (a 👎, a thread reply, a proposal state) would never wake it; they're listed here instead.
    const also = S.changesFor(d, name, seen).filter((l) => !/^(new|mention) /.test(l));
    console.log([`posted: ${m.id}`, ...m.attachments.map((a) => `  attached: ${join(filesDir, a)}`), `version: ${d.meta.version}`, ...proposal,
      '', 'context (already seen):', '', formatMessages(before, filesDir),
      '', 'crossed with your message:', '', crossed.length ? formatMessages(crossed, filesDir) : '(nothing)',
      ...(also.length ? ['', 'also since you read:', ...also] : [])].join('\n'));
  },
  async ask(o, id) {
    const d = await mutate(id, (x) => S.ask(x, { from: need(o.from, 'from'), text: text(o), options: o.option ?? [] }));
    const q = d.questions.at(-1);
    console.log(`question ${q.id} added${q.options.length ? ` with options ${S.optionLetters(q.options.length)}` : ''}`);
  },
  async answer(o, id) {
    const choice = o.choice ?? null;
    // A picked option is an answer on its own; the developer's words are optional then.
    const t = text(o, { required: choice === null });
    await mutate(id, (d) => S.answer(d, { qid: need(o.qid, 'qid'), text: t, choice, via: need(o.via, 'via') }));
    console.log('answered');
  },
  async note(o, id) {
    const t = text(o, { required: !o.attach?.length });
    const via = need(o.via, 'via');
    await withImages(o, id, 'developer', (d, attachments) => S.note(d, { text: t, via, attachments }));
    console.log('note saved');
  },
  async pause(o, id) { console.log(status(await mutate(id, S.pause))); },
  async continue(o, id) { console.log(status(await mutate(id, S.resume))); },
  async close(o, id) { console.log(status(await mutate(id, S.close))); },
  async react(o, id) {
    await mutate(id, (d) => S.react(d, { entry: target(o), kind: need(o.kind, 'kind'), reason: o.reason ?? null, via: need(o.via, 'via') }));
    console.log('reaction saved');
  },
  async unreact(o, id) { await mutate(id, (d) => S.unreact(d, { entry: target(o) })); console.log('reaction removed'); },
  async ack(o, id) { await mutate(id, (d) => S.ack(d, { name: need(o.as, 'as'), entry: target(o), body: text(o) })); console.log('acknowledged'); },
  async thread(o, id) {
    await mutate(id, (d) => S.openThread(d, { name: need(o.as, 'as'), entry: target(o), body: text(o) }));
    console.log('thread opened; the developer will reply in it');
  },
  async reply(o, id) {
    const author = need(o.as, 'as');
    const via = author === 'developer' ? need(o.via, 'via') : null;
    await mutate(id, (d) => S.threadReply(d, { agent: o.to ?? null, author, body: text(o), via }));
    console.log('replied');
  },
  async keep(o, id) { await closeThread(o, id, 'keep'); },
  async yield(o, id) { await closeThread(o, id, 'yield'); },
  async approve(o, id) { await mutate(id, (d) => S.approve(d, { entry: target(o), via: need(o.via, 'via') })); console.log('proposal approved'); },
  async sendback(o, id) {
    await mutate(id, (d) => S.sendBack(d, { entry: target(o), text: text(o), via: need(o.via, 'via') }));
    console.log('proposal sent back');
  },
  async wait(o, id) {
    const opts = { since: since(o), timeoutMs: ms(o, 'timeout', 1_800_000), pollMs: ms(o, 'poll', 2000), debounceMs: ms(o, 'debounce', 3000) };
    console.log(formatWait(await waitFor(id, need(o.as, 'as'), opts)));
  },
  // Exits 1 when any file couldn't be migrated, after printing a line for every file.
  migrate() {
    const rows = migrateAll(exchangesDir());
    console.log(rows.length ? rows.map((r) => `${r.id}  ${r.result}${r.message ? `: ${r.message}` : ''}`).join('\n') : 'none');
    if (rows.some((r) => r.result === 'error')) process.exitCode = 1;
  },
  async serve(o) {
    const { startServer: start, ensureServer } = await import('./lib/server.mjs');
    if (o.foreground) { await start({ port: PORT }); console.log(`serving http://127.0.0.1:${PORT}`); }
    else console.log(`server ${await ensureServer()} at http://127.0.0.1:${PORT}`);
  },
};

async function closeThread(o, id, outcome) {
  await mutate(id, (d) => S.closeThread(d, { agent: need(o.to, 'to'), outcome, text: text(o, { required: false }), via: need(o.via, 'via') }));
  console.log('thread closed');
}

// How many positional arguments each command takes: none, an optional id, or a required id.
const NO_ID = new Set(['start', 'find', 'list', 'serve', 'migrate']);
const OPTIONAL_ID = new Set(['join']);

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!Object.hasOwn(commands, cmd)) {
    console.error(`usage: exchange.mjs <${Object.keys(commands).join('|')}> [id] [options]`);
    process.exit(2);
  }
  // parseArgs rejects "--body - item" as ambiguous; Markdown bodies often start with "-",
  // so string options always take the next argument as their value.
  const args = [];
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].startsWith('--') ? rest[i].slice(2) : null;
    if (name && OPTIONS[name]?.type === 'string' && i + 1 < rest.length) args.push(`--${name}=${rest[++i]}`);
    else args.push(rest[i]);
  }
  let values, positionals;
  try { ({ values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true })); }
  catch (e) { refuse(`${e.message} Run without arguments to see the commands.`); }
  const max = NO_ID.has(cmd) ? 0 : 1;
  if (positionals.length > max) {
    const hint = cmd === 'start' ? ' Other repos join on their own with /exchange --join.' : '';
    refuse(`Unexpected argument "${positionals[max]}".${hint}`);
  }
  if (max === 1 && !OPTIONAL_ID.has(cmd) && !positionals[0]) refuse(`Missing the exchange id: exchange.mjs ${cmd} <id>`);
  await commands[cmd](values, positionals[0]);
}

main().catch((e) => {
  console.error(e instanceof ExchangeError ? `${e.code}: ${e.message}` : e.stack || String(e));
  process.exit(e instanceof ExchangeError && REFUSALS.has(e.code) ? 2 : 1);
});
