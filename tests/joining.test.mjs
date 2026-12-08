import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pjoin } from 'node:path';
import http from 'node:http';
import * as S from '../lib/state.mjs';
import { readExchange, createExchange } from '../lib/store.mjs';
import { startServer } from '../lib/server.mjs';
import { cli, repo } from './helpers/cli.mjs';

beforeEach(() => { process.env.EXCHANGE_DIR = mkdtempSync(pjoin(tmpdir(), 'exch-')); });
const base = (mode = 'peer') => S.newDoc({ id: 'g', title: 'G', mode, starter: { name: 'bff', path: '/r/bff' }, body: 'opening' });
const say = (d, name, tag = null, body = `${name} says`) => S.post(d, { name, body, tag });

test('newDoc creates a gathering exchange with only the starter, waiting on the developer', () => {
  const d = base();
  assert.equal(d.meta.status, 'gathering');
  assert.equal(d.waitingOn, 'developer');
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

test('posting while gathering throws bad_state', () => {
  const d = S.join(base(), { name: 'web', path: '/r/web' });
  assert.throws(() => say(d, 'web'), { code: 'bad_state' });
});

test('begin needs two participants, then hands the turn to the second', () => {
  assert.throws(() => S.begin(base()), { code: 'bad_state' });
  let d = S.join(base(), { name: 'web', path: '/r/web' });
  d = S.join(d, { name: 'images', path: '/r/images' });
  d = S.begin(d);
  assert.equal(d.meta.status, 'open');
  assert.equal(d.waitingOn, 'web');
  assert.throws(() => S.begin(d), { code: 'bad_state' });
});

test('a repo joining after begin goes to the end of the turn order and takes its turn when its place comes up', () => {
  let d = S.begin(S.join(base(), { name: 'web', path: '/r/web' }));
  d = S.join(d, { name: 'images', path: '/r/images' });
  assert.equal(d.waitingOn, 'web');
  d = say(d, 'web');
  assert.equal(d.waitingOn, 'images');
  d = say(d, 'images');
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.meta.round, 2);
});

test('a late joiner must also accept an open proposal', () => {
  let d = S.begin(S.join(base(), { name: 'web', path: '/r/web' }));
  d = say(d, 'web', 'proposal', 'PLAN');
  d = S.join(d, { name: 'images', path: '/r/images' });
  d = say(d, 'bff', 'accept');
  assert.equal(d.meta.status, 'open');
  d = say(d, 'web', 'pass', '');
  assert.equal(d.waitingOn, 'images');
  d = say(d, 'images', 'accept');
  assert.equal(d.meta.status, 'plan');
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
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/x/g/action', headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.end(JSON.stringify({ action: 'begin' }));
  });
  server.close();
  assert.equal(status, 200);
  assert.equal(readExchange('g').meta.status, 'open');
});
