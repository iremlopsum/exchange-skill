// The composer: notes and commands, the @ autocomplete, the hint naming who will be notified,
// and images pasted or dropped in to send with a note.
// app.js owns the exchange; this module reads it through `getDoc` and writes through `act`.

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const letters = (n) => {
  const xs = Array.from({ length: n }, (_, i) => `(${String.fromCharCode(97 + i)})`);
  return `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
};

// "/answer [q<n>] [(<letter>)] [words]". The question defaults to the first open one, and
// "(b)" picks an option only when that question has options; otherwise it's part of the words.
export function parseAnswer(rest, questions) {
  const m = /^(q\d+)(?:\s+|$)([\s\S]*)$/.exec(rest);
  const qid = m ? m[1] : questions.find((q) => q.state === 'open')?.id;
  if (!qid) return { error: 'There is no open question to answer.' };
  let text = (m ? m[2] : rest).trim();
  const options = questions.find((q) => q.id === qid)?.options ?? [];
  let choice = null;
  const c = options.length ? /^\(([a-z])\)(?:\s+|$)([\s\S]*)$/.exec(text) : null;
  if (c) {
    if (c[1].charCodeAt(0) - 97 >= options.length) return { error: `${qid} offers ${letters(options.length)}.` };
    choice = c[1];
    text = c[2].trim();
  }
  if (!choice && !text) return { error: `Write the answer after /answer ${qid}${options.length ? ', or pick an option like (a)' : ''}.` };
  return { qid, choice, text };
}

export function initComposer({ exchangeId, getDoc, act, showError, removeParticipant, colorVars, avatar, esc, listNames, roleLabel }) {
  const $ = (s) => document.querySelector(s);
  const active = () => getDoc().participants.filter((p) => p.state !== 'left');
  const input = $('#in');
  let ac = null; // { start, query, items, sel } while the list is open
  let images = []; // { file, url } waiting to go out with the next note
  let sending = false;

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
    if (!getDoc()) return;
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
    if (!getDoc()) return;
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

  // ---- Images ----

  function drawChips() {
    const box = $('#chips');
    box.hidden = !images.length;
    box.innerHTML = images.map((im, i) => `<span class="chip"><img src="${esc(im.url)}" alt="Image ${i + 1} to send"><button type="button" data-unchip="${i}" aria-label="Remove image ${i + 1}" title="Remove">×</button></span>`).join('');
  }

  // While a note is going out, its images are fixed, so nothing is lost or sent twice.
  const busy = () => {
    if (sending) showError('Wait until the note is saved, then add or remove images.');
    return sending;
  };

  // True when there were files to handle, so the caller can stop the browser's default.
  function addImages(files) {
    if (!files.length) return false;
    if (busy()) return true;
    for (const f of files) {
      if (!IMAGE_TYPES.includes(f.type)) { showError('Only PNG, JPEG, GIF and WebP images can be added.'); continue; }
      if (f.size > MAX_IMAGE_BYTES) { showError('That image is larger than 10 MB. Crop or shrink it, then add it again.'); continue; }
      images.push({ file: f, url: URL.createObjectURL(f) });
    }
    drawChips();
    input.focus();
    return true;
  }

  function clearImages(sent) {
    for (const im of sent) URL.revokeObjectURL(im.url);
    images = images.filter((im) => !sent.includes(im));
    drawChips();
  }

  $('#chips').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-unchip]');
    if (!b || busy()) return;
    const [im] = images.splice(Number(b.dataset.unchip), 1);
    URL.revokeObjectURL(im.url);
    drawChips();
    input.focus();
  });

  // A pasted screenshot becomes a chip; pasted text still goes into the box.
  input.addEventListener('paste', (ev) => {
    const files = ev.clipboardData?.files;
    if (files?.length && addImages([...files]) && !ev.clipboardData.getData('text/plain')) ev.preventDefault();
  });

  // Dropping an image anywhere on the page adds it, rather than the browser opening it.
  const hasFiles = (ev) => [...(ev.dataTransfer?.types ?? [])].includes('Files');
  document.addEventListener('dragover', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    $('#form').classList.add('drop');
  });
  document.addEventListener('dragleave', (ev) => { if (!ev.relatedTarget) $('#form').classList.remove('drop'); });
  document.addEventListener('drop', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    $('#form').classList.remove('drop');
    addImages([...ev.dataTransfer.files]);
  });

  // Each image is uploaded first; the note then claims the uploads by their tokens.
  async function sendNote(text) {
    if (!images.length) return act('note', { text });
    const batch = images.slice();
    sending = true;
    $('#send').disabled = true;
    try {
      const tokens = [];
      for (const im of batch) {
        const res = await fetch(`/api/x/${encodeURIComponent(exchangeId)}/upload`, { method: 'POST', headers: { 'content-type': im.file.type }, body: im.file });
        const r = await res.json().catch(() => ({ ok: false, message: `The server answered ${res.status}.` }));
        if (!r.ok) { showError(r.message || 'The image could not be uploaded.'); return false; }
        tokens.push(r.token);
      }
      const ok = await act('note', { text, attachments: tokens });
      if (ok) clearImages(batch);
      return ok;
    } catch {
      showError('The image could not be uploaded. Check that the exchange server is still running.');
      return false;
    } finally {
      sending = false;
      $('#send').disabled = false;
    }
  }

  // ---- Commands ----

  const COMMANDS = 'Try /pause, /continue, /answer, /sendback, /remove or /close.';

  $('#form').onsubmit = async (ev) => {
    ev.preventDefault();
    closeAc();
    const v = input.value.trim();
    if (sending || (!v && !images.length)) return;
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
      const a = parseAnswer(v.slice(7).trim(), getDoc().questions);
      if (a.error) { showError(a.error); return; }
      ok = await act('answer', a.choice ? { qid: a.qid, choice: a.choice, text: a.text } : { qid: a.qid, text: a.text });
    } else if (v.startsWith('/')) { showError(`Unknown command ${v.split(' ')[0]}. ${COMMANDS}`); return; }
    else ok = await sendNote(v);
    if (ok) { input.value = ''; updateHint(); }
  };

  return { setComposer, updateHint };
}
