// Escape-only Markdown: everything is escaped first, then a fixed set of tags is added back.
// No HTML from an exchange file ever reaches the page as markup.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// `name[@commit]:path[:line[-line]]` names a participant's file. The path stays inside the repo
// (no leading slash, no ".." segment) and holds a "." or "/", so code like `api:hover` stays plain.
const REF_RE = /^([a-z0-9][a-z0-9-]*)(?:@([0-9a-f]{7,40}))?:([\w.@+-][\w.@+/-]*)(?::([1-9]\d*)(?:-([1-9]\d*))?)?$/;
function codeRef(c, participants, base) {
  const m = base ? REF_RE.exec(c) : null;
  if (!m || !participants.includes(m[1]) || !/[./]/.test(m[3]) || m[3].split('/').includes('..')) return null;
  if (m[5] && +m[5] < +m[4]) return null;
  const q = [`path=${encodeURIComponent(m[3])}`, m[2] && `at=${m[2]}`, m[4] && `lines=${m[4]}${m[5] ? `-${m[5]}` : ''}`];
  return `<a class="code-ref" href="${esc(`${base}/code/${m[1]}?${q.filter(Boolean).join('&')}`)}" target="_blank" rel="noopener"><code>${c}</code></a>`;
}

function inline(text, participants, base) {
  const slots = [];
  const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = esc(text);
  s = s.replace(/`([^`]+)`/g, (_, c) => keep(codeRef(c, participants, base) ?? `<code>${c}</code>`));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) =>
    /^https?:\/\//i.test(url) ? keep(`<a href="${url}" rel="noopener noreferrer" target="_blank">${label}</a>`) : label);
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w@])@([a-z0-9][a-z0-9-]*)/g, (m, pre, name) => {
    const i = participants.indexOf(name);
    return i < 0 ? m : `${pre}<span class="mention" data-p="${i}">@${name}</span>`;
  });
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[+i]);
}

// With `base` (the page's /x/<id> path), code references to participants' files become links.
export function render(md, participants = [], { base = null } = {}) {
  const lines = String(md ?? '').split('\n');
  const out = [];
  let para = [], list = null, code = null;
  const flushPara = () => { if (para.length) out.push(`<p>${para.map((l) => inline(l, participants, base)).join('<br>')}</p>`); para = []; };
  const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i, participants, base)}</li>`).join('')}</${list.tag}>`); list = null; };
  for (const line of lines) {
    if (code) {
      if (/^```/.test(line)) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = null; }
      else code.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); code = []; continue; }
    const ul = /^\s*[-*] (.*)$/.exec(line), ol = /^\s*\d+\. (.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const tag = ul ? 'ul' : 'ol';
      if (list && list.tag !== tag) flushList();
      list ??= { tag, items: [] };
      list.items.push((ul || ol)[1]);
      continue;
    }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line);
  }
  if (code) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flushPara(); flushList();
  return out.join('');
}
