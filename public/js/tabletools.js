// Three helpers for the table: "Report a problem" (copies what happened, ready to paste), the "Do by hand" tray for effects the game
// couldn't finish, and Find (cards anywhere you're allowed to look, plus the game log).
import { DB } from './data.js';
import { G, card, cardsIn, cardName, esc, seats, seatName, onLog } from './state.js';
import { oracle } from './rules.js';

const strip = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
let version = '';
export const setVersion = (v) => { version = v || ''; };

// ------------------------------------------------------------ report a problem
export function problemText(iid, note = '') {
  const s = G.s, c = iid && card(iid);
  const lines = ['**Card problem**' + (version ? ` (version ${version})` : '')];
  if (c) {
    lines.push(`Card: ${c.faceDown ? 'a face-down card' : DB[c.def].name}`);
    const o = c.faceDown ? '' : strip(oracle(c));
    if (o) lines.push(`Text: ${o.replace(/\n+/g, ' / ')}`);
    const w = { battlefield: 'on the battlefield', hand: 'in hand', graveyard: 'in the graveyard', exile: 'in exile', command: 'in the command zone', library: 'in the library' }[c.zone] || c.zone;
    const who = c.zone === 'battlefield' ? c.controller : c.owner;
    lines.push(`Where: ${w}, ${who === 'p' ? 'mine' : `${seatName(who)}'s`}`);
  }
  lines.push(`What went wrong: ${note.trim() || '(add a sentence here)'}`);
  if (s) {
    lines.push(`When: turn ${s.turn}, ${s.active === 'p' ? 'my' : `${seatName(s.active)}'s`} ${{ main1: 'first main phase', main2: 'second main phase', combat: 'combat', end: 'end step' }[s.step] || `${s.step} step`}, ${seats().length} players`);
    const near = s.log.filter((l) => l.who !== 'turn').slice(-8).map((l) => '> ' + strip(l.html).slice(0, 220));
    if (near.length) lines.push('Last things in the log:', ...near);
  }
  return lines.join('\n');
}
export function openProblem(iid, { openDialog, closeDialog, toast }) {
  const c = iid && card(iid);
  openDialog(`<h3>Report a problem${c && !c.faceDown ? ` with ${esc(cardName(c))}` : ''}</h3>
    <label class="tt-label" for="pr-note">What should have happened, and what happened instead?</label>
    <textarea id="pr-note" rows="3" placeholder="It should have drawn two cards, but nothing happened."></textarea>
    <p class="hint">Copy this and paste it into the Discord. It includes the card's text and the last few lines of the log.</p>
    <pre id="pr-out" class="tt-out" tabindex="0"></pre>
    <div class="btns"><button class="primary" id="pr-copy">Copy report</button></div>`, { wide: false });
  const $ = (q) => document.querySelector(q), note = $('#pr-note'), out = $('#pr-out');
  const fill = () => { out.textContent = problemText(iid, note.value); };
  note.addEventListener('input', fill);
  fill();
  note.focus();
  $('#pr-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(problemText(iid, note.value)); closeDialog(); toast('Report copied. Paste it into the Discord.'); }
    catch (e) { const r = document.createRange(); r.selectNodeContents(out); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast("Couldn't copy for you: the text is selected, press Ctrl+C."); }
  });
}

// ------------------------------------------------------------ do by hand
// Effects the game read but couldn't finish: kept in a short list until you tick them off (or two rounds go by)
onLog((who, html) => {
  if (!G.s || !/\bby hand\b/i.test(html)) return;
  const s = G.s, text = strip(html).slice(0, 260);
  s.todo = (s.todo || []).filter((t) => t.turn > s.turn - 2 * seats().length);
  if (s.todo.some((t) => t.text === text && t.turn === s.turn)) return;
  s.todoN = (s.todoN || 0) + 1;
  s.todo = [...s.todo, { id: s.todoN, who, text, turn: s.turn, def: (String(html).match(/data-def="([^"]+)"/) || [])[1] || null }].slice(-12);
});
const byHandPart = (t) => {
  const m = t.match(/^(.+?)(?: triggers| resolves)?: (?:.*?; )?by hand: (.+?)\.?$/i) || t.match(/^(.+?) triggers: (.+?) — apply it by hand\.?$/i) || t.match(/^(.+?): (.+?) — apply by hand\.?$/i) || t.match(/^()Apply “(.+?)” by hand\.?$/i);
  return m ? { name: m[1], what: m[2] } : { name: '', what: t };
};
export function renderTodo(el) {
  if (!el) return;
  const s = G.s, list = ((s && s.todo) || []).filter((t) => t.turn > s.turn - 2 * seats().length);
  const html = list.length ? `<div class="log-head">Do by hand <b>${list.length}</b></div><ul>${list.map((t) => { const p = byHandPart(t.text); return `<li data-todo="${t.id}"><p>${p.name ? `<b>${esc(p.name)}</b> ` : ''}${esc(p.what)}</p><span><button data-done="${t.id}">Done</button><button data-tell="${t.id}" title="Copy a report for the Discord">Report</button></span></li>`; }).join('')}</ul>` : '';
  if (el.__html !== html) { el.innerHTML = html; el.__html = html; }
  el.hidden = !list.length;
}
export function todoClick(e, api) {
  const done = e.target.closest('[data-done]'), tell = e.target.closest('[data-tell]');
  const id = +(done ? done.dataset.done : tell ? tell.dataset.tell : 0);
  if (!id || !G.s) return;
  const t = (G.s.todo || []).find((x) => x.id === id);
  if (done) { G.s.todo = G.s.todo.filter((x) => x.id !== id); return renderTodo(e.currentTarget); }
  const c = t && t.def ? Object.values(G.s.cards).filter((x) => x.def === t.def && x.zone !== 'library').sort((x, y) => ((y.controller || y.owner) === t.who) - ((x.controller || x.owner) === t.who))[0] : null;
  openProblem(c && c.iid, api);
}

// ------------------------------------------------------------ find
const ZONES = [['battlefield', 'Battlefield'], ['hand', 'Hand'], ['command', 'Command zone'], ['graveyard', 'Graveyard'], ['exile', 'Exile'], ['library', 'Library']];
// only what you're allowed to know: everything in public zones, your own hand, and that a card is somewhere in your library
export function findCards(q, limit = 40) {
  const w = q.trim().toLowerCase().split(/\s+/).filter(Boolean), out = [];
  if (!w.length || !G.s) return out;
  for (const [z, label] of ZONES) for (const pid of seats()) {
    if ((z === 'hand' || z === 'library') && pid !== 'p') continue;
    const groups = new Map();
    for (const c of cardsIn(pid, z)) {
      if (c.faceDown || c.hiddenExile) continue;
      const nm = cardName(c), hay = `${nm} ${((DB[c.def].faces || [])[c.face || 0] || DB[c.def]).typeLine || DB[c.def].typeLine || ''}`.toLowerCase();
      if (!w.every((x) => hay.includes(x))) continue;
      if (!groups.has(nm)) groups.set(nm, []);
      groups.get(nm).push(c.iid);
    }
    for (const [name, ids] of groups) out.push({ name, ids, zone: z, pid, label: `${pid === 'p' ? 'Your' : `${seatName(pid)}'s`} ${label.toLowerCase()}` });
  }
  const at = (r) => (r.name.toLowerCase().startsWith(w[0]) ? 0 : 1);
  return out.sort((a, b) => at(a) - at(b)).slice(0, limit);
}
export function findLog(q, limit = 30) {
  const w = q.trim().toLowerCase();
  if (w.length < 2 || !G.s) return [];
  return G.s.log.filter((l) => l.who !== 'turn' && strip(l.html).toLowerCase().includes(w)).slice(-limit).reverse().map((l) => ({ turn: l.turn, who: l.who, text: strip(l.html) }));
}
export function openFind({ openDialog, closeDialog, openPile, flash }) {
  openDialog(`<h3>Find</h3><input id="fd-q" type="search" autocomplete="off" placeholder="Card name, type, or words from the log" aria-label="Find a card or a line in the log">
    <div id="fd-out" class="tt-find"></div>`, {});
  const q = document.querySelector('#fd-q'), out = document.querySelector('#fd-out');
  let rows = [];
  const mark = (t) => { const i = t.toLowerCase().indexOf(q.value.trim().toLowerCase()); const n = q.value.trim().length; return i < 0 || !n ? esc(t) : `${esc(t.slice(0, i))}<mark>${esc(t.slice(i, i + n))}</mark>${esc(t.slice(i + n))}`; };
  const draw = () => {
    rows = findCards(q.value);
    const lines = findLog(q.value);
    out.innerHTML = !q.value.trim() ? '<p class="hint">Finds cards on every battlefield, in every graveyard and exile pile, and in your own hand and library.</p>'
      : `${rows.length ? `<h4>Cards</h4><ul>${rows.map((r, i) => `<li><button data-i="${i}"><b>${mark(r.name)}</b>${r.ids.length > 1 ? ` ×${r.ids.length}` : ''}<span>${esc(r.label)}</span></button></li>`).join('')}</ul>` : ''}
        ${lines.length ? `<h4>Log</h4><ul class="fd-log">${lines.map((l) => `<li><span>Turn ${l.turn}</span>${mark(l.text)}</li>`).join('')}</ul>` : ''}
        ${rows.length || lines.length ? '' : '<p class="hint">Nothing matches. Check the spelling, or try fewer letters.</p>'}`;
  };
  const go = (r) => { closeDialog(); if (r.zone === 'battlefield' || r.zone === 'hand' || r.zone === 'command') flash(r.ids); else if (r.zone !== 'library') openPile(r.pid, r.zone, r.ids); };
  q.addEventListener('input', draw);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && rows[0]) { e.preventDefault(); go(rows[0]); } });
  out.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) go(rows[+b.dataset.i]); });
  draw();
  q.focus();
}
