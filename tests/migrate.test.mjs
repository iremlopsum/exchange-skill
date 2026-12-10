import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseV4 } from '../lib/file-v4.mjs';
import { readExchange } from '../lib/store.mjs';
import { migrateDoc, migrateAll } from '../lib/migrate.mjs';
import { cli, repo } from './helpers/cli.mjs';

const full = readFileSync(new URL('./fixtures/v4-full.md', import.meta.url), 'utf8');
const peer3 = readFileSync(new URL('./fixtures/v4-peer3.md', import.meta.url), 'utf8');
const ID = '2026-12-08-bff-cover-images';
const AT = '2026-12-08T16:42Z';

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'exch-')); process.env.EXCHANGE_DIR = dir; });

const seed = (text, id = ID) => writeFileSync(join(dir, `${id}.md`), text);
const asPlan = (text) => text.replace('status: agreed', 'status: plan').replace(/Waiting on: done\n$/, 'Waiting on: developer\n');
const byBody = (d, body) => d.messages.find((m) => m.body === body);

function migrated(text) {
  seed(text);
  assert.deepEqual(migrateAll(dir), [{ id: ID, result: 'migrated' }]);
  return readExchange(ID);
}

test('every reference in the migrated file points at an existing message', () => {
  const d = migrated(full);
  const ids = new Set(d.messages.map((m) => m.id));
  const refs = [
    ...d.messages.filter((m) => m.ref).map((m) => m.ref),
    ...d.reactions.map((r) => r.entry),
    ...d.questions.flatMap((q) => [q.after, q.answer]).filter(Boolean),
    ...d.threads.map((t) => t.entry),
    ...d.proposals.flatMap((p) => [p.entry, p.by]).filter(Boolean),
  ];
  assert.ok(refs.length >= 8);
  for (const r of refs) assert.ok(ids.has(r), `${r} is not a message`);

  // Each old id lands on the message that carries its text.
  const signed = byBody(d, 'Agreed, but keep it signed.');
  assert.deepEqual(d.reactions.find((r) => r.entry === signed.id), { entry: signed.id, kind: 'down', state: 'handled', reason: 'Say who signs the link.', v: 59 });
  const ack = byBody(d, 'bff signs the link.');
  assert.equal(ack.tag, 'ack');
  assert.equal(ack.ref, signed.id);
  const webhook = byBody(d, 'We send a webhook on every state change.');
  assert.equal(d.threads[0].entry, webhook.id);
  assert.equal(d.threads[0].outcome, 'The agent was right. "Batch them per minute."');
  assert.deepEqual(d.threads[0].messages.map((m) => [m.author, m.via, m.at, m.v]), [['images', null, AT, 59], ['developer', 'page', AT, 59]]);
  const q = d.questions[0];
  assert.equal(q.answer, byBody(d, 'No, only finished jobs count.').id);
  // q1 was asked in round 3 of block 1, the summary round, so before its answer.
  assert.equal(q.after, byBody(d, 'Summary: batched webhooks, signing by bff.').id);
});

test('passes are dropped and the order is kept', () => {
  const v4 = parseV4(full);
  const d = migrated(full);
  const kept = v4.blocks.flatMap((b) => b.entries).filter((e) => e.tag !== 'pass');
  assert.equal(d.messages.length, kept.length);
  assert.deepEqual(d.messages.map((m) => m.id), kept.map((e, i) => `m${i + 1}-${e.author}`));
  assert.deepEqual(d.messages.map((m) => m.body), kept.map((e) => e.body));
  assert.ok(d.messages.every((m) => m.at === AT && m.v === 59));
  // Summaries become plain messages; developer notes keep their source.
  assert.equal(byBody(d, 'Summary: signed links, batched webhooks.').tag, null);
  assert.equal(byBody(d, 'Batch them per minute.').via, 'page');
  assert.ok(!d.reactions.some((r) => !d.messages.some((m) => m.id === r.entry)));
});

test('an agreed exchange becomes closed with an approved proposal', () => {
  const d = migrated(full);
  assert.equal(d.meta.format, 5);
  assert.equal(d.meta.status, 'closed');
  assert.equal(d.meta.version, 59);
  assert.equal(d.meta.status_v, 59);
  const plan = d.messages.find((m) => m.tag === 'proposal');
  assert.equal(plan.author, 'bff');
  assert.deepEqual(d.proposals, [{ entry: plan.id, state: 'approved', needs: ['web', 'images'], accepted: ['web', 'images'], by: null, v: 59 }]);
  assert.deepEqual(d.messages.filter((m) => m.tag === 'accept').map((m) => [m.author, m.ref]), [['web', plan.id], ['images', plan.id]]);
  assert.deepEqual(d.participants.map((p) => p.state), ['joined', 'joined', 'joined']);
});

test('a plan waiting for approval becomes a waiting proposal in an open exchange', () => {
  const d = migrated(asPlan(full));
  assert.equal(d.meta.status, 'open');
  const plan = d.messages.find((m) => m.tag === 'proposal');
  assert.deepEqual(d.proposals, [{ entry: plan.id, state: 'waiting', needs: ['web', 'images'], accepted: ['web', 'images'], by: null, v: 59 }]);
});

test('participants of open exchanges are marked rejoin', () => {
  const d = migrated(peer3);
  assert.equal(d.meta.status, 'open');
  assert.deepEqual(d.participants.map((p) => p.state), ['rejoin', 'rejoin', 'rejoin']);
  // The proposal web accepted still waits for images.
  const plan = d.messages.find((m) => m.tag === 'proposal');
  assert.deepEqual(d.proposals, [{ entry: plan.id, state: 'open', needs: ['web', 'images'], accepted: ['web'], by: null, v: 42 }]);
  // q1 came in round 2, after the developer's note; q2 came before anything was written.
  assert.equal(d.questions[0].after, byBody(d, 'Yes, uploads can go straight to the bucket.').id);
  assert.equal(d.questions[1].after, null);
});

test('an invited participant becomes left and a queued 👎 becomes pending', () => {
  const text = peer3.replace('shelf-images | peer | joined', 'shelf-images | peer | invited').replace('down handled', 'down queued');
  const d = migrateDoc(parseV4(text));
  assert.deepEqual(d.participants.map((p) => p.state), ['rejoin', 'rejoin', 'left']);
  assert.equal(d.reactions[1].state, 'pending');
  assert.deepEqual(d.proposals[0].needs, ['web']);
});

test('a proposal answered with a reply is countered by that reply', () => {
  const text = peer3.replace('### b1-r3-web [accept]\n\nAccept.', '### b1-r3-web\n\nNot yet.');
  const d = migrateDoc(parseV4(text));
  const plan = d.messages.find((m) => m.tag === 'proposal');
  assert.deepEqual(d.proposals, [{ entry: plan.id, state: 'countered', needs: ['web', 'images'], accepted: [], by: byBody(d, 'Not yet.').id, v: 42 }]);
});

test('migrate twice: the second run reports already-v5 and leaves both files unchanged', () => {
  seed(full);
  assert.deepEqual(migrateAll(dir), [{ id: ID, result: 'migrated' }]);
  const v5 = readFileSync(join(dir, `${ID}.md`), 'utf8');
  assert.equal(readFileSync(join(dir, `${ID}.v4.md`), 'utf8'), full);
  // The kept .v4.md is skipped, not migrated again or reported.
  assert.deepEqual(migrateAll(dir), [{ id: ID, result: 'already-v5' }]);
  assert.equal(readFileSync(join(dir, `${ID}.md`), 'utf8'), v5);
  assert.equal(readFileSync(join(dir, `${ID}.v4.md`), 'utf8'), full);
  assert.deepEqual(readdirSync(dir).sort(), [`${ID}.md`, `${ID}.v4.md`]);
});

test('an existing .v4.md is never overwritten', () => {
  seed(full);
  writeFileSync(join(dir, `${ID}.v4.md`), 'kept\n');
  const r = cli(['migrate']);
  assert.equal(r.code, 1);
  assert.match(r.out, new RegExp(`^${ID}  error: .*${ID}\\.v4\\.md already exists`, 'm'));
  assert.equal(readFileSync(join(dir, `${ID}.md`), 'utf8'), full);
  assert.equal(readFileSync(join(dir, `${ID}.v4.md`), 'utf8'), 'kept\n');
});

test('a lock held by another command gives an error row and leaves the file and the lock alone', () => {
  seed(full);
  const lock = join(dir, `${ID}.md.lock`);
  mkdirSync(lock);
  const [row] = migrateAll(dir);
  assert.equal(row.result, 'error');
  assert.ok(row.message.includes(lock), row.message);
  assert.equal(readFileSync(join(dir, `${ID}.md`), 'utf8'), full);
  assert.ok(existsSync(lock));
  assert.ok(!existsSync(join(dir, `${ID}.v4.md`)));
});

test('a lock older than 30 s is broken and the file migrates', () => {
  seed(full);
  const lock = join(dir, `${ID}.md.lock`);
  mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  assert.deepEqual(migrateAll(dir), [{ id: ID, result: 'migrated' }]);
  assert.ok(!existsSync(lock));
  assert.equal(readExchange(ID).meta.format, 5);
});

test('a stale lock that cannot be removed gives an error row instead of a hang', () => {
  seed(full);
  const lock = join(dir, `${ID}.md.lock`);
  mkdirSync(lock);
  writeFileSync(join(lock, 'junk'), 'x');
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const [row] = migrateAll(dir);
  assert.equal(row.result, 'error');
  assert.ok(row.message.includes(lock), row.message);
  assert.equal(readFileSync(join(dir, `${ID}.md`), 'utf8'), full);
});

test('a failing v5 write after the backup leaves the original intact', () => {
  seed(full);
  // writeAtomic writes <file>.<pid>.tmp first; a folder in its place makes that write fail.
  mkdirSync(join(dir, `${ID}.md.${process.pid}.tmp`));
  const [row] = migrateAll(dir);
  assert.equal(row.result, 'error');
  assert.equal(readFileSync(join(dir, `${ID}.md`), 'utf8'), full);
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.v4.md')), []);
  assert.ok(!existsSync(join(dir, `${ID}.md.lock`)));
});

test('a file that is neither v5 nor valid v4 is reported as an error and left alone', () => {
  seed('---\nid: broken\n---\nWaiting on: nobody\n', 'broken');
  seed(full);
  const rows = migrateAll(dir);
  assert.deepEqual(rows.map((r) => [r.id, r.result]), [['2026-12-08-bff-cover-images', 'migrated'], ['broken', 'error']]);
  assert.equal(readFileSync(join(dir, 'broken.md'), 'utf8'), '---\nid: broken\n---\nWaiting on: nobody\n');
  assert.ok(!existsSync(join(dir, 'broken.v4.md')));
});

test('the CLI prints one line per file', () => {
  seed(full);
  const r = cli(['migrate']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `${ID}  migrated\n`);
  assert.equal(cli(['migrate']).out, `${ID}  already-v5\n`);
});

test('an agent on the v4 instructions is told to rejoin after migrate, and --join clears it', () => {
  const web = repo('shelf-web');
  seed(peer3.replace('/tmp/exchange-fixture/shelf-web', web));
  assert.equal(cli(['migrate']).code, 0);
  const post = cli(['post', ID, '--as', 'web', '--version', '42', '--body', 'v4 reply']);
  assert.equal(post.code, 1);
  assert.match(post.err, /^rejoin: .*\/exchange --join/m);
  const wait = cli(['wait', ID, '--as', 'web', '--since', '42', '--timeout', '0']);
  assert.equal(wait.code, 1);
  assert.match(wait.err, /^rejoin: /m);
  assert.equal(cli(['join', ID, '--dir', web]).code, 0);
  const again = cli(['post', ID, '--as', 'web', '--since', '43', '--body', 'Back, reading what I missed.']);
  assert.equal(again.code, 0, again.err);
});
