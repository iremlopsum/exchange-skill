import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '../lib/state.mjs';
import { parse, serialize } from '../lib/file.mjs';
import { formatShow } from '../lib/show.mjs';
import { readExchange } from '../lib/store.mjs';
import { peers, joinAll, write } from './helpers/docs.mjs';
import { cli, repo } from './helpers/cli.mjs';

const W = (fn) => (d, args) => write(fn, d, args);
const ask = W(S.ask), answer = W(S.answer);
const P = () => joinAll(peers());
const withOptions = () => ask(P(), { from: 'web', text: 'Hooks or polling?', options: ['Hooks', 'Polling\n  every minute (recommended)'] });

test('ask with options keeps them in order, one line each, and round-trips through the file', () => {
  const d = withOptions();
  assert.deepEqual(d.questions[0], { id: 'q1', state: 'open', from: 'web', after: 'm1-bff', text: 'Hooks or polling?',
    options: ['Hooks', 'Polling every minute (recommended)'], answer: null, choice: null });
  const text = serialize(d);
  assert.match(text, /^- \[open\] q1 \(web, after m1-bff\): Hooks or polling\?\n {2}- \(a\) Hooks\n {2}- \(b\) Polling every minute \(recommended\)$/m);
  assert.deepEqual(parse(text), d);
});

test('a question without options has an empty list and no choice', () => {
  const d = ask(P(), { from: 'web', text: 'Quota?' });
  assert.deepEqual([d.questions[0].options, d.questions[0].choice], [[], null]);
  assert.deepEqual(parse(serialize(d)), d);
});

test('ask refuses a single option, more than six, and an empty one', () => {
  const opts = (options) => () => ask(P(), { from: 'web', text: 'Which?', options });
  assert.throws(opts(['Only one']), { code: 'bad_body' });
  assert.throws(opts(['1', '2', '3', '4', '5', '6', '7']), { code: 'bad_body' });
  assert.throws(opts(['Hooks', '  ']), { code: 'bad_body' });
  assert.equal(ask(P(), { from: 'web', text: 'Which?', options: ['1', '2', '3', '4', '5', '6'] }).questions[0].options.length, 6);
});

test('answer with a choice records it and starts the note with the picked option', () => {
  const d = answer(withOptions(), { qid: 'q1', choice: 'b', text: 'Only  for **now**.', via: 'page' });
  const q = d.questions[0];
  assert.deepEqual([q.state, q.answer, q.choice], ['answered', 'm2-developer', 'b']);
  const m = d.messages.at(-1);
  assert.deepEqual([m.author, m.via, m.body], ['developer', 'page', 'Picked (b) for q1: Polling every minute (recommended)\n\nOnly  for **now**.']);
  const text = serialize(d);
  assert.match(text, /^- \[answered\] q1 \(web, after m1-bff\): Hooks or polling\? → m2-developer \(b\)$/m);
  assert.deepEqual(parse(text), d);
});

test('a choice needs no words of the developer', () => {
  const d = answer(withOptions(), { qid: 'q1', choice: 'a', text: '', via: 'web-tab' });
  assert.equal(d.messages.at(-1).body, 'Picked (a) for q1: Hooks');
});

test('a question with options can still be answered in words alone', () => {
  const d = answer(withOptions(), { qid: 'q1', text: 'Neither; use the queue.', via: 'page' });
  assert.deepEqual([d.questions[0].choice, d.messages.at(-1).body], [null, 'Neither; use the queue.']);
});

test('answer refuses a choice the question does not offer, and an answer with neither words nor choice', () => {
  assert.throws(() => answer(withOptions(), { qid: 'q1', choice: 'c', text: '', via: 'page' }), { code: 'bad_state', message: /q1 offers \(a\) and \(b\)/ });
  const plain = ask(P(), { from: 'web', text: 'Quota?' });
  assert.throws(() => answer(plain, { qid: 'q1', choice: 'a', text: '', via: 'page' }), { code: 'bad_state', message: /q1 has no options/ });
  assert.throws(() => answer(withOptions(), { qid: 'q1', text: ' ', via: 'page' }), { code: 'bad_body' });
});

test('parse refuses option lines out of order or before any question', () => {
  const text = serialize(withOptions());
  assert.throws(() => parse(text.replace('  - (b) Polling', '  - (c) Polling')), { code: 'bad_file' });
  assert.throws(() => parse(text.replace('- [open] q1 (web, after m1-bff): Hooks or polling?\n', '')), { code: 'bad_file' });
});

test('show lists the options under an open question', () => {
  const out = formatShow(withOptions(), { filePath: '/x.md' });
  assert.match(out, /^open question q1 \(web\): Hooks or polling\?\n {2}\(a\) Hooks\n {2}\(b\) Polling every minute \(recommended\)$/m);
});

test('the CLI asks with --option and answers with --choice', () => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  const api = repo('api'), web = repo('web');
  const id = /^id: (.+)$/m.exec(cli(['start', '--title', 'Q', '--mode', 'peer', '--starter', api, '--name', 'api', '--body', 'Hi.']).out)[1];
  cli(['join', id, '--dir', web, '--name', 'web']);
  cli(['begin', id]);
  const r = cli(['ask', id, '--from', 'web', '--option', 'Hooks', '--option', '- Polling', '--body-file', '-'], { input: 'Hooks or polling?' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), 'question q1 added with options (a) and (b)');
  const a = cli(['answer', id, '--qid', 'q1', '--choice', 'b', '--via', 'web-tab', '--body-file', '-'], { input: 'For now.' });
  assert.equal(a.code, 0, a.err);
  const d = readExchange(id);
  assert.deepEqual([d.questions[0].options, d.questions[0].choice], [['Hooks', '- Polling'], 'b']);
  assert.equal(d.messages.at(-1).body, 'Picked (b) for q1: - Polling\n\nFor now.');
});

test('the CLI answers with --choice alone, without --body-file', () => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  const api = repo('api'), web = repo('web');
  const id = /^id: (.+)$/m.exec(cli(['start', '--title', 'Q', '--mode', 'peer', '--starter', api, '--name', 'api', '--body', 'Hi.']).out)[1];
  cli(['join', id, '--dir', web, '--name', 'web']);
  cli(['ask', id, '--from', 'web', '--option', 'Hooks', '--option', 'Polling', '--body', 'Which?']);
  const r = cli(['answer', id, '--qid', 'q1', '--choice', 'a', '--via', 'page']);
  assert.equal(r.code, 0, r.err);
  assert.equal(readExchange(id).messages.at(-1).body, 'Picked (a) for q1: Hooks');
});
