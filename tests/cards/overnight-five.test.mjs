import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, R, C, E } = T;
const start = () => { T.fresh({ active: 'ai', library: 20 }); for (const x of ['Swamp', 'Forest', 'Island', 'Mountain', 'Plains']) for (let i = 0; i < 3; i++) T.put(x, 'ai'); };
const use = (c, i = 0) => C.activateAbility('ai', T.card(c), E.activatedAbilities(T.card(c)).filter((a) => a.kind === 'ability')[i], T.env('ai'));

test('Berserk and Hadana\'s Climb: X is the target\'s own power', async () => {
  start();
  const g = T.put('Hill Giant', 'ai'), s = T.put('Berserk', 'ai', 'hand');
  await T.resolve('Target creature gains trample and gets +X/+0 until end of turn, where X is its power.', s, 'ai', { forcePick: g.iid });
  assert.equal(R.power(T.card(g)), 6);
  assert.ok(R.hasKw(T.card(g), 'trample'));
});
test('Volrath the Fallen really discards a creature card and grows by its mana value', async () => {
  start();
  T.put('Hill Giant', 'ai', 'hand'); T.put('Shock', 'ai', 'hand');
  const v = T.put('Volrath the Fallen', 'ai');
  await use(v);
  assert.deepEqual(T.names('ai', 'graveyard'), ['Hill Giant']);
  assert.equal(R.power(T.card(v)), 10);
});
test('no creature card to discard: the ability can\'t be used', async () => {
  start();
  T.put('Shock', 'ai', 'hand');
  const v = T.put('Volrath the Fallen', 'ai');
  await assert.rejects(use(v));
});
test('Diamond Valley gains the sacrificed creature\'s toughness', async () => {
  start();
  T.put('Hill Giant', 'ai');
  const v = T.put('Diamond Valley', 'ai'), l = T.life('ai');
  await use(v); await T.settle();
  assert.equal(T.life('ai'), l + 3);
});
test('a "Discard this card" ability isn\'t offered from the battlefield', () => {
  start();
  const c = T.put('Trumpeting Carnosaur', 'ai');
  assert.equal(E.activatedAbilities(T.card(c)).filter((a) => /Discard ~/.test(a.costText || '')).length, 0);
});
test('Pacifism-like Auras go on the other side of the table', () => {
  assert.ok(E.hostileAura("Enchant creature, land, or planeswalker\nEnchanted permanent is a colorless land with \"{T}: Add {C}\" and loses all other card types and abilities."));
  assert.ok(E.hostileAura("Enchant permanent\nWhen ~ enters, you gain 4 life.\nEnchanted permanent can't attack or block, and its activated abilities can't be activated unless they're mana abilities."));
  assert.ok(!E.hostileAura('Enchant creature\nEnchanted creature gets +2/+2 and can\'t block.'));
  assert.ok(!E.hostileAura('Enchant creature\nEnchanted creature gets +2/+0 and has trample.'));
});
test('the AI cracks its fetch lands', async () => {
  T.fresh({ active: 'ai', library: 20 });
  T.put('Evolving Wilds', 'ai'); T.put('Flooded Strand', 'ai');
  T.G.settings.aiSpeed = 0;
  await T.AI.asSeat('ai', () => T.AI.aiMainPhase(T.GM.hooks));
  assert.equal(T.names('ai').filter((n) => n === 'Island').length, 2);
});
