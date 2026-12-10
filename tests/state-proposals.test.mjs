import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../lib/state.mjs';
import { parse, serialize } from '../lib/file.mjs';
import { peers, joinAll, write } from './helpers/docs.mjs';

// Each wrapper bumps the version the way store.mutate does.
const W = (fn) => (d, args) => write(fn, d, args);
const post = W(S.post), join = W(S.join), leave = W(S.leave), remove = W(S.remove);
const approve = W(S.approve), sendBack = W(S.sendBack);
const { changesFor } = S;

const P = () => joinAll(peers());
const say = (d, name, body = `${name} says`, extra = {}) => post(d, { name, body, ...extra });
const propose = (d, name, body = `${name} plan`) => say(d, name, body, { tag: 'proposal' });
const accept = (d, name, p) => say(d, name, '', { tag: 'accept', ref: p });
const counter = (d, name, p, body = 'Change the order.') => say(d, name, body, { tag: 'counter', ref: p });
const row = (d, p) => d.proposals.find((x) => x.entry === p);
const rt = (d) => { assert.deepEqual(parse(serialize(d)), d); return d; };

test('a proposal waits for the developer once every needed participant accepts', () => {
  let d = rt(propose(P(), 'bff'));
  assert.deepEqual(row(d, 'm2-bff'), { entry: 'm2-bff', state: 'open', needs: ['web', 'images'], accepted: [], by: null, v: d.meta.version });
  d = accept(d, 'web', 'm2-bff');
  assert.equal(row(d, 'm2-bff').state, 'open');
  assert.deepEqual(row(d, 'm2-bff').accepted, ['web']);
  const v = d.meta.version;
  d = rt(accept(d, 'images', 'm2-bff'));
  assert.deepEqual(row(d, 'm2-bff'), { entry: 'm2-bff', state: 'waiting', needs: ['web', 'images'], accepted: ['web', 'images'], by: null, v: d.meta.version });
  assert.equal(d.meta.status, 'open');
  assert.ok(changesFor(d, 'bff', v).includes('approve-wait m2-bff'));
  assert.ok(changesFor(d, 'web', v).includes('approve-wait m2-bff'));
  // images's own accept completed it, so it isn't news to images.
  assert.deepEqual(changesFor(d, 'images', v), []);
});

test('a plain message does not counter a proposal; counter does', () => {
  let d = propose(P(), 'bff');
  d = say(d, 'web', 'Unrelated: the bucket is ready.');
  d = say(d, 'images', 'About the plan: maybe.', { tag: 're', ref: 'm2-bff' });
  assert.equal(row(d, 'm2-bff').state, 'open');
  d = rt(counter(d, 'web', 'm2-bff', 'Use the webhook instead.'));
  assert.deepEqual(row(d, 'm2-bff'), { entry: 'm2-bff', state: 'countered', needs: ['web', 'images'], accepted: [], by: 'm5-web', v: d.meta.version });
  assert.throws(() => accept(d, 'images', 'm2-bff'), { code: 'bad_state' });
  assert.throws(() => counter(d, 'images', 'm2-bff'), { code: 'bad_state' });
});

test('the developer can approve a proposal nobody accepted yet', () => {
  let d = propose(P(), 'web');
  d = rt(approve(d, { entry: 'm2-web', via: 'page' }));
  const m = d.messages.at(-1);
  assert.deepEqual([m.id, m.author, m.tag, m.ref, m.via, m.body], ['m3-developer', 'developer', 'approve', 'm2-web', 'page', '']);
  assert.deepEqual(row(d, 'm2-web'), { entry: 'm2-web', state: 'approved', needs: ['bff', 'images'], accepted: [], by: 'm3-developer', v: d.meta.version });
  assert.equal(d.meta.status, 'open');
  assert.equal(say(d, 'images').messages.at(-1).id, 'm4-images');
  assert.throws(() => approve(d, { entry: 'm2-web', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => sendBack(d, { entry: 'm2-web', text: 'No.', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => approve(d, { entry: 'm1-bff', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => approve(propose(P(), 'web'), { entry: 'm2-web' }), (e) => e.code === 'bad_state' && /source is missing/.test(e.message));
  assert.throws(() => approve(S.close(propose(P(), 'web')), { entry: 'm2-web', via: 'page' }), { code: 'bad_state' });
});

test('send back records the developer text and closes the proposal; the exchange stays open', () => {
  let d = accept(propose(P(), 'images'), 'bff', 'm2-images');
  d = accept(d, 'web', 'm2-images');
  assert.equal(row(d, 'm2-images').state, 'waiting');
  const v = d.meta.version;
  const text = 'Not yet.  **Split** it:\n\n- upload first';
  assert.throws(() => sendBack(d, { entry: 'm2-images', text: '  ', via: 'page' }), { code: 'bad_body' });
  d = rt(sendBack(d, { entry: 'm2-images', text, via: 'web-tab' }));
  const m = d.messages.at(-1);
  assert.deepEqual([m.id, m.author, m.tag, m.ref, m.via, m.body], ['m5-developer', 'developer', 'send-back', 'm2-images', 'web-tab', text]);
  assert.equal(row(d, 'm2-images').state, 'sent-back');
  assert.equal(row(d, 'm2-images').by, 'm5-developer');
  assert.equal(d.meta.status, 'open');
  for (const n of ['bff', 'web', 'images']) assert.deepEqual(changesFor(d, n, v), ['sent-back m2-images', 'new 1']);
  assert.throws(() => sendBack(d, { entry: 'm2-images', text: 'Again.', via: 'page' }), { code: 'bad_state' });
});

test('a participant who joined after the proposal is not needed', () => {
  let d = propose(P(), 'bff');
  d = join(d, { name: 'ops', path: '/r/ops' });
  d = propose(d, 'web');
  assert.deepEqual(row(d, 'm2-bff').needs, ['web', 'images']);
  assert.deepEqual(row(d, 'm3-web').needs, ['bff', 'images', 'ops']);
  d = accept(d, 'web', 'm2-bff');
  d = accept(d, 'images', 'm2-bff');
  assert.equal(row(d, 'm2-bff').state, 'waiting');
  // A migrated agent marked rejoin is still a member; one that left is not.
  let r = P();
  r.participants[2].state = 'rejoin';
  assert.deepEqual(row(propose(r, 'bff'), 'm2-bff').needs, ['web', 'images']);
  assert.deepEqual(row(propose(leave(P(), { name: 'web' }), 'bff'), 'm2-bff').needs, ['images']);
});

test('leaving completes the acceptances', () => {
  let d = accept(propose(P(), 'bff'), 'web', 'm2-bff');
  const v = d.meta.version;
  d = rt(leave(d, { name: 'images' }));
  assert.deepEqual(row(d, 'm2-bff'), { entry: 'm2-bff', state: 'waiting', needs: ['web'], accepted: ['web'], by: null, v: d.meta.version });
  assert.deepEqual(changesFor(d, 'bff', v), ['approve-wait m2-bff']);
  assert.deepEqual(changesFor(d, 'web', v), ['approve-wait m2-bff']);
  const removed = remove(accept(propose(P(), 'bff'), 'web', 'm2-bff'), { name: 'images' });
  assert.equal(row(removed, 'm2-bff').state, 'waiting');
  // With everyone else gone a proposal waits at once, and its own post doesn't wake the author.
  const alone = remove(remove(P(), { name: 'web' }), { name: 'images' });
  const solo = propose(alone, 'bff');
  assert.equal(row(solo, 'm2-bff').state, 'waiting');
  assert.deepEqual(changesFor(solo, 'bff', alone.meta.version), []);
});

test('an agent that left and rejoined is not needed again', () => {
  let d = propose(P(), 'bff');
  d = leave(d, { name: 'images' });
  assert.deepEqual(row(d, 'm2-bff').needs, ['web']);
  d = join(d, { name: 'images', path: '/r/images' });
  assert.equal(d.participants[2].state, 'joined');
  d = rt(accept(d, 'web', 'm2-bff'));
  assert.deepEqual([row(d, 'm2-bff').state, row(d, 'm2-bff').needs], ['waiting', ['web']]);
  // Settled rows keep their record of who was needed.
  let a = approve(accept(accept(propose(P(), 'bff'), 'web', 'm2-bff'), 'images', 'm2-bff'), { entry: 'm2-bff', via: 'page' });
  a = leave(a, { name: 'images' });
  assert.deepEqual(row(a, 'm2-bff').needs, ['web', 'images']);
});

test('a proposal and a counter need text', () => {
  assert.throws(() => propose(P(), 'bff', ' '), { code: 'bad_body' });
  const d = propose(P(), 'bff');
  assert.throws(() => counter(d, 'web', 'm2-bff', ''), { code: 'bad_body' });
  assert.equal(accept(d, 'web', 'm2-bff').messages.at(-1).body, '');
});

test('several proposals can be open at once', () => {
  let d = propose(P(), 'bff');
  d = propose(d, 'web');
  d = propose(d, 'images');
  d = accept(d, 'web', 'm2-bff');
  d = counter(d, 'bff', 'm3-web');
  d = accept(d, 'bff', 'm4-images');
  d = rt(accept(d, 'web', 'm4-images'));
  assert.deepEqual(d.proposals.map((p) => [p.entry, p.state, p.accepted]),
    [['m2-bff', 'open', ['web']], ['m3-web', 'countered', []], ['m4-images', 'waiting', ['bff', 'web']]]);
  d = approve(d, { entry: 'm4-images', via: 'page' });
  d = approve(d, { entry: 'm2-bff', via: 'page' });
  assert.deepEqual(d.proposals.map((p) => [p.state, p.by]), [['approved', 'm10-developer'], ['countered', 'm6-bff'], ['approved', 'm9-developer']]);
});

test("you can't accept your own proposal or accept twice", () => {
  let d = propose(P(), 'bff');
  assert.throws(() => accept(d, 'bff', 'm2-bff'), { code: 'bad_state' });
  assert.throws(() => counter(d, 'bff', 'm2-bff'), { code: 'bad_state' });
  d = accept(d, 'web', 'm2-bff');
  assert.throws(() => accept(d, 'web', 'm2-bff'), { code: 'bad_state' });
  assert.throws(() => accept(d, 'web', 'm1-bff'), { code: 'bad_state' });
  assert.throws(() => counter(d, 'images', 'm3-web'), { code: 'bad_state' });
});

test('changesFor gives accept-or-counter to needed agents and approved to everyone', () => {
  const start = P();
  const v0 = start.meta.version;
  let d = propose(start, 'bff');
  d = join(d, { name: 'ops', path: '/r/ops' });
  assert.deepEqual(changesFor(d, 'web', v0), ['accept-or-counter m2-bff', 'new 1']);
  assert.deepEqual(changesFor(d, 'images', v0), ['accept-or-counter m2-bff', 'new 1']);
  assert.deepEqual(changesFor(d, 'bff', v0), []);
  assert.deepEqual(changesFor(d, 'ops', v0), ['new 1']);
  d = accept(d, 'web', 'm2-bff');
  assert.deepEqual(changesFor(d, 'web', v0), ['new 1']);
  const v = d.meta.version;
  d = approve(d, { entry: 'm2-bff', via: 'page' });
  for (const n of ['bff', 'web', 'images', 'ops']) assert.deepEqual(changesFor(d, n, v), ['approved m2-bff', 'new 1'], n);
});
