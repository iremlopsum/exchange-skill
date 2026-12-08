import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, serialize, assertSafeBody, ExchangeError } from '../lib/file.mjs';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('parse then serialize round-trips both fixtures byte for byte', () => {
  for (const n of ['peer3.md', 'library2.md']) assert.equal(serialize(parse(fx(n))), fx(n), n);
});

test('parse keeps participant turn order and roles', () => {
  const d = parse(fx('peer3.md'));
  assert.deepEqual(d.participants.map((p) => p.name), ['bff', 'web', 'images']);
  assert.ok(d.participants.every((p) => p.role === 'peer' && p.joined));
  const l = parse(fx('library2.md'));
  assert.deepEqual(l.participants.map((p) => [p.role, p.joined]), [['requester', true], ['library', false]]);
});

test('parse reads max_rounds unlimited as the string and 5 as a number', () => {
  assert.equal(parse(fx('peer3.md')).meta.max_rounds, 'unlimited');
  assert.equal(parse(fx('library2.md')).meta.max_rounds, 5);
});

test('parse reads entries, tags, via, questions, reactions and threads', () => {
  const d = parse(fx('peer3.md'));
  assert.equal(d.waitingOn, 'images');
  const e = d.blocks[0].entries;
  assert.equal(e.length, 9);
  assert.deepEqual(e[3], { id: 'b1-n1-developer', author: 'developer', tag: null, via: 'page', body: 'Yes, uploads can go straight to the bucket.' });
  assert.equal(e[5].tag, 'pass');
  assert.equal(e[5].body, '');
  assert.equal(d.questions[1].answer, 'b1-n1-developer');
  assert.equal(d.reactions[1].reason, 'Twelve hours is fine\nfor internal users.');
  assert.equal(d.reactions[1].state, 'handled');
  assert.equal(d.threads[0].agent, 'images');
  assert.equal(d.threads[0].messages[1].via, 'page');
  assert.equal(d.outcome, null);
  assert.equal(parse(fx('library2.md')).outcome, 'Draft outcome text.');
});

test('parse throws bad_file naming the path when the Waiting on line is missing', () => {
  const broken = fx('peer3.md').replace(/Waiting on: images\n$/, '');
  assert.throws(() => parse(broken, '/x/broken.md'), (e) => e instanceof ExchangeError && e.code === 'bad_file' && e.message.includes('/x/broken.md'));
});

test('parse throws bad_file on an unknown status or a participant named developer', () => {
  assert.throws(() => parse(fx('peer3.md').replace('status: open', 'status: weird')), { code: 'bad_file' });
  assert.throws(() => parse(fx('library2.md').replaceAll('kit', 'developer')), { code: 'bad_file' });
});

test('assertSafeBody rejects structural lines and accepts bold and mid-line hashes', () => {
  for (const b of ['ok\n### x', '## Outcome', '#### x', 'Waiting on: done']) assert.throws(() => assertSafeBody(b), { code: 'bad_body' });
  assertSafeBody('**bold**');
  assertSafeBody('a ### b');
});
