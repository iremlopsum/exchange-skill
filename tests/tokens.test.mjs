import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import * as S from '../lib/state.mjs';
import { createExchange, mutate, readExchange } from '../lib/store.mjs';
import { waitFor, formatWait } from '../lib/wait.mjs';
import { formatShow } from '../lib/show.mjs';
import { peers, joinAll, write, T } from './helpers/docs.mjs';

beforeEach(() => { process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-')); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (d, name, body = `${name} says`, extra = {}) => write(S.post, d, { name, body, ...extra });
const started = () => { const d = joinAll(peers()); createExchange(d); return d; };
const FAST = { pollMs: 20, debounceMs: 50 };

test('wait wakes on a message from someone else and prints new 1 and the version', async () => {
  const d = started();
  const since = d.meta.version;
  setTimeout(() => mutate(T, (x) => S.post(x, { name: 'web', body: 'Hello.' })), 100);
  const r = await waitFor(T, 'images', { since, ...FAST });
  assert.equal(r.result, 'changes');
  assert.deepEqual(r.lines, ['new 1']);
  assert.equal(r.doc.meta.version, since + 1);
  assert.equal(formatWait(r), `new 1\nversion: ${since + 1}`);
});

test('wait ignores the agent\'s own post', async () => {
  const d = started();
  setTimeout(() => mutate(T, (x) => S.post(x, { name: 'web', body: 'Mine.' })), 50);
  const r = await waitFor(T, 'web', { since: d.meta.version, timeoutMs: 300, ...FAST });
  assert.equal(r.result, 'timeout');
  assert.deepEqual(r.lines, []);
  assert.equal(formatWait(r), `timeout\nversion: ${d.meta.version + 1}`);
});

test('wait returns at once when something is already newer than since', async () => {
  const d = started();
  await mutate(T, (x) => S.post(x, { name: 'web', body: 'Early.' }));
  const t0 = Date.now();
  const r = await waitFor(T, 'images', { since: d.meta.version, timeoutMs: 5000, ...FAST });
  assert.deepEqual(r.lines, ['new 1']);
  assert.ok(Date.now() - t0 < 1000);
});

test('a burst of three posts wakes once with new 3', async () => {
  const d = started();
  const since = d.meta.version;
  const burst = (async () => {
    await sleep(50);
    for (const name of ['web', 'web', 'web']) {
      await mutate(T, (x) => S.post(x, { name, body: 'Part.' }));
      await sleep(50);
    }
  })();
  // The debounce is far longer than the 50 ms gaps, so a slow machine still sees one wake.
  const r = await waitFor(T, 'images', { since, pollMs: 20, debounceMs: 400, timeoutMs: 5000 });
  await burst;
  assert.deepEqual(r.lines, ['new 3']);
});

test('wait sees posts written by another process', async () => {
  const d = started();
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { mutate } from ${JSON.stringify(new URL('../lib/store.mjs', import.meta.url).href)};
     import * as S from ${JSON.stringify(new URL('../lib/state.mjs', import.meta.url).href)};
     await new Promise((r) => setTimeout(r, 150));
     await mutate('${T}', (x) => S.post(x, { name: 'web', body: 'From a child.' }));`], { env: process.env });
  try {
    const r = await waitFor(T, 'images', { since: d.meta.version, timeoutMs: 5000, ...FAST });
    assert.deepEqual(r.lines, ['new 1']);
  } finally { child.kill(); }
});

test('wait puts the most urgent change first', async () => {
  const d = started();
  await mutate(T, (x) => S.post(x, { name: 'web', body: 'Hi @images, thoughts?' }));
  await mutate(T, (x) => S.pause(x));
  const r = await waitFor(T, 'images', { since: d.meta.version, ...FAST });
  assert.deepEqual(r.lines, ['paused', 'mention m2-web', 'new 1']);
});

test('wait rejects with the rejoin message for a participant marked rejoin', async () => {
  const d = started();
  await mutate(T, (x) => { x.participants.find((p) => p.name === 'images').state = 'rejoin'; return x; });
  await assert.rejects(waitFor(T, 'images', { since: d.meta.version, ...FAST }),
    (e) => e.code === 'rejoin' && /\/exchange --join/.test(e.message));
});

test('wait returns left at once for a participant who was removed, before any other change', async () => {
  const d = started();
  await mutate(T, (x) => S.post(x, { name: 'web', body: 'Hi @images.' }));
  await mutate(T, (x) => S.remove(x, { name: 'images' }));
  const t0 = Date.now();
  const r = await waitFor(T, 'images', { since: d.meta.version, timeoutMs: 5000, ...FAST });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.result, 'left');
  assert.deepEqual(r.lines, ['left']);
  assert.equal(formatWait(r), `left\nversion: ${d.meta.version + 2}`);
});

test('a waiting agent wakes with left when the developer removes it', async () => {
  const d = started();
  setTimeout(() => mutate(T, (x) => S.remove(x, { name: 'images' })), 100);
  const r = await waitFor(T, 'images', { since: d.meta.version, timeoutMs: 5000, ...FAST });
  assert.deepEqual(r.lines, ['left']);
});

test('wait refuses a name that is not a participant', async () => {
  const d = started();
  await assert.rejects(waitFor(T, 'nobody', { since: d.meta.version, timeoutMs: 5000, ...FAST }),
    (e) => e.code === 'bad_state' && /"nobody" is not a participant/.test(e.message));
});

test('wait passes not_found through', async () => {
  await assert.rejects(waitFor('nope', 'web', { since: 1, ...FAST }), { code: 'not_found' });
});

// m1-bff opening, m2-web, m3-images, m4-web, m5-images, m6-web
const chat = () => {
  let d = joinAll(peers());
  for (const n of ['web', 'images', 'web', 'images', 'web']) d = say(d, n, `Line ${d.messages.length + 1}.`);
  return d;
};

test('show --after prints the 3 messages before as context, then the newer ones, and ends with last message', () => {
  const d = chat();
  const out = formatShow(d, { after: 'm4-web', filePath: '/x/t.md' });
  const i = out.indexOf('context (already seen):');
  const j = out.indexOf('new:');
  assert.ok(i > 0 && j > i);
  const context = out.slice(i, j);
  assert.match(context, /### m2-web/);
  assert.match(context, /### m3-images/);
  assert.match(context, /### m4-web/);
  assert.ok(!context.includes('### m1-bff'));
  const news = out.slice(j);
  assert.match(news, /### m5-images/);
  assert.match(news, /### m6-web/);
  assert.ok(!news.includes('### m4-web'));
  assert.match(out.trimEnd(), /last message: m6-web$/);
  assert.ok(out.startsWith('file: /x/t.md\ntitle: T\nmode: peer  status: open\nversion: '));
});

test('show --after the last message prints no new messages', () => {
  const out = formatShow(chat(), { after: 'm6-web', filePath: '/x/t.md' });
  assert.match(out, /new:\n\n\(none\)/);
  assert.match(out, /### m6-web/);
});

test('show without --after prints every message under messages', () => {
  const out = formatShow(chat(), { filePath: '/x/t.md' });
  assert.ok(!out.includes('context (already seen):'));
  assert.match(out, /messages:/);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.match(out, new RegExp(`### m${n}-`));
  assert.match(out, /### m1-bff · 2026-12-08T10:00Z · v1/);
  assert.match(out.trimEnd(), /last message: m6-web$/);
});

test('show with an unknown --after says to run show without it', () => {
  assert.throws(() => formatShow(chat(), { after: 'm99-x', filePath: '/x/t.md' }),
    (e) => e.code === 'bad_state' && /without --after/.test(e.message));
});

test('show lists participants with state and last message time, and open questions', () => {
  let d = chat();
  d = write(S.ask, d, { from: 'web', text: 'Which port?' });
  const out = formatShow(d, { filePath: '/x/t.md' });
  assert.match(out, /^participants:\n/m);
  assert.match(out, /^bff +\/r\/bff +joined +last message \d{4}-\d\d-\d\dT\d\d:\d\dZ$/m);
  assert.match(out, /^web +\/r\/web +joined +last message /m);
  assert.match(out, /^open question q1 \(web\): Which port\?$/m);
});

test('show says a participant has not posted yet', () => {
  const out = formatShow(joinAll(peers()), { filePath: '/x/t.md' });
  assert.match(out, /^images +\/r\/images +joined +no messages yet$/m);
});

test('show lists a waiting proposal and a pending 👎', () => {
  let d = joinAll(peers());
  d = say(d, 'web', 'Use cursors.', { tag: 'proposal' });
  d = say(d, 'images', 'Fine.', { tag: 'accept', ref: 'm2-web' });
  const open = formatShow(d, { filePath: '/x/t.md' });
  assert.match(open, /^proposal m2-web \[open\]: needs bff, images; accepted by images$/m);
  d = say(d, 'bff', 'Yes.', { tag: 'accept', ref: 'm2-web' });
  d = write(S.react, d, { entry: 'm3-images', kind: 'down', reason: 'Too vague', via: 'page' });
  const out = formatShow(d, { filePath: '/x/t.md' });
  assert.match(out, /^proposal m2-web \[waiting\]: needs bff, images; accepted by images, bff$/m);
  assert.match(out, /^pending 👎: m3-images "Too vague"$/m);
  // Approved proposals are done and no longer listed.
  d = write(S.approve, d, { entry: 'm2-web', via: 'page' });
  assert.ok(!formatShow(d, { filePath: '/x/t.md' }).includes('proposal m2-web'));
});

test('show lists every open thread with its messages', () => {
  let d = chat();
  d = write(S.openThread, d, { name: 'web', entry: 'm3-images', body: 'I disagree.' });
  d = write(S.threadReply, d, { author: 'developer', agent: 'web', body: 'Explain.', via: 'page' });
  d = write(S.openThread, d, { name: 'images', entry: 'm2-web', body: 'Also me.' });
  const out = formatShow(d, { filePath: '/x/t.md' });
  assert.match(out, /open threads:/);
  assert.match(out, /## Thread m3-images \(web\)/);
  assert.match(out, /#### web · .*\n\nI disagree\./);
  assert.match(out, /#### developer \(via page\) · .*\n\nExplain\./);
  assert.match(out, /## Thread m2-web \(images\)/);
  d = write(S.closeThread, d, { agent: 'web', outcome: 'keep', via: 'page' });
  assert.ok(!formatShow(d, { filePath: '/x/t.md' }).includes('## Thread m3-images'));
});

test('show of a file read from disk matches the in-memory doc', () => {
  const d = started();
  const out = formatShow(readExchange(T), { filePath: '/x/t.md' });
  assert.match(out, new RegExp(`version: ${d.meta.version}`));
});
