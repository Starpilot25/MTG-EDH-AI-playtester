// "Spend this mana only to …": mana from triggers, rituals, planeswalkers and lands keeps its limit
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, R, C, TR, put } = T;
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai', library: 5 }); G().step = 'main1'; };
const makes = (n, zone = 'hand', o = {}) => { G().bfv++; const c = n && put(n, 'ai', zone); G().bfv++; return C.manaSources('ai', n ? { spell: c, ...o } : {}).reduce((a, s) => a + s.amount, 0); };
const colors = (n) => { const c = put(n, 'ai', 'hand'); G().bfv++; return C.manaSources('ai', { spell: c }).flatMap((s) => s.colors).sort().join(''); };

test('Ashling, Rimebound: her two mana only pay for spells with mana value 4 or greater', async () => {
  main(); const a = put('Ashling, Rekindled'); a.face = 1; G().bfv++; await T.resolve(TR.triggersOf(a).find((t) => /two mana/.test(t.text)).text, a);
  assert.equal(makes('Opt'), 0); assert.equal(makes('Divination'), 0); assert.equal(makes('Hill Giant'), 2); assert.equal(makes('Shivan Dragon'), 2); assert.equal(makes(null), 0);
});
test('rituals and planeswalkers: Geosurge, Jaya Ballard, Sarkhan, Meeting of the Five', async () => {
  main(); await T.resolve('Add {R}{R}{R}{R}{R}{R}{R}. Spend this mana only to cast artifact or creature spells.', put('Geosurge', 'ai', 'graveyard')); assert.equal(makes('Lightning Bolt'), 0); assert.equal(makes('Sol Ring'), 7); assert.equal(makes('Hill Giant'), 7);
  main(); await T.resolve('Add {R}{R}{R}. Spend this mana only to cast instant or sorcery spells.', put('Jaya Ballard')); assert.equal(makes('Lightning Bolt'), 3); assert.equal(makes('Hill Giant'), 0);
  main(); await T.resolve('Add two mana in any combination of colors. Spend this mana only to cast Dragon spells.', put('Sarkhan, Fireblood')); assert.equal(makes('Shivan Dragon'), 2); assert.equal(makes('Hill Giant'), 0);
  main(); await T.resolve('Add {C}{C}{C}.', put('Sol Ring', 'ai', 'graveyard')); assert.equal(makes('Opt'), 3);
});
test('lands and creatures with a limited ability: the free mana stays free, the limited mana does not', () => {
  main(); put('Ancient Ziggurat'); assert.equal(makes('Llanowar Elves'), 1); assert.equal(makes('Opt'), 0);
  main(); put("Mishra's Workshop"); assert.equal(makes('Sol Ring'), 3); assert.equal(makes('Opt'), 0);
  main(); put('Delighted Halfling'); assert.equal(colors('Opt'), 'C'); assert.equal(colors('Jace Beleren'), 'BCGRUW');
  main(); put('Eldrazi Temple'); assert.equal(makes('Kozilek, Butcher of Truth'), 2); assert.equal(makes('Sol Ring'), 1);
  main(); put('Unclaimed Territory').chosenType = 'Elf'; assert.equal(colors('Llanowar Elves'), 'BCGRUW'); assert.equal(colors('Hill Giant'), 'C');
  main(); put('Oakhollow Village'); assert.equal(colors('Giant Growth'), 'C'); assert.equal(colors('Llanowar Elves'), 'CG');
});
test('Ashling with doubled triggers: every copy adds mana, but she transforms only once', async () => {
  const start = async (faceIdx, land) => {
    main(); for (let i = 0; i < 8; i++) put(land); const a = put('Ashling, Rekindled'); await T.settle(); a.face = faceIdx;
    for (let i = 0; i < 3; i++) put('Roaming Throne').chosenType = 'Elemental'; for (let i = 0; i < 6; i++) put('Opt', 'ai', 'hand'); G().bfv++; await T.settle();
    G().pool = undefined; const m = T.logMark(); S.queueEvent({ type: 'mainPhase', active: 'ai' }); await T.settle(); return { a, logs: T.logs(m), left: S.cardsIn('ai', 'battlefield').filter((c) => R.isLand(c) && !c.tapped).length };
  };
  // Rimebound at the start: 4 × two mana, one payment, one flip
  const r = await start(1, 'Mountain'); assert.equal(r.a.face, 0); assert.equal(G().pool.ai.length, 8); assert.equal(r.left, 7); assert.equal(r.logs.filter((l) => /transforms into/.test(l)).length, 1); assert.ok(r.logs.some((l) => /^Ashling, Rimebound triggers: .*transforms into Ashling, Rekindled/.test(l)));
  // Rekindled at the start: one flip into Rimebound, whose own trigger then happens four times
  const k = await start(0, 'Island'); assert.equal(k.a.face, 1); assert.equal(G().pool.ai.length, 8); assert.equal(k.left, 7);
});
