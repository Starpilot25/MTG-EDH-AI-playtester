// AI-vs-AI Commander games with random decks built from the test pool.
//   node tests/games/sim.mjs <seed> <games> <turns>
// Prints one line per game; "by hand" counts effects the engine asked a person to do, "errors" counts engine errors.
import * as T from '../lib.mjs';

const BASIC = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };

export async function playGames({ seed = 1, games = 1, turns = 10, pod = 2 } = {}) {
  T.loadPool();
  let sd = seed;
  const rnd = () => ((sd = (sd * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pool = T.pool;
  const cmds = pool.filter((c) => /Legendary Creature/.test(c.type_line || '') && (c.color_identity || []).length >= 2 && c.color_identity.length <= 3 && (c.name in T.byName));
  const deck = () => {
    const cmd = cmds[Math.floor(rnd() * Math.min(300, cmds.length))];
    const ci = cmd.color_identity;
    const cards = pool.filter((c) => c.name !== cmd.name && c.type_line && !/Basic Land/.test(c.type_line) && (c.color_identity || []).every((x) => ci.includes(x)) && (c.name in T.byName) && rnd() < 0.5).slice(0, 62).map((c) => T.id(c.name));
    while (cards.length < 99) cards.push(T.id(BASIC[ci[cards.length % ci.length]]));
    return { name: cmd.name, commanders: [T.id(cmd.name)], cards };
  };
  const results = [];
  const errors = [];
  const oe = console.error;
  console.error = (...a) => errors.push(a.map((x) => (x && x.stack ? x.stack.split('\n').slice(0, 3).join(' | ') : String(x))).join(' '));
  try {
    for (let g = 0; g < games; g++) {
      const decks = Array.from({ length: pod + 1 }, deck);
      T.fresh({ pod });
      T.S.newGame(...decks);
      const s = T.G.s;
      const ch = T.AI.seatChoosers(T.AI.chooserFor('p'));
      T.TR.T.choosers = ch;
      T.GM.hooks.playerChooser = ch.p;
      for (const p of T.S.seats()) {
        const z = s.players[p].zones; while (z.hand.length) T.S.move(z.hand[0], 'library');
        z.library.sort(() => rnd() - 0.5);
        for (let i = 0; i < 7; i++) T.S.move(z.library[z.library.length - 1], 'hand');
      }
      s.phase = 'play'; s.turn = 1; s.active = 'p';
      const t0 = Date.now();
      let err = null;
      const e0 = errors.length;
      try {
        for (let t = 0; t < turns && !s.winner; t++) {
          for (const pid of T.S.seats()) {
            if (s.winner || s.players[pid].lost) continue;
            s.active = pid; s.turn++;
            await T.withTimeout(T.GM.runAiTurn(pid), 30000);
          }
        }
      } catch (e) { err = String(e.stack || e).split('\n').slice(0, 3).join(' | '); }
      const byHand = T.logs().filter((l) => /by hand/.test(l));
      results.push({ decks: decks.map((d) => d.name), turn: s.turn, winner: s.winner || null, ms: Date.now() - t0, err, errors: errors.slice(e0), byHand });
    }
  } finally { console.error = oe; }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [seed, games, turns] = process.argv.slice(2).map(Number);
  const res = await playGames({ seed: seed || 1, games: games || 2, turns: turns || 12 });
  for (const [i, r] of res.entries()) {
    console.log(`== game ${i}: ${r.decks.join(' / ')} → turn ${r.turn}, winner ${r.winner || 'none'}, ${r.ms}ms, by hand ${r.byHand.length}, errors ${r.errors.length}${r.err ? ' CRASH ' + r.err : ''}`);
    for (const b of r.byHand) console.log('   by hand:', b.slice(0, 220));
    for (const e of r.errors) console.log('   error:', e.slice(0, 300));
  }
  process.exit(0);
}
