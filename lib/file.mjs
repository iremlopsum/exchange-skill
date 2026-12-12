// Reads and writes the exchange Markdown file. The file is the only source of truth,
// so parse() is strict: anything it can't place is an error, never silently dropped.
import { join } from 'node:path';

export class ExchangeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const STATUSES = ['gathering', 'open', 'paused', 'closed'];
export const MODES = ['library', 'peer'];
export const ROLES = ['requester', 'library', 'peer'];
export const TAGS = ['proposal', 'accept', 'counter', 'approve', 'send-back', 'ack', 'later', 're'];
export const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

const STATES = ['joined', 'left', 'rejoin'];
const PROPOSAL_STATES = ['open', 'waiting', 'approved', 'sent-back', 'countered'];
const META_KEYS = ['id', 'title', 'mode', 'format', 'status', 'status_v', 'version', 'created'];
const NAME = '[a-z0-9][a-z0-9-]*';
const ID = `m\\d+-${NAME}`;
const TIME = '\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\dZ';
const MSG_RE = new RegExp(`^### (m(\\d+)-(${NAME}))(?: \\[([a-z-]+)(?: (${ID}))?\\])?(?: \\(via (${NAME})\\))? · (${TIME}) · v(\\d+)$`);
const THREAD_RE = new RegExp(`^## Thread (${ID}) \\((${NAME})\\) · v(\\d+)$`);
const TMSG_RE = new RegExp(`^#### (${NAME})(?: \\(via (${NAME})\\))? · (${TIME}) · v(\\d+)$`);
const Q_RE = new RegExp(`^- \\[(open|answered)\\] (q\\d+) \\((${NAME}), after (${ID}|none)\\): (.*?)(?: → (m\\d+-developer)(?: \\(([a-f])\\))?)?$`);
// An option of the question above it, lettered (a) to (f) in order.
const OPT_RE = /^ {2}- \(([a-f])\) (.+)$/;
const R_RE = new RegExp(`^- (${ID}): (up|down)(?: (pending|handled))?(?: (".*"))? · v(\\d+)$`);
const P_RE = new RegExp(`^- \\[([a-z-]+)\\] (${ID}): needs (.+?); accepted by (.+?)(?:; by (${ID}))? · v(\\d+)$`);
const UNSAFE_LINE = /^(#{2,4} |Status:|Attached:)/;
// Text files keep their own extension when it's one of these; the server sends all of them as plain text.
export const TEXT_EXTS = ['txt', 'log', 'md', 'json', 'csv', 'yaml', 'yml', 'diff', 'patch'];
// A file saved with a message: <message id>-<k>.<ext>. The server serves only names like this.
export const ATTACHMENT_RE = new RegExp(`^m\\d+-[a-z0-9-]+-\\d+\\.(png|jpe?g|gif|webp|${TEXT_EXTS.join('|')})$`);

export function assertSafeBody(body) {
  for (const line of String(body).split('\n')) {
    if (UNSAFE_LINE.test(line)) {
      throw new ExchangeError('bad_body', `A line starts with "${line.slice(0, 12)}", which would break the exchange file. Use **bold text** instead of headings, and don't start a line with "Status:" or "Attached:".`);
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

const nameList = (names) => (names.length ? names.join(', ') : '—');
const parseNames = (s) => (s === '—' ? [] : s.split(', '));

// A v4 file has no format marker in its frontmatter, or ends in a "Waiting on:" line.
export function isV4(text) {
  const lines = text.replace(/\n$/, '').split('\n');
  if (/^Waiting on:/.test(lines[lines.length - 1] ?? '')) return true;
  if (lines[0] !== '---') return false;
  const end = lines.indexOf('---', 1);
  return end > 0 && !lines.slice(1, end).some((l) => l.startsWith('format:'));
}

export function parse(text, path = '(exchange file)') {
  const fail = (msg) => { throw new ExchangeError('bad_file', `${path}: ${msg}`); };
  if (isV4(text)) {
    throw new ExchangeError('old_format', `${path}: this exchange uses the old format. Ask the developer to run \`node ~/.claude/skills/exchange/exchange.mjs migrate\`.`);
  }
  const lines = text.replace(/\n$/, '').split('\n');

  const sm = /^Status: (\S+)$/.exec(lines[lines.length - 1] ?? '');
  if (!sm) fail('the last line must be "Status: <status>"; it is missing or malformed');
  lines.pop();

  if (lines[0] !== '---') fail('missing frontmatter');
  const end = lines.indexOf('---', 1);
  if (end < 0) fail('frontmatter is not closed');
  const meta = {};
  const participants = [];
  let listed = null;
  for (const l of lines.slice(1, end)) {
    const i = l.indexOf(': ');
    if (i < 0) fail(`bad frontmatter line "${l}"`);
    const k = l.slice(0, i), v = l.slice(i + 2);
    if (k.startsWith('participant ')) {
      const name = k.slice(12);
      const [p, role, state] = v.split(' | ');
      if (!NAME_RE.test(name) || name === 'developer') fail(`bad participant name "${name}"`);
      if (!ROLES.includes(role) || !STATES.includes(state)) fail(`bad participant line "${l}"`);
      participants.push({ name, path: p, role, state });
    } else if (k === 'participants') listed = v;
    else {
      if (!META_KEYS.includes(k)) fail(`unknown frontmatter key "${k}"`);
      meta[k] = k === 'title' || k === 'created' || k === 'id' ? v : scalar(v);
    }
  }
  for (const k of META_KEYS) if (!(k in meta)) fail(`frontmatter key "${k}" is missing`);
  if (meta.format !== 5) fail(`unsupported format "${meta.format}"`);
  if (!STATUSES.includes(meta.status)) fail(`unknown status "${meta.status}"`);
  if (!MODES.includes(meta.mode)) fail(`unknown mode "${meta.mode}"`);
  for (const k of ['status_v', 'version']) if (!Number.isInteger(meta[k])) fail(`${k} must be a number`);
  if (participants.length < 1) fail('an exchange needs at least one participant');
  if (listed !== participants.map((p) => p.name).join(', ')) fail('the participants line does not match the participant lines');
  if (sm[1] !== meta.status) fail(`the last line says "Status: ${sm[1]}" but the frontmatter says "status: ${meta.status}"`);

  // Split the rest into "## " sections.
  const sections = [];
  let cur = null;
  for (const l of lines.slice(end + 1)) {
    if (l.startsWith('## ')) { cur = { head: l, lines: [] }; sections.push(cur); }
    else if (cur) cur.lines.push(l);
    else if (l.trim() !== '' && !l.startsWith('# ')) fail(`unexpected text before the first section: "${l}"`);
  }

  const doc = { meta, participants, howItWorks: '', questions: [], reactions: [], proposals: [], messages: [], threads: [] };
  const authors = new Set([...participants.map((p) => p.name), 'developer']);
  const seen = new Set();

  for (const s of sections) {
    if (!THREAD_RE.test(s.head)) {
      if (seen.has(s.head)) fail(`duplicate section "${s.head}"`);
      seen.add(s.head);
    }
    if (s.head === '## How it works') doc.howItWorks = trimBlank(s.lines);
    else if (s.head === '## Questions for the developer') {
      for (const l of s.lines.filter((x) => x.trim())) {
        const o = OPT_RE.exec(l);
        if (o) {
          const q = doc.questions.at(-1);
          if (!q || o[1] !== String.fromCharCode(97 + q.options.length)) fail(`option line "${l}" is out of order or not under a question`);
          q.options.push(o[2]);
          continue;
        }
        const m = Q_RE.exec(l);
        if (!m) fail(`bad question line "${l}"`);
        doc.questions.push({ id: m[2], state: m[1], from: m[3], after: m[4] === 'none' ? null : m[4], text: m[5], options: [], answer: m[6] ?? null, choice: m[7] ?? null });
      }
      for (const q of doc.questions) {
        if (q.choice && q.choice.charCodeAt(0) - 97 >= q.options.length) fail(`${q.id} records choice (${q.choice}), which it doesn't offer`);
      }
    } else if (s.head === '## Reactions') {
      for (const l of s.lines.filter((x) => x.trim())) {
        const m = R_RE.exec(l);
        if (!m) fail(`bad reaction line "${l}"`);
        doc.reactions.push({ entry: m[1], kind: m[2], state: m[3] ?? null, reason: m[4] ? JSON.parse(m[4]) : null, v: +m[5] });
      }
    } else if (s.head === '## Proposals') {
      for (const l of s.lines.filter((x) => x.trim())) {
        const m = P_RE.exec(l);
        if (!m) fail(`bad proposal line "${l}"`);
        if (!PROPOSAL_STATES.includes(m[1])) fail(`unknown proposal state "${m[1]}"`);
        doc.proposals.push({ entry: m[2], state: m[1], needs: parseNames(m[3]), accepted: parseNames(m[4]), by: m[5] ?? null, v: +m[6] });
      }
    } else if (s.head === '## Messages') {
      let e = null;
      const flush = () => { if (e) { e.body = trimBlank(e.lines); delete e.lines; doc.messages.push(e); } };
      for (const l of s.lines) {
        const m = MSG_RE.exec(l);
        if (m) {
          flush();
          const [, id, n, author, tag, ref, via, at, v] = m;
          if (!authors.has(author)) fail(`message ${id} is by unknown author "${author}"`);
          if (+n !== doc.messages.length + 1) fail(`message ${id} is out of order; expected number ${doc.messages.length + 1}`);
          if (tag && !TAGS.includes(tag)) fail(`message ${id} has unknown tag "${tag}"`);
          if (tag && tag !== 'proposal' && !ref) fail(`message ${id} is tagged "${tag}" and needs the message it refers to`);
          if (tag === 'proposal' && ref) fail(`message ${id} is a proposal and takes no reference`);
          e = { id, n: +n, author, tag: tag ?? null, ref: ref ?? null, via: via ?? null, at, v: +v, attachments: [], lines: [] };
        } else if (l.startsWith('Attached: ')) {
          // Only the line right after a heading lists images; one anywhere else means a damaged file.
          if (!e || e.lines.length || e.attachments.length) fail(`an "Attached:" line in ${s.head} is not right after a message heading`);
          e.attachments = l.slice(10).split(', ');
          for (const [i, name] of e.attachments.entries()) {
            const own = name.startsWith(`${e.id}-`) && /^\d+\./.test(name.slice(e.id.length + 1));
            if (!ATTACHMENT_RE.test(name) || !own) fail(`message ${e.id} has a bad attachment name "${name}"`);
            if (e.attachments.indexOf(name) !== i) fail(`message ${e.id} lists ${name} twice`);
          }
        } else if (l.startsWith('### ') || l.startsWith('#### ')) fail(`bad message heading "${l}"`);
        else if (e) e.lines.push(l);
        else if (l.trim()) fail(`text outside a message in ${s.head}`);
      }
      flush();
    } else if (THREAD_RE.test(s.head)) {
      const [, entry, agent, tv] = THREAD_RE.exec(s.head);
      const t = { entry, agent, outcome: null, v: +tv, messages: [] };
      let msg = null;
      const flush = () => { if (msg) { msg.body = trimBlank(msg.lines); delete msg.lines; t.messages.push(msg); } };
      for (const l of s.lines) {
        const m = TMSG_RE.exec(l);
        if (l.startsWith('Attached: ')) fail(`thread messages can't have images, but ${s.head} has an "Attached:" line`);
        if (m) {
          flush();
          if (!authors.has(m[1])) fail(`a message in ${s.head} is by unknown author "${m[1]}"`);
          msg = { author: m[1], via: m[2] ?? null, at: m[3], v: +m[4], lines: [] };
        } else if (msg) msg.lines.push(l);
        else if (l.startsWith('Outcome: ')) t.outcome = l.slice(9);
        else if (l.trim()) fail(`text outside a message in ${s.head}`);
      }
      flush();
      doc.threads.push(t);
    } else fail(`unknown section "${s.head}"`);
  }
  return doc;
}

// The file form of one message, shared by serialize and show. With `filesDir`, show prints
// each image's absolute path, which an agent can open, instead of the file's Attached line.
export function formatMessage(e, { filesDir } = {}) {
  const tag = e.tag ? ` [${e.tag}${e.ref ? ` ${e.ref}` : ''}]` : '';
  let head = `### ${e.id}${tag}${e.via ? ` (via ${e.via})` : ''} · ${e.at} · v${e.v}`;
  const att = e.attachments ?? [];
  if (att.length) head += filesDir ? att.map((a) => `\n  attached: ${join(filesDir, a)}`).join('') : `\nAttached: ${att.join(', ')}`;
  return e.body ? `${head}\n\n${e.body}` : head;
}

export function formatThread(t) {
  const out = [`## Thread ${t.entry} (${t.agent}) · v${t.v}`];
  if (t.outcome) out.push(`Outcome: ${t.outcome}`);
  for (const msg of t.messages) {
    const head = `#### ${msg.author}${msg.via ? ` (via ${msg.via})` : ''} · ${msg.at} · v${msg.v}`;
    out.push(msg.body ? `${head}\n\n${msg.body}` : head);
  }
  return out.join('\n\n');
}

export function serialize(doc) {
  const m = doc.meta;
  const out = ['---', `id: ${m.id}`, `title: ${m.title}`, `mode: ${m.mode}`, `format: ${m.format}`,
    `participants: ${doc.participants.map((p) => p.name).join(', ')}`,
    ...doc.participants.map((p) => `participant ${p.name}: ${p.path} | ${p.role} | ${p.state}`)];
  for (const k of META_KEYS.slice(4)) out.push(`${k}: ${m[k]}`);
  out.push('---', '', `# ${m.title}`, '');
  const section = (head, body) => {
    out.push(head, '');
    if (body.length) out.push(...body, '');
  };
  section('## How it works', doc.howItWorks ? [doc.howItWorks] : []);
  section('## Questions for the developer', doc.questions.flatMap((q) => [
    `- [${q.state}] ${q.id} (${q.from}, after ${q.after ?? 'none'}): ${q.text}${q.answer ? ` → ${q.answer}${q.choice ? ` (${q.choice})` : ''}` : ''}`,
    ...q.options.map((t, i) => `  - (${String.fromCharCode(97 + i)}) ${t}`)]));
  section('## Reactions', doc.reactions.map((r) =>
    `- ${r.entry}: ${r.kind}${r.state ? ` ${r.state}` : ''}${r.reason != null ? ` ${JSON.stringify(r.reason)}` : ''} · v${r.v}`));
  section('## Proposals', doc.proposals.map((p) =>
    `- [${p.state}] ${p.entry}: needs ${nameList(p.needs)}; accepted by ${nameList(p.accepted)}${p.by ? `; by ${p.by}` : ''} · v${p.v}`));
  out.push('## Messages', '');
  for (const e of doc.messages) out.push(formatMessage(e), '');
  for (const t of doc.threads) out.push(formatThread(t), '');
  out.push(`Status: ${m.status}`);
  return out.join('\n') + '\n';
}
