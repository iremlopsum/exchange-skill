import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mutate, readExchange } from '../lib/store.mjs';
import { cli, cliAsync, repo, version } from './helpers/cli.mjs';

let api, ui, web, id;
beforeEach(() => {
  process.env.EXCHANGE_DIR = mkdtempSync(join(tmpdir(), 'exch-'));
  api = repo('notes-api'); ui = repo('notes-ui'); web = repo('notes-web');
});

// api starts, ui and web join; begin opens it so everyone can post.
function start({ begin = true } = {}) {
  const r = cli(['start', '--title', 'Notes', '--mode', 'peer', '--starter', api, '--name', 'api', '--body', 'Opening.']);
  assert.equal(r.code, 0, r.err);
  id = /^id: (.+)$/m.exec(r.out)[1];
  for (const [dir, n] of [[ui, 'ui'], [web, 'web']]) assert.equal(cli(['join', id, '--dir', dir, '--name', n]).code, 0);
  if (begin) assert.equal(cli(['begin', id]).code, 0);
  return r;
}
const post = (as, extra = [], since = version(id)) => cli(['post', id, '--as', as, '--since', String(since), ...extra]);
const WAIT = ['--poll', '50', '--debounce', '50'];

test('start prints the id, file, url and the join line, and creates the file', () => {
  const r = start({ begin: false });
  const file = /^file: (.+)$/m.exec(r.out)[1];
  assert.ok(existsSync(file));
  assert.match(r.out, /^url: http:\/\/127\.0\.0\.1:\d+\/x\//m);
  assert.match(r.out, new RegExp(`^join: /exchange --join ${id}$`, 'm'));
});

test('find from a subfolder of a participant repo prints "<id> <name>", and marks a rejoin', async () => {
  start();
  assert.equal(cli(['find', '--dir', join(ui, 'src')]).out.trim(), `${id} ui`);
  assert.equal(cli(['find', '--dir', tmpdir()]).out.trim(), 'none');
  await mutate(id, (d) => { d.participants[1].state = 'rejoin'; return d; });
  assert.equal(cli(['find', '--dir', ui]).out.trim(), `${id} ui (rejoin)`);
});

test('two posts with the same --since both succeed; the second prints the first under crossed with your message', () => {
  start();
  const since = version(id);
  const a = post('ui', ['--body', 'Use REST.'], since);
  assert.equal(a.code, 0, a.err);
  assert.match(a.out, /^posted: m2-ui$/m);
  assert.match(a.out, /crossed with your message:\n\n\(nothing\)/);
  const b = post('web', ['--body', 'Use GraphQL.'], since);
  assert.equal(b.code, 0, b.err);
  assert.match(b.out, /^posted: m3-web$/m);
  assert.match(b.out, new RegExp(`^version: ${since + 2}$`, 'm'));
  const [context, crossed] = b.out.split('crossed with your message:');
  assert.match(context, /context \(already seen\):\n\n### m1-api/);
  assert.doesNotMatch(context, /m2-ui/);
  assert.match(crossed, /### m2-ui · .*\n\nUse REST\./);
});

test('post --on m2-api without --tag writes a re tag', () => {
  start();
  assert.equal(post('api', ['--body', 'Second.']).code, 0);
  const r = post('ui', ['--on', 'm2-api', '--body', 'About that.']);
  assert.equal(r.code, 0, r.err);
  const m = readExchange(id).messages.at(-1);
  assert.deepEqual([m.id, m.tag, m.ref], ['m3-ui', 're', 'm2-api']);
});

test('rounds is no longer a command', () => {
  start();
  const r = cli(['rounds', id, '--max', '3']);
  assert.equal(r.code, 2);
  assert.match(r.err, /usage: .*post\|.*wait/);
  assert.doesNotMatch(r.err, /rounds/);
});

test('remove then join from the same repo rejoins', () => {
  start();
  assert.equal(cli(['remove', id, '--name', 'ui', '--via', 'page']).code, 0);
  assert.equal(readExchange(id).participants[1].state, 'left');
  assert.equal(post('ui', ['--body', 'still here']).code, 2);
  const r = cli(['join', id, '--dir', ui]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^name: ui$/m);
  assert.equal(readExchange(id).participants[1].state, 'joined');
  assert.equal(readExchange(id).participants.length, 3);
  assert.equal(post('ui', ['--body', 'back']).code, 0);
});

test('a rejoin after a remove lists the pending 👎 under waiting for you', () => {
  start();
  assert.doesNotMatch(cli(['join', id, '--dir', ui]).out, /waiting for you:/);
  assert.equal(post('ui', ['--body', 'Cursor is an int.']).code, 0);
  assert.equal(cli(['react', id, '--on', 'm2-ui', '--kind', 'down', '--reason', 'Use a string', '--via', 'page']).code, 0);
  assert.equal(cli(['remove', id, '--name', 'ui', '--via', 'page']).code, 0);
  const r = cli(['join', id, '--dir', ui]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\nwaiting for you:\nhandle-reaction m2-ui\n$/);
});

test('join lists an open proposal and a developer reply in its open thread, but not past approvals or the status', async () => {
  start();
  assert.equal(post('api', ['--tag', 'proposal', '--body', 'PLAN A']).code, 0);
  assert.equal(post('ui', ['--tag', 'accept', '--on', 'm2-api']).code, 0);
  assert.equal(post('web', ['--tag', 'accept', '--on', 'm2-api']).code, 0);
  assert.equal(cli(['approve', id, '--on', 'm2-api', '--via', 'page']).code, 0);
  assert.equal(post('api', ['--tag', 'proposal', '--body', 'PLAN B']).code, 0);
  assert.equal(cli(['thread', id, '--as', 'ui', '--on', 'm5-developer', '--body', 'A is too big.']).code, 0);
  assert.equal(cli(['reply', id, '--as', 'developer', '--to', 'ui', '--via', 'page', '--body', 'Why?']).code, 0);
  await mutate(id, (d) => { d.participants[1].state = 'rejoin'; return d; });
  const r = cli(['join', id, '--dir', ui]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\nwaiting for you:\nthread-reply m5-developer\naccept-or-counter m6-api\n$/);
});

test('any command on a v4 file exits 1 and says to run exchange.mjs migrate', () => {
  const old = '2026-12-08-bff-cover-images';
  copyFileSync(new URL('./fixtures/v4-peer3.md', import.meta.url), join(process.env.EXCHANGE_DIR, `${old}.md`));
  for (const args of [['show', old], ['post', old, '--as', 'web', '--since', '1', '--body', 'hi'], ['wait', old, '--as', 'web', '--since', '1'],
    ['note', old, '--via', 'page', '--text', 'hi'], ['join', old, '--dir', ui]]) {
    const r = cli(args);
    assert.equal(r.code, 1, args[0]);
    assert.match(r.err, /old_format: .*exchange\.mjs migrate/, args[0]);
  }
  assert.match(cli(['list']).out, new RegExp(`^${old}  old  .*exchange\\.mjs migrate`, 'm'));
});

test('an agent marked rejoin that posts the v4 way is told to rejoin, with exit 1', async () => {
  start();
  await mutate(id, (d) => { d.participants[1].state = 'rejoin'; return d; });
  const r = cli(['post', id, '--as', 'ui', '--version', String(version(id)), '--body', 'v4 reply']);
  assert.equal(r.code, 1);
  assert.match(r.err, /^rejoin: .*\/exchange --join/m);
});

test('post while gathering, and post or wait without --since, exit 2', () => {
  start({ begin: false });
  assert.equal(post('ui', ['--body', 'hi']).code, 2);
  assert.equal(cli(['begin', id]).code, 0);
  const p = cli(['post', id, '--as', 'ui', '--body', 'hi']);
  assert.equal(p.code, 2);
  assert.match(p.err, /--since/);
  assert.equal(readExchange(id).messages.length, 1);
  const w = cli(['wait', id, '--as', 'ui']);
  assert.equal(w.code, 2);
  assert.match(w.err, /--since/);
});

test('wait wakes with "new 1" when someone else posts, and prints the version', async () => {
  start();
  const since = version(id);
  const waiting = cliAsync(['wait', id, '--as', 'web', '--since', String(since), '--timeout', '20000', ...WAIT]);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(post('ui', ['--body', 'REST.']).code, 0);
  const r = await waiting;
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `new 1\nversion: ${since + 1}\n`);
});

test('wait prints left for a removed agent, and refuses a name that is not a participant', async () => {
  start();
  assert.equal(cli(['remove', id, '--name', 'ui', '--via', 'page']).code, 0);
  const v = version(id);
  const r = await cliAsync(['wait', id, '--as', 'ui', '--since', '1', '--timeout', '5000', ...WAIT]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `left\nversion: ${v}\n`);
  const n = cli(['wait', id, '--as', 'nobody', '--since', '1', '--timeout', '5000', ...WAIT]);
  assert.equal(n.code, 2);
  assert.match(n.err, /^bad_state: "nobody" is not a participant/m);
});

test('wait --timeout 300 exits with timeout', async () => {
  start();
  const r = await cliAsync(['wait', id, '--as', 'web', '--since', String(version(id)), '--timeout', '300', ...WAIT]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^timeout$/m);
});

test('a 👎 wakes the author with handle-reaction, and ack --on answers it', async () => {
  start();
  post('ui', ['--body', 'a']);
  const since = version(id);
  assert.equal(cli(['react', id, '--on', 'm2-ui', '--kind', 'down', '--reason', 'no', '--via', 'page']).code, 0);
  const r = await cliAsync(['wait', id, '--as', 'ui', '--since', String(since), '--timeout', '5000', ...WAIT]);
  assert.match(r.out, /^handle-reaction m2-ui$/m);
  const a = cli(['ack', id, '--as', 'ui', '--on', 'm2-ui', '--body', 'Will change it.']);
  assert.equal(a.code, 0, a.err);
  assert.equal(readExchange(id).reactions[0].state, 'handled');
});

test('a proposal wakes the others with accept-or-counter; accepts complete it and the developer approves', async () => {
  start();
  const since = version(id);
  assert.equal(post('api', ['--tag', 'proposal', '--body', 'PLAN']).code, 0);
  const r = await cliAsync(['wait', id, '--as', 'ui', '--since', String(since), '--timeout', '5000', ...WAIT]);
  assert.match(r.out, /^accept-or-counter m2-api$/m);
  assert.equal(post('ui', ['--tag', 'accept', '--on', 'm2-api']).code, 0);
  assert.equal(post('web', ['--tag', 'accept', '--on', 'm2-api']).code, 0);
  assert.equal(readExchange(id).proposals[0].state, 'waiting');
  const ap = cli(['approve', id, '--on', 'm2-api', '--via', 'page']);
  assert.equal(ap.code, 0, ap.err);
  const d = readExchange(id);
  assert.equal(d.proposals[0].state, 'approved');
  assert.equal(d.meta.status, 'open');
});

test('post prints where the proposal stands after a proposal, an accept or a counter', () => {
  start();
  const p = post('api', ['--tag', 'proposal', '--body', 'PLAN']);
  assert.match(p.out, /^version: \d+\nproposal m2-api \[open\]: needs ui, web; accepted by nobody$/m);
  const a = post('ui', ['--tag', 'accept', '--on', 'm2-api']);
  assert.match(a.out, /^proposal m2-api \[open\]: needs ui, web; accepted by ui$/m);
  const c = post('web', ['--tag', 'counter', '--on', 'm2-api', '--body', 'Web needs a cursor.']);
  assert.match(c.out, /^proposal m2-api \[countered\]: needs ui, web; accepted by ui$/m);
  assert.doesNotMatch(post('ui', ['--body', 'Plain.']).out, /^proposal /m);
});

test('a 👎 that lands between a read and a post is listed by the post, since the next wait starts after it', async () => {
  start();
  const read = version(id);
  assert.equal(cli(['react', id, '--on', 'm1-api', '--kind', 'down', '--via', 'page']).code, 0);
  const p = post('api', ['--body', 'More detail.'], read);
  assert.equal(p.code, 0, p.err);
  assert.match(p.out, /\nalso since you read:\nhandle-reaction m1-api\n$/);
  const after = /^version: (\d+)$/m.exec(p.out)[1];
  const w = await cliAsync(['wait', id, '--as', 'api', '--since', after, '--timeout', '300', ...WAIT]);
  assert.match(w.out, /^timeout$/m);
  // Messages that arrived are under crossed, so new and mention lines aren't repeated.
  post('ui', ['--body', '@api one question.']);
  const q = post('api', ['--body', 'Answer.'], Number(after));
  assert.match(q.out, /crossed with your message:\n\n### m3-ui/);
  assert.doesNotMatch(q.out, /also since you read:/);
});

test('sendback stores the developer text word for word with its source', () => {
  start();
  post('api', ['--tag', 'proposal', '--body', 'PLAN']);
  const text = 'Not `yet` -- "wait"\nfor the adapter';
  const r = cli(['sendback', id, '--on', 'm2-api', '--via', 'api-tab', '--body-file', '-'], { input: text });
  assert.equal(r.code, 0, r.err);
  const m = readExchange(id).messages.at(-1);
  assert.deepEqual([m.tag, m.ref, m.via, m.body], ['send-back', 'm2-api', 'api-tab', text]);
});

test('thread, reply from both sides, and yield close it', () => {
  start();
  post('ui', ['--body', 'a']);
  assert.equal(cli(['react', id, '--entry', 'm2-ui', '--kind', 'down', '--via', 'page']).code, 0);
  assert.equal(cli(['thread', id, '--as', 'ui', '--on', 'm2-ui', '--body', 'I disagree.']).code, 0);
  assert.equal(cli(['reply', id, '--as', 'developer', '--to', 'ui', '--via', 'page', '--body', 'Why?']).code, 0);
  assert.equal(cli(['reply', id, '--as', 'ui', '--body', 'Because.']).code, 0);
  assert.equal(cli(['reply', id, '--as', 'developer', '--via', 'page', '--body', 'Who?']).code, 2);
  const y = cli(['yield', id, '--to', 'ui', '--via', 'page', '--body-file', '-'], { input: 'Fair.' });
  assert.equal(y.code, 0, y.err);
  const d = readExchange(id);
  assert.equal(d.threads[0].messages.length, 3);
  assert.match(d.threads[0].outcome, /^The agent was right\./);
  assert.equal(d.messages.at(-1).body, 'The agent was right.\n\nFair.');
});

test('developer commands work without a version; close twice is refused; an empty note is bad_body', () => {
  start();
  assert.equal(cli(['note', id, '--text', 'Keep failed jobs 7 days.', '--via', 'web-tab']).code, 0);
  const empty = cli(['note', id, '--text', '', '--via', 'page']);
  assert.equal(empty.code, 2);
  assert.match(empty.err, /^bad_body/m);
  assert.equal(cli(['pause', id]).code, 0);
  assert.equal(cli(['ask', id, '--from', 'ui', '--text', 'Quota?']).code, 0);
  assert.equal(cli(['answer', id, '--qid', 'q1', '--via', 'page', '--text', 'No.']).code, 0);
  assert.equal(cli(['continue', id]).code, 0);
  assert.equal(cli(['close', id]).code, 0);
  assert.equal(cli(['close', id]).code, 2);
  assert.match(cli(['show', id]).out, /status: closed/);
});

test('leave takes the agent out; its later posts are refused', () => {
  start();
  assert.equal(cli(['leave', id, '--as', 'web']).code, 0);
  assert.equal(readExchange(id).participants[2].state, 'left');
  assert.equal(post('web', ['--body', 'hi']).code, 2);
});

test('show --after prints the context and the new messages', () => {
  start();
  for (const [as, b] of [['ui', 'one'], ['web', 'two'], ['api', 'three'], ['ui', 'four']]) post(as, ['--body', b]);
  const r = cli(['show', id, '--after', 'm4-api']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /context \(already seen\):\n\n### m2-ui[\s\S]*### m4-api[\s\S]*new:\n\n### m5-ui/);
  assert.match(r.out, /^last message: m5-ui$/m);
});

test('a --body or --text value that starts with "-" is accepted', () => {
  start();
  const r = post('ui', ['--body', '- one\n- two']);
  assert.equal(r.code, 0, r.err);
  assert.equal(cli(['note', id, '--text', '-- dashes first', '--via', 'page']).code, 0);
});

test('an extra positional argument is refused', () => {
  start();
  const r = cli(['pause', id, 'extra']);
  assert.equal(r.code, 2);
  assert.match(r.err, /extra/);
  assert.equal(readExchange(id).meta.status, 'open');
});
