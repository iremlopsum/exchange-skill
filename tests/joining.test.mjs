import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pjoin } from 'node:path';
import http from 'node:http';
import * as S from '../lib/state.mjs';
import { readExchange, createExchange, mutate } from '../lib/store.mjs';
import { startServer } from '../lib/server.mjs';
import { cli, repo } from './helpers/cli.mjs';

beforeEach(() => { process.env.EXCHANGE_DIR = mkdtempSync(pjoin(tmpdir(), 'exch-')); });
const G = '2026-12-08-bff-g';
const base = (mode = 'peer') => S.newDoc({ id: G, title: 'G', mode, starter: { name: 'bff', path: '/r/bff' }, body: 'opening' });

test('newDoc creates a gathering exchange with only the starter', () => {
  const d = base();
  assert.equal(d.meta.status, 'gathering');
  assert.deepEqual(d.participants.map((p) => p.name), ['bff']);
});

test("join appends participants in join order with the mode's role; joining again from the same path changes nothing", () => {
  let d = S.join(base('library'), { name: 'kit', path: '/r/kit' });
  d = S.join(d, { name: 'kvlite', path: '/r/kvlite' });
  assert.deepEqual(d.participants.map((p) => [p.name, p.role]), [['bff', 'requester'], ['kit', 'library'], ['kvlite', 'library']]);
  assert.deepEqual(S.join(d, { name: 'kit', path: '/r/kit' }), d);
  assert.throws(() => S.join(d, { name: 'kit', path: '/r/other' }), { code: 'bad_state' });
  assert.equal(S.join(base(), { name: 'web', path: '/r/web' }).participants[1].role, 'peer');
});

test('posting while gathering throws bad_state; begin needs two participants', () => {
  assert.throws(() => S.begin(base()), { code: 'bad_state' });
  const d = S.join(base(), { name: 'web', path: '/r/web' });
  assert.throws(() => S.post(d, { name: 'web', body: 'hi' }), { code: 'bad_state' });
  assert.equal(S.begin(d).meta.status, 'open');
});

const startCli = (starter, title = 'Cover images') => {
  const r = cli(['start', '--title', title, '--mode', 'peer', '--starter', starter, '--name', 'bff', '--body', 'Opening.']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^join: \/exchange --join \S+$/m);
  return /^id: (.+)$/m.exec(r.out)[1];
};

test('join without an id joins the only gathering exchange and registers its repo root from a subfolder', () => {
  const id = startCli(repo('shelf-bff'));
  const web = repo('shelf-web');
  const r = cli(['join', '--dir', pjoin(web, 'src')]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^id: ${id}$`, 'm'));
  assert.match(r.out, /^name: shelf-web$/m);
  const p = readExchange(id).participants[1];
  assert.equal(p.name, 'shelf-web');
  assert.ok(p.path.endsWith('/shelf-web'));
  assert.equal(cli(['join', '--dir', web]).code, 0);
  assert.equal(readExchange(id).participants.length, 2);
});

test('join without an id exits 2 and lists them when two exchanges are gathering', () => {
  const a = startCli(repo('shelf-bff'), 'One');
  const b = startCli(repo('other-bff'), 'Two');
  const r = cli(['join', '--dir', repo('shelf-web')]);
  assert.equal(r.code, 2);
  assert.ok(r.err.includes(a) && r.err.includes(b));
});

test('join without an id rejoins the exchange where this repo is marked rejoin, even with another gathering', async () => {
  const web = repo('shelf-web');
  const id = startCli(repo('shelf-bff'), 'One');
  assert.equal(cli(['join', id, '--dir', web]).code, 0);
  assert.equal(cli(['begin', id]).code, 0);
  await mutate(id, (d) => { d.participants[1].state = 'rejoin'; return d; });
  startCli(repo('other-bff'), 'Two');
  const r = cli(['join', '--dir', web]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^id: ${id}$`, 'm'));
  assert.match(r.out, /^name: shelf-web$/m);
  const d = readExchange(id);
  assert.equal(d.participants.length, 2);
  assert.equal(d.participants[1].state, 'joined');
});

test('join without an id from an already joined repo rejoins its own exchange, even with another gathering', () => {
  const web = repo('shelf-web');
  const id = startCli(repo('shelf-bff'), 'One');
  assert.equal(cli(['join', id, '--dir', web]).code, 0);
  startCli(repo('other-bff'), 'Two');
  const r = cli(['join', '--dir', web]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^id: ${id}$`, 'm'));
  assert.equal(readExchange(id).participants.length, 2);
});

test('join without an id brings back a participant that left', () => {
  const web = repo('shelf-web');
  const id = startCli(repo('shelf-bff'));
  assert.equal(cli(['join', id, '--dir', web]).code, 0);
  assert.equal(cli(['begin', id]).code, 0);
  assert.equal(cli(['leave', id, '--as', 'shelf-web']).code, 0);
  const r = cli(['join', '--dir', web]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^id: ${id}$`, 'm'));
  assert.equal(readExchange(id).participants[1].state, 'joined');
});

test('join without an id exits 2 and lists them when this repo must rejoin two exchanges', async () => {
  const web = repo('shelf-web');
  const ids = [startCli(repo('shelf-bff'), 'One'), startCli(repo('other-bff'), 'Two')];
  for (const id of ids) {
    assert.equal(cli(['join', id, '--dir', web]).code, 0);
    await mutate(id, (d) => { d.participants[1].state = 'rejoin'; return d; });
  }
  const r = cli(['join', '--dir', web]);
  assert.equal(r.code, 2);
  assert.ok(ids.every((id) => r.err.includes(id)), r.err);
});

test('join picks shelf-web-2 when shelf-web is taken', () => {
  const id = startCli(repo('shelf-bff'));
  cli(['join', id, '--dir', repo('shelf-web')]);
  const r = cli(['join', id, '--dir', repo('shelf-web')]);
  assert.match(r.out, /^name: shelf-web-2$/m);
});

test('POST begin starts the exchange', async () => {
  createExchange(S.join(base(), { name: 'web', path: '/r/web' }));
  const server = await startServer({ port: 0 });
  const port = server.address().port;
  const status = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/x/${G}/action`, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.end(JSON.stringify({ action: 'begin' }));
  });
  server.close();
  assert.equal(status, 200);
  assert.equal(readExchange(G).meta.status, 'open');
});
