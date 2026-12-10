const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const STATUS = { gathering: 'gathering', open: 'open', paused: 'paused', closed: 'closed', old: 'old format: run migrate' };

async function load() {
  const rows = await (await fetch('/api/exchanges')).json();
  const el = document.getElementById('rows');
  if (!rows.length) {
    el.innerHTML = '<p class="none">No exchanges yet. Start one with <code>/exchange --first</code> in a project tab.</p>';
    return;
  }
  el.innerHTML = rows.map((r) => r.error ? `<a class="row attn" href="/x/${encodeURIComponent(r.id)}"><b>${esc(r.id)}</b><span class="st">can't be read</span><span class="ps">${esc(r.error)}</span><span></span></a>` : `<a class="row ${r.status === 'paused' ? 'attn' : ''}" href="/x/${encodeURIComponent(r.id)}">
    <b>${esc(r.title)}</b><span class="st">${esc(STATUS[r.status] ?? r.status)}</span>
    <span class="ps">${r.mode === 'peer' ? 'Peer' : 'Library'}: ${esc(r.participants.join(', '))}</span><span class="st">${new Date(r.mtime).toLocaleString()}</span></a>`).join('');
}

load();
setInterval(load, 5000);
