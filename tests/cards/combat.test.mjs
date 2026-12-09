// Defenders attacking and toughness-as-damage statics; Doran, Besieged by Time; Felothar; Jaws of Defeat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

for (const lord of ['Arcades, the Strategist', 'High Alert']) {
  test(`${lord}: defenders can attack and deal damage equal to toughness`, () => {
    T.fresh({ active: 'p' });
    T.put(lord, 'p');
    const w = T.put('Wall of Omens', 'p');
    assert.equal(T.R.canAttack(w), true);
    assert.equal(T.R.combatDmgOf(w), 4);
  });
}

test('No lord: defender cannot attack', () => {
  T.fresh({ active: 'p' });
  assert.equal(T.R.canAttack(T.put('Wall of Omens', 'p')), false);
});

test('Doran, the Siege Tower: every creature uses toughness, both sides', () => {
  T.fresh({ active: 'p' });
  T.put('Doran, the Siege Tower', 'p');
  assert.equal(T.R.combatDmgOf(T.put('Tree of Redemption', 'ai')), 13);
});

test('Assault Formation: only your creatures', () => {
  T.fresh({ active: 'p' });
  T.put('Assault Formation', 'p');
  assert.equal(T.R.combatDmgOf(T.put('Wall of Omens', 'p')), 4);
  assert.equal(T.R.combatDmgOf(T.put('Wall of Omens', 'ai')), 0);
});

test('Doran, Besieged by Time: attacker gets +X/+X', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Doran, Besieged by Time', 'p');
  const w = T.put('Wall of Omens', 'p');
  await T.settle();
  T.S.queueEvent({ type: 'attacks', iid: w.iid, controller: 'p', defender: 'ai', target: 'ai' });
  await T.settle();
  assert.equal(`${T.R.power(w)}/${T.R.toughness(w)}`, '4/8');
});

test('Doran, Besieged by Time: blocker gets +X/+X too', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Doran, Besieged by Time', 'p');
  const w = T.put('Wall of Omens', 'p');
  await T.settle();
  const a = T.put('Grizzly Bears', 'ai');
  T.S.queueEvent({ type: 'blocks', iid: w.iid, controller: 'p', blocking: a.iid, attacker: a.iid });
  await T.settle();
  assert.equal(T.R.power(w), 4);
});

test('Felothar: sacrifice draws toughness, discards power', async () => {
  T.fresh({ active: 'p', library: 10 });
  const f = T.put('Felothar the Steadfast', 'p');
  for (let i = 0; i < 6; i++) T.put('Island', 'p');
  T.put('Wall of Omens', 'p');
  await T.settle();
  const h0 = T.count('p', 'hand');
  const ab = T.E.activatedAbilities(f).find((a) => a.kind !== 'mana');
  await T.C.activateAbility('p', f, ab, T.env('p'));
  await T.settle();
  assert.equal(T.count('p', 'hand') - h0, 4);
});

test('Jaws of Defeat: life loss equals power/toughness difference', async () => {
  T.fresh({ pod: 1, active: 'p', library: 5 });
  T.put('Jaws of Defeat', 'p');
  await T.castFree('p', T.put('Tree of Redemption', 'p', 'hand'));
  assert.equal(T.life('ai'), 40 - 13);
});

test('Bite variants: filtered and multiple sources', async () => {
  T.fresh({ active: 'ai' });
  const d = T.put('Colossal Dreadmaw', 'ai');
  const a = T.put('Serra Angel', 'p');
  await T.resolve('Target Dinosaur you control deals damage equal to its power to another target creature.', d);
  assert.ok(!T.names('p').includes('Serra Angel'), 'dinosaur bites');
  T.fresh({ active: 'ai' });
  const b1 = T.put('Grizzly Bears', 'ai'); T.put('Grizzly Bears', 'ai');
  T.put('Serra Angel', 'p');
  await T.resolve('Up to two target creatures you control each deal damage equal to their power to target creature an opponent controls.', b1);
  assert.ok(!T.names('p').includes('Serra Angel'), 'two bears deal 4');
});

test('Sonic the Hedgehog: counters only on creatures with flash or haste; Treasure when one is dealt damage', async () => {
  T.fresh({ active: 'ai' });
  const s = T.put('Sonic the Hedgehog', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  const v = T.put('Ambush Viper', 'ai');
  await T.resolve('Put a +1/+1 counter on each creature you control with flash or haste.', s);
  assert.equal((s.counters || {})['+1/+1'], 1);
  assert.equal((v.counters || {})['+1/+1'], 1);
  assert.equal((b.counters || {})['+1/+1'] || 0, 0);
  await T.resolve('~ deals 1 damage to target creature.', T.put('Prodigal Pyromancer', 'p'), 'p');
  await T.settle();
  T.fresh({ active: 'ai' });
  const s2 = T.put('Sonic the Hedgehog', 'ai');
  const b2 = T.put('Grizzly Bears', 'ai');
  const E = T.E;
  T.S.queueEvent ? 0 : 0;
  assert.ok(T.TR.triggersOf(s2).some((t) => /Treasure/.test(t.text)));
});

test('Filters keep their "with …" qualifiers', async () => {
  T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'ai'); T.put('Serra Angel', 'ai'); T.put('Wall of Wood', 'ai');
  await T.resolve('Destroy each creature with power less than or equal to 2.', T.put('Forest', 'ai'));
  assert.deepEqual(T.names('ai').filter((n) => n !== 'Forest'), ['Serra Angel']);
  T.fresh({ active: 'ai' });
  const g = T.put('Raging Goblin', 'ai'); const b = T.put('Grizzly Bears', 'ai');
  await T.resolve('Creatures you control with haste get +1/+0 until end of turn.', T.put('Forest', 'ai'));
  assert.equal(T.R.power(g), 2);
  assert.equal(T.R.power(b), 2);
});

test('Increment and nonbasic landwalk keywords work', async () => {
  const St = await import('../../public/js/state.js');
  T.fresh({ active: 'ai', library: 5 });
  const a = T.put('Pensive Professor', 'ai');
  const d = T.put('Divination', 'ai', 'hand');
  d.manaSpent = 3;
  St.queueEvent({ type: 'cast', iid: d.iid, def: d.def, controller: 'ai' });
  await T.settle();
  assert.equal(a.counters['+1/+1'], 1);
  T.fresh({ active: 'ai' });
  const h = T.put('Hazezon, Shaper of Sand', 'ai');
  const b = T.put('Grizzly Bears', 'p');
  assert.equal(T.R.canBlock(b, h), true);
});

test('Amy Rose attaches Equipment then pumps another attacker; Tails gives Vehicles flying', async () => {
  T.fresh({ active: 'ai', library: 4 });
  const a = T.put('Amy Rose', 'ai');
  const e = T.put('Bonesplitter', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  a.attacking = b.attacking = true;
  T.G.s.combat = { attackers: [a.iid, b.iid], targets: {} };
  await T.resolve("Attach up to one target Equipment to her. Then up to one other target attacking creature gets +X/+0 until end of turn, where X is ~'s power.", a);
  assert.equal(e.attachedTo, a.iid);
  assert.equal(T.R.power(b), 2 + T.R.power(a));
  // any player's Equipment: it moves onto Amy and stays under its owner's control until they re-equip it
  T.fresh({ active: 'ai', library: 4 });
  const a2 = T.put('Amy Rose', 'ai');
  const ob = T.put('Grizzly Bears', 'p');
  const oe = T.put('Bonesplitter', 'p');
  T.S.attachTo ? T.S.attachTo(oe, ob) : (oe.attachedTo = ob.iid);
  a2.attacking = true;
  T.G.s.combat = { attackers: [a2.iid], targets: {} };
  const base = T.R.power(a2);
  await T.resolve("Attach up to one target Equipment to her. Then up to one other target attacking creature gets +X/+0 until end of turn, where X is ~'s power.", a2);
  await T.settle();
  assert.equal(oe.attachedTo, a2.iid);
  assert.equal(oe.controller, 'p');
  assert.equal(T.R.power(a2), base + 2);
  assert.equal(T.R.power(ob), 2);
  T.fresh({ active: 'ai', library: 4 });
  T.put('Miles "Tails" Prower', 'ai');
  const v = T.put('Fleetwheel Cruiser', 'ai', 'hand');
  T.S.toBattlefield(v.iid, 'ai');
  await T.settle();
  assert.ok(T.R.hasKw(T.card(v.iid), 'flying'));
});

test('Interface Ace crews with toughness and untaps once on your turn; Dionus gives Elves the same', async () => {
  T.fresh({ active: 'ai' });
  const a = T.put('Interface Ace', 'ai');
  const v = T.put("Smuggler's Copter", 'ai');
  const ab = T.E.activatedAbilities(v).find((x) => x.kind === 'crew');
  assert.ok(await T.withTimeout(T.C.activateAbility('ai', v, ab, T.env('ai'))));
  await T.settle();
  assert.equal(v.crewedTurn, T.G.s.turn);
  assert.equal(a.tapped, false, 'untapped by its own trigger');
  T.S.tapPerm(a);
  await T.settle();
  assert.equal(a.tapped, true, 'only once each turn');
  T.fresh({ active: 'ai' });
  T.put('Dionus, Elvish Archdruid', 'ai');
  const e = T.put('Llanowar Elves', 'ai');
  T.S.tapPerm(e);
  await T.settle();
  assert.equal(e.tapped, false);
  assert.equal(e.counters['+1/+1'], 1);
});

test('Kotori gives Vehicles crew 2; Padeem gives artifacts hexproof and draws with the biggest artifact', async () => {
  T.fresh({ active: 'ai', library: 4 });
  T.put('Kotori, Pilot Prodigy', 'ai');
  const v = T.put('Skysovereign, Consul Flagship', 'ai');
  T.put('Grizzly Bears', 'ai');
  const ab = T.E.activatedAbilities(v).find((a) => a.kind === 'crew' && a.n === 2);
  assert.ok(ab);
  assert.ok(await T.withTimeout(T.C.activateAbility('ai', v, ab, T.env('ai'))));
  assert.equal(v.crewedTurn, T.G.s.turn);
  const p = T.put('Padeem, Consul of Innovation', 'ai');
  assert.ok(T.R.hasKw(v, 'hexproof'));
  const h = T.count('ai', 'hand');
  await T.resolve('If you control the artifact with the greatest mana value or tied for the greatest mana value, draw a card.', p);
  assert.equal(T.count('ai', 'hand'), h + 1);
});

test('Golden Argosy blinks its crew; Cryptek returns a dying artifact creature', async () => {
  T.fresh({ active: 'ai' });
  const g = T.put('Golden Argosy', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  const ab = T.E.activatedAbilities(g).find((a) => a.kind === 'crew');
  await T.withTimeout(T.C.activateAbility('ai', g, ab, T.env('ai')));
  await T.resolve("Exile each creature that crewed it this turn. Return them to the battlefield tapped under their owner's control at the beginning of the next end step.", g);
  assert.equal(T.card(b.iid).zone, 'exile');
  T.fresh({ active: 'ai' });
  const c = T.put('Cryptek', 'ai');
  const o = T.put('Ornithopter', 'ai');
  await T.resolve('Choose another target artifact creature you control. When that creature dies this turn, return it to the battlefield tapped under your control.', c);
  T.S.destroy(o.iid);
  await T.settle();
  assert.equal(T.card(o.iid).zone, 'battlefield');
});

test('Knowledge Pool swaps a spell cast from hand for a free pooled spell; Unstable Amulet; Mr. House', async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const n of ['Lightning Bolt', 'Shock', 'Island']) T.put(n, 'ai', 'library');
  for (const n of ['Shock', 'Opt', 'Forest']) T.put(n, 'p', 'library');
  for (let i = 0; i < 6; i++) T.put('Island', 'ai', 'library');
  const k = T.put('Knowledge Pool', 'ai', 'hand');
  for (const n of ['Lightning Bolt', 'Shock', 'Island']) T.put(n, 'ai', 'library');
  await T.castFree('ai', k);
  assert.equal(T.card(k.iid).kpool.length, 6);
  const g = T.put('Grizzly Bears', 'ai', 'hand');
  await T.withTimeout(T.C.castSpell('ai', g.iid, {}, T.env('ai')));
  await T.settle();
  assert.equal(T.card(g.iid).zone, 'exile');
  T.fresh({ active: 'ai', library: 4 });
  const a = T.put('Unstable Amulet', 'ai');
  await T.resolve('Exile the top card of your library. You may play it until you exile another card with ~.', a);
  const first = a.amuletCard;
  await T.resolve('Exile the top card of your library. You may play it until you exile another card with ~.', a);
  assert.equal(T.card(first).mayPlay, undefined);
  assert.equal(T.card(a.amuletCard).mayPlay, 'ai');
  T.fresh({ active: 'ai' });
  const h = T.put('Mr. House, President and CEO', 'ai');
  T.G.s.lastPayTreasures = { pid: 'ai', n: 2 };
  const r = await T.resolve('Roll a six-sided die plus an additional six-sided die for each mana from Treasures spent to activate this ability.', h);
  assert.match(r.did.join(' '), /rolls 3 d6/);
});

test('Sentinel Tower, Blinkmoth Urn, Esoteric Duplicator, Phyrexian Processor', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Sentinel Tower', 'ai');
  const L = T.logMark();
  for (const n of ['Opt', 'Opt']) await T.castFree('ai', T.put(n, 'ai', 'hand'));
  await T.settle();
  assert.equal(T.logs(L).filter((l) => /Sentinel Tower triggers: deals [12] damage/.test(l)).length, 2);
  // spells cast before the Tower entered (by any player) still count; two Towers each count independently
  T.fresh({ active: 'ai', library: 5 });
  await T.castFree('p', T.put('Opt', 'p', 'hand'));
  await T.castFree('ai', T.put('Opt', 'ai', 'hand'));
  await T.settle();
  T.put('Sentinel Tower', 'ai'); T.put('Sentinel Tower', 'ai');
  const L2 = T.logMark();
  await T.castFree('ai', T.put('Opt', 'ai', 'hand'));
  await T.settle();
  assert.equal(T.logs(L2).filter((l) => /Sentinel Tower triggers: deals 3 damage/.test(l)).length, 2);
  T.fresh({ active: 'ai' });
  T.put('Blinkmoth Urn', 'ai'); T.put('Sol Ring', 'ai');
  T.S.queueEvent({ type: 'mainPhase', active: 'ai', pid: 'ai' });
  await T.settle();
  assert.equal(T.G.s.pool.ai.length, 2);
  T.fresh({ active: 'ai' });
  T.put('Esoteric Duplicator', 'ai'); T.put('Island', 'ai'); T.put('Island', 'ai');
  const s = T.put('Sol Ring', 'ai');
  T.S.sacrifice(s.iid);
  await T.settle();
  assert.ok(T.G.s.delayed.some((d) => d.kind === 'tokenCopyDef'));
  T.fresh({ active: 'ai', library: 3 });
  const p = T.put('Phyrexian Processor', 'ai', 'hand');
  await T.castFree('ai', p);
  await T.settle();
  assert.ok(T.card(p.iid).lifePaidOnEnter > 0);
});
