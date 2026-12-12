import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../lib/state.mjs';
import { parse, serialize } from '../lib/file.mjs';
import { peers, pair, joinAll, write } from './helpers/docs.mjs';

// Each wrapper bumps the version the way store.mutate does.
const W = (fn) => (d, args) => write(fn, d, args);
const post = W(S.post), join = W(S.join), leave = W(S.leave), remove = W(S.remove), begin = W(S.begin);
const note = W(S.note), ask = W(S.ask), answer = W(S.answer), pause = W(S.pause), resume = W(S.resume), close = W(S.close);
const { contextFor, changesFor, lastMessage } = S;

const P = () => joinAll(peers());
const say = (d, name, body = `${name} says`, extra = {}) => post(d, { name, body, ...extra });
const ids = (ms) => ms.map((m) => m.id);

test('newDoc starts gathering with the opening message and round-trips through the file format', () => {
  const d = peers();
  assert.equal(d.meta.status, 'gathering');
  assert.equal(d.meta.format, 5);
  assert.deepEqual(d.messages[0], { id: 'm1-bff', n: 1, author: 'bff', tag: null, ref: null, via: null, at: '2026-12-08T10:00Z', v: 1, attachments: [], body: 'opening' });
  assert.deepEqual(d.participants.map((p) => [p.name, p.role, p.state]), [['bff', 'peer', 'joined'], ['web', 'peer', 'joined'], ['images', 'peer', 'joined']]);
  assert.deepEqual(pair().participants.map((p) => p.role), ['requester', 'library']);
  assert.deepEqual(parse(serialize(d)), d);
});

test('any joined agent can post in any order', () => {
  let d = P();
  d = say(d, 'images'); d = say(d, 'images'); d = say(d, 'bff'); d = say(d, 'web');
  assert.deepEqual(ids(d.messages), ['m1-bff', 'm2-images', 'm3-images', 'm4-bff', 'm5-web']);
  assert.equal(lastMessage(d), 'm5-web');
  assert.deepEqual(parse(serialize(d)), d);
});

test('post is refused while gathering, paused or closed, and for a left participant', () => {
  assert.throws(() => say(peers(), 'web'), { code: 'bad_state' });
  assert.throws(() => say(pause(P()), 'web'), { code: 'bad_state' });
  assert.throws(() => say(close(P()), 'web'), { code: 'bad_state' });
  assert.throws(() => say(leave(P(), { name: 'web' }), 'web'), { code: 'bad_state' });
});

test('post by a participant marked rejoin is refused with code rejoin; join from the same path clears it', () => {
  let d = P();
  d.participants[1].state = 'rejoin';
  assert.throws(() => say(d, 'web'), (e) => e.code === 'rejoin' && e.message.includes('/exchange --join'));
  d = join(d, { name: 'web', path: '/r/web' });
  assert.equal(d.participants[1].state, 'joined');
  assert.equal(say(d, 'web').messages.at(-1).id, 'm2-web');
});

test('post checks the tag and its reference', () => {
  const d = say(P(), 'web');
  assert.throws(() => say(d, 'bff', 'x', { tag: 'ack', ref: 'm2-web' }), (e) => e.code === 'bad_state' && /ack/.test(e.message));
  assert.throws(() => say(d, 'bff', 'x', { tag: 're', ref: 'm9-web' }), { code: 'bad_state' });
  assert.throws(() => say(d, 'bff', 'x', { tag: 're' }), { code: 'bad_state' });
  assert.throws(() => say(d, 'bff', 'x', { tag: 'proposal', ref: 'm2-web' }), { code: 'bad_state' });
  assert.throws(() => say(d, 'bff', 'x', { tag: 'pass' }), { code: 'bad_state' });
  assert.throws(() => say(d, 'bff', 'x', { tag: 'approve', ref: 'm2-web' }), { code: 'bad_state' });
  assert.throws(() => say(d, 'bff', 'hi\n### x'), { code: 'bad_body' });
  const r = say(d, 'bff', 'Agreed.', { tag: 're', ref: 'm2-web' }).messages.at(-1);
  assert.deepEqual([r.id, r.tag, r.ref], ['m3-bff', 're', 'm2-web']);
  const l = say(d, 'images', 'Busy.', { tag: 'later', ref: 'm2-web' });
  assert.deepEqual(parse(serialize(l)), l);
});

test('posts that cross are both accepted', () => {
  let d = P();
  const v = d.meta.version; // web reads here
  d = say(d, 'bff', 'bff answers');
  d = say(d, 'web', 'web answers');
  assert.deepEqual(ids(d.messages), ['m1-bff', 'm2-bff', 'm3-web']);
  assert.deepEqual(ids(contextFor(d, { name: 'web', since: v, around: 'm3-web' }).crossed), ['m2-bff']);
});

test('contextFor returns the 3 messages before', () => {
  let d = P();
  for (const n of ['web', 'images', 'bff', 'web', 'images']) d = say(d, n);
  assert.deepEqual(ids(contextFor(d, { name: 'images', since: d.meta.version, around: 'm6-images' }).before), ['m3-images', 'm4-bff', 'm5-web']);
  const two = say(P(), 'web');
  assert.deepEqual(ids(contextFor(two, { name: 'web', since: two.meta.version, around: 'm2-web' }).before), ['m1-bff']);
  assert.deepEqual(contextFor(P(), { name: 'bff', since: 0, around: 'm1-bff' }).before, []);
  assert.throws(() => contextFor(P(), { name: 'bff', since: 0, around: 'm7-bff' }), { code: 'bad_state' });
});

test('a crossing message appears only in crossed', () => {
  let d = P();
  for (const n of ['web', 'images', 'bff', 'web']) d = say(d, n);
  const v = d.meta.version; // web reads here
  d = say(d, 'images', 'images answers');
  d = note(d, { text: 'Use the webhook.', via: 'page' });
  d = say(d, 'web', 'web answers');
  const { before, crossed } = contextFor(d, { name: 'web', since: v, around: 'm8-web' });
  assert.deepEqual(ids(crossed), ['m6-images', 'm7-developer']);
  assert.deepEqual(ids(before), ['m3-images', 'm4-bff', 'm5-web']);
});

test('own writes are not changes', () => {
  let d = P();
  const v = d.meta.version;
  d = ask(d, { from: 'web', text: 'Keep the old endpoint?' });
  d = say(d, 'web');
  d = say(d, 'web');
  assert.deepEqual(contextFor(d, { name: 'web', since: v, around: 'm3-web' }).crossed, []);
  assert.deepEqual(changesFor(d, 'web', v), []);
  assert.deepEqual(changesFor(d, 'bff', v), ['new 2']);
});

test('a developer note that crossed shows in crossed', () => {
  let d = P();
  const v = d.meta.version;
  d = note(d, { text: 'Skip the cache.', via: 'page' });
  d = say(d, 'web');
  const { crossed } = contextFor(d, { name: 'web', since: v, around: 'm3-web' });
  assert.deepEqual(crossed.map((m) => [m.id, m.via, m.body]), [['m2-developer', 'page', 'Skip the cache.']]);
});

test('changesFor orders by urgency', () => {
  let d = P();
  d = say(d, 'web'); d = say(d, 'images'); d = say(d, 'web');
  const v = d.meta.version;
  d = say(d, 'bff', '**@web** does the list endpoint page?');
  d = say(d, 'images', 'Ask @web-app, not me.');
  d = pause(d);
  assert.deepEqual(changesFor(d, 'web', v), ['paused', 'mention m5-bff', 'new 2']);
});

test('a mention is @name as a whole word', () => {
  let d = P();
  const v = d.meta.version;
  d = say(d, 'bff', 'mail web@images.dev or @web-app or @webby');
  assert.deepEqual(changesFor(d, 'web', v), ['new 1']);
  d = say(d, 'images', '@web: yes');
  assert.deepEqual(changesFor(d, 'web', v), ['mention m3-images', 'new 2']);
});

test('changesFor reports open after begin and resume, and closed after close', () => {
  let d = peers();
  let v = d.meta.version;
  assert.deepEqual(changesFor(d, 'web', v), []);
  d = begin(d);
  assert.deepEqual(changesFor(d, 'web', v), ['open']);
  d = pause(d);
  v = d.meta.version;
  d = resume(d);
  assert.deepEqual(changesFor(d, 'web', v), ['open']);
  v = d.meta.version;
  d = close(d);
  assert.deepEqual(changesFor(d, 'web', v), ['closed']);
  assert.deepEqual(changesFor(d, 'web', d.meta.version), []);
});

test('changesFor reads reactions, threads and proposals', () => {
  let d = P();
  d = say(d, 'web'); d = say(d, 'web', 'plan', { tag: 'proposal' }); d = say(d, 'images', 'plan b', { tag: 'proposal' });
  d = say(d, 'bff', 'plan c', { tag: 'proposal' }); d = say(d, 'images', 'plan d', { tag: 'proposal' });
  const v = d.meta.version;
  d = say(d, 'bff', 'ok', { tag: 'accept', ref: 'm3-web' });
  d = say(d, 'web', 'ok', { tag: 'accept', ref: 'm6-images' });
  d = note(d, { text: 'Approved.', via: 'page' });
  d = note(d, { text: 'Not yet.', via: 'page' });
  d = say(d, 'images', 'plan e', { tag: 'proposal' });
  const at = (id) => d.messages.find((m) => m.id === id).v;
  // Task 3 writes these rows; here they are set by hand.
  d.proposals = [
    { entry: 'm3-web', state: 'waiting', needs: ['bff', 'images'], accepted: ['bff', 'images'], by: null, v: at('m7-bff') },
    { entry: 'm4-images', state: 'approved', needs: ['bff', 'web'], accepted: [], by: 'm9-developer', v: at('m9-developer') },
    { entry: 'm5-bff', state: 'sent-back', needs: ['web', 'images'], accepted: [], by: 'm10-developer', v: at('m10-developer') },
    { entry: 'm6-images', state: 'waiting', needs: ['bff', 'web'], accepted: ['bff', 'web'], by: null, v: at('m8-web') },
    { entry: 'm11-images', state: 'open', needs: ['bff', 'web'], accepted: [], by: null, v: at('m11-images') },
  ];
  d.reactions = [{ entry: 'm2-web', kind: 'down', state: 'pending', reason: null, v: at('m10-developer') },
    { entry: 'm3-web', kind: 'down', state: 'pending', reason: null, v: v }];
  d.threads = [{ entry: 'm9-developer', agent: 'web', outcome: null, v: v, messages: [
    { author: 'web', via: null, at: '2026-12-08T10:00Z', v: v, body: 'Why?' },
    { author: 'developer', via: 'page', at: '2026-12-08T10:00Z', v: at('m10-developer'), body: 'Because.' }] }];
  assert.deepEqual(changesFor(d, 'web', v), ['thread-reply m9-developer', 'handle-reaction m2-web',
    'approved m4-images', 'sent-back m5-bff', 'approve-wait m3-web', 'accept-or-counter m11-images', 'new 4']);
  // Each agent's own accept completed one proposal, so that one isn't news to it.
  assert.deepEqual(changesFor(d, 'bff', v), ['approved m4-images', 'sent-back m5-bff', 'approve-wait m6-images',
    'accept-or-counter m11-images', 'new 4']);
  d.threads[0].outcome = 'Kept the developer\'s call.';
  d.threads[0].v = d.meta.version + 1;
  d.threads[0].messages.pop();
  assert.equal(changesFor(d, 'web', at('m10-developer'))[0], 'thread-reply m9-developer');
});

test('answer stores the developer text word for word and names the note', () => {
  let d = ask(P(), { from: 'web', text: 'Hooks\n  or polling?' });
  assert.deepEqual(d.questions[0], { id: 'q1', state: 'open', from: 'web', after: 'm1-bff', text: 'Hooks or polling?', options: [], answer: null, choice: null });
  assert.deepEqual(S.openQuestions(d).map((q) => q.id), ['q1']);
  const text = 'Hooks.  **Not** polling;\n\n- keep `GET /jobs` for  now';
  d = answer(d, { qid: 'q1', text, via: 'web-tab' });
  assert.equal(d.questions[0].answer, 'm2-developer');
  assert.equal(d.questions[0].state, 'answered');
  const m = d.messages.at(-1);
  assert.deepEqual([m.id, m.author, m.via, m.body], ['m2-developer', 'developer', 'web-tab', text]);
  assert.throws(() => answer(d, { qid: 'q1', text: 'again', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => answer(d, { qid: 'q9', text: 'x', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => note(d, { text: 'x', via: 'someone' }), { code: 'bad_state' });
  assert.deepEqual(parse(serialize(d)), d);
});

test('pause then resume restores open; notes and answers work while paused', () => {
  let d = ask(P(), { from: 'images', text: 'Quota?' });
  d = pause(d);
  assert.equal(d.meta.status, 'paused');
  assert.throws(() => pause(d), { code: 'bad_state' });
  d = note(d, { text: 'Thinking.', via: 'page' });
  d = answer(d, { qid: 'q1', text: 'No quota.', via: 'page' });
  d = resume(d);
  assert.equal(d.meta.status, 'open');
  assert.throws(() => resume(d), { code: 'bad_state' });
  assert.deepEqual(ids(d.messages), ['m1-bff', 'm2-developer', 'm3-developer']);
  assert.equal(say(d, 'images').messages.at(-1).id, 'm4-images');
});

test('begin needs two joined participants and only works while gathering', () => {
  const solo = S.newDoc({ id: 's', title: 'S', mode: 'peer', starter: { name: 'bff', path: '/r/bff' }, body: 'x' });
  assert.throws(() => begin(solo), { code: 'bad_state' });
  assert.throws(() => begin(leave(pair(), { name: 'kit' })), { code: 'bad_state' });
  assert.throws(() => begin(P()), { code: 'bad_state' });
});

test('remove marks a participant left and join from the same path rejoins it', () => {
  let d = say(P(), 'images');
  d = remove(d, { name: 'images' });
  assert.equal(d.participants[2].state, 'left');
  assert.equal(d.messages[1].author, 'images');
  assert.throws(() => remove(d, { name: 'images' }), { code: 'bad_state' });
  assert.throws(() => remove(d, { name: 'nobody' }), { code: 'bad_state' });
  d = join(d, { name: 'other-name', path: '/r/images' });
  assert.deepEqual(d.participants.map((p) => [p.name, p.state]), [['bff', 'joined'], ['web', 'joined'], ['images', 'joined']]);
  d = leave(d, { name: 'web' });
  assert.equal(d.participants[1].state, 'left');
  d = join(d, { name: 'web', path: '/r/web' });
  assert.equal(d.participants[1].state, 'joined');
  assert.deepEqual(parse(serialize(d)), d);
});

test('a repo can join after the start; names stay unique', () => {
  let d = join(P(), { name: 'ops', path: '/r/ops' });
  assert.deepEqual(d.participants.at(-1), { name: 'ops', path: '/r/ops', role: 'peer', state: 'joined' });
  assert.throws(() => join(d, { name: 'ops', path: '/r/ops2' }), { code: 'bad_state' });
  assert.throws(() => join(d, { name: 'developer', path: '/r/dev' }), { code: 'bad_state' });
  assert.throws(() => join(close(d), { name: 'late', path: '/r/late' }), { code: 'bad_state' });
  assert.equal(say(d, 'ops').messages.at(-1).id, 'm2-ops');
});

test('leave and remove are refused once the exchange is closed', () => {
  const d = close(P());
  assert.throws(() => leave(d, { name: 'web' }), { code: 'bad_state', message: /closed/ });
  assert.throws(() => remove(d, { name: 'web' }), { code: 'bad_state', message: /closed/ });
});
