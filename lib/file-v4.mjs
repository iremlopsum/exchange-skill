// Reads and writes the exchange Markdown file. The file is the only source of truth,
// so parse() is strict: anything it can't place is an error, never silently dropped.

export class ExchangeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const STATUSES = ['gathering', 'open', 'paused', 'thread', 'questions', 'plan', 'agreed', 'closed'];
export const PHASES = ['talk', 'summary'];
export const MODES = ['library', 'peer'];
export const ROLES = ['requester', 'library', 'peer'];
export const TAGS = ['pass', 'proposal', 'accept', 'summary', 'ack'];
export const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

const META_KEYS = ['id', 'title', 'mode', 'status', 'phase', 'block', 'round', 'max_rounds', 'resume_to', 'handling', 'version', 'created'];
const ENTRY_RE = /^### (b\d+-(?:r\d+|n\d+|a\d+|s)-([a-z0-9][a-z0-9-]*))(?: \[([a-z]+)\])?(?: \(via ([a-z0-9-]+)\))?$/;
const THREAD_RE = /^## Thread (\S+) \(([a-z0-9][a-z0-9-]*)\)$/;
const TMSG_RE = /^#### ([a-z0-9][a-z0-9-]*)(?: \(via ([a-z0-9-]+)\))?$/;
const Q_RE = /^- \[(open|answered)\] (q\d+) \(([a-z0-9][a-z0-9-]*), b(\d+) r(\d+)\): (.*?)(?: → (b\d+-n\d+-developer))?$/;
const R_RE = /^- (\S+): (up|down)(?: (pending|queued|handled))?(?: (".*"))?$/;
const UNSAFE_LINE = /^(#{2,4} |Waiting on:)/;

export function assertSafeBody(body) {
  for (const line of String(body).split('\n')) {
    if (UNSAFE_LINE.test(line)) {
      throw new ExchangeError('bad_body', `A line starts with "${line.slice(0, 12)}", which would break the exchange file. Use **bold text** instead of headings, and don't write "Waiting on:" at the start of a line.`);
    }
  }
}

const trimBlank = (lines) => {
  let a = 0, b = lines.length;
  while (a < b && lines[a].trim() === '') a++;
  while (b > a && lines[b - 1].trim() === '') b--;
  return lines.slice(a, b).join('\n');
};

function scalar(v) {
  if (v === 'null') return null;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

export function parse(text, path = '(exchange file)') {
  const fail = (msg) => { throw new ExchangeError('bad_file', `${path}: ${msg}`); };
  const lines = text.replace(/\n$/, '').split('\n');

  const last = lines[lines.length - 1] ?? '';
  const wm = /^Waiting on: ([a-z0-9][a-z0-9-]*)$/.exec(last);
  if (!wm) fail('the last line must be "Waiting on: <name>"; it is missing or malformed');
  lines.pop();

  if (lines[0] !== '---') fail('missing frontmatter');
  const end = lines.indexOf('---', 1);
  if (end < 0) fail('frontmatter is not closed');
  const meta = {};
  const participants = [];
  for (const l of lines.slice(1, end)) {
    const i = l.indexOf(': ');
    if (i < 0) fail(`bad frontmatter line "${l}"`);
    const k = l.slice(0, i), v = l.slice(i + 2);
    if (k.startsWith('participant ')) {
      const name = k.slice(12);
      const [p, role, state] = v.split(' | ');
      if (!NAME_RE.test(name) || name === 'developer') fail(`bad participant name "${name}"`);
      if (!ROLES.includes(role) || !['joined', 'invited'].includes(state)) fail(`bad participant line "${l}"`);
      participants.push({ name, path: p, role, joined: state === 'joined' });
    } else if (k !== 'participants') {
      if (!META_KEYS.includes(k)) fail(`unknown frontmatter key "${k}"`);
      meta[k] = k === 'title' || k === 'created' || k === 'id' ? v : scalar(v);
    }
  }
  for (const k of META_KEYS) if (!(k in meta)) fail(`frontmatter key "${k}" is missing`);
  if (!STATUSES.includes(meta.status)) fail(`unknown status "${meta.status}"`);
  if (!PHASES.includes(meta.phase)) fail(`unknown phase "${meta.phase}"`);
  if (!MODES.includes(meta.mode)) fail(`unknown mode "${meta.mode}"`);
  if (meta.max_rounds !== 'unlimited' && !(Number.isInteger(meta.max_rounds) && meta.max_rounds > 0)) fail('max_rounds must be a positive number or "unlimited"');
  if (participants.length < 1) fail('an exchange needs at least one participant');

  // Split the rest into "## " sections.
  const sections = [];
  let cur = null;
  for (const l of lines.slice(end + 1)) {
    if (l.startsWith('## ')) { cur = { head: l, lines: [] }; sections.push(cur); }
    else if (cur) cur.lines.push(l);
    else if (l.trim() !== '' && !l.startsWith('# ')) fail(`unexpected text before the first section: "${l}"`);
  }

  const doc = { meta, participants, howItWorks: '', questions: [], reactions: [], blocks: [], threads: [], outcome: null, waitingOn: wm[1] };
  const authors = new Set([...participants.map((p) => p.name), 'developer']);

  for (const s of sections) {
    if (s.head === '## How it works') doc.howItWorks = trimBlank(s.lines);
    else if (s.head === '## Questions for the developer') {
      for (const l of s.lines.filter((x) => x.trim())) {
        const m = Q_RE.exec(l);
        if (!m) fail(`bad question line "${l}"`);
        doc.questions.push({ id: m[2], state: m[1], from: m[3], block: +m[4], round: +m[5], text: m[6], answer: m[7] ?? null });
      }
    } else if (s.head === '## Reactions') {
      for (const l of s.lines.filter((x) => x.trim())) {
        const m = R_RE.exec(l);
        if (!m) fail(`bad reaction line "${l}"`);
        doc.reactions.push({ entry: m[1], kind: m[2], state: m[3] ?? null, reason: m[4] ? JSON.parse(m[4]) : null });
      }
    } else if (/^## Block \d+$/.test(s.head)) {
      const block = { n: Number(s.head.slice(9)), entries: [] };
      let e = null;
      const flush = () => { if (e) { e.body = trimBlank(e.lines); delete e.lines; block.entries.push(e); } };
      for (const l of s.lines) {
        const m = ENTRY_RE.exec(l);
        if (m) {
          flush();
          if (!authors.has(m[2])) fail(`entry ${m[1]} is by unknown author "${m[2]}"`);
          if (m[3] && !TAGS.includes(m[3])) fail(`entry ${m[1]} has unknown tag "${m[3]}"`);
          e = { id: m[1], author: m[2], tag: m[3] ?? null, via: m[4] ?? null, lines: [] };
        } else if (l.startsWith('### ') || l.startsWith('#### ')) fail(`bad entry heading "${l}"`);
        else if (e) e.lines.push(l);
        else if (l.trim()) fail(`text outside an entry in ${s.head}`);
      }
      flush();
      doc.blocks.push(block);
    } else if (THREAD_RE.test(s.head)) {
      const [, entry, agent] = THREAD_RE.exec(s.head);
      const t = { entry, agent, messages: [], outcome: null };
      let msg = null;
      const flush = () => { if (msg) { msg.body = trimBlank(msg.lines); delete msg.lines; t.messages.push(msg); } };
      for (const l of s.lines) {
        const m = TMSG_RE.exec(l);
        if (m) { flush(); msg = { author: m[1], via: m[2] ?? null, lines: [] }; }
        else if (msg) msg.lines.push(l);
        else if (l.startsWith('Outcome: ')) t.outcome = l.slice(9);
        else if (l.trim()) fail(`text outside a message in ${s.head}`);
      }
      flush();
      doc.threads.push(t);
    } else if (s.head === '## Outcome') doc.outcome = trimBlank(s.lines);
    else fail(`unknown section "${s.head}"`);
  }
  return doc;
}

export function serialize(doc) {
  const m = doc.meta;
  const out = ['---', `id: ${m.id}`, `title: ${m.title}`, `mode: ${m.mode}`,
    `participants: ${doc.participants.map((p) => p.name).join(', ')}`,
    ...doc.participants.map((p) => `participant ${p.name}: ${p.path} | ${p.role} | ${p.joined ? 'joined' : 'invited'}`)];
  for (const k of META_KEYS.slice(3)) out.push(`${k}: ${m[k] === null ? 'null' : m[k]}`);
  out.push('---', '', `# ${m.title}`, '');
  const section = (head, body) => {
    out.push(head, '');
    if (body.length) out.push(...body, '');
  };
  section('## How it works', doc.howItWorks ? [doc.howItWorks] : []);
  section('## Questions for the developer', doc.questions.map((q) =>
    `- [${q.state}] ${q.id} (${q.from}, b${q.block} r${q.round}): ${q.text}${q.answer ? ` → ${q.answer}` : ''}`));
  section('## Reactions', doc.reactions.map((r) =>
    `- ${r.entry}: ${r.kind}${r.state ? ` ${r.state}` : ''}${r.reason != null ? ` ${JSON.stringify(r.reason)}` : ''}`));
  for (const b of doc.blocks) {
    out.push(`## Block ${b.n}`, '');
    for (const e of b.entries) {
      out.push(`### ${e.id}${e.tag ? ` [${e.tag}]` : ''}${e.via ? ` (via ${e.via})` : ''}`, '');
      if (e.body) out.push(e.body, '');
    }
  }
  for (const t of doc.threads) {
    out.push(`## Thread ${t.entry} (${t.agent})`, '');
    if (t.outcome) out.push(`Outcome: ${t.outcome}`, '');
    for (const msg of t.messages) {
      out.push(`#### ${msg.author}${msg.via ? ` (via ${msg.via})` : ''}`, '');
      if (msg.body) out.push(msg.body, '');
    }
  }
  if (doc.outcome != null) section('## Outcome', doc.outcome ? [doc.outcome] : []);
  out.push(`Waiting on: ${doc.waitingOn}`);
  return out.join('\n') + '\n';
}
