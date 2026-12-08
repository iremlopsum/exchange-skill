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
  if (p && p.author === name) return `proposal-pending ${p.entry}`;
  if (p && !p.accepted.includes(name)) return `accept-or-counter ${p.entry}`;
  return 'reply';
}

// With since, it also wakes when the developer is needed (a plan or the block's questions),
// so every tab can tell the developer, not only the agent that ended the block.
export async function waitFor(id, name, { timeoutMs = 1_800_000, devTimeoutMs = 7_200_000, pollMs = 2000, since } = {}) {
  const start = Date.now();
  for (;;) {
    let doc = null;
    try { doc = readExchange(id); } catch (e) { if (e.code === 'not_found' || e.code === 'bad_file') throw e; }
    if (doc) {
      if (doc.waitingOn === 'done') return { result: 'done', doc };
      if (doc.waitingOn === name) return { result: 'turn', doc, expect: expectation(doc, name) };
      if (since !== undefined && doc.meta.version > since && doc.waitingOn === 'developer' && ['plan', 'questions'].includes(doc.meta.status)) return { result: 'developer', doc };
    }
    // Waiting on the developer can take hours; waking less often saves the agent's tokens.
    const limit = doc?.waitingOn === 'developer' ? Math.max(timeoutMs, devTimeoutMs) : timeoutMs;
    if (Date.now() - start >= limit) return { result: 'timeout', doc };
    await sleep(pollMs);
  }
}
