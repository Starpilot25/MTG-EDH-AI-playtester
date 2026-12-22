// Attack and block restrictions that involve more than one creature.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const B = await import('../../public/js/blockrules.js');
const { S, R } = T;
const start = (o = {}) => T.fresh({ pod: 2, active: 'ai', library: 20, ...o });

test("can't attack unless the defending player controls an Island", () => {
  start(); const c = T.put('Sea Serpent', 'ai'); assert.equal(R.canAttack(c), false);
  T.put('Island', 'p'); assert.equal(R.canAttack(c), true);
  assert.equal(B.attackUnless(c, 'p'), true); assert.equal(B.attackUnless(c, 'ai2'), false);
  start(); const b = T.put('Bontu the Glorified', 'ai'); assert.equal(R.canAttack(b), false);
  start(); const l = T.put('Lupine Prototype', 'ai'); assert.equal(R.canAttack(l), true); // nobody has a hand here
});
test('attacking alone', () => {
  start(); const a = T.put('Mogg Flunkies', 'ai'), b = T.put('Grizzly Bears', 'ai'), m = T.put('Master of Cruelties', 'ai');
  assert.equal(B.illegalAttackers([a.iid]).length, 1); assert.equal(B.illegalAttackers([a.iid, b.iid]).length, 0);
  assert.equal(B.illegalAttackers([m.iid]).length, 0); assert.equal(B.illegalAttackers([m.iid, b.iid]).length, 1);
});
test('how many a creature can block, and how many can block it', () => {
  start(); const b = T.put('Grizzly Bears', 'p'); assert.equal(B.blockCapacity(b), 1);
  T.put('Brave the Sands', 'p'); assert.equal(B.blockCapacity(b), 2);
  assert.equal(B.blockCapacity(T.put('Palace Guard', 'p')), 99); assert.equal(B.blockCapacity(T.put('Watcher in the Web', 'p')), 9);
  const x = T.put('Grizzly Bears', 'ai'); assert.equal(B.maxBlockers(x), 99); T.put('Familiar Ground', 'ai'); assert.equal(B.maxBlockers(x), 1);
  assert.equal(B.minBlockers(T.put('Pathrazer of Ulamog', 'ai')), 3); assert.equal(B.minBlockers(T.put('Goldhound', 'ai')), 2);
});
test('illegal blocks are taken back', () => {
  start(); const a = T.put('Sunder Shaman', 'ai'), a2 = T.put('Grizzly Bears', 'ai'), x = T.put('Grizzly Bears', 'p'), y = T.put('Grizzly Bears', 'p');
  assert.deepEqual(B.legalizeBlocks({ [a.iid]: [x.iid, y.iid] }), { [a.iid]: [x.iid] });
  assert.deepEqual(B.legalizeBlocks({ [a.iid]: [x.iid], [a2.iid]: [x.iid] }), { [a.iid]: [x.iid] });
});
test('a creature blocking two attackers splits its damage', () => {
  start(); const a = T.put('Grizzly Bears', 'ai'), b = T.put('Grizzly Bears', 'ai'), w = T.put('Palace Guard', 'p'); w.counters['+1/+1'] = 3; // 4/7
  const blocks = { [a.iid]: [w.iid], [b.iid]: [w.iid] };
  const ev = R.combatDamage(S.G.s.cards, [a.iid, b.iid], blocks, 'p', (c) => c.owner);
  assert.deepEqual(ev.filter((e) => e.from === w.iid).map((e) => e.amount), [2, 2]);
  assert.ok(!ev.some((e) => e.type === 'player'));
});
test("restrictions on what it can block", () => {
  start(); const h = T.put('Gibbering Hyenas', 'p'); assert.equal(R.canBlock(h, T.put('Grizzly Bears', 'ai')), true); assert.equal(R.canBlock(h, T.put('Walking Corpse', 'ai')), false);
  const d = T.put('Dragon Hunter', 'p'); assert.equal(R.canBlock(d, T.put('Shivan Dragon', 'ai')), true); assert.equal(R.canBlock(d, T.put('Serra Angel', 'ai')), false);
});
