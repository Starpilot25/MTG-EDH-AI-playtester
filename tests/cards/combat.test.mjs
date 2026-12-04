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
