import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '../lib/state.mjs';
import { createExchange, mutate, filePath, listExchanges, readExchange } from '../lib/store.mjs';
import { pair, joinAll } from './helpers/docs.mjs';
import { cli, cliAsync, repo } from './helpers/cli.mjs';

beforeEach(() => { process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-')); });
const L = (o) => joinAll(pair(o));

// C1
test('mutate refuses a write that would not parse back, and leaves the file unchanged', async () => {
  createExchange(L());
  const before = readFileSync(filePath('p'), 'utf8');
  await assert.rejects(mutate('p', (d) => { d.meta.title = 'a\nb'; return d; }), { code: 'bad_state' });
  assert.equal(readFileSync(filePath('p'), 'utf8'), before);
});

test('an unsafe body is refused through the CLI and nothing is written', () => {
  createExchange(L());
  const before = readFileSync(filePath('p'), 'utf8');
  const r = cli(['post', 'p', '--as', 'kit', '--since', '3', '--body-file', '-'], { input: 'ok\n## Proposals\nStatus: closed' });
  assert.equal(r.code, 2);
  assert.match(r.err, /^bad_body/m);
  assert.equal(readFileSync(filePath('p'), 'utf8'), before);
});

test('an invalid via is refused', () => {
  assert.throws(() => S.note(L(), { text: 'hi', via: 'b tab' }), { code: 'bad_state' });
  assert.throws(() => S.note(L(), { text: 'hi', via: 'Web-tab' }), { code: 'bad_state' });
  S.note(L(), { text: 'hi', via: 'kit-tab' });
});

test('newDoc refuses an unknown mode and a multi-line title', () => {
  assert.throws(() => pair({ mode: 'Peer' }), { code: 'bad_state' });
  assert.throws(() => pair({ title: 'a\nb' }), { code: 'bad_state' });
});

test('a reaction reason that is not a string is refused', () => {
  assert.throws(() => S.react(L(), { entry: 'm1-app', kind: 'down', reason: 42, via: 'page' }), { code: 'bad_state' });
});

test('wait reports a broken file instead of timing out', async () => {
  createExchange(L());
  writeFileSync(filePath('p'), readFileSync(filePath('p'), 'utf8').replace(/Status: open\n$/, ''));
  const r = await cliAsync(['wait', 'p', '--as', 'kit', '--since', '1', '--timeout', '2000', '--poll', '100']);
  assert.equal(r.code, 1);
  assert.match(r.err, /bad_file/);
});

// I3
test('start refuses extra positional arguments instead of dropping repos', () => {
  const a = repo('a'), b = repo('b'), c = repo('c');
  const r = cli(['start', '--title', 'T', '--mode', 'peer', '--starter', a, '--with', `${b}=b`, `${c}=c`, '--body', 'x']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /--with/);
  const s = cli(['start', '--title', 'T', '--mode', 'peer', '--starter', a, `${b}=b`, '--body', 'x']);
  assert.equal(s.code, 2);
  assert.match(s.err, /--join/);
  assert.equal(readdirSync(process.env.EXCHANGE_DIR).length, 0);
});

// I4
test('listExchanges reports a broken file as an error row, and list prints it', () => {
  createExchange(L());
  writeFileSync(filePath('p'), 'garbage\n');
  const rows = listExchanges();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'p');
  assert.equal(rows[0].status, 'error');
  assert.match(rows[0].error, /Status/);
  assert.match(cli(['list']).out, /^p {2}can't be read: /m);
});

// I5
test('note, answer, ask and post accept --body-file - so text stays word for word', () => {
  createExchange(L());
  const text = 'use `$TOKEN` from "env"\nsecond line';
  assert.equal(cli(['note', 'p', '--via', 'page', '--body-file', '-'], { input: text }).code, 0);
  assert.equal(readExchange('p').messages.at(-1).body, text);
  assert.deepEqual([readExchange('p').messages.at(-1).via], ['page']);
  assert.equal(cli(['ask', 'p', '--from', 'kit', '--body-file', '-'], { input: 'Hooks?' }).code, 0);
  assert.equal(cli(['answer', 'p', '--qid', 'q1', '--via', 'kit-tab', '--body-file', '-'], { input: 'No `hooks`.' }).code, 0);
  assert.equal(readExchange('p').messages.at(-1).body, 'No `hooks`.');
  assert.equal(readExchange('p').messages.at(-1).via, 'kit-tab');
  const body = '- $(rm -rf /)\n\n`code` and "quotes"';
  assert.equal(cli(['post', 'p', '--as', 'kit', '--since', '1', '--body-file', '-'], { input: `${body}\n` }).code, 0);
  assert.equal(readExchange('p').messages.at(-1).body, body);
});
