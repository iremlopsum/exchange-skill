import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '../lib/state.mjs';
import { createExchange, mutate, filePath, listExchanges, readExchange } from '../lib/store.mjs';
import { expectation } from '../lib/wait.mjs';
import { peers, pair, joinAll } from './helpers/docs.mjs';
import { cli, cliAsync, repo } from './helpers/cli.mjs';

beforeEach(() => { process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-')); });
const L = (o) => joinAll(pair(o), S.join);
const P = () => joinAll(peers(), S.join);
const say = (d, name, tag = null, body = `${name} says`) => S.post(d, { name, body, tag });

// C1
test('mutate refuses a write that would not parse back, and leaves the file unchanged', async () => {
  createExchange(L());
  const before = readFileSync(filePath('p'), 'utf8');
  await assert.rejects(mutate('p', (d) => { d.meta.title = 'a\nb'; return d; }), { code: 'bad_state' });
  assert.equal(readFileSync(filePath('p'), 'utf8'), before);
});

test('an invalid via is refused', () => {
  assert.throws(() => S.note(L(), { text: 'hi', via: 'b tab' }), { code: 'bad_state' });
  assert.throws(() => S.note(L(), { text: 'hi', via: 'Web-tab' }), { code: 'bad_state' });
  S.note(L(), { text: 'hi', via: 'kit-tab' });
});

test('newDoc refuses an unknown mode, bad rounds and a multi-line title', () => {
  assert.throws(() => pair({ mode: 'Peer' }), { code: 'bad_state' });
  assert.throws(() => pair({ maxRounds: NaN }), { code: 'bad_state' });
  assert.throws(() => pair({ title: 'a\nb' }), { code: 'bad_state' });
});

test('a reaction reason that is not a string is refused', () => {
  assert.throws(() => S.react(L(), { entry: 'b1-r1-app', kind: 'down', reason: 42, via: 'page' }), { code: 'bad_state' });
});

test('wait reports a broken file instead of timing out', async () => {
  createExchange(L());
  writeFileSync(filePath('p'), readFileSync(filePath('p'), 'utf8').replace(/Waiting on: kit\n$/, ''));
  const r = await cliAsync(['wait', 'p', '--as', 'kit', '--timeout', '2', '--poll', '100']);
  assert.equal(r.code, 1);
  assert.match(r.err, /bad_file/);
});

// I1
test('a down queued while waiting on questions is handled when the next block starts', () => {
  let d = say(say(P(), 'web'), 'images');
  d = say(d, 'bff', 'summary'); d = say(d, 'web', 'summary'); d = say(d, 'images', 'summary');
  d = S.react(d, { entry: 'b1-r1-web', kind: 'down', reason: null, via: 'page' });
  assert.equal(d.reactions[0].state, 'queued');
  d = S.resume(d);
  assert.equal(d.waitingOn, 'web');
  assert.equal(d.reactions[0].state, 'pending');
  d = S.ack(d, { name: 'web', body: 'ok' });
  assert.equal(d.waitingOn, 'bff');
});

// I2
test('wait --since tells a waiting agent that the block ended', async () => {
  let d = say(L(), 'kit');
  for (let r = 2; r <= 5; r++) { d = say(d, 'app'); d = say(d, 'kit'); }
  createExchange(d);
  const v = readExchange('p').meta.version;
  await mutate('p', (x) => say(x, 'app', 'summary'));
  await mutate('p', (x) => say(x, 'kit', 'summary'));
  const r = await cliAsync(['wait', 'p', '--as', 'kit', '--since', String(v), '--timeout', '2', '--poll', '100']);
  assert.match(r.out, /^developer questions$/m);
  const later = await cliAsync(['wait', 'p', '--as', 'kit', '--since', String(readExchange('p').meta.version), '--timeout', '1', '--dev-timeout', '1', '--poll', '100']);
  assert.match(later.out, /^timeout$/m);
});

// I3
test('start refuses extra positional arguments instead of dropping repos', () => {
  const a = repo('a'), b = repo('b'), c = repo('c');
  const r = cli(['start', '--title', 'T', '--mode', 'peer', '--starter', a, '--with', `${b}=b`, `${c}=c`, '--body', 'x']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /--with/);
  assert.equal(readdirSync(process.env.EXCHANGE_DIR).length, 0);
});

// I4
test('listExchanges reports a broken file as an error row', () => {
  createExchange(L());
  writeFileSync(filePath('p'), 'garbage\n');
  const rows = listExchanges();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'p');
  assert.match(rows[0].error, /Waiting on/);
});

// I5
test('note, answer and ask accept --body-file - so developer text stays word for word', () => {
  createExchange(L());
  const text = 'use `$TOKEN` from "env"\nsecond line';
  assert.equal(cli(['note', 'p', '--via', 'page', '--body-file', '-'], { input: text }).code, 0);
  assert.equal(readExchange('p').blocks[0].entries.at(-1).body, text);
  assert.equal(cli(['ask', 'p', '--from', 'kit', '--body-file', '-'], { input: 'Hooks?' }).code, 0);
  assert.equal(cli(['answer', 'p', '--qid', 'q1', '--via', 'page', '--body-file', '-'], { input: 'No `hooks`.' }).code, 0);
  assert.equal(readExchange('p').blocks[0].entries.at(-1).body, 'No `hooks`.');
});

// I6 and proposer guidance
test('wait gives accept-or-counter to web when api-web proposes', () => {
  let d = S.begin(S.join(S.newDoc({ id: 'n', title: 'N', mode: 'peer', starter: { name: 'api-web', path: '/r/a' }, body: 'x' }), { name: 'web', path: '/r/w' }));
  d = say(d, 'web');
  d = say(d, 'api-web', 'proposal', 'PLAN');
  assert.equal(expectation(d, 'web'), `accept-or-counter b1-r2-api-web`);
});

test('a proposer whose plan is still open is told so, not told to reply', () => {
  let d = say(P(), 'web', 'proposal', 'PLAN');
  d = say(d, 'images', 'pass', '');
  d = say(d, 'bff', 'accept');
  assert.equal(d.meta.status, 'open');
  // images passed, so after round 2 starts web is up again with its own plan open
  d = say(d, 'web', 'pass', '');
  d = say(d, 'images', 'accept');
  assert.equal(d.meta.status, 'plan');
  let e = say(P(), 'web', 'proposal', 'PLAN');
  e = say(e, 'images', 'pass', ''); e = say(e, 'bff', 'pass', '');
  assert.equal(expectation(e, 'web'), 'proposal-pending b1-r1-web');
});

// re-graded minor 7b
test('a proposal in the last round can still be accepted before the block ends', () => {
  let d = say(L({ maxRounds: 1 }), 'kit', 'proposal', 'PLAN');
  assert.equal(d.meta.phase, 'talk');
  assert.equal(d.waitingOn, 'app');
  d = say(d, 'app', 'accept');
  assert.equal(d.meta.status, 'plan');
});
