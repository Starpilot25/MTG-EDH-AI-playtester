// Deck builder (Library tab): search any card on Scryfall, add or remove it, and watch the deck's curve, colours, types and
// Commander legality update as you go. "New deck" starts from a commander; Suggestions come from EDHREC when it answers,
// otherwise from Scryfall's most-played cards in the deck's colours.
import { parseDecklist, cachedCardIndex } from './data.js';
import { esc } from './state.js';

const $ = (s, r = document) => r.querySelector(s);
const SCRY = 'https://api.scryfall.com';
const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes', 'Snow-Covered Plains', 'Snow-Covered Island', 'Snow-Covered Swamp', 'Snow-Covered Mountain', 'Snow-Covered Forest']);
const TYPES = ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land'];

// ---------------------------------------------------------------- the deck model (pure: tested in node)

// decklist text -> { cmds: [name], main: Map(name -> qty), extra: 'Companion/Sideboard text kept as is' }
export function deckFromText(text, commanderLine) {
  const p = parseDecklist(text || '');
  let cmds = p.commanders.map((e) => e.name);
  if (!cmds.length && commanderLine) cmds = String(commanderLine).split(' & ').map((s) => s.trim()).filter(Boolean);
  const main = new Map();
  for (const e of p.main) if (!cmds.includes(e.name)) main.set(e.name, (main.get(e.name) || 0) + (e.qty || 1));
  const extra = [
    p.companions.length ? 'Companion\n' + p.companions.map((e) => `${e.qty} ${e.name}`).join('\n') : '',
    p.sideboard.length ? 'Sideboard\n' + p.sideboard.map((e) => `${e.qty} ${e.name}`).join('\n') : '',
  ].filter(Boolean).join('\n\n');
  return { cmds, main, extra };
}
export function deckToText(m) {
  const main = [...m.main].filter(([, q]) => q > 0).sort((a, b) => a[0].localeCompare(b[0])).map(([n, q]) => `${q} ${n}`).join('\n');
  return [m.cmds.length ? 'Commander\n' + m.cmds.map((n) => `1 ${n}`).join('\n') : '', 'Deck\n' + main, m.extra || ''].filter((x) => x && x !== 'Deck\n').join('\n\n') + '\n';
}
const faceOf = (c) => (c && c.card_faces && c.card_faces[0]) || c || {};
export const typeOf = (c) => {
  const t = String((c && c.type_line) || faceOf(c).type_line || '').split('//')[0].split('—')[0];
  return TYPES.find((g) => new RegExp('\\b' + g + '\\b').test(t)) || 'Other';
};
const isLandCard = (c) => /\bLand\b/.test(String((c && c.type_line) || faceOf(c).type_line || '').split('//')[0]);
const anyNumber = (c) => /A deck can have any number of cards named/i.test(String((c && c.oracle_text) || '') + ' ' + ((c && c.card_faces) || []).map((f) => f.oracle_text || '').join(' '));
const canLead = (c) => {
  if (!c) return false;
  const tl = String(c.type_line || faceOf(c).type_line || '');
  const tx = String(c.oracle_text || '') + ' ' + ((c.card_faces || []).map((f) => f.oracle_text || '').join(' '));
  return (/Legendary/.test(tl) && /\bCreature\b/.test(tl)) || /can be your commander/i.test(tx) || (/Legendary/.test(tl) && /Vehicle|Spacecraft/.test(tl) && /\d+\/\d+|power/i.test(tx));
};

// curve, colours, types, land count and legality problems. info(name) -> Scryfall card or null.
export function deckStats(m, info) {
  const ident = new Set();
  let identKnown = m.cmds.length > 0;
  for (const n of m.cmds) {
    const c = info(n);
    if (c && c.color_identity) c.color_identity.forEach((x) => ident.add(x));
    else identKnown = false;
  }
  const curve = [0, 0, 0, 0, 0, 0, 0, 0]; // 0..6, 7+
  const pips = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const types = {};
  let total = m.cmds.length, lands = 0, unknown = 0;
  const problems = [];
  const offColour = [], dupes = [];
  for (const [n, q] of m.main) {
    if (q <= 0) continue;
    total += q;
    const c = info(n);
    if (!c) { unknown += q; continue; }
    const t = typeOf(c);
    types[t] = (types[t] || 0) + q;
    if (isLandCard(c)) lands += q;
    else {
      const mv = Math.min(7, Math.floor(c.cmc || 0));
      curve[mv] += q;
      const cost = String(c.mana_cost || faceOf(c).mana_cost || '');
      for (const sym of cost.match(/\{[^}]+\}/g) || []) for (const x of 'WUBRGC') if (sym.includes(x)) pips[x] += q;
    }
    if (q > 1 && !BASICS.has(n) && !anyNumber(c)) dupes.push(n);
    if (identKnown && (c.color_identity || []).some((x) => !ident.has(x))) offColour.push(n);
  }
  if (!m.cmds.length) problems.push('No commander yet.');
  else {
    const notLead = m.cmds.filter((n) => info(n) && !canLead(info(n)));
    if (notLead.length) problems.push(`${notLead.join(', ')} can't normally be a commander.`);
    if (m.cmds.length > 2) problems.push('More than two commanders.');
  }
  if (total !== 100) problems.push(total < 100 ? `${100 - total} card${100 - total === 1 ? '' : 's'} short of 100.` : `${total - 100} card${total - 100 === 1 ? '' : 's'} over 100.`);
  if (dupes.length) problems.push(`More than one copy: ${dupes.join(', ')}.`);
  if (offColour.length) problems.push(`Outside your commander's colours: ${offColour.join(', ')}.`);
  return { total, lands, curve, pips, types, unknown, identity: identKnown ? 'WUBRG'.split('').filter((x) => ident.has(x)) : null, problems, offColour, dupes };
}

// Scryfall search text from the builder's filters
export function searchQuery(f, identity) {
  const parts = [String(f.q || '').trim()];
  parts.push('f:commander');
  if (f.commanderPick) parts.push('is:commander');
  else if (f.onlyIdentity && identity) parts.push(`id<=${identity.length ? identity.join('') : 'C'}`);
  if (f.type) parts.push(`t:${f.type.toLowerCase()}`);
  if (f.mv !== '' && f.mv != null) parts.push(f.mv === '7' ? 'mv>=7' : `mv=${f.mv}`);
  return parts.filter(Boolean).join(' ');
}
// EDHREC's page name for a commander ("Atraxa, Praetors' Voice" -> "atraxa-praetors-voice"; partners joined by "-")
export function edhrecSlug(names) {
  const one = (n) => String(n).split(' // ')[0].toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['’,.!?:"]/g, '').replace(/&/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return names.map(one).sort().join('-');
}

// ---------------------------------------------------------------- the screen

let H = null;
let B = null; // the open builder, or null
const known = new Map(); // name -> Scryfall card, from searches (cards this computer hasn't loaded yet)
let cacheLookup = () => null;
const info = (n) => known.get(n) || cacheLookup(n) || null;
const imgOf = (c, v = 'normal') => {
  const u = (c && (c.image_uris || (c.card_faces && c.card_faces[0] && c.card_faces[0].image_uris))) || null;
  return (u && (u[v] || u.normal)) || `${SCRY}/cards/named?exact=${encodeURIComponent(String((c && c.name) || '').split(' // ')[0])}&format=image&version=${v}`;
};
export const builderOpen = () => !!B;

async function getJSON(url) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl && setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, ...(ctl ? { signal: ctl.signal } : {}) });
    if (r.status === 404) return { data: [], total_cards: 0, notFound: true };
    return r.ok ? await r.json() : null;
  } catch (e) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const remember = (cards) => { for (const c of cards || []) if (c && c.name) { known.set(c.name, c); known.set(c.name.split(' // ')[0], c); } };
// card data for names in the list this computer hasn't seen (Scryfall's collection lookup, 75 at a time)
async function fillUnknown() {
  if (!B) return;
  const want = [...B.m.cmds, ...B.m.main.keys()].filter((n) => !info(n));
  for (let i = 0; i < want.length; i += 75) {
    const body = await fetchCollection(want.slice(i, i + 75));
    if (!body) break;
    remember(body.data);
  }
  if (want.length) render();
}
async function fetchCollection(names) {
  try {
    const r = await fetch(`${SCRY}/cards/collection`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ identifiers: names.map((name) => ({ name: name.split(' // ')[0] })) }) });
    return r.ok ? await r.json() : null;
  } catch (e) {
    return null;
  }
}

// open the builder: an existing saved deck (entry) or a new one (entry null: pick a commander first)
export function openBuilder(entry, hooks, opts = {}) {
  H = hooks;
  cacheLookup = cachedCardIndex();
  const m = entry ? deckFromText(entry.text, entry.commander) : { cmds: [], main: new Map(), extra: '' };
  B = {
    id: entry ? entry.id : null, name: entry ? entry.name : '', source: entry ? entry.source || '' : '',
    m, dirty: false, tab: entry ? 'search' : opts.import ? 'text' : 'commander',
    f: { q: '', type: '', mv: '', onlyIdentity: true, commanderPick: !entry }, results: [], total: 0, next: null, loading: false, note: '',
    sugg: null, suggFrom: '', suggLoading: false, text: '',
  };
  render();
  fillUnknown();
  if (!entry && !opts.import) runSearch();
}
export function closeBuilder() { B = null; hideZoom(); }

function stats() { return deckStats(B.m, info); }
// a commander that can have a second one (Partner, Friends forever, Choose a Background, Doctor's companion)
const pairs = (n) => { const c = info(n); return !!c && /\bPartner\b|Friends forever|Choose a Background|Doctor's companion/i.test(String(c.oracle_text || '') + ' ' + ((c.keywords || []).join(' ')) + ' ' + ((c.card_faces || []).map((f) => f.oracle_text || '').join(' '))); };

function render() {
  const root = $('#library');
  if (!root || !B) return;
  const st = stats();
  const maxCurve = Math.max(1, ...st.curve);
  const pipTotal = Object.values(st.pips).reduce((a, b) => a + b, 0) || 1;
  const groups = new Map();
  for (const [n, q] of B.m.main) {
    if (q <= 0) continue;
    const g = info(n) ? typeOf(info(n)) : 'Loading…';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push([n, q]);
  }
  const order = [...TYPES, 'Other', 'Loading…'].filter((g) => groups.has(g));
  const row = (n, q) => `<li class="${st.offColour.includes(n) || st.dupes.includes(n) ? 'bad' : ''}"><span class="lib-q">${q}</span><span class="lib-cn" data-name="${esc(n)}" tabindex="0">${esc(n)}</span>
      <span class="bd-qty"><button type="button" class="bd-minus" data-name="${esc(n)}" aria-label="Remove one ${esc(n)}">−</button><button type="button" class="bd-plus" data-name="${esc(n)}" aria-label="Add one ${esc(n)}">+</button></span></li>`;
  const plural = (g) => (g === 'Sorcery' ? 'Sorceries' : g === 'Other' || g === 'Loading…' ? g : g + 's');
  const cmdHtml = B.m.cmds.length
    ? B.m.cmds.map((n) => `<div class="bd-cmd"><img class="lib-cn" data-name="${esc(n)}" src="${esc(imgOf(info(n) || { name: n }, 'normal'))}" alt="${esc(n)}"><button type="button" class="bd-uncmd" data-name="${esc(n)}">Remove</button></div>`).join('')
    : '<p class="tip">Pick a commander from the search on the left to start.</p>';
  root.innerHTML = `<div class="bd">
    <div class="bd-head">
      <button type="button" class="bd-back">← ${B.id ? 'Back to deck' : 'All decks'}</button>
      <input class="bd-name" maxlength="120" placeholder="Deck name" value="${esc(B.name)}" aria-label="Deck name">
      <span class="bd-count ${st.total === 100 ? 'ok' : ''}">${st.total}/100</span>
      <button type="button" class="primary bd-save" ${B.dirty || !B.id ? '' : 'disabled'}>${B.id ? (B.dirty ? 'Save changes' : 'Saved') : 'Save deck'}</button>
    </div>
    <p class="status bd-msg" aria-live="polite">${esc(B.note || '')}</p>
    <div class="bd-cols">
      <section class="bd-left">
        <div class="seg bd-tabs" role="tablist">
          ${!B.m.cmds.length || (B.m.cmds.length === 1 && pairs(B.m.cmds[0])) ? `<button type="button" data-tab="commander" class="${B.tab === 'commander' ? 'on' : ''}">${B.m.cmds.length ? 'Add partner' : 'Commander'}</button>` : ''}
          <button type="button" data-tab="search" class="${B.tab === 'search' ? 'on' : ''}" ${B.m.cmds.length ? '' : 'disabled'}>Search cards</button>
          <button type="button" data-tab="suggest" class="${B.tab === 'suggest' ? 'on' : ''}" ${B.m.cmds.length ? '' : 'disabled'}>Suggestions</button>
          <button type="button" data-tab="text" class="${B.tab === 'text' ? 'on' : ''}">${B.m.cmds.length || B.m.main.size ? 'List as text' : 'Import list'}</button>
        </div>
        ${B.tab === 'text' ? textPane() : B.tab === 'suggest' ? suggPane(st) : searchPane(st)}
      </section>
      <section class="bd-right">
        <div class="bd-cmds">${cmdHtml}</div>
        <div class="bd-stats">
          <div class="bd-curve" aria-label="Mana curve">${st.curve.map((k, i) => `<div class="bd-bar" title="${k} card${k === 1 ? '' : 's'} at ${i === 7 ? '7+' : i}"><span style="height:${Math.round((k / maxCurve) * 100)}%"></span><b>${k || ''}</b><i>${i === 7 ? '7+' : i}</i></div>`).join('')}</div>
          <div class="bd-facts">
            <p><b>${st.lands}</b> land${st.lands === 1 ? '' : 's'} · ${TYPES.filter((t) => t !== 'Land' && st.types[t]).map((t) => `${st.types[t]} ${plural(t).toLowerCase()}`).join(' · ') || 'no spells yet'}</p>
            <p class="bd-pips">${Object.entries(st.pips).filter(([, k]) => k).map(([x, k]) => `<span title="${k} ${x} symbols"><span class="ms ms-${x.toLowerCase()}">${x}</span> ${Math.round((k / pipTotal) * 100)}%</span>`).join(' ') || '<span class="hint">No coloured mana symbols yet</span>'}</p>
            ${st.identity ? `<p class="hint">Colour identity: ${st.identity.length ? st.identity.map((x) => `<span class="ms ms-${x.toLowerCase()}">${x}</span>`).join('') : 'colourless'}</p>` : ''}
          </div>
          ${st.problems.length ? `<ul class="bd-problems">${st.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : '<p class="bd-legal">Commander legal: 100 cards, singleton, in colour.</p>'}
          ${st.unknown ? `<p class="hint">Looking up ${st.unknown} card${st.unknown === 1 ? '' : 's'}…</p>` : ''}
        </div>
        <div class="lib-list bd-list">${order.map((g) => `<section class="lib-grp"><h4>${plural(g)} <span>${groups.get(g).reduce((a, [, q]) => a + q, 0)}</span></h4><ul>${groups.get(g).sort((a, b) => a[0].localeCompare(b[0])).map(([n, q]) => row(n, q)).join('')}</ul></section>`).join('') || '<p class="tip">No cards yet. Search on the left and press <b>+</b> to add.</p>'}</div>
      </section>
    </div>
  </div>`;
}

function filtersHtml(commanderPick) {
  const f = B.f;
  return `<form class="bd-search">
      <input type="search" class="bd-q" placeholder="${commanderPick ? 'Commander name…' : 'Card name, or Scryfall search (o:draw, t:elf…)'}" value="${esc(f.q)}" aria-label="Search cards">
      ${commanderPick ? '' : `<select class="bd-type" aria-label="Card type"><option value="">Any type</option>${TYPES.map((t) => `<option ${f.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <select class="bd-mv" aria-label="Mana value"><option value="">Any mana value</option>${['0', '1', '2', '3', '4', '5', '6', '7'].map((v) => `<option value="${v}" ${f.mv === v ? 'selected' : ''}>${v === '7' ? '7+' : v}</option>`).join('')}</select>
      <label class="bd-chk"><input type="checkbox" class="bd-ident" ${f.onlyIdentity ? 'checked' : ''}> In my colours</label>`}
      <button type="submit" class="primary">Search</button>
    </form>`;
}
function resultTiles(cards, opts = {}) {
  return `<div class="bd-results">${cards.map((c) => {
    const n = c.name;
    const inDeck = B.m.main.get(n) || (B.m.cmds.includes(n) ? 1 : 0);
    return `<div class="bd-res${inDeck ? ' in' : ''}">
      <img class="lib-cn" data-name="${esc(n)}" src="${esc(imgOf(c, 'normal'))}" alt="${esc(n)}" loading="lazy">
      ${opts.why && c.why ? `<span class="bd-why">${esc(c.why)}</span>` : ''}
      ${opts.commander
        ? `<button type="button" class="primary bd-setcmd" data-name="${esc(n)}">${B.m.cmds.length ? 'Add as partner' : 'Choose'}</button>`
        : `<button type="button" class="bd-add" data-name="${esc(n)}">${inDeck ? `In deck${inDeck > 1 ? ' ×' + inDeck : ''} · +1` : '+ Add'}</button>`}
    </div>`;
  }).join('')}</div>`;
}
function searchPane() {
  const commanderPick = B.tab === 'commander';
  return `${filtersHtml(commanderPick)}
    ${B.loading ? '<p class="hint">Searching Scryfall…</p>' : ''}
    ${!B.loading && B.searched && !B.results.length ? '<p class="tip">Nothing found. Try fewer words, or untick “In my colours”.</p>' : ''}
    ${B.results.length ? `<p class="hint">${B.total} result${B.total === 1 ? '' : 's'}${B.total > B.results.length ? `, showing ${B.results.length}` : ''}</p>` : ''}
    ${resultTiles(B.results, { commander: commanderPick })}
    ${B.next || (B.overflow && B.overflow.length) ? '<button type="button" class="bd-more">Show more</button>' : ''}`;
}
function suggPane(st) {
  if (!B.sugg && !B.suggLoading) loadSuggestions();
  const groups = B.sugg || [];
  return `${B.suggLoading ? '<p class="hint">Finding suggestions…</p>' : ''}
    ${B.suggFrom ? `<p class="hint">${esc(B.suggFrom)}</p>` : ''}
    ${groups.map((g) => {
      const cards = g.cards.filter((c) => !B.m.main.has(c.name) && !B.m.cmds.includes(c.name) && (!st.identity || (c.color_identity || []).every((x) => st.identity.includes(x)) || !c.color_identity));
      return cards.length ? `<h4 class="bd-sh">${esc(g.title)}</h4>${resultTiles(cards.slice(0, 24), { why: true })}` : '';
    }).join('')}
    ${B.sugg && !groups.some((g) => g.cards.length) ? '<p class="tip">No suggestions right now. Try the card search instead.</p>' : ''}
    <button type="button" class="bd-resugg">Refresh suggestions</button>`;
}
function textPane() {
  const empty = !B.m.cmds.length && !B.m.main.size;
  return `<label class="lib-editbox">${empty ? 'Paste a decklist' : 'Edit the whole list as text'} <textarea class="bd-text" rows="24" spellcheck="false" placeholder="Commander&#10;1 Atraxa, Praetors' Voice&#10;&#10;Deck&#10;1 Sol Ring&#10;1 Command Tower&#10;…">${empty ? '' : esc(deckToText(B.m))}</textarea></label>
    <div class="lib-acts"><button type="button" class="primary bd-applytext">${empty ? 'Import' : 'Use this list'}</button></div>
    <p class="tip">Any plain-text export works (Moxfield, Archidekt, MTGO, Arena…): <code>1 Sol Ring</code>, <code>1x Sol Ring (CMR) 472</code>. Mark the commander under a “Commander” heading or with <code>*CMDR*</code>.</p>`;
}

async function runSearch(more) {
  if (!B) return;
  const st = stats();
  const q = searchQuery(B.f, st.identity);
  B.loading = true;
  if (!more) { B.results = []; B.next = null; }
  render();
  if (more && B.overflow && B.overflow.length) { // the rest of the page Scryfall already sent
    B.results = [...B.results, ...B.overflow.splice(0, 60)];
    B.loading = false;
    return render();
  }
  B.overflow = [];
  const url = more && B.next ? B.next : `${SCRY}/cards/search?order=edhrec&q=${encodeURIComponent(q)}`;
  const body = await getJSON(url);
  if (!B) return;
  B.loading = false;
  B.searched = true;
  if (!body) { B.note = "Scryfall didn't answer. Check your connection and try again."; render(); return; }
  if (/^Scryfall didn't answer/.test(B.note || '')) B.note = '';
  const got = (body.data || []).filter((c) => c && c.name);
  remember(got);
  B.results = [...(more ? B.results : []), ...got.slice(0, 60)];
  B.overflow = got.slice(60);
  B.total = body.total_cards || B.results.length;
  B.next = body.has_more ? body.next_page : null;
  render();
}

async function loadSuggestions() {
  if (!B || !B.m.cmds.length) return;
  B.suggLoading = true;
  const st = stats();
  // EDHREC first (cards people actually play with this commander)
  const ed = await getJSON(`https://json.edhrec.com/pages/commanders/${edhrecSlug(B.m.cmds)}.json`);
  if (!B) return;
  const lists = ed && ed.container && ed.container.json_dict && ed.container.json_dict.cardlists;
  if (lists && lists.length) {
    const groups = lists.filter((l) => l && l.cardviews && l.cardviews.length && !/land/i.test(l.header || '') || /utility lands/i.test(l.header || '')).slice(0, 8).map((l) => ({
      title: l.header || 'Suggested',
      cards: l.cardviews.map((v) => ({ name: v.name, why: v.synergy != null ? `${Math.round((v.inclusion || 0) / Math.max(1, v.potential_decks || 1) * 100) || ''}${v.inclusion != null && v.potential_decks ? '% of decks' : ''}${v.synergy ? ` · ${v.synergy > 0 ? '+' : ''}${Math.round(v.synergy * 100)}% synergy` : ''}` : '' })),
    }));
    // pictures and colours for them
    const names = [...new Set(groups.flatMap((g) => g.cards.map((c) => c.name)))].filter((n) => !info(n));
    for (let i = 0; i < names.length; i += 75) { const b = await fetchCollection(names.slice(i, i + 75)); if (b) remember(b.data); }
    for (const g of groups) g.cards = g.cards.map((c) => ({ ...(info(c.name) || { name: c.name }), why: c.why }));
    B.sugg = groups;
    B.suggFrom = `From EDHREC: what other ${B.m.cmds.join(' & ')} decks play.`;
  } else {
    // fallback: the most-played Commander cards in these colours (Scryfall ranks by EDHREC popularity)
    const idq = st.identity ? `id<=${st.identity.join('') || 'C'}` : '';
    const one = async (title, q) => {
      const b = await getJSON(`${SCRY}/cards/search?order=edhrec&q=${encodeURIComponent(`f:commander ${idq} ${q}`)}`);
      const cards = ((b && b.data) || []).slice(0, 30);
      remember(cards);
      return { title, cards };
    };
    const oracle = String((info(B.m.cmds[0]) || {}).oracle_text || '');
    const tribe = (oracle.match(/\b(Elf|Elves|Goblin|Zombie|Vampire|Dragon|Sliver|Merfolk|Wizard|Knight|Soldier|Angel|Demon|Spirit|Cat|Dinosaur|Pirate|Rogue|Warrior|Cleric|Human|Faerie|Elemental|Beast|Snake|Rat|Squirrel|Dog|Bird|Treefolk|Insect)s?\b/) || [])[1];
    B.sugg = [
      await one('Ramp', '(o:"search your library for" o:land or (t:artifact o:"add {")) -t:land mv<=3'),
      await one('Card draw', 'o:"draw" -t:land'),
      await one('Removal', '(o:destroy or o:exile) o:target -t:land'),
      await one('Board wipes', '(o:"destroy all" or o:"exile all")'),
      ...(tribe ? [await one(`${tribe} cards`, `t:${tribe.toLowerCase().replace(/elves/, 'elf').replace(/s$/, '')}`)] : []),
      await one('Lands', 't:land -t:basic'),
    ];
    B.suggFrom = "EDHREC didn't answer from here, so these are the most-played Commander cards in your colours (from Scryfall).";
  }
  B.suggLoading = false;
  render();
}

function setDirty() { B.dirty = true; }
function addCard(n) {
  const c = info(n);
  const cur = B.m.main.get(n) || 0;
  if (cur && !BASICS.has(n) && !(c && anyNumber(c))) B.note = `${n} is already in the deck (Commander decks have one of each, except basic lands).`;
  else B.note = '';
  B.m.main.set(n, cur + 1);
  setDirty();
  render();
}
function removeCard(n) {
  const cur = B.m.main.get(n) || 0;
  if (cur <= 1) B.m.main.delete(n);
  else B.m.main.set(n, cur - 1);
  setDirty();
  render();
}

async function save() {
  const name = (B.name || '').trim() || (B.m.cmds.length ? B.m.cmds.join(' & ') : '');
  if (!name) { B.note = 'Give the deck a name first.'; return render(); }
  if (H.getSaved().some((x) => x.id !== B.id && x.name.toLowerCase() === name.toLowerCase())) { B.note = `You already have a saved deck called “${name}”.`; return render(); }
  if (!B.m.cmds.length && !B.m.main.size) { B.note = 'Add some cards first.'; return render(); }
  try {
    const r = await H.save({ id: B.id || undefined, name, text: deckToText(B.m), commander: B.m.cmds.join(' & '), source: B.source || 'Deck builder' });
    B.id = (r && r.deck && r.deck.id) || B.id;
    B.name = name;
    B.dirty = false;
    B.note = '';
    await H.refresh(B.id);
    H.toast(`Saved “${name}”.`);
    render();
  } catch (e) {
    B.note = 'Could not save: ' + e.message;
    render();
  }
}

// hover zoom for card names and pictures inside the builder
function zoom(e, show) {
  let z = document.getElementById('lib-zoom');
  const el = show && e.target.closest && e.target.closest('#library .bd .lib-cn[data-name]');
  if (!el) { if (z) z.hidden = true; return; }
  if (!z) { z = document.createElement('div'); z.id = 'lib-zoom'; z.className = 'card-zoom'; document.body.appendChild(z); }
  const n = el.dataset.name;
  if (z.dataset.name !== n) { z.innerHTML = `<img src="${esc(imgOf(info(n) || { name: n }, 'normal'))}" alt="${esc(n)}">`; z.dataset.name = n; }
  z.hidden = false;
  const r = el.getBoundingClientRect();
  const w = 250, h = w * 1.395;
  let left = r.right + 14;
  if (left + w > innerWidth - 8) left = Math.max(8, r.left - w - 14);
  const top = Math.min(Math.max(8, r.top + r.height / 2 - h / 2), innerHeight - h - 8);
  Object.assign(z.style, { width: w + 'px', left: left + 'px', top: top + 'px' });
}
function hideZoom() { const z = document.getElementById('lib-zoom'); if (z) z.hidden = true; }

// events: called by library.js for anything inside #library while the builder is open; returns true when handled
export async function builderEvent(e) {
  if (!B) return false;
  const t = e.target;
  if (e.type === 'mouseover' || e.type === 'focusin') { zoom(e, true); return true; }
  if (e.type === 'mouseout') { if (!(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#library .bd .lib-cn[data-name]'))) zoom(e, false); return true; }
  if (e.type === 'focusout') { zoom(e, false); return true; }
  if (e.type === 'submit' && t.closest('.bd-search')) {
    e.preventDefault();
    const form = t.closest('.bd-search');
    B.f.q = $('.bd-q', form).value;
    if ($('.bd-type', form)) { B.f.type = $('.bd-type', form).value; B.f.mv = $('.bd-mv', form).value; B.f.onlyIdentity = $('.bd-ident', form).checked; }
    B.f.commanderPick = B.tab === 'commander';
    runSearch();
    return true;
  }
  if (e.type === 'input' && t.classList.contains('bd-name')) { B.name = t.value; if (B.id) { B.dirty = true; const s = $('#library .bd-save'); if (s) { s.disabled = false; s.textContent = 'Save changes'; } } return true; }
  if (e.type === 'change' && t.closest('.bd-search') && t.tagName === 'SELECT') { t.closest('form').requestSubmit ? t.closest('form').requestSubmit() : null; return true; }
  if (e.type !== 'click') return false;
  const b = t.closest('button');
  if (!b) return true;
  if (b.classList.contains('bd-back')) {
    if (B.dirty && !window.confirm('Leave without saving your changes?')) return true;
    const id = B.id;
    closeBuilder();
    H.back(id);
    return true;
  }
  if (b.dataset.tab) {
    B.tab = b.dataset.tab;
    if (B.tab === 'commander' || B.tab === 'search') {
      B.f.commanderPick = B.tab === 'commander';
      B.results = [];
      B.searched = false;
      runSearch();
    } else render();
    return true;
  }
  if (b.classList.contains('bd-add')) { addCard(b.dataset.name); return true; }
  if (b.classList.contains('bd-plus')) { addCard(b.dataset.name); return true; }
  if (b.classList.contains('bd-minus')) { removeCard(b.dataset.name); return true; }
  if (b.classList.contains('bd-more')) { runSearch(true); return true; }
  if (b.classList.contains('bd-resugg')) { B.sugg = null; render(); return true; }
  if (b.classList.contains('bd-setcmd')) {
    const n = b.dataset.name;
    if (!B.m.cmds.includes(n)) B.m.cmds.push(n);
    B.m.main.delete(n);
    if (!B.name) B.name = B.m.cmds.join(' & ');
    B.tab = 'search';
    B.f.commanderPick = false;
    B.sugg = null;
    setDirty();
    runSearch();
    return true;
  }
  if (b.classList.contains('bd-uncmd')) { B.m.cmds = B.m.cmds.filter((x) => x !== b.dataset.name); B.sugg = null; if (!B.m.cmds.length) { B.tab = 'commander'; B.f.commanderPick = true; } setDirty(); render(); return true; }
  if (b.classList.contains('bd-applytext')) {
    const ta = $('#library .bd-text');
    const m = deckFromText(ta.value, '');
    if (!m.cmds.length && !m.main.size) { B.note = 'No cards found in that text.'; return render(), true; }
    if (!m.cmds.length && B.m.cmds.length) m.cmds = B.m.cmds.filter((n) => !m.main.has(n));
    B.m = m;
    if (!B.name && m.cmds.length) B.name = m.cmds.join(' & ');
    B.note = m.cmds.length ? '' : 'No commander marked in the list: pick one below (your cards are kept), or add a “Commander” heading to the list.';
    B.tab = m.cmds.length ? 'search' : 'commander';
    B.f.commanderPick = !m.cmds.length;
    B.sugg = null;
    setDirty();
    if (m.cmds.length) render(); else runSearch();
    fillUnknown();
    return true;
  }
  if (b.classList.contains('bd-save')) { await save(); return true; }
  return true;
}
// for the tests
export const _builder = { state: () => B, known };
