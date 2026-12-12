import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAnswer } from '../ui/composer.js';

const qs = [
  { id: 'q1', state: 'answered', options: [] },
  { id: 'q2', state: 'open', options: ['Hooks', 'Polling'] },
  { id: 'q3', state: 'open', options: [] },
];

test('parseAnswer reads a question, a picked option and the words after it', () => {
  assert.deepEqual(parseAnswer('q2 (b) Only for now.', qs), { qid: 'q2', choice: 'b', text: 'Only for now.' });
  assert.deepEqual(parseAnswer('q2 (a)', qs), { qid: 'q2', choice: 'a', text: '' });
  assert.deepEqual(parseAnswer('q2 Neither.', qs), { qid: 'q2', choice: null, text: 'Neither.' });
});

test('parseAnswer without a question id answers the first open question', () => {
  assert.deepEqual(parseAnswer('(b)', qs), { qid: 'q2', choice: 'b', text: '' });
  assert.deepEqual(parseAnswer('Hooks, please.', qs), { qid: 'q2', choice: null, text: 'Hooks, please.' });
});

test('parseAnswer keeps "(a)" as words when the question has no options', () => {
  assert.deepEqual(parseAnswer('q3 (a) is fine', qs), { qid: 'q3', choice: null, text: '(a) is fine' });
});

test('parseAnswer explains a letter the question does not offer, and an empty answer', () => {
  assert.deepEqual(parseAnswer('q2 (c)', qs), { error: 'q2 offers (a) and (b).' });
  assert.deepEqual(parseAnswer('q2', qs), { error: 'Write the answer after /answer q2, or pick an option like (a).' });
  assert.deepEqual(parseAnswer('q3', qs), { error: 'Write the answer after /answer q3.' });
  assert.deepEqual(parseAnswer('x', [qs[0]]), { error: 'There is no open question to answer.' });
});
