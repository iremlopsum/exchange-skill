import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { startServer, ensureServer, buildId } from '../lib/server.mjs';
import { createExchange, mutate, readExchange } from '../lib/store.mjs';
import * as S from '../lib/state.mjs';
import { peers, joinAll } from './helpers/docs.mjs';

let server, port;
const uiDir = new URL('../ui/', import.meta.url).pathname;
before(async () => { process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-')); server = await startServer({ port: 0, uiDir }); port = server.address().port; });
after(() => server.close());
let n = 0, id;
beforeEach(() => { id = `2026-12-08-bff-t${++n}`; const d = joinAll(peers({ id }), S.join); createExchange(d); });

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

test('GET /health returns app exchange, format 5, the build of the code it runs and its pid', async () => {
  const r = await raw('GET', '/health');
  assert.deepEqual(r.json(), { app: 'exchange', format: 5, build: buildId(), pid: process.pid });
  assert.match(buildId(), /^[0-9a-f]{12}$/);
});

// A stand-in for another page server on a random port, answering /health with `body`.
async function fakeServer(body) {
  const s = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  return s;
}

test('ensureServer refuses an older page server that has no format 5', async () => {
  const old = await fakeServer({ app: 'exchange' });
  const p = old.address().port;
  try {
    await assert.rejects(ensureServer(p), (e) => e.code === 'old_server'
      && e.message === `An older exchange page server is running on port ${p}. Stop it and run \`exchange.mjs serve\`.`);
  } finally { old.close(); }
});

test('ensureServer reports a page server running this build as running', async () => {
  const cur = await fakeServer({ app: 'exchange', format: 5, build: buildId(), pid: 1 });
  try { assert.equal(await ensureServer(cur.address().port), 'running'); } finally { cur.close(); }
});

test('ensureServer refuses a format 5 page server from before builds were reported', async () => {
  const old = await fakeServer({ app: 'exchange', format: 5 });
  const p = old.address().port;
  try {
    await assert.rejects(ensureServer(p), (e) => e.code === 'old_server'
      && e.message === `An older exchange page server is running on port ${p}. Stop it and run \`exchange.mjs serve\`.`);
  } finally { old.close(); }
});

test('ensureServer stops a page server running an older build and starts this one', async () => {
  const src = `require('http').createServer((q, s) => s.end(JSON.stringify({ app: 'exchange', format: 5, build: 'older', pid: process.pid })))
    .listen(0, '127.0.0.1', function () { console.log(this.address().port); });`;
  const child = spawn(process.execPath, ['-e', src]);
  const p = Number(await new Promise((ok) => child.stdout.once('data', (d) => ok(String(d).trim()))));
  const exited = new Promise((ok) => child.on('exit', ok));
  let started = null;
  try {
    assert.equal(await ensureServer(p), 'started');
    await exited;
    started = await new Promise((ok, fail) => http.get({ host: '127.0.0.1', port: p, path: '/health', headers: { host: `127.0.0.1:${p}` } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => ok(JSON.parse(d)));
    }).on('error', fail));
    assert.equal(started.build, buildId());
    assert.notEqual(started.pid, child.pid);
  } finally {
    child.kill();
    if (started) process.kill(started.pid);
  }
});

test('serve exits 1 with the older-server message when a v4 server holds the port', async () => {
  const old = await fakeServer({ app: 'exchange' });
  const p = old.address().port;
  try {
    const bin = new URL('../exchange.mjs', import.meta.url).pathname;
    const r = await new Promise((resolve) => {
      const c = spawn(process.execPath, [bin, 'serve'], { env: { ...process.env, EXCHANGE_PORT: String(p) } });
      let err = '';
      c.stderr.on('data', (d) => (err += d));
      c.on('exit', (code) => resolve({ code, err }));
    });
    assert.equal(r.code, 1);
    assert.match(r.err, new RegExp(`An older exchange page server is running on port ${p}\\. Stop it and run \`exchange\\.mjs serve\`\\.`));
  } finally { old.close(); }
});

test('POST note appends a developer note via page', async () => {
  const r = await action({ action: 'note', text: 'Keep failed jobs 7 days.' });
  assert.equal(r.status, 200);
  const e = readExchange(id).messages.at(-1);
  assert.deepEqual([e.author, e.via, e.body], ['developer', 'page', 'Keep failed jobs 7 days.']);
});

test('POST react down returns a doc with a pending 👎 from the page', async () => {
  const r = await action({ action: 'react', entry: 'm1-bff', kind: 'down', reason: 'no' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json().doc.reactions.map((x) => [x.entry, x.kind, x.state, x.reason]), [['m1-bff', 'down', 'pending', 'no']]);
});

// The page's second click on 👎 sends unreact; a handled 👎 must stay.
test('POST unreact removes a pending 👎 and refuses a handled one', async () => {
  await action({ action: 'react', entry: 'm1-bff', kind: 'down' });
  const r = await action({ action: 'unreact', entry: 'm1-bff' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json().doc.reactions, []);
  await mutate(id, (d) => S.post(d, { name: 'web', body: 'Mine.' }));
  await action({ action: 'react', entry: 'm2-web', kind: 'down' });
  await mutate(id, (d) => S.ack(d, { name: 'web', entry: 'm2-web', body: 'Will fix.' }));
  const h = await action({ action: 'unreact', entry: 'm2-web' });
  assert.equal(h.status, 409);
  assert.match(h.json().message, /already handled/);
});

test('POST rounds is an unknown action', async () => {
  const r = await action({ action: 'rounds', max: 'unlimited' });
  assert.equal(r.status, 400);
  assert.equal(r.json().code, 'bad_action');
});

test('POST approve with an entry approves that proposal and keeps the exchange open', async () => {
  await mutate(id, (d) => S.post(d, { name: 'web', body: 'Plan: web builds the form.', tag: 'proposal' }));
  const r = await action({ action: 'approve', entry: 'm2-web' });
  assert.equal(r.status, 200);
  const d = readExchange(id);
  assert.equal(d.meta.status, 'open');
  assert.deepEqual([d.proposals[0].state, d.proposals[0].by], ['approved', 'm3-developer']);
  const m = d.messages.at(-1);
  assert.deepEqual([m.author, m.tag, m.ref, m.via], ['developer', 'approve', 'm2-web', 'page']);
});

test('POST approve without an entry returns 409 bad_state', async () => {
  const r = await action({ action: 'approve' });
  assert.equal(r.status, 409);
  assert.equal(r.json().code, 'bad_state');
});

test('POST sendback stores the note word for word and keeps the exchange open', async () => {
  await mutate(id, (d) => S.post(d, { name: 'web', body: 'Plan A', tag: 'proposal' }));
  const r = await action({ action: 'sendback', entry: 'm2-web', text: 'Split the *migration* out.' });
  assert.equal(r.status, 200);
  const d = readExchange(id);
  assert.deepEqual([d.meta.status, d.proposals[0].state], ['open', 'sent-back']);
  assert.deepEqual([d.messages.at(-1).body, d.messages.at(-1).via], ['Split the *migration* out.', 'page']);
});

test('POST reply needs an agent when two threads are open', async () => {
  await mutate(id, (d) => S.openThread(d, { name: 'web', entry: 'm1-bff', body: 'I disagree.' }));
  await mutate(id, (d) => S.openThread(d, { name: 'images', entry: 'm1-bff', body: 'Me too.' }));
  const r = await action({ action: 'reply', body: 'Why?' });
  assert.equal(r.status, 409);
  assert.equal(r.json().code, 'bad_state');
  const ok = await action({ action: 'reply', agent: 'images', body: 'Why, images?' });
  assert.equal(ok.status, 200);
  const t = readExchange(id).threads.find((x) => x.agent === 'images');
  assert.deepEqual(t.messages.at(-1), { ...t.messages.at(-1), author: 'developer', via: 'page', body: 'Why, images?' });
  assert.equal(readExchange(id).threads.find((x) => x.agent === 'web').messages.length, 1);
});

test('POST reply and keep go to the only open thread when no agent is given', async () => {
  await mutate(id, (d) => S.openThread(d, { name: 'web', entry: 'm1-bff', body: 'I disagree.' }));
  assert.equal((await action({ action: 'reply', body: 'Go on.' })).status, 200);
  assert.equal((await action({ action: 'keep', text: 'Stay with REST.' })).status, 200);
  const t = readExchange(id).threads[0];
  assert.equal(t.messages.at(-1).body, 'Go on.');
  assert.match(t.outcome, /^Kept the developer's call\. "Stay with REST\."$/);
});

test('POST yield with an agent closes that thread', async () => {
  await mutate(id, (d) => S.openThread(d, { name: 'web', entry: 'm1-bff', body: 'I disagree.' }));
  await mutate(id, (d) => S.openThread(d, { name: 'images', entry: 'm1-bff', body: 'Me too.' }));
  assert.equal((await action({ action: 'yield', agent: 'web' })).status, 200);
  const d = readExchange(id);
  assert.deepEqual(d.threads.map((t) => [t.agent, t.outcome]), [['web', 'The agent was right.'], ['images', null]]);
});

test('POST remove marks the participant left', async () => {
  const r = await action({ action: 'remove', name: 'images' });
  assert.equal(r.status, 200);
  assert.equal(readExchange(id).participants.find((p) => p.name === 'images').state, 'left');
});

test('POST pause then continue toggles the status', async () => {
  assert.equal((await action({ action: 'pause' })).json().doc.meta.status, 'paused');
  assert.equal((await action({ action: 'continue' })).json().doc.meta.status, 'open');
});

test('POST with a body that is not a JSON object returns 400 bad_request', async () => {
  for (const body of ['null', '[]', '"note"', '7']) {
    const r = await action(body);
    assert.equal(r.status, 400, body);
    assert.equal(r.json().code, 'bad_request', body);
  }
});

test('POST with a text or body field that is not a string returns 400 and changes nothing', async () => {
  const v = readExchange(id).meta.version;
  for (const payload of [{ action: 'note', text: 7 }, { action: 'note' }, { action: 'note', text: ['x'] },
    { action: 'answer', qid: 'q1', text: {} }, { action: 'reply', agent: 'web', body: null },
    { action: 'sendback', entry: 'm1-bff', text: 1 }, { action: 'keep', agent: 'web', text: 2 }]) {
    const r = await action(payload);
    assert.equal(r.status, 400, JSON.stringify(payload));
    assert.equal(r.json().code, 'bad_request', JSON.stringify(payload));
  }
  assert.equal(readExchange(id).meta.version, v);
});

test('POST answer with a choice picks that option, with or without text', async () => {
  await mutate(id, (d) => S.ask(d, { from: 'web', text: 'Hooks or polling?', options: ['Hooks', 'Polling'] }));
  await mutate(id, (d) => S.ask(d, { from: 'web', text: 'Retries?', options: ['None', 'Three'] }));
  assert.equal((await action({ action: 'answer', qid: 'q1', choice: 'b' })).status, 200);
  assert.equal((await action({ action: 'answer', qid: 'q2', choice: 'a', text: 'For now.' })).status, 200);
  const d = readExchange(id);
  assert.deepEqual(d.questions.map((q) => q.choice), ['b', 'a']);
  assert.deepEqual(d.messages.slice(-2).map((m) => [m.via, m.body]), [['page', 'Picked (b) for q1: Polling'], ['page', 'Picked (a) for q2: None\n\nFor now.']]);
});

test('POST answer with a choice that is not text returns 400', async () => {
  await mutate(id, (d) => S.ask(d, { from: 'web', text: 'Which?', options: ['A', 'B'] }));
  for (const choice of [1, null, ['a']]) assert.equal((await action({ action: 'answer', qid: 'q1', choice, text: 'x' })).status, 400, JSON.stringify(choice));
  assert.equal(readExchange(id).questions[0].state, 'open');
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
  assert.match(await got, new RegExp(`"version":${readExchange(id).meta.version}`));
});
