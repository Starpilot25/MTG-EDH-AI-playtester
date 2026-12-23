// Instructions that disappear: "untap all creatures you control and after this phase, there is an additional combat phase" was read by the code
// for "untap …", which quietly ignored the rest. For every sentence "A and B" / "A, then B", B is swapped for nonsense and the sentence is run:
// if nobody complains about the nonsense, the code that reads A also swallows B.
//   node --no-warnings tools/dev/swallowed.mjs 0/2      (and 1/2 beside it), or: swallowed.mjs "Card Name"
import * as T from '../../tests/lib.mjs';
T.loadPool();
console.error = () => {};
const { S, E, TR, R } = T;
const arg = process.argv[2] || '0/1', part = /^(\d+)\/(\d+)$/.exec(arg);
const JUNK = 'florble the wug';
const VERB = '(?:you |they |it |that player |each opponent |each player |target [a-z]+ |its controller |those |that |~ |this [a-z]+ |another )*(?:may )?(?:draws?|puts?|creates?|gains?|loses?|untaps?|taps?|exiles?|destroys?|sacrifices?|discards?|returns?|scry|mills?|after|there|transforms?|deals?|gets?|have|has|becomes?|attach|search|reveals?|shuffles?|goads?|investigates?|proliferates?|surveils?|counters?|can\'t|adds?|doubles?|copy|cast|amass|learn|connives?|explores?|fights?|remove|end)\\b';
const SPLIT = new RegExp(`^(.+?)((?:,? and |, then |\\. then ))(${VERB}.*)$`, 'i');
const setup = () => {
  T.fresh({ active: 'ai' });
  for (const p of ['ai', 'p']) {
    for (const x of ['Forest', 'Hill Giant', 'Shock', 'Mind Stone', 'Divination', 'Pacifism', 'Forest', 'Plains', 'Opt', 'Serra Angel']) T.put(x, p, 'library');
    for (const x of ['Elvish Mystic', 'Serra Angel', 'Mind Stone', 'Goblin Guide', 'Glorious Anthem', 'Universal Automaton', 'Forest', 'Jace Beleren']) T.put(x, p);
    for (const x of ['Shock', 'Forest', 'Hill Giant', 'Mind Stone']) { T.put(x, p, 'hand'); T.put(x, p, 'graveyard'); }
    T.put('Opt', p, 'exile');
  }
  for (const c of S.cardsIn('ai', 'battlefield')) c.sick = false;
  S.G.s.step = 'main1';
};
const textsOf = (c) => {
  const out = [], tl = R.typeLine(c);
  if (/Instant|Sorcery/.test(tl)) out.push(R.oracle(c));
  else {
    try { for (const t of TR.triggersOf(c)) if (t.text) out.push(t.text); } catch { /* */ }
    try { for (const a of E.activatedAbilities(c)) if (a.text) out.push(a.text); } catch { /* */ }
  }
  return out;
};
function seedR() { let a = 7; Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const state = () => { S.G.s.bfv = (S.G.s.bfv || 0) + 1; return Object.values(S.G.s.cards).map((c) => [c.iid, c.zone, c.controller, c.tapped ? 1 : 0, JSON.stringify(c.counters || {}), c.damage || 0, c.zone === 'battlefield' ? `${R.isCreature(c) ? `${R.power(c)}/${R.toughness(c)}` : ''}${['flying', 'trample', 'haste', 'vigilance', 'indestructible', 'menace', 'double strike', 'hexproof', 'first strike', 'lifelink', 'deathtouch', 'reach'].filter((x) => R.hasKw(c, x))}${R.typeLine(c)}${R.colorsOf(c)}` : ''].join('~')).join('|') + JSON.stringify(Object.values(S.G.s.players).map((p) => [p.life, p.poison, p.counters])); };
const seen = new Set();
let k = 0, n = 0;
for (const q of T.pool) {
  if (part ? k++ % +part[2] !== +part[1] : q.name !== arg) continue;
  if (part && k % 1000 === 0) process.stderr.write(`${k} ${n}\n`);
  let src, texts;
  try { setup(); src = T.put(q.name, 'ai', /Instant|Sorcery/.test(q.type_line.split(' // ')[0]) ? 'hand' : 'battlefield'); texts = textsOf(src); } catch { continue; }
  for (const text of texts) for (const s0 of E.stripName(text, src).replace(/\([^)]*\)/g, '').split(/\n|(?<=\.)\s+/)) {
    const s = s0.replace(/^[•\s]+/, '').replace(/\.$/, '').trim(), m = !/["“]/.test(s) && s.match(SPLIT);
    if (!m) continue;
    // the last "and …" / ", then …" of the sentence
    let head = m[1], join = m[2], tail = m[3], x;
    while ((x = tail.match(SPLIT))) { head += join + x[1]; join = x[2]; tail = x[3]; }
    const key = (head + join + tail).toLowerCase().replace(/\d+/g, 'N');
    if (seen.has(key)) continue;
    seen.add(key); n++;
    const run = async (t) => { setup(); const c = T.put(q.name, 'ai', /Instant|Sorcery/.test(q.type_line.split(' // ')[0]) ? 'graveyard' : 'battlefield'), log0 = S.G.s.log.length; const r = await T.resolve(t, c, 'ai', { it: { iid: S.cardsIn('ai', 'battlefield')[0].iid }, thatPlayer: 'p', lastAmount: 2, x: 2 }); return { hand: r.byHand.length, junk: /florble/.test(JSON.stringify(r.byHand)), did: r.did, state: state(), log: S.G.s.log.slice(log0) }; };
    if (process.env.DUMP) { try { seedR(); const g = await run(`${s}.`); console.log(JSON.stringify([q.name, s, g.did, g.hand, g.state])); } catch (e) { console.log(JSON.stringify([q.name, s, 'ERR ' + e.message])); } continue; }
    try {
      const bad = await run(`${head}${join}${JUNK}.`);
      if (bad.junk || bad.hand) continue;
      const good = await run(`${s}.`);
      if (good.hand || !good.did.length) continue; // nothing to see (no target, a condition that failed)
      if (JSON.stringify(good.did) !== JSON.stringify(bad.did) || good.state !== bad.state) continue; // the ending did make a difference
      console.log(`${q.name} | ${head}${join}[[${tail}]] => ${good.did.join('; ').slice(0, 160)}`);
    } catch { /* a board it can't run on */ }
  }
}
console.log(`${n} sentences checked`);
process.exit(0);
