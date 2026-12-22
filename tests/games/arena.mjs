// New AI against old AI: precon decks, every matchup played twice with the brains swapped (same shuffles, same player first).
//   node tests/games/arena.mjs <first seed> <pairs> [casual|competitive] [feature,feature]
// G.aiBrain[seat] is the list of new ideas that seat uses (missing = the ones switched on in the app).
import * as T from '../lib.mjs';
const [seed0, pairs] = [Number(process.argv[2]) || 1, Number(process.argv[3]) || 10];
const style = process.argv[4] || 'casual';
const feats = process.argv[5] ? process.argv[5].split(',') : undefined;
const rival = process.argv[6] ? process.argv[6].split(',') : []; // what the other side uses (nothing = the old AI)
T.loadPool();
const { S, D } = T;
console.error = () => {};
const decks = [];
for (const k of Object.keys(D.PRECON_DECKS)) {
  const q = D.parseDecklist(D.PRECON_DECKS[k].text);
  const all = [...(q.commanders || []), ...(q.main || [])];
  if (!(q.commanders || []).length || all.some((e) => !T.byName[e.name])) continue;
  decks.push({ name: D.PRECON_DECKS[k].label, commanders: q.commanders.map((e) => T.id(e.name)), cards: q.main.flatMap((e) => Array(e.qty || 1).fill(e.name)).map((n) => T.id(n)) });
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
let margin = 0, win = 0, loss = 0, draw = 0, first = 0, turns = 0, sweep = 0, swept = 0;
const t0 = Date.now();
for (let g = 0; g < pairs; g++) {
  const seed = seed0 + g, r = lcg(seed + 1e6);
  const a = decks[Math.floor(r() * decks.length)], b = decks[Math.floor(r() * decks.length)];
  let mine = 0;
  for (const me of ['ai', 'ai2']) {
    const foe = me === 'ai' ? 'ai2' : 'ai';
    const x = await play(seed, a, b, { [me]: feats, [foe]: rival }, 'ai');
    turns += x.turn; if (x.w === 'ai') first++;
    if (x.w === me) { win++; mine++; } else if (x.w) { loss++; mine--; } else draw++;
    if (x.life) margin += Math.max(-40, Math.min(40, x.life[me] - x.life[foe]));
    if (x.err) console.log('error', seed, x.err);
  }
  if (mine === 2) sweep++; if (mine === -2) swept++;
}
console.log(`${feats || 'as shipped'} ${style}: new ${win}, old ${loss}, unfinished ${draw} | both games of a pair: new ${sweep}, old ${swept} | life margin ${(margin / pairs / 2).toFixed(1)} | first player won ${first} | ${(turns / pairs / 2).toFixed(1)} turns, ${((Date.now() - t0) / pairs / 2000).toFixed(2)}s a game`);
process.exit(0);
