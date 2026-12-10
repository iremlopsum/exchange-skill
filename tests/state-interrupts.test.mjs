import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../lib/state.mjs';
import { parse, serialize } from '../lib/file.mjs';
import { peers, joinAll, write } from './helpers/docs.mjs';

// Each wrapper bumps the version the way store.mutate does.
const W = (fn) => (d, args) => write(fn, d, args);
const post = W(S.post), note = W(S.note), pause = W(S.pause), close = W(S.close);
const react = W(S.react), unreact = W(S.unreact), ack = W(S.ack);
const openThread = W(S.openThread), threadReply = W(S.threadReply), closeThread = W(S.closeThread);
const { changesFor } = S;

const now = new Date('2026-12-08T11:00:00Z');
const P = () => joinAll(peers());
const say = (d, name, body = `${name} says`, extra = {}) => post(d, { name, body, ...extra });
// m2-web, m3-images
const talk = () => say(say(P(), 'web'), 'images');
const down = (d, entry, reason = null) => react(d, { entry, kind: 'down', reason, via: 'page' });
const rt = (d) => { assert.deepEqual(parse(serialize(d)), d); return d; };

test('a 👎 sets the reaction pending and gives handle-reaction to its author only', () => {
  let d = talk();
  const v = d.meta.version;
  d = rt(down(d, 'm2-web', 'Why  twelve\nhours?'));
  assert.deepEqual(d.reactions, [{ entry: 'm2-web', kind: 'down', state: 'pending', reason: 'Why  twelve\nhours?', v: d.meta.version }]);
  assert.deepEqual(changesFor(d, 'web', v), ['handle-reaction m2-web']);
  assert.deepEqual(changesFor(d, 'images', v), []);
  assert.deepEqual(changesFor(d, 'bff', v), []);
  // Nobody is blocked, including the author.
  assert.equal(say(say(d, 'images'), 'web').messages.at(-1).id, 'm5-web');
  d = react(d, { entry: 'm3-images', kind: 'up', via: 'page' });
  assert.deepEqual(d.reactions[1], { entry: 'm3-images', kind: 'up', state: null, reason: null, v: d.meta.version });
  assert.deepEqual(changesFor(d, 'images', v), []);
  const n = note(d, { text: 'Use hooks.', via: 'page' });
  assert.throws(() => react(n, { entry: 'm4-developer', kind: 'up', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => react(d, { entry: 'm2-web', kind: 'sideways', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => react(d, { entry: 'm9-web', kind: 'down', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => react(d, { entry: 'm2-web', kind: 'down' }), (e) => e.code === 'bad_state' && /source is missing/.test(e.message));
  // A pending 👎 can still be taken back.
  d = unreact(d, { entry: 'm2-web' });
  assert.deepEqual(d.reactions.map((r) => r.entry), ['m3-images']);
  assert.throws(() => unreact(d, { entry: 'm2-web' }), { code: 'bad_state' });
});

test('two 👎 on one author are both pending at once', () => {
  let d = say(talk(), 'web');
  const v = d.meta.version;
  d = down(d, 'm2-web');
  d = down(d, 'm4-web');
  assert.deepEqual(d.reactions.map((r) => [r.entry, r.state]), [['m2-web', 'pending'], ['m4-web', 'pending']]);
  assert.deepEqual(changesFor(d, 'web', v), ['handle-reaction m2-web', 'handle-reaction m4-web']);
  d = ack(d, { name: 'web', entry: 'm4-web', body: 'Will drop the cache.' });
  assert.deepEqual(d.reactions.map((r) => [r.entry, r.state]), [['m2-web', 'pending'], ['m4-web', 'handled']]);
  // No queue while paused either.
  const p = down(pause(talk()), 'm3-images');
  assert.equal(p.reactions[0].state, 'pending');
});

test('ack handles the 👎 and refuses when there is none', () => {
  let d = down(talk(), 'm3-images');
  assert.throws(() => ack(d, { name: 'web', entry: 'm2-web', body: 'ok' }), { code: 'bad_state' });
  assert.throws(() => ack(d, { name: 'web', entry: 'm3-images', body: 'ok' }), { code: 'bad_state' });
  assert.throws(() => ack(d, { name: 'images', entry: 'm3-images', body: ' ' }), { code: 'bad_body' });
  assert.throws(() => ack(pause(d), { name: 'images', entry: 'm3-images', body: 'ok' }), { code: 'bad_state' });
  const v = d.meta.version;
  d = rt(ack(d, { name: 'images', entry: 'm3-images', body: 'I will use one hour.', now }));
  const m = d.messages.at(-1);
  assert.deepEqual(m, { id: 'm4-images', n: 4, author: 'images', tag: 'ack', ref: 'm3-images', via: null, at: '2026-12-08T11:00Z', v: d.meta.version, attachments: [], body: 'I will use one hour.' });
  assert.deepEqual(d.reactions[0], { entry: 'm3-images', kind: 'down', state: 'handled', reason: null, v: d.meta.version });
  assert.deepEqual(changesFor(d, 'images', v), []);
  assert.deepEqual(changesFor(d, 'bff', v), ['new 1']);
  assert.throws(() => ack(d, { name: 'images', entry: 'm3-images', body: 'again' }), { code: 'bad_state' });
  // A handled 👎 can't be silently taken back; a new reaction replaces it instead.
  assert.throws(() => unreact(d, { entry: 'm3-images' }), { code: 'bad_state' });
});

test('a new reaction replaces a handled or pending 👎', () => {
  let d = ack(down(talk(), 'm3-images'), { name: 'images', entry: 'm3-images', body: 'Will shorten it.' });
  let v = d.meta.version;
  // The developer changes their mind: a new 👎 is pending again and wakes the author.
  d = rt(down(d, 'm3-images', 'Still too long.'));
  assert.deepEqual(d.reactions, [{ entry: 'm3-images', kind: 'down', state: 'pending', reason: 'Still too long.', v: d.meta.version }]);
  assert.deepEqual(changesFor(d, 'images', v), ['handle-reaction m3-images']);
  // A 👎 on a pending one updates the reason and version.
  v = d.meta.version;
  d = down(d, 'm3-images', 'Use one hour.');
  assert.deepEqual(d.reactions, [{ entry: 'm3-images', kind: 'down', state: 'pending', reason: 'Use one hour.', v: d.meta.version }]);
  assert.deepEqual(changesFor(d, 'images', v), ['handle-reaction m3-images']);
  // A 👍 clears a pending 👎 ...
  d = react(d, { entry: 'm3-images', kind: 'up', via: 'page' });
  assert.deepEqual(d.reactions, [{ entry: 'm3-images', kind: 'up', state: null, reason: null, v: d.meta.version }]);
  // ... and a handled one.
  let h = ack(down(talk(), 'm2-web'), { name: 'web', entry: 'm2-web', body: 'Fixed.' });
  h = rt(react(h, { entry: 'm2-web', kind: 'up', via: 'page' }));
  assert.deepEqual(h.reactions.map((r) => [r.entry, r.kind, r.state]), [['m2-web', 'up', null]]);
  h = unreact(h, { entry: 'm2-web' });
  assert.deepEqual(h.reactions, []);
});

test("a thread doesn't pause the exchange; other agents can still post", () => {
  let d = note(talk(), { text: 'Use the webhook.', via: 'page' });
  d = rt(openThread(d, { name: 'images', entry: 'm4-developer', body: 'Webhooks drop events.', now }));
  assert.equal(d.meta.status, 'open');
  assert.deepEqual(d.threads, [{ entry: 'm4-developer', agent: 'images', outcome: null, v: d.meta.version,
    messages: [{ author: 'images', via: null, at: '2026-12-08T11:00Z', v: d.meta.version, body: 'Webhooks drop events.' }] }]);
  d = say(d, 'web');
  d = say(d, 'bff');
  d = say(d, 'images');
  assert.equal(d.messages.at(-1).id, 'm7-images');
  const fresh = note(talk(), { text: 'Use the webhook.', via: 'page' });
  assert.throws(() => openThread(pause(fresh), { name: 'images', entry: 'm4-developer', body: 'x' }), { code: 'bad_state' });
  assert.throws(() => openThread(close(fresh), { name: 'images', entry: 'm4-developer', body: 'x' }), { code: 'bad_state' });
  assert.throws(() => openThread(peers(), { name: 'web', entry: 'm1-bff', body: 'x' }), { code: 'bad_state' });
  assert.throws(() => openThread(fresh, { name: 'images', entry: 'm9-developer', body: 'x' }), { code: 'bad_state' });
  assert.throws(() => openThread(fresh, { name: 'images', entry: 'm4-developer', body: '' }), { code: 'bad_body' });
  assert.throws(() => openThread(fresh, { name: 'images', entry: 'm4-developer', body: '## x' }), { code: 'bad_body' });
});

test('one open thread per agent; a second agent can open its own', () => {
  let d = note(talk(), { text: 'Use the webhook.', via: 'page' });
  d = openThread(d, { name: 'images', entry: 'm4-developer', body: 'Webhooks drop events.' });
  assert.throws(() => openThread(d, { name: 'images', entry: 'm2-web', body: 'And this.' }), { code: 'bad_state' });
  d = rt(openThread(d, { name: 'web', entry: 'm4-developer', body: 'We poll anyway.' }));
  assert.deepEqual(d.threads.map((t) => [t.agent, t.outcome]), [['images', null], ['web', null]]);
  assert.throws(() => threadReply(d, { author: 'developer', body: 'Which?', via: 'page' }), { code: 'bad_state' });
  d = threadReply(d, { agent: 'web', author: 'developer', body: 'Why poll?', via: 'page' });
  assert.deepEqual(d.threads.map((t) => t.messages.length), [1, 2]);
  d = closeThread(d, { agent: 'images', outcome: 'keep', via: 'page' });
  d = openThread(d, { name: 'images', entry: 'm2-web', body: 'Now this one.' });
  assert.deepEqual(d.threads.map((t) => [t.entry, t.agent, t.outcome !== null]),
    [['m4-developer', 'images', true], ['m4-developer', 'web', false], ['m2-web', 'images', false]]);
});

test('closing a thread stores the outcome word for word as a developer note and marks the 👎 handled', () => {
  let d = down(talk(), 'm2-web', 'Too long.');
  d = openThread(d, { name: 'web', entry: 'm2-web', body: 'Big shops need twelve hours.' });
  // Opening a thread is the author's answer to the 👎.
  assert.equal(d.reactions[0].state, 'handled');
  d = threadReply(d, { agent: 'web', author: 'developer', body: 'How big?', via: 'page' });
  d = threadReply(d, { author: 'web', body: 'Ten thousand photos.' });
  const v = d.meta.version;
  const text = 'Fine,  re-sign\n\n**on demand**.';
  d = rt(closeThread(d, { agent: 'web', outcome: 'yield', text, via: 'web-tab', now }));
  const m = d.messages.at(-1);
  assert.deepEqual(m, { id: 'm4-developer', n: 4, author: 'developer', tag: null, ref: null, via: 'web-tab', at: '2026-12-08T11:00Z',
    v: d.meta.version, attachments: [], body: `The agent was right.\n\n${text}` });
  assert.equal(d.threads[0].outcome, `The agent was right. ${JSON.stringify(text)}`);
  assert.equal(d.threads[0].v, d.meta.version);
  assert.deepEqual(changesFor(d, 'web', v), ['thread-reply m2-web', 'new 1']);
  assert.deepEqual(changesFor(d, 'bff', v), ['new 1']);
  assert.throws(() => closeThread(d, { agent: 'web', outcome: 'keep', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => threadReply(d, { author: 'web', body: 'One more thing.' }), { code: 'bad_state' });

  // A 👎 that lands while the thread is open is settled by the close.
  let e = openThread(talk(), { name: 'web', entry: 'm2-web', body: 'Let me explain m2.' });
  e = down(e, 'm2-web');
  assert.equal(e.reactions[0].state, 'pending');
  assert.throws(() => closeThread(e, { agent: 'web', outcome: 'maybe', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => closeThread(e, { agent: 'web', outcome: 'keep' }), (err) => err.code === 'bad_state' && /source is missing/.test(err.message));
  e = rt(closeThread(e, { agent: 'web', outcome: 'keep', via: 'page' }));
  assert.equal(e.reactions[0].state, 'handled');
  assert.equal(e.threads[0].outcome, "Kept the developer's call.");
  assert.equal(e.messages.at(-1).body, "Kept the developer's call.");
});

test('threadReply from the developer gives thread-reply to that agent only', () => {
  let d = note(talk(), { text: 'Use the webhook.', via: 'page' });
  d = openThread(d, { name: 'images', entry: 'm4-developer', body: 'Webhooks drop events.' });
  d = openThread(d, { name: 'web', entry: 'm4-developer', body: 'We poll anyway.' });
  const v = d.meta.version;
  d = rt(threadReply(d, { agent: 'images', author: 'developer', body: 'Which  events?\n\nAll?', via: 'page', now }));
  assert.deepEqual(d.threads[0].messages.at(-1), { author: 'developer', via: 'page', at: '2026-12-08T11:00Z', v: d.meta.version, body: 'Which  events?\n\nAll?' });
  assert.deepEqual(changesFor(d, 'images', v), ['thread-reply m4-developer']);
  assert.deepEqual(changesFor(d, 'web', v), []);
  assert.deepEqual(changesFor(d, 'bff', v), []);
  // Either side may reply again without waiting for the other.
  d = threadReply(d, { agent: 'images', author: 'developer', body: 'And retries?', via: 'page' });
  const w = d.meta.version;
  d = threadReply(d, { author: 'images', body: 'Retries.' });
  d = threadReply(d, { author: 'images', body: 'And timeouts.' });
  assert.deepEqual(d.threads[0].messages.map((m) => [m.author, m.via]),
    [['images', null], ['developer', 'page'], ['developer', 'page'], ['images', null], ['images', null]]);
  assert.deepEqual(changesFor(d, 'images', w), []);
  // Replies still work while paused.
  d = threadReply(pause(d), { agent: 'web', author: 'developer', body: 'Noted.', via: 'page' });
  assert.equal(d.threads[1].messages.length, 2);
  assert.throws(() => threadReply(d, { agent: 'images', author: 'developer', body: 'x' }), (e) => e.code === 'bad_state' && /source is missing/.test(e.message));
  assert.throws(() => threadReply(d, { agent: 'bff', author: 'developer', body: 'x', via: 'page' }), { code: 'bad_state' });
  assert.throws(() => threadReply(d, { author: 'bff', body: 'x' }), { code: 'bad_state' });
  assert.throws(() => threadReply(d, { agent: 'web', author: 'images', body: 'x' }), { code: 'bad_state' });
  assert.throws(() => threadReply(d, { author: 'images', body: '' }), { code: 'bad_body' });
});
