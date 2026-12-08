import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as S from '../lib/state.mjs';
import { createExchange, mutate } from '../lib/store.mjs';
import { waitFor } from '../lib/wait.mjs';
import { cli } from './helpers/cli.mjs';

beforeEach(() => { process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-')); });
const seed = () => {
  let d = S.newDoc({ id: 't', title: 'T', mode: 'peer', starter: { name: 'bff', path: '/r/bff' }, body: 'Opening.' });
  d = S.begin(S.join(d, { name: 'web', path: '/r/web' }));
  d = S.post(d, { name: 'web', body: 'Web reply.' });
  createExchange(d);
};

test('show prints entries as plain text and ends with the last entry id', () => {
  seed();
  const out = cli(['show', 't']).out;
  assert.ok(!out.trimStart().startsWith('{'));
  assert.match(out, /^### b1-r1-bff\n\nOpening\.$/m);
  assert.match(out, /^web +\/r\/web$/m);
  assert.match(out.trimEnd(), /last entry: b1-r1-web$/);
});

test('show --after prints only newer entries plus the current state', async () => {
  seed();
  await mutate('t', (d) => S.note(d, { text: 'Keep it short.', via: 'page' }));
  const out = cli(['show', 't', '--after', 'b1-r1-web']).out;
  assert.ok(!out.includes('Opening.'));
  assert.ok(!out.includes('Web reply.'));
  assert.match(out, /Keep it short\./);
  assert.match(out, /waiting on: bff/);
  assert.match(out.trimEnd(), /last entry: b1-n1-developer$/);
});

test('show --after with an unknown entry exits 2', () => {
  seed();
  assert.equal(cli(['show', 't', '--after', 'b9-r9-x']).code, 2);
});

test('wait waits longer while the turn is with the developer', async () => {
  seed();
  await mutate('t', (d) => S.pause(d));
  const t0 = Date.now();
  const r = await waitFor('t', 'web', { timeoutMs: 200, devTimeoutMs: 900, pollMs: 50 });
  assert.equal(r.result, 'timeout');
  assert.ok(Date.now() - t0 >= 850, `returned after ${Date.now() - t0} ms`);
  await mutate('t', (d) => S.resume(d));
  const t1 = Date.now();
  await waitFor('t', 'web', { timeoutMs: 200, devTimeoutMs: 900, pollMs: 50 });
  assert.ok(Date.now() - t1 < 600);
});
