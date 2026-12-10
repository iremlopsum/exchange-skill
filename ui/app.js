import { render } from './markdown.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const id = decodeURIComponent(location.pathname.split('/')[2] || '');
const UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v11"/><path d="M15 5.9 14 10h5.8a2 2 0 0 1 2 2.4l-1.4 7A2 2 0 0 1 18.4 21H7V10l4.3-7.4A1.7 1.7 0 0 1 15 4.4Z"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 14V3"/><path d="M9 18.1 10 14H4.2a2 2 0 0 1-2-2.4l1.4-7A2 2 0 0 1 5.6 3H17v11l-4.3 7.4A1.7 1.7 0 0 1 9 19.6Z"/></svg>';
const CROSS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';

let doc = null;
let whyOpen = null; // message id whose "say why" box is open
let sendBackOpen = null; // proposal id whose "send back" box is open
let threadSel = null; // agent whose thread tab is selected
const drafts = {}; // unsent thread replies, by agent
let firstRender = true;

const names = () => doc.participants.map((p) => p.name);
const idx = (name) => names().indexOf(name);
const colorVars = (name) => { const i = idx(name) % 5; return `--c:var(--p${i});--cb:var(--p${i}-b)`; };
const side = (name) => (idx(name) === 0 ? 'right' : 'left');
const avatar = (name, cls = '') => `<span class="av ${cls}" style="${colorVars(name)}" aria-hidden="true">${esc(name[0].toUpperCase())}</span>`;
const md = (s) => render(s, names()).replace(/class="mention" data-p="(\d+)"/g, (_, i) => `class="mention" style="--c:var(--p${i % 5})"`);
const byId = (mid) => doc.messages.find((m) => m.id === mid);
const ref = (mid) => `<a class="ref" href="#${esc(mid)}">${esc(mid)}</a>`;
const openThreads = () => doc.threads.filter((t) => t.outcome === null);
const active = () => doc.participants.filter((p) => p.state !== 'left');
const listNames = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

function ago(at) {
  const s = (Date.now() - Date.parse(at)) / 1000;
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// The latest message a participant wrote, in the conversation or in its thread.
function lastAt(name) {
  const times = doc.messages.filter((m) => m.author === name).map((m) => m.at);
  for (const t of doc.threads) for (const m of t.messages) if (m.author === name) times.push(m.at);
  return times.sort().at(-1) ?? null;
}

async function act(action, args = {}) {
  const res = await fetch(`/api/x/${encodeURIComponent(id)}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...args }) });
  const r = await res.json().catch(() => ({ ok: false, message: `The server answered ${res.status}.` }));
  if (!r.ok) { showError(r.message || 'That did not work.'); return false; }
  showError(null);
  doc = r.doc;
  draw();
  return true;
}

function showError(msg) {
  const el = $('#err');
  el.hidden = !msg;
  el.textContent = msg || '';
}

const STATUS = { open: ['Open', 'var(--up)'], paused: ['Paused', 'var(--dev)'], gathering: ['Gathering', 'var(--dev)'], closed: ['Closed', 'var(--faint)'] };

function drawBar() {
  const m = doc.meta;
  const [text, color] = STATUS[m.status] ?? [m.status, 'var(--muted)'];
  $('#pill').style.setProperty('--c', color);
  $('#pill-t').textContent = text;
  const waiting = doc.proposals.filter((p) => p.state === 'waiting').length;
  const qs = doc.questions.filter((q) => q.state === 'open').length;
  const extra = [waiting && `${waiting} proposal${waiting > 1 ? 's' : ''} waiting for you`, qs && `${qs} question${qs > 1 ? 's' : ''} for you`].filter(Boolean);
  $('#grow').textContent = `${m.mode === 'peer' ? 'Peer' : 'Library'} exchange${extra.length ? `. ${extra.join(', ')}.` : ''}`;
  document.title = `${m.title} · Exchange`;
  const p = $('#pausebtn');
  p.textContent = m.status === 'paused' ? 'Continue' : 'Pause';
  p.disabled = !['open', 'paused'].includes(m.status);
}

const roleLabel = { requester: 'asking', library: 'library', peer: '' };

function reactionRow(e) {
  const r = doc.reactions.find((x) => x.entry === e.id);
  const up = r?.kind === 'up', down = r?.kind === 'down';
  let note = '';
  if (up) note = 'Everyone treats this as settled';
  else if (down && r.state === 'pending') note = `${e.author} is answering your 👎`;
  else if (down && r.state === 'handled') note = 'Handled';
  const locked = doc.meta.status === 'closed';
  const why = whyOpen === e.id ? `<div class="why"><input data-why="${e.id}" placeholder="Say why (optional)" aria-label="Why you disapprove"><button class="btn" data-send-down="${e.id}">Send</button></div>` : '';
  return `<div class="react">
    <button class="u" data-up="${e.id}" aria-pressed="${up}" aria-label="Approve" ${locked ? 'disabled' : ''}>${UP}</button>
    <button class="d" data-down="${e.id}" aria-pressed="${down || whyOpen === e.id}" aria-label="Disapprove" ${locked ? 'disabled' : ''}>${DOWN}</button>
    <span class="note">${esc(note)}</span></div>${why}`;
}

function proposalState(e) {
  const p = doc.proposals.find((x) => x.entry === e.id);
  if (!p) return '';
  if (p.state === 'open') return p.accepted.length ? `accepted by ${listNames(p.accepted)}` : 'open';
  return { waiting: 'waiting for you', approved: 'approved', 'sent-back': 'sent back', countered: 'countered' }[p.state] ?? p.state;
}

// What an agent's tagged message does, with a link to the message it refers to.
function tagLabel(e) {
  switch (e.tag) {
    case 'proposal': return `proposal · ${esc(proposalState(e))}`;
    case 'accept': return `accepted ${ref(e.ref)}`;
    case 'counter': return `countered ${ref(e.ref)}`;
    case 'ack': return `answering your 👎 on ${ref(e.ref)}`;
    case 're': return `re ${ref(e.ref)}`;
    default: return '';
  }
}

function devNote(e) {
  const from = e.via === 'page' ? 'from this page' : e.via ? `from the ${esc(e.via.replace(/-tab$/, ''))} tab` : '';
  if (e.tag === 'approve') return `<div class="dev-line" id="${e.id}"><b>You approved ${ref(e.ref)}</b>${from ? `, ${from}` : ''}</div>`;
  const q = doc.questions.find((x) => x.answer === e.id);
  const label = e.tag === 'send-back' ? `<span class="label">Sent back ${ref(e.ref)}</span>` : q ? `<span class="label">Answer to ${esc(q.id)}: ${esc(q.text)}</span>` : '';
  return `<div class="dev-note" id="${e.id}">${label}${md(e.body)}<span class="meta"><b>You</b>${from ? `, ${from}` : ''}. Saved word for word.</span></div>`;
}

function entryHtml(e) {
  if (e.author === 'developer') return devNote(e);
  const s = side(e.author);
  if (e.tag === 'later') {
    const line = e.body.replace(/\s+/g, ' ').trim();
    return `<div class="line ${s}" id="${e.id}" style="${colorVars(e.author)}" title="${esc(e.body)}"><i></i><span><b>${esc(e.author)}</b> will answer ${ref(e.ref)} later${line ? `: ${esc(line)}` : ''}</span></div>`;
  }
  // An accept with nothing to add is a one-line note rather than an empty bubble.
  if (!e.body.trim()) return `<div class="line ${s}" id="${e.id}" style="${colorVars(e.author)}"><i></i><span><b>${esc(e.author)}</b> ${tagLabel(e)}</span></div>`;
  const r = doc.reactions.find((x) => x.entry === e.id);
  return `<div class="msg ${s} tag-${e.tag ?? 'none'} ${r ? r.kind : ''}" id="${e.id}" style="${colorVars(e.author)}">
    ${avatar(e.author)}<div class="stack"><span class="name">${esc(e.author)}<small title="${esc(e.at)}">${esc(e.id)}${e.tag ? ` · ${tagLabel(e)}` : ''}</small></span>
    <div class="bubble">${md(e.body)}</div>${reactionRow(e)}</div></div>`;
}

function whoPill(p) {
  const left = p.state === 'left';
  const at = lastAt(p.name);
  const status = left ? 'left' : p.state === 'rejoin' ? 'needs to rejoin' : roleLabel[p.role];
  const rm = left || doc.meta.status === 'closed' ? '' : `<button class="rm" data-remove="${esc(p.name)}" aria-label="Remove ${esc(p.name)}" title="Remove ${esc(p.name)}">${CROSS}</button>`;
  return `<span class="who ${left ? 'left' : ''}" style="${colorVars(p.name)}">${avatar(p.name)}<b>${esc(p.name)}</b>${status ? `<span>${esc(status)}</span>` : ''}<span class="when" data-at="${esc(at ?? '')}">${at ? esc(ago(at)) : 'no messages yet'}</span>${rm}</span>`;
}

function drawChat() {
  const m = doc.meta;
  let html = `<header class="intro"><h1>${esc(m.title)}</h1><div class="key" aria-label="Participants">${doc.participants.map(whoPill).join('')}</div></header>`;
  html += doc.messages.map(entryHtml).join('');
  html += banners();
  const atBottom = innerHeight + scrollY >= document.body.scrollHeight - 120;
  $('#chat').innerHTML = html;
  if (firstRender || atBottom) scrollTo(0, document.body.scrollHeight);
  firstRender = false;
}

function waitingBanner(p) {
  const e = byId(p.entry);
  const box = sendBackOpen === p.entry
    ? `<div class="why"><input data-sb="${esc(p.entry)}" placeholder="What should change?" aria-label="What should change in ${esc(p.entry)}"><button class="btn" data-send-back="${esc(p.entry)}">Send back</button></div>`
    : '';
  return `<div class="banner" id="b-${esc(p.entry)}"><h2>${esc(e?.author ?? '')}'s proposal ${ref(p.entry)} is waiting for you</h2>
    <p>${p.accepted.length ? `Accepted by ${esc(listNames(p.accepted))}. ` : ''}Approve it and every agent builds its part, or send it back with a note.</p>
    ${e ? `<div class="plan">${md(e.body)}</div>` : ''}
    <div class="acts"><button class="btn solid" data-approve="${esc(p.entry)}">Approve</button><button class="btn" data-sendback="${esc(p.entry)}" aria-expanded="${sendBackOpen === p.entry}">Send back</button></div>${box}</div>`;
}

function banners() {
  const m = doc.meta;
  if (m.status === 'gathering') {
    const n = doc.participants.filter((p) => p.state === 'joined').length;
    return `<div class="banner"><h2>Waiting for everyone to join</h2><p>${n === 1 ? 'Only the starter is here so far.' : `${n} repos have joined.`} Paste this line into each other repo's Claude Code tab, then press Start when everyone is in.</p>
      <div class="plan"><code>/exchange --join ${esc(m.id)}</code></div><div class="acts"><button class="btn solid" data-act="begin" ${n < 2 ? 'disabled' : ''}>Start</button></div></div>`;
  }
  let html = doc.proposals.filter((p) => p.state === 'waiting').map(waitingBanner).join('');
  if (m.status === 'closed') html += '<div class="banner"><h2>This exchange is closed</h2></div>';
  return html;
}

function proposalCard(p) {
  const e = byId(p.entry);
  // A one-line preview in plain text: list and emphasis markers would show as raw characters.
  const first = (e?.body ?? '').split('\n').map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').replace(/[*`]/g, '').trim()).find(Boolean) ?? '';
  let rows = '';
  if (p.state === 'open') {
    // A late joiner can accept without being needed, so accepted names are shown as given.
    const all = [...p.needs, ...p.accepted.filter((n) => !p.needs.includes(n))];
    rows = `<ul class="votes">${all.map((n) => `<li style="${colorVars(n)}"><i></i>${esc(n)}${p.accepted.includes(n) ? '<span class="s yes">accepted</span>' : '<span class="s">waiting</span>'}</li>`).join('')}</ul>`;
  }
  const acts = ['open', 'waiting'].includes(p.state)
    ? `<div class="acts"><button class="btn ${p.state === 'waiting' ? 'solid' : ''}" data-approve="${esc(p.entry)}">Approve</button><button class="btn" data-sendback="${esc(p.entry)}">Send back</button></div>`
    : '';
  return `<div class="card ${p.state === 'waiting' ? 'open' : ''}">${ref(p.entry)} <span class="from">from ${esc(e?.author ?? '')}</span>
    <small>${esc(first.slice(0, 120))}</small>${rows}${acts}</div>`;
}

function drawSide() {
  let html = '<div class="sect"><h2>Proposals</h2>';
  const groups = [['open', 'Open'], ['waiting', 'Waiting for you'], ['approved', 'Approved']];
  if (!groups.some(([s]) => doc.proposals.some((p) => p.state === s))) html += '<p class="empty">None yet.</p>';
  for (const [state, title] of groups) {
    const rows = doc.proposals.filter((p) => p.state === state);
    if (rows.length) html += `<h3>${title}</h3>${rows.map(proposalCard).join('')}`;
  }
  html += '</div><div class="sect"><h2>Your questions</h2>';
  html += doc.questions.length ? doc.questions.slice().reverse().map((q) => `<div class="card ${q.state === 'open' ? 'open' : 'closed'}">${esc(q.text)}<small>${q.state === 'open' ? `From ${esc(q.from)}` : 'Answered'}</small>${q.state === 'open' ? `<button class="btn" data-answer="${q.id}">Answer</button>` : ''}</div>`).join('') : '<p class="empty">None so far.</p>';
  html += '</div>';
  const ups = doc.reactions.filter((r) => r.kind === 'up').length, downs = doc.reactions.filter((r) => r.kind === 'down').length;
  html += `<div class="sect"><h2>Your reactions</h2><div class="tally"><span><b>${ups}</b> approved</span><span><b>${downs}</b> disapproved</span></div></div>`;
  html += '<div class="sect"><h2>Participants</h2>' + doc.participants.map((x) => `<div class="card ${x.state === 'left' ? 'closed' : ''}" style="${colorVars(x.name)}"><b style="color:var(--c);font-weight:500">${esc(x.name)}</b><small style="overflow-wrap:anywhere">${esc(x.path)}</small></div>`).join('') + '</div>';
  $('#outline').innerHTML = html;
}

function drawThread() {
  const open = openThreads();
  const pane = $('#thread');
  $('#side').classList.toggle('has-thread', open.length > 0);
  pane.hidden = !open.length;
  if (!open.length) { pane.innerHTML = ''; threadSel = null; return; }
  if (!open.some((t) => t.agent === threadSel)) threadSel = open[0].agent;
  const t = open.find((x) => x.agent === threadSel);
  const quoted = byId(t.entry);
  pane.style.cssText = colorVars(t.agent);
  const tabs = `<div class="tabs" role="tablist" aria-label="Open threads">${open.map((x) => `<button role="tab" style="${colorVars(x.agent)}" aria-selected="${x.agent === threadSel}" data-tab="${esc(x.agent)}">${avatar(x.agent)}${esc(x.agent)}</button>`).join('')}</div>`;
  pane.innerHTML = `${tabs}<header><b>${esc(t.agent)} wants to talk it through</b><span>About ${ref(t.entry)}. The others carry on meanwhile.</span></header>
    <div class="t-body">${quoted ? `<div class="t-quote">${esc(quoted.body.slice(0, 160))}${quoted.body.length > 160 ? '…' : ''}</div>` : ''}
    ${t.messages.map((msg) => `<div class="t-msg ${msg.author === 'developer' ? 'you' : ''}"><span class="meta">${msg.author === 'developer' ? 'You' : esc(msg.author)}</span>${md(msg.body)}</div>`).join('')}</div>
    <div class="t-input"><textarea id="t-in" placeholder="Reply to ${esc(t.agent)}" aria-label="Reply to ${esc(t.agent)}"></textarea>
      <div class="t-actions"><button class="btn" data-act="reply">Send</button><button class="btn" data-act="keep">Keep my call</button><button class="btn solid" data-act="yield">You're right, continue</button></div></div>`;
  $('#t-in').value = drafts[t.agent] ?? '';
}

function draw() {
  drawBar();
  const whyVal = whyOpen ? document.querySelector(`[data-why="${whyOpen}"]`)?.value : null;
  const sbVal = sendBackOpen ? document.querySelector(`[data-sb="${sendBackOpen}"]`)?.value : null;
  if (sendBackOpen && doc.proposals.find((p) => p.entry === sendBackOpen)?.state !== 'waiting') sendBackOpen = null;
  drawChat();
  if (whyOpen) { const w = document.querySelector(`[data-why="${whyOpen}"]`); if (w) w.value = whyVal ?? ''; }
  if (sendBackOpen) { const w = document.querySelector(`[data-sb="${sendBackOpen}"]`); if (w) w.value = sbVal ?? ''; }
  drawSide();
  drawThread();
  updateHint();
}

async function load() {
  const res = await fetch(`/api/x/${encodeURIComponent(id)}`);
  if (!res.ok) {
    const r = await res.json().catch(() => ({}));
    $('#chat').innerHTML = res.status === 404
      ? `<div class="banner"><h2>No exchange called "${esc(id)}"</h2><p><a href="/">See all exchanges</a></p></div>`
      : `<div class="banner"><h2>This exchange can't be read</h2><p>${esc(r.message || `The server answered ${res.status}.`)}</p></div>`;
    return;
  }
  doc = await res.json();
  draw();
}

async function sendBack(entry) {
  const box = document.querySelector(`[data-sb="${entry}"]`);
  const v = box?.value.trim();
  if (!v) { showError('Write what should change, then press Send back.'); box?.focus(); return; }
  if (await act('sendback', { entry, text: v })) { sendBackOpen = null; draw(); }
}

function removeParticipant(name) {
  if (!confirm(`Remove ${name} from this exchange? Its messages stay, and open proposals stop waiting for it.`)) return false;
  return act('remove', { name });
}

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.up) {
    const r = doc.reactions.find((x) => x.entry === d.up);
    await (r?.kind === 'up' ? act('unreact', { entry: d.up }) : act('react', { entry: d.up, kind: 'up' }));
  } else if (d.down) {
    const r = doc.reactions.find((x) => x.entry === d.down);
    if (r?.kind === 'down') return;
    whyOpen = whyOpen === d.down ? null : d.down;
    draw();
    document.querySelector(`[data-why="${d.down}"]`)?.focus();
  } else if (d.sendDown) {
    const reason = document.querySelector(`[data-why="${d.sendDown}"]`)?.value.trim();
    whyOpen = null;
    await act('react', { entry: d.sendDown, kind: 'down', reason: reason || null });
  } else if (d.answer) {
    setComposer(`/answer ${d.answer} `);
  } else if (d.approve) {
    await act('approve', { entry: d.approve });
  } else if (d.sendback) {
    // Only a waiting proposal has a banner to write the note in; an open one uses the composer.
    if (doc.proposals.find((p) => p.entry === d.sendback)?.state !== 'waiting') { setComposer(`/sendback ${d.sendback} `); return; }
    sendBackOpen = sendBackOpen === d.sendback ? null : d.sendback;
    draw();
    const box = document.querySelector(`[data-sb="${d.sendback}"]`);
    if (box) { box.scrollIntoView({ block: 'center' }); box.focus(); }
  } else if (d.sendBack) {
    await sendBack(d.sendBack);
  } else if (d.remove) {
    await removeParticipant(d.remove);
  } else if (d.tab) {
    threadSel = d.tab;
    drawThread();
  } else if (d.act === 'reply') {
    const agent = threadSel, v = $('#t-in').value.trim();
    if (v && await act('reply', { agent, body: v })) { drafts[agent] = ''; drawThread(); }
  } else if (d.act === 'keep' || d.act === 'yield') {
    const agent = threadSel;
    if (await act(d.act, { agent, text: $('#t-in')?.value.trim() ?? '' })) drafts[agent] = '';
  } else if (d.act) await act(d.act);
});

document.addEventListener('input', (ev) => {
  if (ev.target.id === 't-in' && threadSel) drafts[threadSel] = ev.target.value;
});

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter') return;
  if (ev.target.matches('[data-why]')) document.querySelector(`[data-send-down="${ev.target.dataset.why}"]`)?.click();
  if (ev.target.matches('[data-sb]')) sendBack(ev.target.dataset.sb);
});

$('#pausebtn').onclick = () => act(doc.meta.status === 'paused' ? 'continue' : 'pause');

// ---- The composer: @ autocomplete and who will be notified ----

const input = $('#in');
let ac = null; // { start, query, items, sel } while the list is open

function setComposer(v) {
  input.value = v;
  input.focus();
  updateHint();
}

// Same rule as the script's mention check, so the hint names exactly who `wait` wakes.
const mentioned = (text) => active().map((p) => p.name).filter((n) => new RegExp(`(^|[^\\w@.-])@${n}(?![\\w-])`).test(text));

// The part of the composer that is saved as a developer note: a plain note, or an answer.
function noteText(v) {
  if (!v.startsWith('/')) return v;
  return /^\/answer\s+(?:q\d+\s+)?([\s\S]*)$/.exec(v)?.[1] ?? '';
}

function updateHint() {
  if (!doc) return;
  const who = mentioned(noteText(input.value));
  const hint = $('#hint');
  hint.hidden = !who.length;
  const tags = who.map((n) => `<b style="${colorVars(n)}">${esc(n)}</b>`);
  hint.innerHTML = who.length ? `${listNames(tags)} will be notified` : '';
}

function closeAc() {
  ac = null;
  $('#ac').hidden = true;
  $('#ac').innerHTML = '';
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
}

function drawAc() {
  const list = $('#ac');
  list.innerHTML = ac.items.map((p, i) => `<li role="option" id="ac-${esc(p.name)}" data-pick="${esc(p.name)}" aria-selected="${i === ac.sel}" style="${colorVars(p.name)}">${avatar(p.name)}<b>${esc(p.name)}</b><span>${esc(roleLabel[p.role])}</span></li>`).join('');
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-activedescendant', `ac-${ac.items[ac.sel].name}`);
}

function updateAc() {
  if (!doc) return;
  const before = input.value.slice(0, input.selectionStart);
  const m = /(^|[^\w@.-])@([a-z0-9-]*)$/.exec(before);
  const items = m ? active().filter((p) => p.name.startsWith(m[2])) : [];
  if (!items.length) return closeAc();
  const query = m[2];
  const sel = ac && ac.query === query ? Math.min(ac.sel, items.length - 1) : 0;
  ac = { start: before.length - query.length - 1, query, items, sel };
  drawAc();
}

function pick(name) {
  const end = input.selectionStart, v = input.value;
  input.value = `${v.slice(0, ac.start)}@${name} ${v.slice(end)}`;
  const caret = ac.start + name.length + 2;
  input.setSelectionRange(caret, caret);
  closeAc();
  updateHint();
  input.focus();
}

input.addEventListener('input', () => { updateAc(); updateHint(); });
input.addEventListener('click', updateAc);
input.addEventListener('blur', () => setTimeout(closeAc, 150));
input.addEventListener('keydown', (ev) => {
  if (!ac) return;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    ac.sel = (ac.sel + (ev.key === 'ArrowDown' ? 1 : -1) + ac.items.length) % ac.items.length;
    drawAc();
  } else if (ev.key === 'Enter' || ev.key === 'Tab') {
    ev.preventDefault();
    pick(ac.items[ac.sel].name);
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    closeAc();
  }
});
$('#ac').addEventListener('mousedown', (ev) => {
  const li = ev.target.closest('[data-pick]');
  if (!li) return;
  ev.preventDefault(); // keeps focus, and the caret, in the composer
  pick(li.dataset.pick);
});

// ---- Commands ----

const COMMANDS = 'Try /pause, /continue, /answer, /sendback, /remove or /close.';

$('#form').onsubmit = async (ev) => {
  ev.preventDefault();
  closeAc();
  const v = input.value.trim();
  if (!v) return;
  let ok;
  if (v === '/pause') ok = await act('pause');
  else if (v === '/continue') ok = await act('continue');
  else if (v === '/close') ok = await act('close');
  else if (/^\/remove(\s|$)/.test(v)) {
    const name = v.slice(7).trim().replace(/^@/, '');
    if (!name) { showError('Say who to remove, for example /remove api.'); return; }
    ok = await removeParticipant(name);
  } else if (/^\/sendback(\s|$)/.test(v)) {
    const m = /^\/sendback\s+(m\d+-[a-z0-9-]+)\s+([\s\S]+)$/.exec(v);
    if (!m) { showError('Write /sendback, the proposal, then what should change, for example /sendback m14-api Split the migration out.'); return; }
    ok = await act('sendback', { entry: m[1], text: m[2] });
  } else if (/^\/answer(\s|$)/.test(v)) {
    const rest = v.slice(7).trim();
    const m = /^(q\d+)\s+([\s\S]+)$/.exec(rest);
    const qid = m ? m[1] : doc.questions.find((q) => q.state === 'open')?.id;
    if (!qid) { showError('There is no open question to answer.'); return; }
    ok = await act('answer', { qid, text: m ? m[2] : rest });
  } else if (v.startsWith('/')) { showError(`Unknown command ${v.split(' ')[0]}. ${COMMANDS}`); return; }
  else ok = await act('note', { text: v });
  if (ok) { input.value = ''; updateHint(); }
};

await load();
const es = new EventSource(`/api/x/${encodeURIComponent(id)}/events`);
es.addEventListener('change', load);
// Keeps "5 min ago" on the participant pills current without redrawing the chat.
setInterval(() => { for (const el of document.querySelectorAll('.when[data-at]')) if (el.dataset.at) el.textContent = ago(el.dataset.at); }, 30000);
