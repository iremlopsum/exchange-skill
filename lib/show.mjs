// What `show` prints for an agent: the current state, then messages in file form.
import { ExchangeError, formatMessage, formatThread } from './file.mjs';
import { lastMessage, openQuestions } from './state.mjs';

// With `filesDir`, each image prints as an `  attached: <absolute path>` line under its heading.
export const formatMessages = (messages, filesDir) => (messages.length ? messages.map((m) => formatMessage(m, { filesDir })).join('\n\n') : '(none)');

const names = (l) => (l.length ? l.join(', ') : 'nobody');
export const formatProposal = (p) => `proposal ${p.entry} [${p.state}]: needs ${names(p.needs)}; accepted by ${names(p.accepted)}`;

function participantLines(doc) {
  const w = Math.max(...doc.participants.map((p) => p.name.length));
  const pw = Math.max(...doc.participants.map((p) => p.path.length));
  const sw = Math.max(...doc.participants.map((p) => p.state.length));
  return doc.participants.map((p) => {
    const last = doc.messages.findLast((m) => m.author === p.name);
    return `${p.name.padEnd(w)}  ${p.path.padEnd(pw)}  ${p.state.padEnd(sw)}  ${last ? `last message ${last.at}` : 'no messages yet'}`;
  });
}

// With `after`, only the messages after it, plus the 3 before the first new one as context.
export function formatShow(doc, { after, filePath, filesDir }) {
  const m = doc.meta;
  const out = [`file: ${filePath}`, `title: ${m.title}`, `mode: ${m.mode}  status: ${m.status}`, `version: ${m.version}`,
    '', 'participants:', ...participantLines(doc)];
  for (const q of openQuestions(doc)) {
    out.push(`open question ${q.id} (${q.from}): ${q.text}`, ...q.options.map((t, i) => `  (${String.fromCharCode(97 + i)}) ${t}`));
  }
  for (const p of doc.proposals) if (p.state === 'open' || p.state === 'waiting') out.push(formatProposal(p));
  for (const r of doc.reactions) {
    if (r.kind === 'down' && r.state === 'pending') out.push(`pending 👎: ${r.entry}${r.reason ? ` ${JSON.stringify(r.reason)}` : ''}`);
  }
  const threads = doc.threads.filter((t) => t.outcome === null);
  if (threads.length) out.push('', 'open threads:', '', threads.map(formatThread).join('\n\n'));

  if (after === undefined) {
    out.push('', 'messages:', '', formatMessages(doc.messages, filesDir));
  } else {
    const i = doc.messages.findIndex((x) => x.id === after);
    if (i < 0) throw new ExchangeError('bad_state', `No message ${after}; run show without --after to read everything.`);
    out.push('', 'context (already seen):', '', formatMessages(doc.messages.slice(Math.max(0, i - 2), i + 1), filesDir),
      '', 'new:', '', formatMessages(doc.messages.slice(i + 1), filesDir));
  }
  out.push('', `last message: ${lastMessage(doc) ?? 'none'}`);
  return out.join('\n');
}
