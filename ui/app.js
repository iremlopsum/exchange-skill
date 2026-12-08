import { render } from './markdown.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const id = decodeURIComponent(location.pathname.split('/')[2] || '');
const UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v11"/><path d="M15 5.9 14 10h5.8a2 2 0 0 1 2 2.4l-1.4 7A2 2 0 0 1 18.4 21H7V10l4.3-7.4A1.7 1.7 0 0 1 15 4.4Z"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 14V3"/><path d="M9 18.1 10 14H4.2a2 2 0 0 1-2-2.4l1.4-7A2 2 0 0 1 5.6 3H17v11l-4.3 7.4A1.7 1.7 0 0 1 9 19.6Z"/></svg>';

let doc = null;
let whyOpen = null; // entry id whose "say why" box is open
let firstRender = true;

const names = () => doc.participants.map((p) => p.name);
const idx = (name) => names().indexOf(name);
const colorVars = (name) => { const i = idx(name) % 5; return `--c:var(--p${i});--cb:var(--p${i}-b)`; };
const side = (name) => (idx(name) === 0 ? 'right' : 'left');
const avatar = (name, cls = '') => `<span class="av ${cls}" style="${colorVars(name)}" aria-hidden="true">${esc(name[0].toUpperCase())}</span>`;
const allEntries = () => doc.blocks.flatMap((b) => b.entries);
const md = (s) => render(s, names()).replace(/class="mention" data-p="(\d+)"/g, (_, i) => `class="mention" style="--c:var(--p${i % 5})"`);
const openThread = () => doc.threads.find((t) => t.outcome === null);

function openProposal() {
  const entries = doc.blocks.at(-1).entries;
  const i = entries.findLastIndex((e) => e.tag === 'proposal');
  if (i < 0) return null;
  const accepted = [];
  for (const e of entries.slice(i + 1)) {
    if (e.author === 'developer' || e.tag === 'ack' || e.tag === 'pass') continue;
    if (e.tag === 'accept') accepted.push(e.author); else return null;
  }
  return { entry: entries[i], accepted };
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

function statusLine() {
  const m = doc.meta, t = openThread();
  switch (m.status) {
    case 'gathering': return ['Waiting for everyone to join', 'var(--dev)'];
    case 'paused': return ['Paused, waiting on you', 'var(--dev)'];
    case 'thread': return doc.waitingOn === 'developer' ? [`Paused, ${t.agent} is talking to you`, `var(--p${idx(t.agent) % 5})`] : [`${t.agent} is replying in the thread`, `var(--p${idx(t.agent) % 5})`];
    case 'questions': return ['Your answers are needed', 'var(--dev)'];
    case 'plan': return ['A plan is waiting for your approval', 'var(--dev)'];
    case 'agreed': return ['Plan approved', 'var(--up)'];
    case 'closed': return ['Closed', 'var(--faint)'];
    default:
      if (m.handling) return [`Waiting on ${doc.waitingOn} to answer your 👎`, `var(--p${idx(doc.waitingOn) % 5})`];
      return [`Waiting on ${doc.waitingOn}`, `var(--p${idx(doc.waitingOn) % 5})`];
  }
}

function drawBar() {
  const [text, color] = statusLine();
  $('#pill').style.setProperty('--c', color);
  $('#pill-t').textContent = text;
  const m = doc.meta;
  const limit = m.max_rounds === 'unlimited' ? 'no round limit' : `limit ${m.max_rounds}`;
  $('#grow').textContent = `${m.mode === 'peer' ? 'Peer' : 'Library'} exchange. ${m.block > 1 ? `Block ${m.block}, r` : 'R'}ound ${m.round}, ${limit}.`;
  document.title = `${m.title} · Exchange`;
  const p = $('#pausebtn');
  p.textContent = ['paused', 'questions'].includes(m.status) ? 'Continue' : 'Pause';
  p.disabled = !['open', 'paused', 'questions'].includes(m.status);
}

const roleLabel = { requester: 'asking', library: 'library', peer: '' };

function reactionRow(e) {
  const r = doc.reactions.find((x) => x.entry === e.id);
  const up = r?.kind === 'up', down = r?.kind === 'down';
  let note = '';
  if (up) note = 'Everyone treats this as settled';
  else if (down && r.state === 'pending') note = `${e.author} is answering your 👎`;
  else if (down && r.state === 'queued') note = 'Queued until the current interruption ends';
  else if (down && r.state === 'handled') note = 'Handled';
  const locked = ['agreed', 'closed'].includes(doc.meta.status);
  const why = whyOpen === e.id ? `<div class="why"><input data-why="${e.id}" placeholder="Say why (optional)" aria-label="Why you disapprove"><button class="btn" data-send-down="${e.id}">Send</button></div>` : '';
  return `<div class="react">
    <button class="u" data-up="${e.id}" aria-pressed="${up}" aria-label="Approve" ${locked ? 'disabled' : ''}>${UP}</button>
    <button class="d" data-down="${e.id}" aria-pressed="${down || whyOpen === e.id}" aria-label="Disapprove" ${locked ? 'disabled' : ''}>${DOWN}</button>
    <span class="note">${esc(note)}</span></div>${why}`;
}

const tagLabel = { proposal: 'proposed a plan', accept: 'accepted the plan', summary: 'summary', ack: 'answering your 👎' };

function entryHtml(e) {
  if (e.author === 'developer') {
    const from = e.via === 'page' ? 'from this page' : e.via ? `from the ${esc(e.via.replace(/-tab$/, ''))} tab` : '';
    return `<div class="dev-note" id="${e.id}">${md(e.body)}<span class="meta"><b>You</b>${from ? `, ${from}` : ''}. Saved word for word.</span></div>`;
  }
  const s = side(e.author);
  if (e.tag === 'pass') {
    return `<div class="pass ${s}" id="${e.id}" style="${colorVars(e.author)}"><i></i>${esc(e.author)} passed${e.body ? `: ${esc(e.body)}` : ''}</div>`;
  }
  const r = doc.reactions.find((x) => x.entry === e.id);
  return `<div class="msg ${s} tag-${e.tag ?? 'reply'} ${r ? r.kind : ''}" id="${e.id}" style="${colorVars(e.author)}">
    ${avatar(e.author)}<div class="stack"><span class="name">${esc(e.author)}${e.tag ? `<small>${tagLabel[e.tag]}</small>` : ''}</span>
    <div class="bubble">${md(e.body)}</div>${reactionRow(e)}</div></div>`;
}

function drawChat() {
  const m = doc.meta;
  let html = `<header class="intro"><h1>${esc(m.title)}</h1><div class="key" aria-label="Participants in turn order">`;
  html += doc.participants.map((p, i) => `${i ? '<span class="arrow">then</span>' : ''}<span class="who ${doc.waitingOn === p.name ? 'now' : ''} ${p.joined ? '' : 'invited'}" style="${colorVars(p.name)}">${avatar(p.name)}<b>${esc(p.name)}</b>${esc(roleLabel[p.role])}</span>`).join('');
  html += '</div></header>';
  for (const b of doc.blocks) {
    let lastHead = null;
    for (const e of b.entries) {
      const rm = /^b\d+-r(\d+)-/.exec(e.id);
      const head = rm ? `${doc.blocks.length > 1 ? `Block ${b.n}, round` : 'Round'} ${rm[1]}` : /^b\d+-s-/.test(e.id) ? `${doc.blocks.length > 1 ? `Block ${b.n} s` : 'S'}ummaries` : lastHead;
      if (head && head !== lastHead) { html += `<div class="round-h" id="h-${b.n}-${esc(head)}">${esc(head)}</div>`; lastHead = head; }
      if (!head && !lastHead && b.n > 1) { html += `<div class="round-h">Block ${b.n}</div>`; lastHead = `Block ${b.n}`; }
      html += entryHtml(e);
    }
  }
  html += banner();
  if (m.status === 'open' && doc.waitingOn !== 'developer') {
    const w = doc.waitingOn;
    html += `<div class="typing ${side(w)}" style="${colorVars(w)}"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${esc(w)} ${doc.participants.find((p) => p.name === w)?.joined ? 'is writing' : "hasn't joined yet"}</span></div>`;
  }
  const atBottom = innerHeight + scrollY >= document.body.scrollHeight - 120;
  $('#chat').innerHTML = html;
  if (firstRender || atBottom) scrollTo(0, document.body.scrollHeight);
  firstRender = false;
}

function banner() {
  const m = doc.meta;
  if (m.status === 'gathering') {
    const n = doc.participants.length;
    return `<div class="banner"><h2>Waiting for everyone to join</h2><p>${n === 1 ? 'Only the starter is here so far.' : `${n} repos have joined.`} Paste this line into each other repo's Claude Code tab, then press Start when everyone is in.</p>
      <div class="plan"><code>/exchange --join ${esc(m.id)}</code></div><div class="acts"><button class="btn solid" data-act="begin" ${n < 2 ? 'disabled' : ''}>Start</button></div></div>`;
  }
  if (m.status === 'plan') {
    return `<div class="banner"><h2>Everyone accepted this plan</h2><p>Approve it, or send it back with a note to start a new block.</p>
      <div class="plan">${md(doc.outcome)}</div><div class="acts"><button class="btn solid" data-act="approve">Approve plan</button><button class="btn" data-act="sendback">Send back</button></div></div>`;
  }
  if (m.status === 'questions') {
    const open = doc.questions.filter((q) => q.state === 'open').length;
    return `<div class="banner"><h2>The block ended</h2><p>${open ? `${open} question${open > 1 ? 's are' : ' is'} waiting for you. Answer them, add notes if you want, then continue to start a new block.` : 'Add notes if you want, then continue to start a new block.'}</p>
      ${doc.outcome ? `<div class="plan">${md(doc.outcome)}</div>` : ''}<div class="acts"><button class="btn solid" data-act="continue">Continue</button></div></div>`;
  }
  if (m.status === 'agreed') return `<div class="banner"><h2>Plan approved</h2><div class="plan">${md(doc.outcome)}</div><p>Each agent will offer to plan its own part in its tab.</p></div>`;
  if (m.status === 'closed') return '<div class="banner"><h2>This exchange is closed</h2></div>';
  return '';
}

function drawSide() {
  const m = doc.meta;
  let html = '<div class="sect"><h2>Rounds</h2><ol>';
  const heads = [...$('#chat').querySelectorAll('.round-h')];
  html += heads.length ? heads.map((h) => `<li><a href="#${esc(h.id)}">${esc(h.textContent)}</a></li>`).join('') : '<li class="empty">None yet</li>';
  html += '</ol></div>';
  html += '<div class="sect"><h2>Participants</h2>' + doc.participants.map((x) => `<div class="card" style="${colorVars(x.name)}"><b style="color:var(--c);font-weight:500">${esc(x.name)}</b><small style="overflow-wrap:anywhere">${esc(x.path)}</small></div>`).join('') + '</div>';
  const p = openProposal();
  if (p && m.status === 'open') {
    html += `<div class="sect"><h2>Plan from ${esc(p.entry.author)}</h2><div class="card">Everyone has to accept before it comes to you.<ul class="votes">`;
    html += doc.participants.map((x) => {
      const s = x.name === p.entry.author ? '<span class="s yes">proposed</span>' : p.accepted.includes(x.name) ? '<span class="s yes">accepted</span>' : '<span class="s">waiting</span>';
      return `<li style="${colorVars(x.name)}"><i></i>${esc(x.name)}${s}</li>`;
    }).join('');
    html += '</ul></div></div>';
  }
  html += '<div class="sect"><h2>Your questions</h2>';
  html += doc.questions.length ? doc.questions.slice().reverse().map((q) => `<div class="card ${q.state === 'open' ? 'open' : 'closed'}">${esc(q.text)}<small>${q.state === 'open' ? `From ${esc(q.from)}, round ${q.round}` : 'Answered'}</small>${q.state === 'open' ? `<button class="btn" data-answer="${q.id}">Answer</button>` : ''}</div>`).join('') : '<p class="empty">None so far.</p>';
  html += '</div>';
  const ups = doc.reactions.filter((r) => r.kind === 'up').length, downs = doc.reactions.filter((r) => r.kind === 'down').length;
  html += `<div class="sect"><h2>Your reactions</h2><div class="tally"><span><b>${ups}</b> approved</span><span><b>${downs}</b> disapproved</span></div></div>`;
  $('#outline').innerHTML = html;
}

function drawThread() {
  const t = openThread();
  const pane = $('#thread');
  $('#side').classList.toggle('has-thread', !!t);
  $('#outline').hidden = !!t;
  pane.hidden = !t;
  if (!t) { pane.innerHTML = ''; return; }
  const kept = $('#t-in')?.value ?? '';
  const quoted = allEntries().find((e) => e.id === t.entry);
  const mine = doc.waitingOn === 'developer';
  pane.style.cssText = colorVars(t.agent);
  pane.innerHTML = `<header><b>${esc(t.agent)} wants to talk it through</b><span>The exchange is paused until you settle this.</span></header>
    <div class="t-body">${quoted ? `<div class="t-quote">${esc(quoted.body.slice(0, 160))}${quoted.body.length > 160 ? '…' : ''}</div>` : ''}
    ${t.messages.map((msg) => `<div class="t-msg ${msg.author === 'developer' ? 'you' : ''}"><span class="meta">${msg.author === 'developer' ? 'You' : esc(msg.author)}</span>${md(msg.body)}</div>`).join('')}</div>
    <div class="t-input">${mine ? '' : `<p class="t-wait">${esc(t.agent)} is replying.</p>`}
      <textarea id="t-in" placeholder="Reply to ${esc(t.agent)}" aria-label="Reply to ${esc(t.agent)}"></textarea>
      <div class="t-actions"><button class="btn" data-act="reply" ${mine ? '' : 'disabled'}>Send</button><button class="btn" data-act="keep">Keep my call</button><button class="btn solid" data-act="yield">You're right, continue</button></div></div>`;
  $('#t-in').value = kept;
}

function draw() {
  drawBar();
  const whyVal = whyOpen ? document.querySelector(`[data-why="${whyOpen}"]`)?.value : null;
  drawChat();
  if (whyOpen) { const w = document.querySelector(`[data-why="${whyOpen}"]`); if (w) { w.value = whyVal ?? ''; } }
  drawSide();
  drawThread();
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

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.up) {
    const r = doc.reactions.find((x) => x.entry === d.up);
    await (r?.kind === 'up' ? act('unreact', { entry: d.up }) : act('react', { entry: d.up, kind: 'up' }));
  } else if (d.down) {
    const r = doc.reactions.find((x) => x.entry === d.down);
    if (r?.kind === 'down' && r.state === 'queued') { await act('unreact', { entry: d.down }); return; }
    if (r?.kind === 'down') return;
    whyOpen = whyOpen === d.down ? null : d.down;
    draw();
    document.querySelector(`[data-why="${d.down}"]`)?.focus();
  } else if (d.sendDown) {
    const reason = document.querySelector(`[data-why="${d.sendDown}"]`)?.value.trim();
    whyOpen = null;
    await act('react', { entry: d.sendDown, kind: 'down', reason: reason || null });
  } else if (d.answer) {
    $('#in').value = `/answer ${d.answer} `;
    $('#in').focus();
  } else if (d.act === 'reply') {
    const v = $('#t-in').value.trim();
    if (v && await act('reply', { body: v })) $('#t-in').value = '';
  } else if (d.act === 'keep' || d.act === 'yield') {
    const v = $('#t-in')?.value.trim() ?? '';
    await act(d.act, { text: v });
  } else if (d.act === 'sendback') {
    const v = $('#in').value.trim();
    if (!v) { showError('Write what should change in the box below, then press Send back again.'); $('#in').focus(); return; }
    if (await act('sendback', { text: v })) $('#in').value = '';
  } else if (d.act) await act(d.act);
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && ev.target.matches('[data-why]')) document.querySelector(`[data-send-down="${ev.target.dataset.why}"]`)?.click();
});

$('#pausebtn').onclick = () => act(['paused', 'questions'].includes(doc.meta.status) ? 'continue' : 'pause');

$('#form').onsubmit = async (ev) => {
  ev.preventDefault();
  const v = $('#in').value.trim();
  if (!v) return;
  let ok;
  if (v === '/pause') ok = await act('pause');
  else if (v === '/continue') ok = await act('continue');
  else if (v === '/close') ok = await act('close');
  else if (v.startsWith('/rounds ')) ok = await act('rounds', { max: v.slice(8).trim() });
  else if (v.startsWith('/answer ')) {
    const rest = v.slice(8).trim();
    const m = /^(q\d+)\s+([\s\S]+)$/.exec(rest);
    const qid = m ? m[1] : doc.questions.find((q) => q.state === 'open')?.id;
    if (!qid) { showError('There is no open question to answer.'); return; }
    ok = await act('answer', { qid, text: m ? m[2] : rest });
  } else if (v.startsWith('/')) { showError(`Unknown command ${v.split(' ')[0]}. Try /pause, /continue, /answer, /rounds or /close.`); return; }
  else ok = await act('note', { text: v });
  if (ok) $('#in').value = '';
};

await load();
const es = new EventSource(`/api/x/${encodeURIComponent(id)}/events`);
es.addEventListener('change', load);
