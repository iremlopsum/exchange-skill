import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, cliAsync, repo } from './helpers/cli.mjs';

const PLAN = '- bff: presigned URLs and /sign proxy\n- web: direct upload and GeoTIFF layer\n- images: POST /sign';
const show = (id) => JSON.parse(cli(['show', id, '--json']).out).doc;

async function agent(id, name) {
  for (;;) {
    const w = await cliAsync(['wait', id, '--as', name, '--timeout', '30', '--poll', '100']);
    const line = w.out.split('\n')[0];
    if (line === 'done') return;
    if (line === 'timeout') throw new Error(`${name} timed out`);
    const doc = show(id);
    const v = String(doc.meta.version);
    let args;
    if (line.startsWith('turn accept-or-counter')) args = ['--tag', 'accept', '--body', 'Accept.'];
    else if (name === 'bff' && doc.meta.round === 3) args = ['--tag', 'proposal', '--body', PLAN];
    else args = ['--body', `${name} in round ${doc.meta.round}`];
    const r = cli(['post', id, '--as', name, '--version', v, ...args]);
    assert.equal(r.code, 0, `${name}: ${r.err}`);
  }
}

async function developer(id) {
  for (let i = 0; i < 300; i++) {
    if (show(id).meta.status === 'plan') { assert.equal(cli(['approve', id]).code, 0); return; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('no plan reached the developer');
}

test('three scripted peers run two rounds, one proposes, the others accept, the developer approves', { timeout: 60_000 }, async () => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  const bff = repo('shelf-bff'), web = repo('shelf-web'), images = repo('shelf-images');
  const s = cli(['start', '--title', 'Cover images', '--mode', 'peer', '--starter', bff, '--name', 'bff', '--body', 'Opening.']);
  assert.equal(s.code, 0, s.err);
  const id = /^id: (.+)$/m.exec(s.out)[1];
  for (const [dir, n] of [[web, 'web'], [images, 'images']]) assert.equal(cli(['join', '--dir', dir, '--name', n]).code, 0);
  assert.equal(cli(['begin', id]).code, 0);
  await Promise.all([agent(id, 'bff'), agent(id, 'web'), agent(id, 'images'), developer(id)]);
  const d = show(id);
  assert.equal(d.meta.status, 'agreed');
  assert.equal(d.waitingOn, 'done');
  assert.equal(d.outcome, PLAN);
  assert.deepEqual(d.blocks[0].entries.map((e) => `${e.id}${e.tag ? `:${e.tag}` : ''}`),
    ['b1-r1-bff', 'b1-r1-web', 'b1-r1-images', 'b1-r2-bff', 'b1-r2-web', 'b1-r2-images', 'b1-r3-bff:proposal', 'b1-r3-web:accept', 'b1-r3-images:accept']);
});
