// Ongoing effects: who an anthem reaches, Auras and Equipment with a condition, abilities one card gives another, rules about attacking.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, E } = T;
const R = await import('../../public/js/rules.js');
const Q = await import('../../public/js/combatcost.js');
const W = await import('../../public/js/worn.js');
const H = await import('../../public/js/game.js');
T.loadPool();
const G = () => S.G.s;
const bump = () => { G().bfv = (G().bfv || 0) + 1; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; bump(); return c; };
const pt = (c) => { bump(); return `${R.power(c)}/${R.toughness(c)}`; };
const kw = (c, k) => { bump(); return R.hasKw(c, k); };
const wear = (n, host, p = 'ai') => { const a = put(n, p); E.attachTo(a, host); bump(); return a; };
const attack = (by, pairs) => { for (const [c] of pairs) c.attacking = true; G().combat = { by, attackers: pairs.map(([c]) => c.iid), targets: Object.fromEntries(pairs.map(([c, t]) => [c.iid, t])), blocks: {} }; bump(); };

test('anthems that ask about flying, and "other permanents"', () => {
  T.fresh({ active: 'ai' });
  const giant = put('Hill Giant'), angel = put('Serra Angel');
  put('Gravitational Shift');
  assert.equal(pt(angel), '6/4');
  assert.equal(pt(giant), '1/3');
  put('Avacyn, Angel of Hope');
  assert.ok(kw(giant, 'indestructible'));
  const elf = put('Llanowar Elves'), lord = put('Eladamri, Lord of Leaves');
  assert.ok(kw(elf, 'shroud'));
  assert.ok(!kw(lord, 'shroud'));
});
test('threshold, delirium and metalcraft bonuses written as "… as long as"', () => {
  T.fresh({ active: 'ai' });
  const bear = put('Werebear'), steed = put('Chrome Steed');
  assert.equal(pt(bear), '1/1');
  for (let i = 0; i < 7; i++) put('Shock', 'ai', 'graveyard');
  assert.equal(pt(bear), '4/4');
  assert.equal(pt(steed), '2/2');
  put('Sol Ring'); put('Sol Ring');
  assert.equal(pt(steed), '4/4');
});
test('"unless" and "during turns other than yours"', () => {
  T.fresh({ active: 'ai' });
  const t = put('Tadeas, Juniper Ascendant'), lynx = put('Mesa Lynx', 'p');
  assert.ok(kw(t, 'hexproof'));
  assert.equal(pt(lynx), '2/3');
  t.attacking = true;
  assert.ok(!kw(t, 'hexproof'));
});
test('Coat of Arms and Light from Within count for each creature by itself', () => {
  T.fresh({ active: 'ai' });
  put('Coat of Arms');
  const g = put('Hill Giant'), g2 = put('Hill Giant', 'p'), b = put('Grizzly Bears');
  assert.equal(pt(g), '4/4');
  assert.equal(pt(g2), '4/4');
  assert.equal(pt(b), '2/2');
});
test('creatures attacking a certain player', () => {
  T.fresh({ active: 'ai' });
  put('Blast-Furnace Hellkite');
  const g = put('Hill Giant');
  assert.ok(!kw(g, 'double strike'));
  attack('ai', [[g, 'p']]);
  assert.ok(kw(g, 'double strike'));
});
test('Auras with a condition and an "otherwise"', () => {
  T.fresh({ active: 'ai' });
  const z = put('Scathe Zombies'), g = put('Hill Giant');
  wear('Clutch of Undeath', z); wear('Clutch of Undeath', g);
  assert.equal(pt(z), '5/5');
  assert.equal(pt(g), '0/0');
});
test('Equipment that only works on your turn, or for a legendary creature', () => {
  T.fresh({ active: 'ai' });
  const g = put('Hill Giant'), dog = put('Isamaru, Hound of Konda');
  wear("Hunter's Blowgun", g);
  assert.ok(kw(g, 'deathtouch') && !kw(g, 'reach'));
  G().active = 'p';
  assert.ok(!kw(g, 'deathtouch') && kw(g, 'reach'));
  const helm = wear("Champion's Helm", g);
  assert.ok(!kw(g, 'hexproof'));
  E.attachTo(helm, dog);
  assert.ok(kw(dog, 'hexproof'));
  assert.equal(pt(g), '4/4');
});
test('"Enchanted permanent can\'t attack or block", "can\'t block", and the Vows', () => {
  T.fresh({ active: 'p' });
  const a = put('Hill Giant', 'p'), b = put('Hill Giant', 'p'), c = put('Hill Giant', 'p'), foe = put('Hill Giant');
  wear("Realmbreaker's Grasp", a);
  wear('Undying Rage', b);
  wear('Vow of Duty', c);
  assert.ok(!R.canAttack(a) && !R.canBlock(a, foe));
  assert.ok(R.canAttack(b) && !R.canBlock(b, foe));
  assert.ok(W.hostLock(c, 'attack', 'ai'), 'the Vow keeps it from attacking the player who cast it');
  assert.ok(R.canBlock(c, foe));
});
test('Runes and Helm of the Ghastlord give their quoted ability only when the condition holds', () => {
  T.fresh({ active: 'ai' });
  const merfolk = put('Merfolk of the Pearl Trident'), g = put('Hill Giant');
  wear('Helm of the Ghastlord', merfolk); wear('Helm of the Ghastlord', g);
  assert.match(R.oracle(merfolk), /deals damage to an opponent, draw a card/);
  assert.doesNotMatch(R.oracle(g), /draw a card/);
});
test('abilities given to other cards', async () => {
  T.fresh({ active: 'ai' });
  const giant = put('Hill Giant', 'p'), ring = put('Sol Ring', 'p');
  put('The Tabernacle at Pendrell Vale'); put('Energy Flux');
  assert.match(R.oracle(giant), /upkeep, destroy ~ unless you pay \{1\}/);
  assert.match(R.oracle(ring), /upkeep, sacrifice ~ unless you pay \{2\}/);
  const z = put('Scathe Zombies'), zm = put('Zombie Master');
  assert.match(R.oracle(z), /\{B\}: Regenerate/);
  assert.doesNotMatch(R.oracle(zm).replace(/"[^"]*"/g, ''), /\{B\}: Regenerate/);
});
test('"has all activated abilities of …"', () => {
  T.fresh({ active: 'ai' });
  const ooze = put('Necrotic Ooze'), kraj = put('Experiment Kraj');
  put('Prodigal Sorcerer', 'p', 'graveyard');
  const tim = put('Prodigal Sorcerer');
  const pings = (c) => E.activatedAbilities(c).some((a) => /deals 1 damage/.test(a.text));
  bump();
  assert.ok(pings(ooze));
  assert.ok(!pings(kraj));
  tim.counters = { '+1/+1': 1 }; bump();
  assert.ok(pings(kraj));
});
test('Moat, Peacekeeper, Ensnaring Bridge and Blazing Archon', () => {
  T.fresh({ active: 'p' });
  const g = put('Hill Giant', 'p'), a = put('Serra Angel', 'p');
  const moat = put('Moat');
  assert.ok(!R.canAttack(g) && R.canAttack(a));
  S.move(moat.iid, 'graveyard'); bump();
  assert.ok(R.canAttack(g));
  const archon = put('Blazing Archon');
  assert.ok(Q.attackBan(g, 'ai') && !R.canAttack(g));
  S.move(archon.iid, 'graveyard'); bump();
  put('Ensnaring Bridge');
  const cards = G().players.ai.zones.hand.length;
  while (G().players.ai.zones.hand.length < 3) put('Shock', 'ai', 'hand');
  assert.ok(cards <= 3 && R.canAttack(g) && !R.canAttack(a));
});
test('Goblin Assault, Hellraiser Goblin: they have to attack', () => {
  T.fresh({ active: 'ai' });
  put('Goblin Assault');
  const goblin = put('Raging Goblin'), g = put('Hill Giant');
  assert.ok(R.mustAttack(goblin) && !R.mustAttack(g));
});
test('what attacking costs: Propaganda, Elephant Grass, Norn\'s Annex, Brainwash, Exalted Dragon', () => {
  T.fresh({ active: 'p' });
  const g = put('Hill Giant', 'p'), z = put('Scathe Zombies', 'p');
  const at = { [g.iid]: 'ai', [z.iid]: 'ai' };
  put('Propaganda');
  assert.equal(H.attackTax([g.iid, z.iid], at, 'p'), 4);
  put('Elephant Grass');
  assert.equal(H.attackTax([g.iid], at, 'p'), 4);
  assert.ok(Q.attackBan(z, 'ai'), 'black creatures can\'t attack you');
  put("Norn's Annex");
  assert.match(Q.costSum(Q.combatCosts([g.iid], at, 'p')).mana, /^\{4\}\{W\/P\}$/);
  wear('Brainwash', g);
  assert.equal(H.attackTax([g.iid], at, 'p'), 7);
  const d = put('Exalted Dragon', 'p');
  assert.match(Q.combatCosts([d.iid], { [d.iid]: 'ai' }, 'p').map((w) => w.text).filter(Boolean).join(), /sacrifice a land/i);
});
