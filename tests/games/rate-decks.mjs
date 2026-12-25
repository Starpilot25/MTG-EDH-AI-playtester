// How strong is each built-in deck and precon? Every deck plays one game a round against a random other deck (AI v AI, one on one).
//   node tests/games/rate-decks.mjs <first round> <rounds> casual "" "" <part>/<parts> >> results.txt     (one line a game: deck, deck, winner, turn)
import * as T from '../lib.mjs';
const [seed0, pairs] = [Number(process.argv[2]) || 1, Number(process.argv[3]) || 10];
const style = process.argv[4] || 'casual';
const feats = process.argv[5] ? process.argv[5].split(',') : undefined;
const rival = process.argv[6] ? process.argv[6].split(',') : []; // what the other side uses (nothing = the old AI)
T.loadPool();
const { S, D } = T;
console.error = () => {};
const decks = [], skipped = [];
const ALL = { ...Object.fromEntries(Object.entries(D.SAMPLE_DECKS).map(([k, v]) => ['sample:' + k, v])), ...Object.fromEntries(Object.entries(D.PRECON_DECKS).map(([k, v]) => ['precon:' + k, v])) };
for (const k of Object.keys(ALL)) {
  const q = D.parseDecklist(ALL[k].text);
  const all = [...(q.commanders || []), ...(q.main || [])];
  if (!(q.commanders || []).length || all.some((e) => !T.byName[e.name])) { skipped.push(k); continue; }
  decks.push({ key: k, name: ALL[k].label, commanders: q.commanders.map((e) => T.id(e.name)), cards: q.main.flatMap((e) => Array(e.qty || 1).fill(e.name)).map((n) => T.id(n)) });
}
const lcg = (n) => { let sd = n * 7919 + 13; for (let i = 0; i < 5; i++) sd = (sd * 16807) % 2147483647; return () => ((sd = (sd * 16807) % 2147483647) / 2147483647); };
// Two AI seats of a pod whose human has already left the table: both sides get exactly the same windows to act.
async function play(seed, a, b, brains, first) {
  Math.random = lcg(seed);
  T.fresh({ pod: 2 });
  S.G.settings.aiStyle = style; S.G.settings.aiSpeed = 0;
  S.newGame(a, a, b);
  S.G.aiBrain = brains;
  const s = S.G.s, ch = T.AI.seatChoosers(T.AI.chooserFor('p'));
  T.TR.T.choosers = ch; T.GM.hooks.playerChooser = ch.p;
  for (const p of ['ai', 'ai2']) {
    const z = s.players[p].zones;
    while (z.hand.length) S.move(z.hand[0], 'library'); // newGame() dealt a hand already: shuffle it back and deal ours
    for (let tries = 0; ; tries++) {
      for (let i = z.library.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [z.library[i], z.library[j]] = [z.library[j], z.library[i]]; }
      const lands = z.library.slice(-7).filter((i) => /Land/.test(D.DB[s.cards[i].def].typeLine)).length;
      if ((lands >= 2 && lands <= 5) || tries > 5) break;
    }
    for (let i = 0; i < 7; i++) S.move(z.library[z.library.length - 1], 'hand');
  }
  s.players.p.lost = 'left the table';
  s.phase = 'play'; s.turn = 1; s.active = first;
  Math.random = lcg(seed + 5e5);
  const wait = T.GM.hooks.wait;
  T.GM.hooks.wait = async () => { if (s.turn > 80 && !s.winner) s.winner = 'nobody'; };
  try { await T.withTimeout(T.GM.runAiTurn(first), 90000); } catch (e) { return { w: null, turn: s.turn, err: String(e.stack || e).slice(0, 200) }; } finally { T.GM.hooks.wait = wait; }
  return { w: s.winner === 'ai' || s.winner === 'ai2' ? s.winner : null, turn: s.turn, life: { ai: s.players.ai.life, ai2: s.players.ai2.life } };
}
const [part, parts] = (process.argv[7] || '0/1').split('/').map(Number);
if (skipped.length) console.log('# skipped', skipped.join(' '));
for (let r = seed0; r < seed0 + pairs; r++) {
  const rnd = lcg(90000 + r), order = decks.map((d) => [rnd(), d]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  for (let i = 0; i + 1 < order.length; i += 2) {
    if ((i / 2) % parts !== part) continue;
    const x = await play(r * 1000 + i, order[i], order[i + 1], {}, i % 4 ? 'ai' : 'ai2');
    console.log([order[i].key, order[i + 1].key, x.err ? 'err' : x.w === 'ai' ? 1 : x.w ? 2 : 0, x.turn].join('\t'));
  }
}
process.exit(0);
