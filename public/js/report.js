// The end-of-game report (who did what, the card of the match, life over time) and each deck's win/loss record.
import { DB } from './data.js';
import { G, card, cardName, statHook, esc, seatName as rawSeat, seats, opponents } from './state.js';
const seatName = (p) => (p === 'p' ? 'You' : rawSeat(p));

// ------------------------------------------------------------ counting while the game runs
const blankSeat = () => ({ dmg: 0, taken: 0, drain: 0, gained: 0, drawn: 0, spells: 0, lands: 0, tokens: 0, kills: 0 });
function stats() {
  const s = G.s;
  if (!s.stats) s.stats = { id: Math.random().toString(36).slice(2, 10), seats: {}, cards: {}, line: [], big: null };
  return s.stats;
}
const seatOf = (st, pid) => (st.seats[pid] = st.seats[pid] || blankSeat());
// one row per card name and controller: ten Zombies are one line
function cardRow(st, iid, pid) {
  const c = iid && card(iid);
  if (!c || !DB[c.def]) return null;
  const who = pid || c.controller || c.owner, name = c.token ? cardName(c) + ' tokens' : DB[c.def].name;
  const k = who + '|' + name;
  return (st.cards[k] = st.cards[k] || { name, def: c.def, pid: who, dmg: 0, draw: 0, kills: 0, tokens: 0, gained: 0 });
}
function note(ev) {
  const st = stats(), s = G.s;
  if (ev.type === 'dealsDamagePlayer' && ev.amount > 0) {
    const src = card(ev.iid), from = src && (src.controller || src.owner);
    seatOf(st, ev.player).taken += ev.amount;
    if (from && from !== ev.player) {
      seatOf(st, from).dmg += ev.amount;
      const r = cardRow(st, ev.iid, from);
      if (r) r.dmg += ev.amount;
      if (!st.big || ev.amount > st.big.n) st.big = { n: ev.amount, name: src ? cardName(src) : '', from, to: ev.player };
    }
  } else if (ev.type === 'lifeLost' && !ev.byDamage && s.effectCtl && s.effectCtl !== ev.pid) {
    seatOf(st, s.effectCtl).drain += ev.amount;
    const r = cardRow(st, s.effectSrc, s.effectCtl);
    if (r) r.dmg += ev.amount;
  } else if (ev.type === 'lifeGained') {
    seatOf(st, ev.pid).gained += ev.amount;
    const r = s.effectSrc && s.effectCtl === ev.pid && cardRow(st, s.effectSrc, ev.pid);
    if (r) r.gained += ev.amount;
  } else if (ev.type === 'draw') {
    seatOf(st, ev.pid).drawn++;
    const r = s.effectSrc && s.effectCtl === ev.pid && cardRow(st, s.effectSrc, ev.pid);
    if (r) r.draw++;
  } else if (ev.type === 'cast') seatOf(st, ev.controller).spells++;
  else if (ev.type === 'landfall') seatOf(st, ev.controller).lands++;
  else if (ev.type === 'tokensCreated') {
    const n = (ev.ids || []).length;
    seatOf(st, ev.pid).tokens += n;
    const r = s.effectSrc && s.effectCtl === ev.pid && cardRow(st, s.effectSrc, ev.pid);
    if (r) r.tokens += n;
  } else if (ev.type === 'dies') {
    // destroyed by an effect, or by the last thing that damaged it
    const by = s.effectCtl && s.effectCtl !== ev.controller ? [s.effectSrc, s.effectCtl] : (() => { const i = (ev.dmgBy || []).slice(-1)[0], c = i && card(i); return c && c.controller !== ev.controller ? [i, c.controller] : null; })();
    if (!by) return;
    seatOf(st, by[1]).kills++;
    const r = cardRow(st, by[0], by[1]);
    if (r) r.kills++;
  }
  // life totals, once per turn (and again as they change within it)
  const last = st.line[st.line.length - 1];
  if (!last || last.t !== s.turn) st.line.push(lifePoint());
  else if (ev.type === 'lifeLost' || ev.type === 'lifeGained') Object.assign(last, lifePoint());
}
const lifePoint = () => ({ t: G.s.turn, ...Object.fromEntries(seats().map((p) => [p, Math.max(0, G.s.players[p].life)])) });
statHook.fn = note;

// how much a card did: damage counts one for one, a card drawn or a creature killed about as much as three damage
export const cardScore = (r) => r.dmg + 3 * r.draw + 3 * r.kills + r.tokens + 0.4 * r.gained;
export function mvp(s = G.s) {
  const rows = Object.values((s.stats || { cards: {} }).cards).filter((r) => cardScore(r) > 0);
  const win = s.winner && rows.filter((r) => r.pid === s.winner);
  return (win && win.length ? win : rows).sort((a, b) => cardScore(b) - cardScore(a))[0] || null;
}
const plural = (n, w, ws) => `${n} ${n === 1 ? w : ws || w + 's'}`;
export function deeds(r) {
  return [r.dmg && `${r.dmg} damage`, r.kills && plural(r.kills, 'kill'), r.draw && `${plural(r.draw, 'card')} drawn`, r.tokens && plural(r.tokens, 'token'), r.gained && `${r.gained} life gained`].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------ the life chart
const COL = { p: 'var(--you)', ai: 'var(--ai)', ai2: 'var(--ai2)', ai3: 'var(--ai3)' };
export function lifeChart(s) {
  const st = s.stats, W = 640, H = 210, L = 34, R = 92, T = 12, B = 26;
  const pts = st ? st.line : [];
  if (pts.length < 2) return '';
  const order = s.seats || ['p', 'ai'];
  const top = Math.max(10, ...pts.flatMap((q) => order.map((p) => q[p] || 0)));
  const step = [5, 10, 20, 50, 100, 200, 500, 1000].find((k) => top / k <= 4) || Math.ceil(top / 4);
  const max = Math.ceil(top / step) * step;
  const x = (i) => L + (i * (W - L - R)) / (pts.length - 1), y = (v) => T + (1 - v / max) * (H - T - B);
  const grid = [];
  for (let v = 0; v <= max; v += step) grid.push(`<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="${v ? 'g' : 'b'}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${v}</text>`);
  const ends = order.map((p) => ({ p, v: pts[pts.length - 1][p] || 0 })).map((e) => ({ ...e, y: y(e.v) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 15) ends[i].y = ends[i - 1].y + 15;
  const over = ends.length ? ends[ends.length - 1].y - (H - B) : 0;
  if (over > 0) ends.forEach((e) => { e.y -= over; });
  const every = Math.max(1, Math.ceil(pts.length / 8));
  return `<figure class="gr-chart"><figcaption>Life totals by turn</figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Life totals by turn" data-pts='${esc(JSON.stringify(pts)).replace(/'/g, '&#39;')}' data-l="${L}" data-r="${R}">
      ${grid.join('')}
      ${pts.map((q, i) => ((i % every === 0 && pts.length - 1 - i >= every * 0.6) || i === pts.length - 1 ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${q.t}</text>` : '')).join('')}
      ${order.map((p) => `<polyline points="${pts.map((q, i) => `${x(i).toFixed(1)},${y(q[p] || 0).toFixed(1)}`).join(' ')}" style="stroke:${COL[p]}"/>`).join('')}
      ${ends.map((e) => `<circle cx="${x(pts.length - 1)}" cy="${y(e.v)}" r="4" style="fill:${COL[e.p]}"/><text x="${W - R + 12}" y="${e.y + 4}" class="n">${esc(short(seatName(e.p)))} ${e.v}</text>`).join('')}
      <line class="x" y1="${T}" y2="${H - B}" hidden/>
    </svg><div class="gr-tip" hidden></div></figure>`;
}
const short = (n) => (n.length > 9 ? n.slice(0, 8) + '…' : n);
// crosshair: the life totals of the turn under the pointer
export function wireChart(root) {
  const svg = root.querySelector('.gr-chart svg');
  if (!svg) return;
  const pts = JSON.parse(svg.dataset.pts), L = +svg.dataset.l, R = +svg.dataset.r, tip = root.querySelector('.gr-tip'), bar = svg.querySelector('.x');
  const off = () => { tip.hidden = true; bar.setAttribute('hidden', ''); };
  svg.addEventListener('pointerleave', off);
  svg.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect(), vx = ((e.clientX - r.left) / r.width) * 640;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((vx - L) / (640 - L - R)) * (pts.length - 1)))), q = pts[i];
    const px = L + (i * (640 - L - R)) / (pts.length - 1);
    bar.setAttribute('x1', px); bar.setAttribute('x2', px); bar.removeAttribute('hidden');
    tip.innerHTML = `<b>Turn ${q.t}</b>${Object.keys(q).filter((k) => k !== 't').map((p) => `<span><i style="background:${COL[p]}"></i>${esc(seatName(p))} <b>${q[p]}</b></span>`).join('')}`;
    tip.hidden = false;
    const w = root.querySelector('.gr-chart').clientWidth, left = (px / 640) * r.width;
    tip.style.left = Math.min(w - tip.offsetWidth - 4, left + 12) + 'px';
  });
}

// ------------------------------------------------------------ the report itself
export function reportHtml(s = G.s) {
  const st = s.stats || { seats: {}, cards: {}, line: [] }, order = s.seats || ['p', 'ai'];
  const best = mvp(s), top = Object.values(st.cards).filter((r) => cardScore(r) > 0).sort((a, b) => cardScore(b) - cardScore(a)).slice(0, 6);
  const rounds = Math.ceil(s.turn / order.length);
  const img = best && DB[best.def] && (DB[best.def].faces[0] || {}).img;
  const row = (p) => {
    const x = st.seats[p] || blankSeat();
    return `<tr class="${s.winner === p ? 'win' : ''}"><th scope="row"><i style="background:${COL[p]}"></i>${esc(seatName(p))}<small>${esc((s.decks[p] || {}).name || '')}</small></th>${[Math.max(0, s.players[p].life), x.dmg + x.drain, x.kills, x.spells, x.drawn, x.tokens, x.gained].map((v) => `<td>${v}</td>`).join('')}</tr>`;
  };
  const who = s.winner === 'draw' ? 'A draw' : s.winner ? (s.winner === 'p' ? 'You won' : `${seatName(s.winner)} won`) : 'So far';
  const why = s.winner ? order.filter((p) => p !== s.winner && s.players[p].lost).map((p) => `${seatName(p)}: ${s.players[p].lost}`).join(' · ') : '';
  return `<div class="gr">
    <span class="eyebrow">Game report</span>
    <h3>${esc(who)} <small>${plural(rounds, 'round')}</small></h3>
    ${why ? `<p class="hint">${esc(why)}</p>` : ''}
    ${best ? `<section class="gr-mvp">${img ? `<img src="${esc(img)}" alt="">` : ''}<div><span class="eyebrow">Card of the match</span><h4>${esc(best.name)}</h4><p>${esc(deeds(best))}</p><p class="hint">Played by ${esc(best.pid === 'p' ? 'you' : seatName(best.pid))}${st.big ? `. Biggest hit of the game: ${st.big.n} from ${esc(st.big.name)}` : ''}.</p></div></section>` : '<p class="hint">Nothing to report yet.</p>'}
    ${lifeChart(s)}
    <div class="gr-scroll"><table class="gr-table"><thead><tr><th></th><th>Life</th><th>Damage</th><th>Kills</th><th>Spells</th><th>Cards</th><th>Tokens</th><th>Gained</th></tr></thead><tbody>${order.map(row).join('')}</tbody></table></div>
    ${top.length > 1 ? `<h4 class="gr-h">Most useful cards</h4><ol class="gr-top">${top.map((r) => `<li><i style="background:${COL[r.pid]}"></i><b>${esc(r.name)}</b><span>${esc(deeds(r))}</span></li>`).join('')}</ol>` : ''}
    <div class="btns">${s.winner ? '<button class="primary" data-act="rematch">Rematch</button>' : ''}<button type="button" class="gr-copy">Copy summary</button><button type="button" data-close>Close</button></div>
  </div>`;
}
export function reportText(s = G.s) {
  const st = s.stats || { seats: {}, cards: {} }, order = s.seats || ['p', 'ai'], best = mvp(s);
  return [`EDH Playtester: ${s.winner === 'draw' ? 'a draw' : s.winner ? `${s.winner === 'p' ? 'I' : seatName(s.winner)} won` : 'game in progress'} in ${plural(Math.ceil(s.turn / order.length), 'round')}`,
    ...order.map((p) => { const x = st.seats[p] || blankSeat(); return `${p === 'p' ? 'Me' : seatName(p)} (${(s.decks[p] || {}).name || '?'}): ${Math.max(0, s.players[p].life)} life, ${x.dmg + x.drain} damage, ${plural(x.kills, 'kill')}, ${plural(x.spells, 'spell')}`; }),
    best ? `Card of the match: ${best.name} (${deeds(best)})` : ''].filter(Boolean).join('\n');
}

// ------------------------------------------------------------ deck records (kept on this computer)
const KEY = 'edhpt:records';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
const save = (r) => { try { localStorage.setItem(KEY, JSON.stringify(r)); } catch (e) { /* private windows: no record */ } };
const keyOf = (name) => String(name || '').trim().toLowerCase();
export function recordFor(name) {
  const r = load()[keyOf(name)];
  return r ? { w: r.w || 0, l: r.l || 0, aw: r.aw || 0, al: r.al || 0, adj: r.adj || 0 } : { w: 0, l: 0, aw: 0, al: 0, adj: 0 };
}
export function renameRecord(from, to) {
  const r = load(), a = keyOf(from), b = keyOf(to);
  if (a === b || !r[a]) return;
  r[b] = r[a]; delete r[a]; save(r);
}
export function dropRecord(name) { const r = load(); delete r[keyOf(name)]; save(r); }
// Called whenever the table is drawn: writes the result once, and corrects it if you undo and the game ends differently.
export function recordResult(s = G.s) {
  if (!s || s.phase !== 'play' || !s.stats || s.turn < 3) return false;
  const youOut = !!s.players.p.lost;
  if (!s.winner && !youOut) return false;
  const res = s.winner === 'p' && !youOut ? 'p' : 'x', aiWin = s.winner && s.winner !== 'p' && s.winner !== 'draw' ? s.winner : null;
  const mark = res + (aiWin || '');
  if (s.stats.rec === mark) return false;
  const all = load(), done = all[' last'] || {};
  const bump = (pid, won, d) => { const k = keyOf((s.decks[pid] || {}).name); if (!k) return; const r = (all[k] = all[k] || {}); const f = pid === 'p' ? (won ? 'w' : 'l') : won ? 'aw' : 'al'; r[f] = Math.max(0, (r[f] || 0) + d); };
  const apply = (m, d) => {
    bump('p', m[0] === 'p', d);
    const w = m.slice(1);
    if (m[0] === 'p' || w) for (const o of opponents('p').concat((s.seats || []).filter((x) => x !== 'p')).filter((x, i, a) => a.indexOf(x) === i)) bump(o, o === w, d);
  };
  const mine = keyOf((s.decks.p || {}).name), nudge = (d) => { if (!mine || !d) return; const r = (all[mine] = all[mine] || {}); r.adj = Math.max(-30, Math.min(30, (r.adj || 0) + d)); };
  if (done.id === s.stats.id && done.mark) { apply(done.mark, -1); nudge(-(done.d || 0)); } // the same game, ended another way
  apply(mark, 1);
  // "Match my deck": beating the odds moves your deck's score up, losing against them moves it down (more so in the first games)
  const g = mine ? all[mine] || {} : {}, d = s.odds > 0 ? (mark[0] === 'p' ? 1 - s.odds : -s.odds) * ((g.w || 0) + (g.l || 0) < 8 ? 9 : 5) : 0;
  nudge(d);
  all[' last'] = { id: s.stats.id, mark, d };
  s.stats.rec = mark;
  save(all);
  return true;
}
export function recordLabel(name) {
  const r = recordFor(name), n = r.w + r.l;
  return n ? `${r.w}–${r.l} (${Math.round((100 * r.w) / n)}%)` : '';
}
