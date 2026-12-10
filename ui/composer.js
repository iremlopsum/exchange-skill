// The composer: notes and commands, the @ autocomplete, and the hint naming who will be notified.
// app.js owns the exchange; this module reads it through `getDoc` and writes through `act`.

export function initComposer({ getDoc, act, showError, removeParticipant, colorVars, avatar, esc, listNames, roleLabel }) {
  const $ = (s) => document.querySelector(s);
  const active = () => getDoc().participants.filter((p) => p.state !== 'left');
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
      const qid = m ? m[1] : getDoc().questions.find((q) => q.state === 'open')?.id;
      if (!qid) { showError('There is no open question to answer.'); return; }
      ok = await act('answer', { qid, text: m ? m[2] : rest });
    } else if (v.startsWith('/')) { showError(`Unknown command ${v.split(' ')[0]}. ${COMMANDS}`); return; }
    else ok = await act('note', { text: v });
    if (ok) { input.value = ''; updateHint(); }
  };

  return { setComposer, updateHint };
}
