// The deck library: every saved deck as a tile with its commander's art. Open one to see its list, rename it,
// edit the list, copy it, delete it, or send it straight to your seat or an AI's.
import { parseDecklist, cachedCardIndex } from './data.js';
import { esc } from './state.js';
import { recordFor, recordLabel, renameRecord, dropRecord } from './report.js';
import { openTestHands } from './testhands.js';
import { openBuilder, builderOpen, builderEvent, closeBuilder } from './builder.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let H = null; // hooks from main.js
let lookup = () => null;
let openId = null; // the deck shown in detail, or null for the grid
let editing = false;
const view = { q: '', sort: 'updated' };

const SCRY = 'https://api.scryfall.com/cards/named?exact=';
const faceUris = (c) => (c && (c.image_uris || (c.card_faces && c.card_faces[0] && c.card_faces[0].image_uris))) || null;
// a card's picture: from this computer's card cache when it has it, otherwise straight from Scryfall by name
function imgOf(name, version) {
  const u = faceUris(lookup(name));
  if (u && u[version]) return u[version];
  return `${SCRY}${encodeURIComponent(String(name).split(' // ')[0])}&format=image&version=${version}`;
}
const commandersOf = (d) => String(d.commander || '').split(' & ').map((s) => s.trim()).filter(Boolean);

function countCards(text) {
  const p = parseDecklist(text);
  return [...p.commanders, ...p.main].reduce((a, e) => a + (e.qty || 1), 0);
}
// colour identity from the commanders' cached data (blank when this computer hasn't seen them yet)
function identity(d) {
  const set = new Set();
  let known = false;
  for (const n of commandersOf(d)) {
    const c = lookup(n);
    if (c && c.color_identity) { known = true; c.color_identity.forEach((x) => set.add(x)); }
  }
  if (!known) return null;
  return 'WUBRG'.split('').filter((x) => set.has(x));
}
const pips = (cols) => (cols == null ? '' : cols.length ? cols.map((x) => `<span class="ms ms-${x.toLowerCase()}">${x}</span>`).join('') : '<span class="ms ms-c">C</span>');
const when = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

// the seat buttons: you, and each AI seat in the current pod
function seatButtons(id) {
  const ais = H.aiSeats();
  return `<button type="button" class="primary lib-use" data-id="${esc(id)}" data-seat="p">Play as me</button>`
    + ais.map((k, i) => `<button type="button" class="lib-use" data-id="${esc(id)}" data-seat="${k}">${ais.length === 1 ? 'Give to AI' : `Give to AI ${i + 1}`}</button>`).join('');
}

function tile(d) {
  const cmds = commandersOf(d);
  const art = cmds.length
    ? `<span class="lib-artname">${esc(cmds.join(' & '))}</span>` + cmds.slice(0, 2).map((n) => `<img src="${esc(imgOf(n, 'art_crop'))}" alt="" loading="lazy" onerror="this.remove()">`).join('')
    : '<div class="lib-noart">No commander</div>';
  return `<article class="lib-deck" data-id="${esc(d.id)}">
    <button type="button" class="lib-art${cmds.length > 1 ? ' two' : ''}" data-open="${esc(d.id)}" title="Open ${esc(d.name)}">${art}<span class="lib-pips">${pips(identity(d))}</span></button>
    <div class="lib-meta">
      <h3><button type="button" class="linkish" data-open="${esc(d.id)}">${esc(d.name)}</button></h3>
      <p class="lib-cmd">${esc(d.commander || 'Commander not marked')}</p>
      <p class="lib-sub">${countCards(d.text)} cards${when(d.updated || d.saved) ? ' · ' + when(d.updated || d.saved) : ''}${recordLabel(d.name) ? ` · <span class="lib-rec" title="Your wins and losses with this deck">${recordLabel(d.name)}</span>` : ''}</p>
    </div>
    <div class="lib-acts">${seatButtons(d.id)}</div>
  </article>`;
}

function sorted() {
  const q = view.q.trim().toLowerCase();
  const list = H.getSaved().filter((d) => !q || (d.name + ' ' + (d.commander || '')).toLowerCase().includes(q));
  const by = {
    updated: (a, b) => String(b.updated || b.saved || '').localeCompare(String(a.updated || a.saved || '')),
    name: (a, b) => a.name.localeCompare(b.name),
    wins: (a, b) => recordFor(b.name).w - recordFor(a.name).w || recordFor(a.name).l - recordFor(b.name).l || a.name.localeCompare(b.name),
    commander: (a, b) => String(a.commander || '~').localeCompare(String(b.commander || '~')) || a.name.localeCompare(b.name),
    colour: (a, b) => {
      const k = (d) => { const c = identity(d); return c == null ? 9 : c.length; };
      return k(a) - k(b) || (identity(a) || []).join('').localeCompare((identity(b) || []).join('')) || a.name.localeCompare(b.name);
    },
  }[view.sort] || ((a, b) => a.name.localeCompare(b.name));
  return list.sort(by);
}

const GROUPS = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land'];
const plural = (g) => (g === 'Sorcery' ? 'Sorceries' : g + 's');
function groupOf(name) {
  const c = lookup(name);
  const t = c ? String(c.type_line || (c.card_faces && c.card_faces[0] && c.card_faces[0].type_line) || '').split('—')[0].split('//')[0] : '';
  return GROUPS.find((g) => new RegExp('\\b' + g + '\\b').test(t)) || (c ? 'Other' : 'Not loaded yet');
}
const costOf = (name) => {
  const c = lookup(name);
  const m = c ? c.mana_cost || (c.card_faces && c.card_faces[0] && c.card_faces[0].mana_cost) || '' : '';
  return m.replace(/\{([^}]+)\}/g, (x, s) => `<span class="ms ms-${s.replace('/', '').toLowerCase()}">${esc(s)}</span>`);
};
const line = (e) => `<li><span class="lib-q">${e.qty}</span><span class="lib-cn" data-name="${esc(e.name)}" tabindex="0">${esc(e.name)}</span><span class="lib-cost">${costOf(e.name)}</span></li>`;

function recordLine(name) {
  const r = recordFor(name), mine = recordLabel(name);
  const ai = r.aw + r.al ? `${mine ? ' · ' : ''}${r.aw}–${r.al} when an AI plays it` : '';
  return mine || ai ? `<p class="lib-sub lib-rec-line">Record: ${mine ? `<b>${mine}</b> for you` : ''}${ai}</p>` : '';
}
function detail(d) {
  const p = parseDecklist(d.text);
  const cmds = commandersOf(d);
  const groups = new Map();
  for (const e of p.main) {
    const g = groupOf(e.name);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(e);
  }
  const order = [...GROUPS, 'Other', 'Not loaded yet'].filter((g) => groups.has(g));
  const sec = (title, list) => `<section class="lib-grp"><h4>${title} <span>${list.reduce((a, e) => a + e.qty, 0)}</span></h4><ul>${list.slice().sort((a, b) => a.name.localeCompare(b.name)).map(line).join('')}</ul></section>`;
  const extra = [...p.companions.map((e) => ({ ...e, g: 'Companion' })), ...p.sideboard.map((e) => ({ ...e, g: 'Sideboard' }))];
  return `<div class="lib-detail" data-id="${esc(d.id)}">
    <div class="lib-dhead">
      <button type="button" class="lib-back">← All decks</button>
    </div>
    <div class="lib-dtop">
      <div class="lib-dcmds">${cmds.map((n) => `<img class="lib-cn-img" data-name="${esc(n)}" src="${esc(imgOf(n, 'normal'))}" alt="${esc(n)}" onerror="this.remove()">`).join('') || '<div class="no-cmd">No commander</div>'}</div>
      <div class="lib-dinfo">
        ${editing ? `<label>Deck name <input class="lib-name" maxlength="120" value="${esc(d.name)}"></label>` : `<h2>${esc(d.name)}</h2>`}
        <p class="cmd-names">${esc(d.commander || 'Commander not marked in the list')} ${pips(identity(d))}</p>
        <p class="lib-sub">${countCards(d.text)} cards · saved ${esc(when(d.saved))}${d.updated && d.updated !== d.saved ? ` · changed ${esc(when(d.updated))}` : ''}</p>
        ${recordLine(d.name)}
        <div class="lib-acts">${editing ? '' : seatButtons(d.id)}</div>
        <div class="lib-acts">
          ${editing
            ? '<button type="button" class="primary lib-save">Save changes</button><button type="button" class="lib-cancel">Cancel</button>'
            : '<button type="button" class="lib-build primary">Edit deck</button><button type="button" class="lib-hands">Test hands</button><button type="button" class="lib-edit">Rename / edit as text</button><button type="button" class="lib-copy">Copy list</button><button type="button" class="lib-del danger">Delete</button>'}
        </div>
        <p class="status lib-msg" aria-live="polite"></p>
      </div>
    </div>
    ${editing
      ? `<label class="lib-editbox">Decklist <textarea class="lib-text" rows="22" spellcheck="false">${esc(d.text)}</textarea></label>
         <p class="tip">Mark the commander with a “Commander” header or <code>*CMDR*</code>. Card names are checked against Scryfall when you load the deck.</p>`
      : `<div class="lib-list">
          ${p.commanders.length ? sec('Commander', p.commanders) : ''}
          ${order.map((g) => sec(g === 'Other' || g === 'Not loaded yet' ? g : plural(g), groups.get(g))).join('')}
          ${extra.length ? sec('Companion / sideboard', extra) : ''}
        </div>
        ${groups.has('Not loaded yet') ? '<p class="tip">Cards under “Not loaded yet” haven’t been loaded on this computer, so their type isn’t known. Load the deck once to sort them.</p>' : ''}`}
  </div>`;
}

export function renderLibrary() {
  const root = $('#library');
  if (!root || !H) return;
  if (builderOpen()) { const tabN = $('.lib-count'); if (tabN) tabN.textContent = H.getSaved().length ? String(H.getSaved().length) : ''; return; } // the builder draws itself
  lookup = cachedCardIndex();
  const all = H.getSaved();
  const tabN = $('.lib-count');
  if (tabN) tabN.textContent = all.length ? String(all.length) : '';
  const d = openId && all.find((x) => x.id === openId);
  if (openId && !d) { openId = null; editing = false; }
  if (d) {
    root.innerHTML = detail(d);
    return;
  }
  const list = sorted();
  root.innerHTML = `<div class="lib-bar">
      <button type="button" class="primary lib-new">+ New deck</button>
      <button type="button" class="lib-import">Import list</button>
      <input type="search" class="lib-q-in" placeholder="Search decks or commanders…" value="${esc(view.q)}" aria-label="Search saved decks">
      <label class="lib-sort">Sort <select class="lib-sort-in">
        ${[['updated', 'Recently changed'], ['name', 'Name'], ['wins', 'Most wins'], ['commander', 'Commander'], ['colour', 'Colours']].map(([v, l]) => `<option value="${v}" ${view.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select></label>
      <span class="hint">${all.length ? `${list.length === all.length ? all.length : list.length + ' of ' + all.length} deck${all.length === 1 ? '' : 's'}` : ''}</span>
    </div>
    ${all.length
      ? list.length ? `<div class="lib-grid">${list.map(tile).join('')}</div>` : '<p class="tip lib-empty">No saved deck matches that search.</p>'
      : '<p class="tip lib-empty">No saved decks yet. Press <b>+ New deck</b> to build one, or load a deck on the Deck setup tab and press <b>Save deck</b> under it.</p>'}`;
}

function msg(text, err) {
  const el = $('#library .lib-msg');
  if (el) { el.textContent = text; el.className = 'status lib-msg' + (err ? ' err' : ' ok'); }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
    return ok;
  }
}

async function saveEdit(d) {
  const root = $('#library');
  const name = $('.lib-name', root).value.trim();
  const text = $('.lib-text', root).value;
  if (!name) return msg('Give the deck a name.', true);
  if (H.getSaved().some((x) => x.id !== d.id && x.name.toLowerCase() === name.toLowerCase())) return msg(`You already have a saved deck called “${name}”.`, true);
  const p = parseDecklist(text);
  if (!p.main.length && !p.commanders.length) return msg('No cards found in that list.', true);
  // the commander line: from the list's Commander section; if the list doesn't mark one, keep the old one while it's still in the list
  // (a list with no "Deck" header after its commander puts every card under Commander: then keep the legends, or the first card)
  let cmdList = p.commanders;
  if (cmdList.length > 2) {
    const legends = cmdList.filter((e) => /Legendary|can be your commander/i.test(((lookup(e.name) || {}).type_line || '') + ' ' + ((lookup(e.name) || {}).oracle_text || '')));
    cmdList = (legends.length && legends.length <= 2 ? legends : cmdList.slice(0, 1));
  }
  let commander = cmdList.map((e) => e.name).join(' & ');
  if (!commander && d.commander) {
    const names = new Set(p.main.map((e) => e.name.toLowerCase()));
    if (commandersOf(d).every((n) => names.has(n.toLowerCase()))) commander = d.commander;
  }
  const btn = $('.lib-save', root);
  btn.disabled = true;
  try {
    renameRecord(d.name, name);
    await H.save({ id: d.id, name, text, commander, source: d.source || '' });
    editing = false;
    await H.refresh(d.id);
    H.toast(`Saved “${name}”.`);
  } catch (e) {
    btn.disabled = false;
    msg('Could not save: ' + e.message, true);
  }
}

// Hovering a card name (or a commander picture) in an opened deck shows the card
function zoom(e, show) {
  let z = document.getElementById('lib-zoom');
  const el = show && e.target.closest && e.target.closest('#library .lib-cn[data-name]');
  if (!el) { if (z) z.hidden = true; return; }
  if (!z) { z = document.createElement('div'); z.id = 'lib-zoom'; z.className = 'card-zoom'; document.body.appendChild(z); }
  const name = el.dataset.name;
  if (z.dataset.name !== name) { z.innerHTML = `<img src="${esc(imgOf(name, 'normal'))}" alt="${esc(name)}">`; z.dataset.name = name; }
  z.hidden = false;
  const r = el.getBoundingClientRect();
  const w = 250, h = w * 1.395;
  let left = r.right + 14;
  if (left + w > innerWidth - 8) left = Math.max(8, r.left - w - 14);
  const top = Math.min(Math.max(8, r.top + r.height / 2 - h / 2), innerHeight - h - 8);
  Object.assign(z.style, { width: w + 'px', left: left + 'px', top: top + 'px' });
}

export function initLibrary(hooks) {
  H = hooks;
  const root = $('#library');
  if (!root) return;
  // while the deck builder is open it handles everything inside the Library
  const bhooks = () => ({ ...H, back: (id) => { openId = id && H.getSaved().some((x) => x.id === id) ? id : null; editing = false; renderLibrary(); } });
  for (const type of ['submit', 'input', 'change']) root.addEventListener(type, (e) => { if (builderOpen()) { e.stopImmediatePropagation(); builderEvent(e); } }, true);
  root.addEventListener('click', async (e) => {
    if (builderOpen()) return builderEvent(e);
    const t = e.target.closest('button');
    if (!t) return;
    if (t.classList.contains('lib-new')) { zoom(e, false); return openBuilder(null, bhooks()); }
    if (t.classList.contains('lib-import')) { zoom(e, false); return openBuilder(null, bhooks(), { import: true }); }
    const d = openId && H.getSaved().find((x) => x.id === openId);
    if (t.dataset.open) { openId = t.dataset.open; editing = false; renderLibrary(); root.scrollIntoView({ block: 'start' }); return; }
    if (t.classList.contains('lib-use')) return H.useDeck(t.dataset.seat, t.dataset.id);
    if (t.classList.contains('lib-back')) { openId = null; editing = false; zoom(e, false); return renderLibrary(); }
    if (!d) return;
    if (t.classList.contains('lib-build')) { zoom(e, false); return openBuilder(d, bhooks()); }
    if (t.classList.contains('lib-hands')) { zoom(e, false); return openTestHands(d, { lookup, imgOf }); }
    if (t.classList.contains('lib-edit')) { editing = true; zoom(e, false); return renderLibrary(); }
    if (t.classList.contains('lib-cancel')) { editing = false; return renderLibrary(); }
    if (t.classList.contains('lib-save')) return saveEdit(d);
    if (t.classList.contains('lib-copy')) return msg((await copyText(d.text)) ? 'Decklist copied.' : 'Could not copy. Use Rename / edit list and copy from the box.', false);
    if (t.classList.contains('lib-del')) {
      if (!window.confirm(`Delete the saved deck “${d.name}”? This can't be undone.`)) return;
      try {
        await H.del(d.id);
        dropRecord(d.name);
        openId = null;
        await H.refresh();
        H.toast(`Deleted “${d.name}”.`);
      } catch (err) {
        msg('Could not delete: ' + err.message, true);
      }
    }
  });
  root.addEventListener('input', (e) => {
    if (!e.target.classList.contains('lib-q-in')) return;
    view.q = e.target.value;
    const pos = e.target.selectionStart;
    renderLibrary();
    const box = $('.lib-q-in', root);
    box.focus();
    try { box.setSelectionRange(pos, pos); } catch (err) { /* search inputs in some browsers */ }
  });
  root.addEventListener('change', (e) => {
    if (e.target.classList.contains('lib-sort-in')) { view.sort = e.target.value; renderLibrary(); }
  });
  root.addEventListener('mouseover', (e) => (builderOpen() ? builderEvent(e) : zoom(e, true)));
  root.addEventListener('focusin', (e) => (builderOpen() ? builderEvent(e) : zoom(e, true)));
  root.addEventListener('mouseout', (e) => { if (builderOpen()) return builderEvent(e); if (!(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#library .lib-cn[data-name]'))) zoom(e, false); });
  root.addEventListener('focusout', (e) => (builderOpen() ? builderEvent(e) : zoom(e, false)));
  renderLibrary();
}
export function libraryHidden() {
  const z = document.getElementById('lib-zoom');
  void closeBuilder; // the builder stays open while you look at another tab
  if (z) z.hidden = true;
}
// for the tests
export const _lib = { setOpen: (id, ed) => { openId = id; editing = !!ed; } };
