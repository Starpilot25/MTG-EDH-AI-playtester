// Long soak: random decks from the WHOLE pool (not only popular cards), checking the table after every turn.
//   node tests/games/soak.mjs <seed> <games> <rounds> [pod]
import * as T from '../lib.mjs';
const BASIC = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const [seed0, games, rounds, pod] = [1, 5, 10, 2].map((d, i) => Number(process.argv[2 + i]) || d);
T.loadPool();
const { S, R, D } = T;
const ok = T.pool.filter((c) => c.type_line && c.name in T.byName && !/Attraction|Conspiracy|Plane\b|Scheme|Vanguard|Phenomenon|Dungeon|Contraption/.test(c.type_line));
const cmds = ok.filter((c) => /Legendary Creature/.test(c.type_line) && (c.color_identity || []).length >= 2);
const seen = new Map();
const note = (k, ex) => { const e = seen.get(k) || { n: 0, ex }; e.n++; seen.set(k, e); };
let where = '';
function check() {
  const s = S.G.s, at = new Map();
  for (const p of S.seats()) for (const [z, ids] of Object.entries(s.players[p].zones)) for (const i of ids) {
    const c = s.cards[i];
    if (!c) { note(`missing card object in ${z}`, where); continue; }
    if (at.has(i)) note(`card in two places: ${at.get(i)} and ${z}`, `${S.cardName(c)} ${where}`);
    at.set(i, z);
    if (c.zone !== z) note(`zone mismatch: list ${z}, card says ${c.zone}`, `${S.cardName(c)} ${where}`);
    if (c.token && z !== 'battlefield' && !c.copyCard) note(`token in ${z}`, `${S.cardName(c)} ${where}`);
    if (z === 'battlefield') {
      if (c.controller !== p) note('controller does not match battlefield', `${S.cardName(c)} ${where}`);
      for (const [k, v] of Object.entries(c.counters || {})) if (!Number.isFinite(v) || v < 0) note(`bad counter ${v}`, `${S.cardName(c)} ${k} ${where}`);
      if (R.isCreature(c) && !c.phasedOut) {
        const a = R.power(c), b = R.toughness(c);
        if (!Number.isFinite(a) || !Number.isFinite(b)) note('power/toughness is not a number', `${S.cardName(c)} ${a}/${b} ${where}`);
        else if (b <= 0) note('creature with 0 toughness survives', `${S.cardName(c)} ${a}/${b} ${where}`);
      }
      if (c.attachedTo && !(s.cards[c.attachedTo] && s.cards[c.attachedTo].zone === 'battlefield')) note('attached to something that left', `${S.cardName(c)} ${where}`);
      if (/Aura/.test(R.typeLine(c)) && !c.attachedTo && !c.enchantedPlayer && !c.attachedPlayer && !R.isCreature(c)) note('Aura attached to nothing', `${S.cardName(c)} ${where}`);
      if (R.isType(c, 'Planeswalker') && !(c.counters.loyalty > 0) && !R.isCreature(c)) note('planeswalker with no loyalty survives', `${S.cardName(c)} ${where}`);
    }
    if (!S.seats().includes(c.owner)) note('bad owner', S.cardName(c));
    if (['library', 'hand', 'graveyard'].includes(z) && c.owner !== p) note(`${z} holds a card of another owner`, `${S.cardName(c)} ${where}`);
  }
  for (const p of S.seats()) { const P = s.players[p]; if (!Number.isFinite(P.life)) note('life is not a number', where); if (P.life <= 0 && !P.lost && !s.winner) note('player at 0 life is still in', `${P.life} ${where}`); }
  if (s.stack && !s.winner) note('stack left over after the turn', `${s.cards[s.stack.iid] ? S.cardName(s.cards[s.stack.iid]) : '?'} ${where}`);
  if (s.combat && !s.winner) note('combat left over after the turn', where);
  if (S.eventQueue && S.eventQueue.length) note('events left over', JSON.stringify(S.eventQueue[0]).slice(0, 120));
}
const oe = console.error;
console.error = (...a) => note('ERR ' + a.map((x) => (x && x.stack ? x.stack.split('\n').slice(0, 4).join(' | ').replace(/file:\/\/\S*\/public/g, '') : String(x))).join(' ').slice(0, 420), where);
for (let g = 0; g < games; g++) {
  let sd = (seed0 + g) * 7919;
  Math.random = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
  const rnd = Math.random, pick = (a) => a[Math.floor(rnd() * a.length)];
  const deck = () => { const cmd = pick(cmds), ci = cmd.color_identity, fit = ok.filter((c) => !/Basic Land/.test(c.type_line) && c.name !== cmd.name && (c.color_identity || []).every((x) => ci.includes(x))); const set = new Set(); while (set.size < 64) set.add(pick(fit).name); const cards = [...set].map((n) => T.id(n)); while (cards.length < 99) cards.push(T.id(BASIC[ci[cards.length % ci.length]])); return { name: cmd.name, commanders: [T.id(cmd.name)], cards }; };
  T.fresh({ pod });
  S.newGame(...Array.from({ length: pod + 1 }, deck));
  const s = S.G.s, ch = T.AI.seatChoosers(T.AI.chooserFor('p'));
  T.TR.T.choosers = ch; T.GM.hooks.playerChooser = ch.p;
  for (const p of S.seats()) { const z = s.players[p].zones; while (z.hand.length) S.move(z.hand[0], 'library'); for (let i = z.library.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [z.library[i], z.library[j]] = [z.library[j], z.library[i]]; } for (let i = 0; i < 7; i++) S.move(z.library[z.library.length - 1], 'hand'); }
  s.phase = 'play'; s.turn = 1; s.active = 'p';
  let slow = 0;
  try {
    for (let t = 0; t < rounds && !s.winner; t++) for (const pid of S.seats()) {
      if (s.winner || s.players[pid].lost) continue;
      s.active = pid; s.turn++; where = `[seed ${seed0 + g} turn ${s.turn}]`;
      const t0 = Date.now(), l0 = s.log.length;
      await T.withTimeout(T.GM.runAiTurn(pid), 60000);
      const ms = Date.now() - t0; slow = Math.max(slow, ms); if (ms > 8000) note('slow turn', `${ms}ms ${where}`);
      check();
      for (const l of T.logs(l0)) { if (/undefined|NaN|\[object|\bnull\b/.test(l)) note('odd log text: ' + l.slice(0, 160), where); if (/by hand/.test(l)) note('BYHAND ' + l.slice(0, 260), where); if (/~/.test(l)) note('tilde in log: ' + l.slice(0, 160), where); }
    }
  } catch (e) { note('CRASH ' + String(e.stack || e).split('\n').slice(0, 5).join(' | ').replace(/file:\/\/\S*\/public/g, ''), where); }
  console.log(`game ${seed0 + g}: turn ${s.turn}, winner ${s.winner || '-'}, slowest turn ${slow}ms`);
}
console.error = oe;
for (const [k, v] of [...seen].sort((a, b) => /^BYHAND/.test(a[0]) - /^BYHAND/.test(b[0]) || b[1].n - a[1].n)) console.log(`${v.n}x ${k}  <- ${v.ex}`);
process.exit(0);
