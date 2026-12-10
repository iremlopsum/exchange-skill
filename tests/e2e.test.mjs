import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { startServer } from '../lib/server.mjs';
import { attachmentsDir } from '../lib/store.mjs';
import { cli, repo, BIN, env } from './helpers/cli.mjs';

const PIXEL = new URL('./fixtures/pixel.png', import.meta.url).pathname;
const PLAN = '- api: GET /notes returns [] for an empty list\n- ui: list view against GET /notes';
// Short timeouts so a broken wake fails the test instead of hanging it. The debounce is long
// enough that two back-to-back posts land in one wake.
const WAIT = ['--timeout', '15000', '--poll', '50', '--debounce', '1000'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each scripted agent tracks what a real one would: the version and the last message it read.
let id;
const agent = (name, since, last) => ({ name, since, last });

// Waits still running when the test ends, killed so a failure can't leave them behind.
const running = new Set();

// Starts `wait` in the background, like an agent does right after acting.
function listen(a) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, 'wait', id, '--as', a.name, '--since', String(a.since), ...WAIT], { env: env() });
    running.add(p);
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (code) => { running.delete(p); resolve({ code, out, err }); });
  }).then((r) => {
    assert.equal(r.code, 0, `${a.name} wait: ${r.err}`);
    const lines = r.out.trim().split('\n');
    a.since = Number(/^version: (\d+)$/.exec(lines.pop())[1]);
    return lines;
  });
}

// Reading doesn't move `since`: SKILL.md takes it only from wait and post output.
function read(a) {
  const r = cli(a.last ? ['show', id, '--after', a.last] : ['show', id]);
  assert.equal(r.code, 0, r.err);
  a.last = /^last message: (.+)$/m.exec(r.out)[1];
  return r.out;
}

function post(a, args) {
  const r = cli(['post', id, '--as', a.name, '--since', String(a.since), ...args]);
  assert.equal(r.code, 0, `${a.name} post: ${r.err}`);
  a.since = Number(/^version: (\d+)$/m.exec(r.out)[1]);
  a.last = /^posted: (.+)$/m.exec(r.out)[1];
  return r.out;
}

// The developer acts through the page server, as the page does.
function page(port, payload) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/x/${id}/action`,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(payload));
  });
}

test('two scripted peers talk freely, one proposes, the other accepts, the developer approves, and both keep talking', { timeout: 90_000 }, async () => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  // Port 0 picks a free port, so the test never touches a server the developer is running.
  const server = await startServer({ port: 0, uiDir: new URL('../ui/', import.meta.url).pathname });
  const port = server.address().port;
  try {
    const s = cli(['start', '--title', 'Notes', '--mode', 'peer', '--starter', repo('notes-api'), '--name', 'api', '--body', 'Opening: the notes API.']);
    assert.equal(s.code, 0, s.err);
    id = /^id: (.+)$/m.exec(s.out)[1];
    const api = agent('api', Number(/^version: (\d+)$/m.exec(s.out)[1]), 'm1-api');
    const j = cli(['join', id, '--dir', repo('notes-ui'), '--name', 'ui']);
    assert.equal(j.code, 0, j.err);
    const ui = agent('ui', Number(/^version: (\d+)$/m.exec(j.out)[1]), null);

    let apiWake = listen(api), uiWake = listen(ui);
    assert.equal(cli(['begin', id]).code, 0);
    assert.deepEqual(await apiWake, ['open']);
    assert.deepEqual(await uiWake, ['open']);

    // The joiner answers the opening; the starter answers with two posts in a row.
    apiWake = listen(api);
    assert.match(read(ui), /### m1-api/);
    post(ui, ['--on', 'm1-api', '--body', 'The list view needs GET /notes.']);
    uiWake = listen(ui);
    assert.deepEqual(await apiWake, ['new 1']);
    assert.match(read(api), /new:\n\n### m2-ui \[re m1-api\]/);
    post(api, ['--body', 'GET /notes returns the newest first.']);
    post(api, ['--body', 'An empty list returns [], not 404.']);
    assert.deepEqual(await uiWake, ['new 2']);
    assert.match(read(ui), /### m3-api[^]*### m4-api/);

    // ui has nothing to add, so it stays quiet and keeps listening; api proposes.
    uiWake = listen(ui);
    post(api, ['--tag', 'proposal', '--body', PLAN]);
    apiWake = listen(api);
    assert.deepEqual(await uiWake, ['accept-or-counter m5-api', 'new 1']);
    read(ui);
    const accepted = post(ui, ['--tag', 'accept', '--on', 'm5-api', '--body', 'Works for the ui.']);
    assert.match(accepted, /^proposal m5-api \[waiting\]: needs ui; accepted by ui$/m);
    uiWake = listen(ui);
    assert.deepEqual(await apiWake, ['approve-wait m5-api', 'new 1']);
    read(api);
    apiWake = listen(api);
    // ui's own accept doesn't wake it.
    assert.equal(await Promise.race([uiWake.then(() => 'woke'), sleep(1500).then(() => 'quiet')]), 'quiet');

    const approved = await page(port, { action: 'approve', entry: 'm5-api' });
    assert.equal(approved.status, 200, approved.body);
    assert.deepEqual(await apiWake, ['approved m5-api', 'new 1']);
    assert.deepEqual(await uiWake, ['approved m5-api', 'new 1']);
    assert.match(read(api), /### m7-developer \[approve m5-api\] \(via page\)/);
    read(ui);

    // The exchange stays open after the approval, and an image reaches the other agent by path.
    apiWake = listen(api);
    post(ui, ['--body', 'List view done; screenshot attached.', '--attach', PIXEL]);
    uiWake = listen(ui);
    assert.deepEqual(await apiWake, ['new 1']);
    const shown = read(api);
    const path = /^ {2}attached: (.+)$/m.exec(shown)?.[1];
    assert.equal(path, join(attachmentsDir(id), 'm8-ui-1.png'));
    assert.ok(isAbsolute(path) && existsSync(path));

    apiWake = listen(api);
    const closed = await page(port, { action: 'close' });
    assert.equal(closed.status, 200, closed.body);
    assert.deepEqual(await apiWake, ['closed']);
    assert.deepEqual(await uiWake, ['closed']);
    const late = cli(['post', id, '--as', 'ui', '--since', String(ui.since), '--body', 'One more thing.']);
    assert.equal(late.code, 2);
  } finally {
    for (const p of running) p.kill();
    server.close();
  }
});
