import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, cliAsync, repo, version } from './helpers/cli.mjs';

let bff, web, images, id;
beforeEach(() => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  bff = repo('shelf-bff'); web = repo('shelf-web'); images = repo('shelf-images');
});

function start() {
  const r = cli(['start', '--title', 'Cover images', '--mode', 'peer', '--starter', bff, '--name', 'bff',
    '--with', `${web}=web`, '--with', `${images}=images`, '--rounds', 'unlimited', '--body', 'Opening.']);
  assert.equal(r.code, 0, r.err);
  id = /^id: (.+)$/m.exec(r.out)[1];
  return r;
}
const joinAll = () => { for (const n of ['web', 'images']) assert.equal(cli(['join', id, '--as', n]).code, 0); };
const post = (as, extra = []) => cli(['post', id, '--as', as, '--version', String(version(id)), ...extra]);

test('start with two --with prints the id, file and two join lines, and creates the file', () => {
  const r = start();
  const file = /^file: (.+)$/m.exec(r.out)[1];
  assert.ok(existsSync(file));
  assert.match(r.out, /^url: http:\/\/127\.0\.0\.1:\d+\/x\//m);
  assert.match(r.out, /^join web: \/exchange --join$/m);
  assert.match(r.out, /^join images: \/exchange --join$/m);
});

test('find from a subfolder of a participant repo prints "<id> <name>"', () => {
  start();
  const r = cli(['find', '--dir', join(web, 'src')]);
  assert.equal(r.out.trim(), `${id} web`);
  assert.equal(cli(['find', '--dir', tmpdir()]).out.trim(), 'none');
});

test('post with the wrong --as exits 2 with "not your turn"', () => {
  start(); joinAll();
  const r = post('images', ['--body', 'hi']);
  assert.equal(r.code, 2);
  assert.match(r.err, /not your turn/i);
});

test('post with a stale --version exits 2 with "re-read"', () => {
  start(); joinAll();
  const r = cli(['post', id, '--as', 'web', '--version', '0', '--body', 'hi']);
  assert.equal(r.code, 2);
  assert.match(r.err, /re-read/i);
});

test('wait exits with "turn reply" once the previous participant posts', async () => {
  start(); joinAll();
  const waiting = cliAsync(['wait', id, '--as', 'images', '--timeout', '20', '--poll', '100']);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(post('web', ['--body', 'COGs directly.']).code, 0);
  const r = await waiting;
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^turn reply$/m);
});

test('wait --timeout 1 exits with timeout', async () => {
  start(); joinAll();
  const r = await cliAsync(['wait', id, '--as', 'images', '--timeout', '1', '--poll', '100']);
  assert.match(r.out, /^timeout$/m);
});

test('wait prints "handle-reaction b1-r1-web" after a react down on web\'s entry', async () => {
  start(); joinAll();
  post('web', ['--body', 'a']);
  assert.equal(cli(['react', id, '--entry', 'b1-r1-web', '--kind', 'down', '--via', 'page']).code, 0);
  const r = await cliAsync(['wait', id, '--as', 'web', '--timeout', '5', '--poll', '100']);
  assert.match(r.out, /^turn handle-reaction b1-r1-web$/m);
});

test('wait prints "accept-or-counter b1-r2-bff" when a proposal from bff is open', async () => {
  start(); joinAll();
  post('web', ['--body', 'a']); post('images', ['--body', 'b']);
  assert.equal(post('bff', ['--tag', 'proposal', '--body', 'PLAN']).code, 0);
  const r = await cliAsync(['wait', id, '--as', 'web', '--timeout', '5', '--poll', '100']);
  assert.match(r.out, /^turn accept-or-counter b1-r2-bff$/m);
});

test('a pass needs no body, and developer commands work without a version', () => {
  start(); joinAll();
  assert.equal(post('web', ['--tag', 'pass']).code, 0);
  assert.equal(cli(['note', id, '--text', 'Keep failed jobs 7 days.', '--via', 'web-tab']).code, 0);
  assert.equal(cli(['pause', id]).code, 0);
  assert.equal(cli(['continue', id]).code, 0);
  assert.match(cli(['show', id]).out, /waiting on: images/);
});

test('a --body or --text value that starts with "-" is accepted', () => {
  start(); joinAll();
  const r = post('web', ['--body', '- one\n- two']);
  assert.equal(r.code, 0, r.err);
  assert.equal(cli(['note', id, '--text', '-- dashes first', '--via', 'page']).code, 0);
});
