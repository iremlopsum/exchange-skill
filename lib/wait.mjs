// Blocks until it's an agent's turn. Agents run this in the background so the harness
// wakes them when it exits; it never decides what to write, only that it's time.
import { readExchange } from './store.mjs';
import { openProposal } from './state.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function expectation(doc, name) {
  if (doc.meta.status === 'thread') {
    const t = doc.threads.find((x) => x.outcome === null);
    return `thread-reply ${t.entry}`;
  }
  if (doc.meta.handling) return `handle-reaction ${doc.meta.handling}`;
  if (doc.meta.phase === 'summary') return 'summary';
  const p = openProposal(doc);
  if (p && !p.accepted.includes(name) && !p.entry.endsWith(`-${name}`)) return `accept-or-counter ${p.entry}`;
  return 'reply';
}

export async function waitFor(id, name, { timeoutMs = 1_800_000, pollMs = 2000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    let doc = null;
    try { doc = readExchange(id); } catch (e) { if (e.code === 'not_found') throw e; }
    if (doc) {
      if (doc.waitingOn === 'done') return { result: 'done', doc };
      if (doc.waitingOn === name) return { result: 'turn', doc, expect: expectation(doc, name) };
    }
    if (Date.now() >= until) return { result: 'timeout', doc };
    await sleep(pollMs);
  }
}
