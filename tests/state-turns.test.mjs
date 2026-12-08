import { test } from 'node:test';
import assert from 'node:assert/strict';
import { post, join, setRounds, ask, answer, close, openQuestions, openProposal } from '../lib/state.mjs';
import { parse, serialize } from '../lib/file.mjs';
import { peers, pair, joinAll } from './helpers/docs.mjs';

const P = () => joinAll(peers(), join);
const L = (o) => joinAll(pair(o), join);
const say = (d, name, tag = null, body = `${name} says`) => post(d, { name, body, tag });

test('newDoc round-trips through the file format', () => {
  const d = peers();
  assert.deepEqual(parse(serialize(d)), d);
});

test('three peers: turn goes bff, web, images, then round 2 starts with bff', () => {
  let d = P();
  assert.equal(d.waitingOn, 'web');
  d = say(d, 'web'); assert.equal(d.waitingOn, 'images');
  d = say(d, 'images'); assert.equal(d.waitingOn, 'bff'); assert.equal(d.meta.round, 2);
  assert.deepEqual(d.blocks[0].entries.map((e) => e.id), ['b1-r1-bff', 'b1-r1-web', 'b1-r1-images']);
});

test('a block of 5 rounds with two participants ends in summary, then questions waiting on developer', () => {
  let d = L();
  d = say(d, 'kit');
  for (let r = 2; r <= 5; r++) { d = say(d, 'app'); d = say(d, 'kit'); }
  assert.equal(d.meta.phase, 'summary');
  assert.equal(d.waitingOn, 'app');
  assert.throws(() => say(d, 'app'), { code: 'bad_state' });
  d = say(d, 'app', 'summary');
  d = say(d, 'kit', 'summary');
  assert.equal(d.meta.status, 'questions');
  assert.equal(d.waitingOn, 'developer');
});

test('max_rounds unlimited: round 6 starts normally', () => {
  let d = L({ maxRounds: 'unlimited' });
  d = say(d, 'kit');
  for (let r = 2; r <= 5; r++) { d = say(d, 'app'); d = say(d, 'kit'); }
  assert.equal(d.meta.phase, 'talk');
  assert.equal(d.meta.round, 6);
});

test('a full round of passes ends the block', () => {
  let d = say(P(), 'web'); d = say(d, 'images');
  d = say(d, 'bff', 'pass', ''); d = say(d, 'web', 'pass', ''); d = say(d, 'images', 'pass', '');
  assert.equal(d.meta.phase, 'summary');
  assert.equal(d.waitingOn, 'bff');
});

test('summary tag in talk phase ends the block early and counts as that summary', () => {
  let d = say(P(), 'web', 'summary');
  assert.equal(d.meta.phase, 'summary');
  assert.equal(d.waitingOn, 'images');
  d = say(d, 'images', 'summary');
  assert.equal(d.waitingOn, 'bff');
  d = say(d, 'bff', 'summary');
  assert.equal(d.meta.status, 'questions');
});

test('proposal accepted by both others gives status plan with outcome = proposal body', () => {
  let d = say(P(), 'web', 'proposal', 'THE PLAN');
  assert.deepEqual(openProposal(d), { entry: 'b1-r1-web', author: 'web', accepted: [] });
  d = say(d, 'images', 'accept');
  assert.equal(d.meta.status, 'open');
  d = say(d, 'bff', 'accept');
  assert.equal(d.meta.status, 'plan');
  assert.equal(d.waitingOn, 'developer');
  assert.equal(d.outcome, 'THE PLAN');
});

test('a reply instead of accept closes the proposal; a later accept throws bad_state', () => {
  let d = say(P(), 'web', 'proposal', 'PLAN');
  d = say(d, 'images');
  assert.equal(openProposal(d), null);
  assert.throws(() => say(d, 'bff', 'accept'), { code: 'bad_state' });
});

test('accept with an open question gives status questions', () => {
  let d = ask(L(), { from: 'kit', text: 'Hooks?' });
  d = say(d, 'kit', 'proposal', 'PLAN');
  d = say(d, 'app', 'accept');
  assert.equal(d.meta.status, 'questions');
  assert.equal(d.outcome, 'PLAN');
});

test('post out of turn throws not_your_turn; post by an invited participant throws bad_state', () => {
  assert.throws(() => say(P(), 'images'), { code: 'not_your_turn' });
  assert.throws(() => say(peers(), 'web'), { code: 'bad_state' });
});

test('post with a body containing "### x" throws bad_body', () => {
  assert.throws(() => post(P(), { name: 'web', body: 'hi\n### x' }), { code: 'bad_body' });
});

test('setRounds to 2 during round 3 ends the block after round 3', () => {
  let d = L({ maxRounds: 'unlimited' });
  d = say(d, 'kit'); d = say(d, 'app'); d = say(d, 'kit'); d = say(d, 'app');
  assert.equal(d.meta.round, 3);
  d = setRounds(d, { maxRounds: 2 });
  assert.equal(d.meta.phase, 'talk');
  d = say(d, 'kit');
  assert.equal(d.meta.phase, 'summary');
});

test('library mode: starter is requester, others are library', () => {
  assert.deepEqual(pair().participants.map((p) => p.role), ['requester', 'library']);
  assert.deepEqual(peers().participants.map((p) => p.role), ['peer', 'peer', 'peer']);
});

test('answer marks the question answered and appends a developer note with via', () => {
  let d = ask(L(), { from: 'kit', text: 'Hooks?' });
  assert.equal(openQuestions(d).length, 1);
  d = answer(d, { qid: 'q1', text: 'No hooks.', via: 'page' });
  assert.equal(openQuestions(d).length, 0);
  const note = d.blocks[0].entries.at(-1);
  assert.deepEqual(note, { id: 'b1-n1-developer', author: 'developer', tag: null, via: 'page', body: 'No hooks.' });
  assert.equal(d.questions[0].answer, 'b1-n1-developer');
});

test('close sets closed and waitingOn done', () => {
  const d = close(P());
  assert.equal(d.meta.status, 'closed');
  assert.equal(d.waitingOn, 'done');
});
