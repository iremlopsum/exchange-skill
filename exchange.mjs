#!/usr/bin/env node
// Command-line entry point for /exchange. Agents and the page both change exchanges only
// through these commands, so every write is locked, version-checked and validated.
import { parseArgs } from 'node:util';
import { readFileSync, realpathSync } from 'node:fs';
import { ExchangeError, serialize } from './lib/file.mjs';
import { makeId, nameFor, createExchange, readExchange, mutate, listExchanges, findForRepo, findGathering, filePath, repoRoot } from './lib/store.mjs';
import * as S from './lib/state.mjs';
import { waitFor } from './lib/wait.mjs';

const PORT = Number(process.env.EXCHANGE_PORT || 4747);
const REFUSALS = new Set(['not_your_turn', 'stale', 'bad_state', 'bad_body', 'ambiguous']);

const OPTIONS = {
  title: { type: 'string' }, mode: { type: 'string' }, starter: { type: 'string' }, name: { type: 'string' },
  rounds: { type: 'string' }, max: { type: 'string' },
  body: { type: 'string' }, 'body-file': { type: 'string' }, dir: { type: 'string' }, as: { type: 'string' },
  from: { type: 'string' }, version: { type: 'string' }, tag: { type: 'string' }, text: { type: 'string' },
  qid: { type: 'string' }, via: { type: 'string' }, entry: { type: 'string' }, kind: { type: 'string' },
  reason: { type: 'string' }, timeout: { type: 'string' }, poll: { type: 'string' }, since: { type: 'string' },
  'dev-timeout': { type: 'string' }, after: { type: 'string' },
  json: { type: 'boolean' }, foreground: { type: 'boolean' },
};

const need = (v, flag) => v ?? (() => { throw new ExchangeError('bad_state', `Missing --${flag}`); })();
const rounds = (v) => (v === undefined ? undefined : v === 'unlimited' ? 'unlimited' : Number(v));

function body(o, { required = true } = {}) {
  if (o.body !== undefined) return o.body;
  if (o['body-file'] !== undefined) return readFileSync(o['body-file'] === '-' ? 0 : o['body-file'], 'utf8').replace(/\n+$/, '');
  if (required) throw new ExchangeError('bad_state', 'Missing --body or --body-file (use --body-file - to read stdin)');
  return '';
}

const abs = (p) => { try { return realpathSync(p); } catch { return p; } };

const version = (o) => Number(need(o.version, 'version'));
// Developer and agent text can come from --text or, to avoid shell quoting, --body-file (- for stdin).
function textOf(o, { required = true } = {}) {
  if (o.text !== undefined) return o.text;
  if (o['body-file'] !== undefined) return body(o);
  if (required) throw new ExchangeError('bad_state', 'Missing --text or --body-file');
  return '';
}
const change = (id, fn, o) => mutate(id, fn, o.version !== undefined ? { expectVersion: Number(o.version) } : {});

// Plain text for agents: the current state, then entries in file form. With after, only the
// entries after that id, so each turn reads what changed instead of the whole history.
function plain(doc, after) {
  const all = doc.blocks.flatMap((b) => b.entries);
  let entries = all;
  if (after !== undefined) {
    const i = all.findIndex((e) => e.id === after);
    if (i < 0) throw new ExchangeError('bad_state', `No entry ${after}; run show without --after to read everything.`);
    entries = all.slice(i + 1);
  }
  const out = [summary(doc), '', 'participants:'];
  const w = Math.max(...doc.participants.map((p) => p.name.length));
  doc.participants.forEach((p, i) => out.push(`${p.name.padEnd(w)}  ${p.path}${i === 0 ? '  (started it)' : ''}`));
  if (doc.reactions.length) {
    out.push('', 'reactions from the developer:');
    for (const r of doc.reactions) out.push(`${r.entry}: ${r.kind}${r.state ? ` ${r.state}` : ''}${r.reason ? ` "${r.reason}"` : ''}`);
  }
  const t = doc.threads.find((x) => x.outcome === null);
  if (t) {
    out.push('', `open thread on ${t.entry} with ${t.agent}:`);
    for (const m of t.messages) out.push(`[${m.author}] ${m.body}`);
  }
  out.push('', after === undefined ? 'entries:' : `entries after ${after}:`, '');
  const text = serialize({ ...doc, howItWorks: '', questions: [], reactions: [], threads: [], outcome: null, blocks: [{ n: 0, entries }] });
  const body = text.slice(text.indexOf('## Block 0\n\n') + 12, text.lastIndexOf('\nWaiting on:'));
  out.push(body.trim() || '(none)');
  if (doc.outcome) out.push('', 'plan:', doc.outcome);
  out.push('', `last entry: ${all.at(-1)?.id ?? 'none'}`);
  return out.join('\n');
}

function summary(doc) {
  const m = doc.meta;
  const lines = [
    `file: ${filePath(m.id)}`,
    `title: ${m.title}`,
    `mode: ${m.mode}  status: ${m.status}  waiting on: ${doc.waitingOn}`,
    `version: ${m.version}`,
    `block ${m.block}, round ${m.round} of ${m.max_rounds === 'unlimited' ? 'no limit' : m.max_rounds}, phase ${m.phase}`,
  ];
  for (const q of S.openQuestions(doc)) lines.push(`open question ${q.id} (${q.from}): ${q.text}`);
  const p = S.openProposal(doc);
  if (p) lines.push(`open proposal: ${p.entry}${p.accepted.length ? `, accepted by ${p.accepted.join(', ')}` : ''}`);
  if (m.handling) lines.push(`pending 👎: ${m.handling}`);
  return lines.join('\n');
}

async function startServer() {
  if (process.env.EXCHANGE_NO_SERVE) return;
  try {
    const { ensureServer } = await import('./lib/server.mjs');
    await ensureServer();
  } catch (e) {
    console.error(`page server not started: ${e.message}`);
  }
}

const commands = {
  async start(o, _id, extra) {
    if (extra.length) throw new ExchangeError('bad_state', `Unexpected argument "${extra[0]}". Other repos join on their own with /exchange --join.`);
    const starterPath = abs(repoRoot(o.starter ?? process.cwd()));
    const starter = { name: o.name ?? nameFor(starterPath, []), path: starterPath };
    const title = need(o.title, 'title');
    const doc = S.newDoc({ id: makeId({ starter: starter.name, title, now: new Date() }), title, mode: need(o.mode, 'mode'),
      starter, body: body(o), maxRounds: rounds(o.rounds) ?? 5 });
    const file = createExchange(doc);
    await startServer();
    console.log(`id: ${doc.meta.id}\nfile: ${file}\nurl: http://127.0.0.1:${PORT}/x/${doc.meta.id}\njoin: /exchange --join ${doc.meta.id}`);
  },
  find(o) {
    for (const r of listExchanges().filter((x) => x.error)) console.error(`can't read ${r.id}: ${r.error}`);
    const found = findForRepo(o.dir ?? process.cwd());
    console.log(found.length ? found.map((f) => `${f.doc.meta.id} ${f.name}`).join('\n') : 'none');
  },
  async join(o, id) {
    const root = abs(repoRoot(o.dir ?? process.cwd()));
    if (!id) {
      const mine = findForRepo(root);
      if (mine.length === 1) id = mine[0].doc.meta.id;
      else {
        const open = findGathering().filter((d) => !d.participants.some((p) => abs(p.path) === root));
        if (open.length === 1) id = open[0].meta.id;
        else if (open.length > 1 || mine.length > 1) {
          const ids = [...mine.map((m) => m.doc.meta.id), ...open.map((d) => d.meta.id)];
          throw new ExchangeError('ambiguous', `Several exchanges could be meant: ${ids.join(', ')}. Run /exchange --join <id>.`);
        } else throw new ExchangeError('not_found', 'No exchange is waiting for participants. Ask the developer for the join line.');
      }
    }
    const d = await mutate(id, (x) => {
      const existing = x.participants.find((p) => abs(p.path) === root);
      const name = existing ? existing.name : nameFor(o.name ?? root, x.participants.map((p) => p.name));
      return S.join(x, { name, path: root });
    });
    const me = d.participants.find((p) => abs(p.path) === root);
    console.log(`id: ${id}\nname: ${me.name}\nversion: ${d.meta.version}\nstatus: ${d.meta.status}\nparticipants: ${d.participants.map((p) => p.name).join(', ')}`);
  },
  async begin(o, id) { const d = await change(id, S.begin, o); console.log(`started. waiting on: ${d.waitingOn}`); },
  list() {
    const rows = listExchanges();
    console.log(rows.length ? rows.map((r) => (r.error ? `${r.id}  can't be read: ${r.error}` : `${r.id}  ${r.status}  waiting on ${r.waitingOn}  (${r.participants.join(', ')})`)).join('\n') : 'none');
  },
  show(o, id) {
    const doc = readExchange(id);
    console.log(o.json ? JSON.stringify({ file: filePath(id), doc }, null, 2) : plain(doc, o.after));
  },
  async post(o, id) {
    const tag = o.tag ?? null;
    const d = await mutate(id, (x) => S.post(x, { name: need(o.as, 'as'), body: body(o, { required: tag !== 'pass' }), tag }), { expectVersion: version(o) });
    console.log(`posted. waiting on: ${d.waitingOn}`);
  },
  async ask(o, id) { await change(id, (d) => S.ask(d, { from: need(o.from, 'from'), text: textOf(o) }), o); console.log('question added'); },
  async answer(o, id) { await change(id, (d) => S.answer(d, { qid: need(o.qid, 'qid'), text: textOf(o), via: need(o.via, 'via') }), o); console.log('answered'); },
  async note(o, id) { await change(id, (d) => S.note(d, { text: textOf(o), via: need(o.via, 'via') }), o); console.log('note saved'); },
  async pause(o, id) { await change(id, S.pause, o); console.log('paused'); },
  async continue(o, id) { const d = await change(id, S.resume, o); console.log(`continued. waiting on: ${d.waitingOn}`); },
  async rounds(o, id) { await change(id, (d) => S.setRounds(d, { maxRounds: rounds(need(o.max, 'max')) }), o); console.log('round limit set'); },
  async close(o, id) { await change(id, S.close, o); console.log('closed'); },
  async react(o, id) {
    await change(id, (d) => S.react(d, { entry: need(o.entry, 'entry'), kind: need(o.kind, 'kind'), reason: o.reason ?? null, via: need(o.via, 'via') }), o);
    console.log('reaction saved');
  },
  async unreact(o, id) { await change(id, (d) => S.unreact(d, { entry: need(o.entry, 'entry') }), o); console.log('reaction removed'); },
  async ack(o, id) { await mutate(id, (d) => S.ack(d, { name: need(o.as, 'as'), body: body(o) }), { expectVersion: version(o) }); console.log('acknowledged'); },
  async thread(o, id) {
    await mutate(id, (d) => S.openThread(d, { name: need(o.as, 'as'), entry: need(o.entry, 'entry'), body: body(o) }), { expectVersion: version(o) });
    console.log('thread opened; waiting on the developer');
  },
  async reply(o, id) {
    const author = need(o.as, 'as');
    await change(id, (d) => S.threadReply(d, { author, body: body(o), via: author === 'developer' ? need(o.via, 'via') : null }), o);
    console.log('replied');
  },
  async keep(o, id) { await change(id, (d) => S.closeThread(d, { outcome: 'keep', text: textOf(o, { required: false }), via: need(o.via, 'via') }), o); console.log('thread closed'); },
  async yield(o, id) { await change(id, (d) => S.closeThread(d, { outcome: 'yield', text: textOf(o, { required: false }), via: need(o.via, 'via') }), o); console.log('thread closed'); },
  async approve(o, id) { await change(id, S.approve, o); console.log('plan approved'); },
  async sendback(o, id) { await change(id, (d) => S.sendBack(d, { text: textOf(o), via: need(o.via, 'via') }), o); console.log('plan sent back'); },
  async wait(o, id) {
    const r = await waitFor(id, need(o.as, 'as'), { timeoutMs: Number(o.timeout ?? 1800) * 1000, devTimeoutMs: Number(o['dev-timeout'] ?? 7200) * 1000, pollMs: Number(o.poll ?? 2000), since: o.since === undefined ? undefined : Number(o.since) });
    console.log(r.result === 'turn' ? `turn ${r.expect}` : r.result === 'developer' ? `developer ${r.doc.meta.status}` : r.result);
    if (r.doc) console.log(`version: ${r.doc.meta.version}`);
  },
  async serve(o) {
    const { startServer: start, ensureServer } = await import('./lib/server.mjs');
    if (o.foreground) { await start({ port: PORT }); console.log(`serving http://127.0.0.1:${PORT}`); }
    else console.log(`server ${await ensureServer()} at http://127.0.0.1:${PORT}`);
  },
};

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!commands[cmd]) {
    console.error(`usage: exchange.mjs <${Object.keys(commands).join('|')}> [id] [options]`);
    process.exit(1);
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
  catch (e) { throw new ExchangeError('bad_state', `${e.message} Run without arguments to see the commands.`); }
  await commands[cmd](values, positionals[0], positionals);
}

main().catch((e) => {
  console.error(e instanceof ExchangeError ? `${e.code}: ${e.message}` : e.stack || String(e));
  process.exit(e instanceof ExchangeError && REFUSALS.has(e.code) ? 2 : 1);
});
