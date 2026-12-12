import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, serialize, assertSafeBody, isV4, ExchangeError } from '../lib/file.mjs';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('v5 fixtures round-trip', () => {
  for (const n of ['peer3.md', 'library2.md']) assert.equal(serialize(parse(fx(n))), fx(n), n);
});

test('parse keeps participants, roles and states', () => {
  const d = parse(fx('peer3.md'));
  assert.deepEqual(d.participants.map((p) => p.name), ['bff', 'web', 'images']);
  assert.ok(d.participants.every((p) => p.role === 'peer' && p.state === 'joined'));
  const l = parse(fx('library2.md'));
  assert.deepEqual(l.participants.map((p) => [p.role, p.state]), [['requester', 'joined'], ['library', 'rejoin']]);
  assert.deepEqual(l.meta, { id: '2026-12-08-app-kit-server', title: 'kit on the server', mode: 'library', format: 5,
    status: 'paused', status_v: 9, version: 12, created: '2026-12-08T16:00:00.000Z' });
});

test('parse reads messages, questions, reactions, proposals and threads', () => {
  const d = parse(fx('peer3.md'));
  assert.equal(d.messages.length, 17);
  assert.deepEqual(d.messages[3], { id: 'm4-developer', n: 4, author: 'developer', tag: null, ref: null, via: 'page',
    at: '2026-12-08T17:03Z', v: 11, attachments: [], body: 'Yes, uploads can go straight to the bucket.' });
  assert.equal(d.messages[7].body, '');
  assert.deepEqual(d.questions[1], { id: 'q2', state: 'answered', from: 'web', after: 'm2-web', text: 'Can uploads skip bff?', options: [], answer: 'm4-developer', choice: null });
  assert.deepEqual(d.reactions[0], { entry: 'm2-web', kind: 'up', state: null, reason: null, v: 9 });
  assert.equal(d.reactions[1].reason, 'Twelve hours is fine\nfor internal users.');
  assert.equal(d.reactions[1].state, 'handled');
  assert.equal(d.reactions[2].state, 'pending');
  assert.deepEqual(d.proposals[0], { entry: 'm7-bff', state: 'approved', needs: ['web', 'images'], accepted: ['web', 'images'], by: 'm10-developer', v: 25 });
  assert.deepEqual(d.proposals[3], { entry: 'm16-bff', state: 'open', needs: ['web', 'images'], accepted: [], by: null, v: 36 });
  assert.equal(d.threads.length, 2);
  assert.equal(d.threads[0].agent, 'images');
  assert.equal(d.threads[0].v, 18);
  assert.match(d.threads[0].outcome, /^The agent was right/);
  assert.deepEqual(d.threads[0].messages[1], { author: 'developer', via: 'page', at: '2026-12-08T17:14Z', v: 17, body: 'Fair point.' });
  assert.equal(d.threads[1].outcome, null);
});

test('a question asked before any message says "after none"', () => {
  const text = fx('peer3.md').replace('q1 (images, after m3-images)', 'q1 (images, after none)');
  const d = parse(text);
  assert.equal(d.questions[0].after, null);
  assert.equal(serialize(d), text);
});

test('message heading carries tag, ref, via, time and version', () => {
  const text = fx('peer3.md').replace('### m5-images [later m4-developer] · 2026-12-08T17:04Z · v12',
    '### m5-images [later m4-developer] (via page) · 2026-12-10T09:33Z · v6');
  const { body, ...head } = parse(text).messages[4];
  assert.deepEqual(head, { id: 'm5-images', n: 5, author: 'images', tag: 'later', ref: 'm4-developer', via: 'page', at: '2026-12-10T09:33Z', v: 6, attachments: [] });
});

test('a tag that needs a ref without one fails', () => {
  const text = fx('peer3.md').replace('[accept m7-bff] · 2026-12-08T17:22Z', '[accept] · 2026-12-08T17:22Z');
  assert.throws(() => parse(text), { code: 'bad_file' });
  const proposal = fx('peer3.md').replace('[proposal] · 2026-12-08T17:20Z', '[proposal m6-web] · 2026-12-08T17:20Z');
  assert.throws(() => parse(proposal), { code: 'bad_file' });
});

test('an unknown tag fails', () => {
  const text = fx('peer3.md').replace('[accept m7-bff] · 2026-12-08T17:22Z', '[pass m7-bff] · 2026-12-08T17:22Z');
  assert.throws(() => parse(text), { code: 'bad_file' });
});

test('messages must be numbered in order and written by a participant or the developer', () => {
  assert.throws(() => parse(fx('peer3.md').replace('### m2-web ·', '### m3-web ·')), { code: 'bad_file' });
  assert.throws(() => parse(fx('peer3.md').replace('### m2-web ·', '### m2-stranger ·')), { code: 'bad_file' });
});

test('the Status line must match frontmatter status', () => {
  const text = fx('peer3.md').replace(/Status: open\n$/, 'Status: paused\n');
  assert.throws(() => parse(text, '/x/broken.md'), (e) => e instanceof ExchangeError && e.code === 'bad_file' && e.message.includes('/x/broken.md'));
});

test('parse throws bad_file when the Status line is missing', () => {
  assert.throws(() => parse(fx('peer3.md').replace(/Status: open\n$/, '')), { code: 'bad_file' });
});

test('parse throws bad_file on an unknown status, a bad participant state or a participant named developer', () => {
  assert.throws(() => parse(fx('peer3.md').replace('status: open', 'status: weird').replace('Status: open', 'Status: weird')), { code: 'bad_file' });
  assert.throws(() => parse(fx('peer3.md').replace('| peer | joined', '| peer | invited')), { code: 'bad_file' });
  assert.throws(() => parse(fx('library2.md').replaceAll('kit', 'developer')), { code: 'bad_file' });
});

test('parse refuses text it cannot place', () => {
  assert.throws(() => parse(fx('peer3.md').replace('- m2-web: up', '- m2-web: sideways')), { code: 'bad_file' });
  assert.throws(() => parse(fx('peer3.md').replace('- [open] m16-bff', '- [done] m16-bff')), { code: 'bad_file' });
  assert.throws(() => parse(fx('peer3.md').replace('accepted by — · v36', 'accepted by —')), { code: 'bad_file' });
  assert.throws(() => parse(fx('peer3.md').replace('## Proposals', '## Plans')), { code: 'bad_file' });
  assert.throws(() => parse(fx('peer3.md').replace('## Reactions', '## Proposals')), { code: 'bad_file' });
  assert.throws(() => parse(fx('peer3.md').replace('### m3-images ·', '### m3-images')), { code: 'bad_file' });
});

test('a v4 file is detected', () => {
  const v4 = fx('v4-peer3.md');
  assert.equal(isV4(v4), true);
  assert.equal(isV4(fx('v4-full.md')), true);
  assert.equal(isV4(fx('peer3.md')), false);
  assert.equal(isV4(fx('library2.md')), false);
  assert.throws(() => parse(v4), (e) => e instanceof ExchangeError && e.code === 'old_format'
    && e.message.endsWith('this exchange uses the old format. Ask the developer to run `node ~/.claude/skills/exchange/exchange.mjs migrate`.'));
});

test('assertSafeBody refuses structural lines and a line starting with Status:', () => {
  for (const b of ['ok\n### x', '## Outcome', '#### x', 'Status: open']) assert.throws(() => assertSafeBody(b), { code: 'bad_body' });
  assertSafeBody('**bold**');
  assertSafeBody('a ### b');
  assertSafeBody('The Status: line is a mirror');
});
