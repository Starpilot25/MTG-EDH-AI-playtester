// "Test hands": draw sample opening hands from a saved deck, and what the numbers say about its lands.
import { parseDecklist } from './data.js';
import { esc } from './state.js';

const typeOf = (c) => String((c && (c.type_line || (c.card_faces && c.card_faces[0] && c.card_faces[0].type_line))) || '');
const isLandCard = (c) => /\bLand\b/.test(typeOf(c).split('//')[0].split('—')[0]);
const oracleOf = (c) => String((c && (c.oracle_text || (c.card_faces && c.card_faces[0] && c.card_faces[0].oracle_text))) || '');
const isRock = (c) => !!c && !isLandCard(c) && (c.cmc || 0) <= 2 && /\bAdd (?:\{|one mana|two mana)/.test(oracleOf(c));
export function shuffled(list, rnd = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// the library: every card but the commanders
export function libraryOf(text, lookup) {
  const p = parseDecklist(text), out = [];
  for (const e of p.main) for (let k = 0; k < (e.qty || 1); k++) { const c = lookup(e.name); out.push({ name: e.name, card: c, land: isLandCard(c), rock: isRock(c), known: !!c }); }
  return out;
}
export const keepable = (hand) => { const l = hand.filter((c) => c.land).length; return l >= 2 && l <= 5 && l + Math.min(1, hand.filter((c) => c.rock).length) >= 3; };
// exact odds (hypergeometric), so they never wobble between openings
export function landOdds(lib) {
  const N = lib.length, K = lib.filter((c) => c.land).length;
  const lf = [0]; for (let i = 1; i <= N; i++) lf[i] = lf[i - 1] + Math.log(i);
  const C = (n, k) => (k < 0 || k > n ? -Infinity : lf[n] - lf[k] - lf[n - k]);
  const p = (k, draws) => (draws > N ? 0 : Math.exp(C(K, k) + C(N - K, draws - k) - C(N, draws)));
  const atLeast = (k, draws) => { let s = 0; for (let j = k; j <= Math.min(draws, K); j++) s += p(j, draws); return Math.min(1, s); };
  return { N, K, avg: N ? (7 * K) / N : 0, hand: Array.from({ length: 8 }, (_, k) => p(k, 7)), third: atLeast(3, Math.min(N, 9)), fourth: atLeast(4, Math.min(N, 11)) };
}
const pct = (x) => `${Math.round(100 * x)}%`;

export function openTestHands(deck, { lookup, imgOf }) {
  const lib = libraryOf(deck.text, lookup), unknown = lib.filter((c) => !c.known).length;
  const old = document.getElementById('test-hands');
  if (old) old.remove();
  const el = document.createElement('div');
  el.id = 'test-hands';
  el.className = 'th-wrap';
  document.body.appendChild(el);
  let order = [], hand = [], drawn = 0, mulls = 0, kept = 0, seen = 0;
  const deal = (again) => {
    if (again) mulls++; else mulls = 0;
    order = shuffled(lib); hand = order.slice(0, 7); drawn = 0;
    seen++; if (keepable(hand)) kept++;
    draw();
  };
  const close = () => { el.remove(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  const o = landOdds(lib);
  const top = Math.max(...o.hand);
  function draw() {
    const lands = hand.slice(0, 7).filter((c) => c.land).length, ok = keepable(hand.slice(0, 7));
    el.innerHTML = `<div class="dlg wide th" role="dialog" aria-modal="true" aria-label="Test hands"><button class="dlg-x th-close" aria-label="Close">×</button>
      <span class="eyebrow">Test hands · ${esc(deck.name)}</span>
      <h3>${mulls ? `Mulligan ${mulls}: keep ${Math.max(0, 7 - Math.max(0, mulls - 1))} of these` : 'Opening hand'}${drawn ? ` + ${drawn} draw${drawn === 1 ? '' : 's'}` : ''}</h3>
      <p class="hint">${lands} land${lands === 1 ? '' : 's'}. ${unknown ? `${unknown} cards haven't been loaded on this computer, so their type isn't known. Load the deck once for exact numbers.` : `The AI would ${ok ? 'keep' : 'mulligan'} this.`}</p>
      <div class="mull-hand">${hand.map((c, i) => `<div class="mull-card${i >= 7 ? ' th-new' : ''}"><img src="${esc(imgOf(c.name, 'normal'))}" alt="${esc(c.name)}" title="${esc(c.name)}"></div>`).join('')}</div>
      <div class="btns"><button class="primary th-new-hand">New hand</button><button class="th-mull">Mulligan</button><button class="th-draw" ${7 + drawn >= order.length ? 'disabled' : ''}>Draw a card</button></div>
      <div class="th-stats">
        <div><h4>Lands in your opening seven</h4><ul class="th-bars">${o.hand.map((v, k) => `<li title="${k} land${k === 1 ? '' : 's'}: ${(100 * v).toFixed(1)}%"><span>${k}</span><i style="width:${top ? Math.max(1, (100 * v) / top) * 0.7 : 0}%"></i><b>${v > 0 && v < 0.005 ? '&lt;1%' : pct(v)}</b></li>`).join('')}</ul></div>
        <dl><dt>${o.K} lands in ${o.N} cards</dt><dd>${o.avg.toFixed(1)} per hand</dd>
          <dt>3rd land by turn 3</dt><dd>${pct(o.third)}</dd>
          <dt>4th land by turn 5</dt><dd>${pct(o.fourth)}</dd>
          <dt>Hands dealt here</dt><dd>${seen}, ${kept} keepable</dd></dl>
      </div></div>`;
  }
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (e.target === el || (b && b.classList.contains('th-close'))) return close();
    if (!b) return;
    if (b.classList.contains('th-new-hand')) deal(false);
    else if (b.classList.contains('th-mull')) deal(true);
    else if (b.classList.contains('th-draw')) { hand.push(order[7 + drawn]); drawn++; draw(); }
  });
  document.addEventListener('keydown', key);
  deal(false);
  el.querySelector('.th-new-hand').focus();
}
