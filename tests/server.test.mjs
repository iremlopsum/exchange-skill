import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../lib/server.mjs';
import { createExchange, mutate, readExchange } from '../lib/store.mjs';
import * as S from '../lib/state.mjs';
import { peers, joinAll } from './helpers/docs.mjs';

let server, port;
const uiDir = new URL('../ui/', import.meta.url).pathname;
before(async () => { process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-')); server = await startServer({ port: 0, uiDir }); port = server.address().port; });
after(() => server.close());
let n = 0, id;
beforeEach(() => { id = `t${++n}`; const d = joinAll(peers({ id }), S.join); createExchange(d); });

function raw(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data, json: () => JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}
const action = (payload, headers = {}) => raw('POST', `/api/x/${id}/action`, { headers: { 'content-type': 'application/json', ...headers }, body: payload });

test('GET /health returns app exchange', async () => {
  const r = await raw('GET', '/health');
  assert.deepEqual(r.json(), { app: 'exchange' });
});

test('POST note appends a developer note via page', async () => {
  const r = await action({ action: 'note', text: 'Keep failed jobs 7 days.' });
  assert.equal(r.status, 200);
  const e = readExchange(id).blocks[0].entries.at(-1);
  assert.deepEqual([e.author, e.via, e.body], ['developer', 'page', 'Keep failed jobs 7 days.']);
});

test('POST react down returns a doc with handling set', async () => {
  const r = await action({ action: 'react', entry: 'b1-r1-bff', kind: 'down', reason: 'no' });
  assert.equal(r.json().doc.meta.handling, 'b1-r1-bff');
});

test('POST rounds with max unlimited sets max_rounds', async () => {
  await action({ action: 'rounds', max: 'unlimited' });
  assert.equal(readExchange(id).meta.max_rounds, 'unlimited');
});

test('POST approve while open returns 409 bad_state', async () => {
  const r = await action({ action: 'approve' });
  assert.equal(r.status, 409);
  assert.equal(r.json().code, 'bad_state');
});

test('POST with Origin http://evil.example returns 403', async () => {
  const r = await action({ action: 'note', text: 'x' }, { origin: 'http://evil.example' });
  assert.equal(r.status, 403);
});

test('POST without a JSON content type returns 403', async () => {
  const r = await raw('POST', `/api/x/${id}/action`, { headers: { 'content-type': 'text/plain' }, body: '{"action":"note","text":"x"}' });
  assert.equal(r.status, 403);
});

test('a request with Host evil.example:4747 returns 403', async () => {
  const r = await raw('GET', '/api/exchanges', { headers: { host: 'evil.example:4747' } });
  assert.equal(r.status, 403);
});

test('GET /ui/../lib/store.mjs returns 404', async () => {
  for (const p of ['/ui/../lib/store.mjs', '/ui/%2e%2e/lib/store.mjs']) assert.equal((await raw('GET', p)).status, 404, p);
});

test('GET /api/x/:id returns the doc and /api/exchanges lists it', async () => {
  assert.equal((await raw('GET', `/api/x/${id}`)).json().meta.id, id);
  assert.ok((await raw('GET', '/api/exchanges')).json().some((x) => x.id === id));
  assert.equal((await raw('GET', '/api/x/nope')).status, 404);
});

test('the events stream emits change after a CLI post', async () => {
  const got = new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/api/x/${id}/events`, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (buf.includes('event: change')) { req.destroy(); resolve(buf); } });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    setTimeout(() => reject(new Error('no change event')), 5000);
  });
  await new Promise((r) => setTimeout(r, 300));
  await mutate(id, (d) => S.post(d, { name: 'web', body: 'hello' }));
  assert.match(await got, /"version":1/);
});
