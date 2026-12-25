// Four-player games between AIs on precons: who attacks whom? For judging how the AI picks its victims.
//   node tests/games/politics.mjs <first seed> <games> [idea,idea] [normal|smart] [one]
// Ideas (see `idea` in state.js) are switched on for every seat, or with "one" for a single seat (it moves round): does it win more than 25%? Same seed = same decks, seats and shuffles.
import * as T from '../lib.mjs';
const [seed0, games] = [Number(process.argv[2]) || 1, Number(process.argv[3]) || 10];
const extra = (process.argv[4] || '').split(',').filter((x) => x && x !== '-');
T.loadPool();
const { S, D, R } = T;
S.G.settings.aiThinking = process.argv[5] || 'normal';
const { threat } = await import('../../public/js/aicombat.js');
const one = process.argv[6] === 'one';
console.error = () => {};
const decks = [];
for (const v of Object.values(D.PRECON_DECKS)) {
  const q = D.parseDecklist(v.text);
  if (!(q.commanders || []).length || [...q.commanders, ...q.main].some((e) => !T.byName[e.name])) continue;
  decks.push({ name: v.label, commanders: q.commanders.map((e) => T.id(e.name)), cards: q.main.flatMap((e) => Array(e.qty || 1).fill(e.name)).map((n) => T.id(n)) });
}
const lcg = (n) => { let sd = n * 7919 + 13; for (let i = 0; i < 5; i++) sd = (sd * 16807) % 2147483647; return () => ((sd = (sd * 16807) % 2147483647) / 2147483647); };
const board = (p) => S.cardsIn(p, 'battlefield').filter((c) => !R.isLand(c)).reduce((a, c) => a + threat(c), 0);
const tot = { games: 0, done: 0, err: 0, atk: 0, pow: 0, strong: 0, weak: 0, low: 0, seat: {}, sameAll: 0, rounds: 0, runaway: 0, runawayHit: 0, bully: 0, rem: 0, remStrong: 0, first: [], end: [], wait: [], lead: 0, leadWin: 0, oneWins: 0 };
async function play(seed) {
  const r = lcg(seed), pick = []; while (pick.length < 4) { const d = decks[Math.floor(r() * decks.length)]; if (!pick.includes(d)) pick.push(d); }
  T.fresh({ pod: 3 }); S.G.settings.aiSpeed = 0; Math.random = lcg(seed);
  S.newGame(...pick);
  const s = S.G.s, ch = T.AI.seatChoosers(T.AI.chooserFor('p')), H = T.GM.hooks, seats = [...S.seats()];
  if (extra.length) S.G.aiBrain = Object.fromEntries(seats.map((p, i) => [p, one && i !== seed % 4 ? S.BASE_IDEAS() : [...S.BASE_IDEAS(), ...extra]]));
  T.TR.T.choosers = ch; H.playerChooser = ch.p;
  H.askBlocks = async () => { const cb = s.combat; if (!cb) return; const at = cb.attackers.filter((i) => { const t = cb.targets[i], c = s.cards[t]; return t === 'p' || (c && c.controller === 'p'); }); cb.blocks = T.AI.asSeat('p', () => T.AI.aiChooseBlocks(at)); };
  for (const p of seats) {
    const z = s.players[p].zones; while (z.hand.length) S.move(z.hand[0], 'library');
    for (let tries = 0; ; tries++) { for (let i = z.library.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [z.library[i], z.library[j]] = [z.library[j], z.library[i]]; } const l = z.library.slice(-7).filter((i) => /Land/.test(D.DB[s.cards[i].def].typeLine)).length; if ((l >= 2 && l <= 5) || tries > 5) break; }
    for (let i = 0; i < 7; i++) S.move(z.library[z.library.length - 1], 'hand');
  }
  const first = seats[Math.floor(Math.random() * 4)]; s.phase = 'play'; s.turn = 1; s.active = first;
  let last = null, remSeen = 0, leader = null; const hits = [], out = {};
  const look = () => {
    for (const p of seats) if (s.players[p].lost && !out[p]) out[p] = s.turn;
    if (!leader && s.turn >= 24) leader = seats.filter((p) => !s.players[p].lost).sort((a, b) => board(b) - board(a))[0];
    for (const e of (s.removalLog || [])) if (e.turn * 100 >= remSeen && !e.seen) { e.seen = true; const foes = S.opponents(e.by).filter((p) => !s.players[p].lost); if (foes.length > 1 && foes.includes(e.victim)) { tot.rem++; if (board(e.victim) >= Math.max(...foes.map(board)) - 0.01) tot.remStrong++; } }
    const cb = s.combat; if (!cb || cb === last || !cb.attackers.length || !Object.keys(cb.targets || {}).length) return; last = cb;
    const foes = S.opponents(cb.by).filter((p) => !s.players[p].lost); if (foes.length < 2) return;
    const by = {}; for (const i of cb.attackers) { const t = cb.targets[i], p = seats.includes(t) ? t : s.cards[t] && (s.cards[t].protector || s.cards[t].controller); by[p] = (by[p] || 0) + Math.max(0, R.power(s.cards[i])); }
    const b = foes.map(board), hi = Math.max(...b), lo = Math.min(...b), low = Math.min(...foes.map((p) => s.players[p].life)), sorted = [...b].sort((x, y) => y - x);
    tot.atk++; const away = sorted[0] > sorted[1] * 1.6 + 6; if (away) tot.runaway++;
    { const all = seats.filter((p) => !s.players[p].lost), rel = (p) => { const r = all.filter((k) => k !== p); return (board(p) + 10) / (r.reduce((x, k) => x + board(k) + 10, 0) / r.length); }; if (foes.some((p) => rel(p) > 1.5) && Object.keys(by).every((p) => rel(p) < 0.65 && by[p] < s.players[p].life * 0.25)) tot.bully++; }
    for (const p in by) { const w = by[p] / (Object.values(by).reduce((x, y) => x + y, 0) || 1); if (board(p) === hi) { tot.strong += w; if (away) tot.runawayHit += w; } if (board(p) === lo) tot.weak += w; if (s.players[p].life === low) tot.low += w; tot.seat[p] = (tot.seat[p] || 0) + w; }
    hits.push({ turn: s.turn, by: cb.by, at: Object.keys(by), n: foes.length });
  };
  H.render = look; H.wait = async () => { look(); if (s.turn > 160 && !s.winner) s.winner = 'nobody'; };
  tot.games++;
  try {
    const t0 = Date.now(); await T.withTimeout(T.GM.runAiTurn(first), 240000);
    while (!s.winner && Date.now() - t0 < 240000) { if (s.active !== 'p' || s.players.p.lost) break; await T.withTimeout(T.GM.runAiTurn('p'), 240000); }
  } catch (e) { tot.err++; console.log('game', seed, String((e && e.stack) || e).slice(0, 300)); }
  look();
  // rounds in which all three others went for the same player
  for (let k = 0; k < s.turn; k += 4) { const h = hits.filter((x) => x.turn > k && x.turn <= k + 4 && x.n === 3); if (new Set(h.map((x) => x.by)).size >= 3) { tot.rounds++; for (const p of seats) if (new Set(h.filter((x) => x.at.includes(p)).map((x) => x.by)).size >= 3) { tot.sameAll++; break; } } }
  const o = Object.values(out).sort((a, b) => a - b); if (o.length) tot.first.push(o[0] / 4);
  if (s.winner && s.winner !== 'nobody') { tot.done++; tot.end.push(s.turn / 4); if (s.winner === seats[seed % 4]) tot.oneWins++; if (o.length) tot.wait.push((s.turn - o[0]) / 4); if (leader) { tot.lead++; if (s.winner === leader) tot.leadWin++; } }
}
for (let g = 0; g < games; g++) await play(seed0 + g);
const pc = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-'), av = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '-');
console.log(JSON.stringify(tot));
console.log(`games ${tot.games} finished ${tot.done} errors ${tot.err}
attacks with a choice of victim: ${tot.atk}
  at the strongest board ${pc(tot.strong, tot.atk)}, at the weakest board ${pc(tot.weak, tot.atk)}, at the lowest life ${pc(tot.low, tot.atk)}
  when one player is far ahead (${tot.runaway}): at that player ${pc(tot.runawayHit, tot.runaway)}
  small pokes at a player far behind while someone runs away with it: ${tot.bully}
  by seat ${Object.entries(tot.seat).map(([k, v]) => `${k} ${pc(v, tot.atk)}`).join(', ')}
removal at the strongest board ${pc(tot.remStrong, tot.rem)} of ${tot.rem}
rounds where three players attacked: ${tot.rounds}, all three at the same player ${pc(tot.sameAll, tot.rounds)}
first player out in round ${av(tot.first)}, then waits ${av(tot.wait)} rounds; games end in round ${av(tot.end)}
biggest board in round 6 goes on to win ${pc(tot.leadWin, tot.lead)}; the seat that moves round wins ${tot.oneWins} of ${tot.done}`);
process.exit(0);
