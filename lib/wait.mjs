// Blocks until something the agent should read arrives. Agents run this in the background
// so the harness wakes them when it exits; it never decides what to write.
import { readExchange } from './store.mjs';
import { changesFor } from './state.mjs';
import { ExchangeError } from './file.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Resolves { result: 'changes' | 'left' | 'timeout', lines, doc }. After the first change it
// waits debounceMs and re-reads, so a burst of messages wakes the agent once.
export async function waitFor(id, name, { since, timeoutMs = 1_800_000, pollMs = 2000, debounceMs = 3000 } = {}) {
  const start = Date.now();
  for (;;) {
    const doc = readExchange(id);
    const me = doc.participants.find((p) => p.name === name);
    if (!me) throw new ExchangeError('bad_state', `"${name}" is not a participant in this exchange`);
    // A removed agent must stop listening, so this comes before any change it could act on.
    if (me.state === 'left') return { result: 'left', lines: ['left'], doc };
    if (me.state === 'rejoin') {
      throw new ExchangeError('rejoin', `This exchange moved to a new format. Ask the developer to run /exchange --join ${id} in this tab, then follow the new instructions.`);
    }
    if (changesFor(doc, name, since).length) {
      await sleep(debounceMs);
      const latest = readExchange(id);
      const lines = changesFor(latest, name, since);
      if (lines.length) return { result: 'changes', lines, doc: latest };
    } else if (Date.now() - start >= timeoutMs) {
      return { result: 'timeout', lines: [], doc };
    }
    await sleep(pollMs);
  }
}

// What the CLI prints: the change lines ("left" or "timeout" alone), then the version to pass as --since next.
export const formatWait = ({ result, lines, doc }) =>
  [...(result === 'timeout' ? ['timeout'] : lines), `version: ${doc.meta.version}`].join('\n');
