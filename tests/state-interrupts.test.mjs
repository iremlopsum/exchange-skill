import { test } from 'node:test';
import assert from 'node:assert/strict';
import { post, join, ask, note, pause, resume, react, unreact, ack, openThread, threadReply, closeThread, approve, sendBack } from '../lib/state.mjs';
import { parse, serialize } from '../lib/file.mjs';
import { peers, joinAll } from './helpers/docs.mjs';

const P = () => joinAll(peers(), join);
const say = (d, name, tag = null, body = `${name} says`) => post(d, { name, body, tag });
// round 1 complete: bff (opening), web, images; now waiting on bff in round 2
const R1 = () => say(say(P(), 'web'), 'images');
const rt = (d) => { assert.deepEqual(parse(serialize(d)), d); return d; };

test('pause then resume returns the turn to who had it', () => {
  let d = pause(R1());
  assert.equal(d.meta.status, 'paused');
  assert.equal(d.waitingOn, 'developer');
  d = rt(resume(d));
  assert.equal(d.meta.status, 'open');
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.meta.resume_to, null);
});

test("down on images's entry while waiting on bff hands the turn to images; ack returns it to bff", () => {
  let d = rt(react(R1(), { entry: 'b1-r1-images', kind: 'down', reason: 'too short', via: 'page' }));
  assert.equal(d.waitingOn, 'images');
  assert.equal(d.meta.handling, 'b1-r1-images');
  assert.equal(d.reactions[0].state, 'pending');
  d = rt(ack(d, { name: 'images', body: 'Will use 12 hours.' }));
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.meta.handling, null);
  assert.equal(d.reactions[0].state, 'handled');
  assert.equal(d.blocks[0].entries.at(-1).id, 'b1-a1-images');
  assert.equal(d.blocks[0].entries.at(-1).tag, 'ack');
});

test('post by bff while a down is pending throws', () => {
  const d = react(R1(), { entry: 'b1-r1-images', kind: 'down', reason: null, via: 'page' });
  assert.throws(() => say(d, 'bff'), { code: 'bad_state' });
});

test('downs on web and images back to back: the second is queued, handled after the first ack, then turn returns', () => {
  let d = react(R1(), { entry: 'b1-r1-web', kind: 'down', reason: null, via: 'page' });
  d = react(d, { entry: 'b1-r1-images', kind: 'down', reason: null, via: 'page' });
  assert.equal(d.reactions[1].state, 'queued');
  assert.equal(d.waitingOn, 'web');
  d = ack(d, { name: 'web', body: 'ok' });
  assert.equal(d.waitingOn, 'images');
  assert.equal(d.reactions[1].state, 'pending');
  d = ack(d, { name: 'images', body: 'ok' });
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.meta.resume_to, null);
});

test('a down while paused is queued and becomes pending on resume', () => {
  let d = pause(R1());
  d = react(d, { entry: 'b1-r1-web', kind: 'down', reason: null, via: 'page' });
  assert.equal(d.reactions[0].state, 'queued');
  assert.equal(d.waitingOn, 'developer');
  d = resume(d);
  assert.equal(d.waitingOn, 'web');
  assert.equal(d.reactions[0].state, 'pending');
  d = ack(d, { name: 'web', body: 'ok' });
  assert.equal(d.waitingOn, 'bff');
});

test('a down on an entry from an earlier block is handled the same way', () => {
  let d = say(R1(), 'bff', 'summary');
  d = say(d, 'web', 'summary'); d = say(d, 'images', 'summary');
  d = resume(d);
  assert.equal(d.meta.block, 2);
  d = react(d, { entry: 'b1-r1-web', kind: 'down', reason: null, via: 'page' });
  assert.equal(d.waitingOn, 'web');
  d = ack(d, { name: 'web', body: 'ok' });
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.blocks[1].entries.at(-1).id, 'b2-a1-web');
});

test('openThread on a pending down gives status thread; replies alternate; keep restores the turn', () => {
  let d = react(R1(), { entry: 'b1-r1-images', kind: 'down', reason: null, via: 'page' });
  d = rt(openThread(d, { name: 'images', entry: 'b1-r1-images', body: 'I disagree.' }));
  assert.equal(d.meta.status, 'thread');
  assert.equal(d.waitingOn, 'developer');
  assert.equal(d.reactions[0].state, 'handled');
  d = threadReply(d, { author: 'developer', body: 'Why?', via: 'page' });
  assert.equal(d.waitingOn, 'images');
  assert.throws(() => threadReply(d, { author: 'developer', body: 'again', via: 'page' }), { code: 'not_your_turn' });
  d = threadReply(d, { author: 'images', body: 'Because.' });
  assert.equal(d.waitingOn, 'developer');
  d = rt(closeThread(d, { outcome: 'keep', text: 'Use 12 hours.', via: 'page' }));
  assert.equal(d.meta.status, 'open');
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.threads[0].outcome, `Kept the developer's call. "Use 12 hours."`);
  assert.equal(d.blocks[0].entries.at(-1).author, 'developer');
  assert.equal(d.blocks[0].entries.at(-1).body, 'Use 12 hours.');
});

test('an agent-started thread on its own turn returns the turn to that agent when closed', () => {
  let d = ask(R1(), { from: 'developer', text: 'x' });
  d = openThread(d, { name: 'bff', entry: 'b1-r1-web', body: 'I want to reopen this.' });
  assert.equal(d.meta.status, 'thread');
  assert.equal(d.meta.resume_to, 'bff');
  d = closeThread(d, { outcome: 'yield', text: '', via: 'bff-tab' });
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.threads[0].outcome, 'The agent was right.');
});

test('react on a developer note throws bad_state', () => {
  const d = note(R1(), { text: 'n', via: 'page' });
  assert.throws(() => react(d, { entry: 'b1-n1-developer', kind: 'up', reason: null, via: 'page' }), { code: 'bad_state' });
  assert.throws(() => react(d, { entry: 'b9-r1-web', kind: 'up', reason: null, via: 'page' }), { code: 'bad_state' });
});

test('up reactions are recorded and can be removed', () => {
  let d = react(R1(), { entry: 'b1-r1-web', kind: 'up', reason: null, via: 'page' });
  assert.deepEqual(d.reactions, [{ entry: 'b1-r1-web', kind: 'up', state: null, reason: null }]);
  assert.equal(d.waitingOn, 'bff');
  d = unreact(d, { entry: 'b1-r1-web' });
  assert.deepEqual(d.reactions, []);
});

test('approve from plan gives agreed and done; sendBack starts block 2 with the note and the turn on the starter', () => {
  let d = say(R1(), 'bff', 'proposal', 'PLAN');
  d = say(d, 'web', 'accept'); d = say(d, 'images', 'accept');
  assert.equal(d.meta.status, 'plan');
  const a = approve(d);
  assert.equal(a.meta.status, 'agreed');
  assert.equal(a.waitingOn, 'done');
  const s = rt(sendBack(d, { text: 'Not yet.', via: 'page' }));
  assert.equal(s.meta.block, 2);
  assert.equal(s.meta.round, 1);
  assert.equal(s.meta.status, 'open');
  assert.equal(s.waitingOn, 'bff');
  assert.equal(s.outcome, null);
  assert.equal(s.blocks[1].entries[0].id, 'b2-n1-developer');
  assert.throws(() => approve(R1()), { code: 'bad_state' });
});

test('resume from questions starts a new block with the starter', () => {
  let d = say(R1(), 'bff', 'summary'); d = say(d, 'web', 'summary'); d = say(d, 'images', 'summary');
  assert.equal(d.meta.status, 'questions');
  d = rt(resume(d));
  assert.deepEqual([d.meta.block, d.meta.round, d.meta.phase, d.meta.status, d.waitingOn], [2, 1, 'talk', 'open', 'bff']);
  d = say(d, 'bff');
  assert.equal(d.blocks[1].entries[0].id, 'b2-r1-bff');
});

test('note while open does not change waitingOn', () => {
  const d = note(R1(), { text: 'Keep failed jobs 7 days.', via: 'web-tab' });
  assert.equal(d.waitingOn, 'bff');
  assert.equal(d.blocks[0].entries.at(-1).via, 'web-tab');
});
