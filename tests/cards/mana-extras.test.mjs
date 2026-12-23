// Extra, multiplied and replaced mana.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, R } = T;
T.loadPool();
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai' }); G().step = 'main1'; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const makes = (n, ...with_) => { main(); for (const w of with_) (Array.isArray(w) ? put(w[0], w[1]) : put(w)); const m = R.manaAbility(put(n)); return m && [m.amount || 1, (m.each || m.colors || []).join('')]; };
test('extra mana', () => {
  assert.deepEqual(makes('Forest', 'Mana Flare'), [2, 'GG']); assert.deepEqual(makes('Forest', ['Mana Flare', 'p']), [2, 'GG']); assert.deepEqual(makes('Forest', ["Mirari's Wake", 'p']), [1, 'G']);
  assert.deepEqual(makes('Swamp', 'Crypt Ghast'), [2, 'BB']); assert.deepEqual(makes('Forest', 'Crypt Ghast'), [1, 'G']); assert.deepEqual(makes('Swamp', 'Nirkana Revenant'), [2, 'BB']);
  assert.deepEqual(makes('Llanowar Elves', 'Badgermole Cub'), [2, 'GG']); assert.deepEqual(makes('Forest', 'Badgermole Cub'), [1, 'G']); assert.deepEqual(makes('Llanowar Elves', 'Leyline of Abundance'), [2, 'GG']);
  assert.deepEqual(makes('Island', 'Groundchuck & Dirtbag'), [2, 'UG']); assert.deepEqual(makes('Mountain', 'Gauntlet of Might'), [2, 'RR']); assert.deepEqual(makes('Mountain', 'Keeper of Progenitus'), [2, 'RR']); assert.deepEqual(makes('Island', 'Keeper of Progenitus'), [1, 'U']);
  assert.deepEqual(makes('Sol Ring', 'Kinnan, Bonder Prodigy')[0], 3); assert.equal(makes('Forest', 'Kinnan, Bonder Prodigy')[0], 1);
});
test('multiplied mana: Nyxbloom Ancient, Virtue of Strength, Mana Reflection', () => {
  assert.equal(makes('Forest', 'Nyxbloom Ancient')[0], 3); assert.equal(makes('Sol Ring', 'Nyxbloom Ancient')[0], 6); assert.equal(makes('Forest', 'Mana Reflection')[0], 2); assert.equal(makes('Forest', 'Nyxbloom Ancient', 'Mana Reflection')[0], 6);
  assert.equal(makes('Forest', 'Virtue of Strength // Garenbrig Growth')[0], 3); assert.equal(makes('Wasteland', 'Virtue of Strength // Garenbrig Growth')[0], 1);
});
test('replaced mana: Contamination, Infernal Darkness, Damping Sphere', () => {
  assert.deepEqual(makes('Forest', ['Contamination', 'p']), [1, 'B']); assert.deepEqual(makes('Ancient Tomb', 'Contamination'), [1, 'B']); assert.deepEqual(makes('Ancient Tomb', 'Infernal Darkness'), [2, 'BB']);
  assert.deepEqual(makes('Ancient Tomb', 'Damping Sphere'), [1, 'C']); assert.deepEqual(makes('Forest', 'Damping Sphere'), [1, 'G']); assert.deepEqual(makes('Sol Ring', 'Contamination')[0], 2);
});
test('Chromatic Orrery: any color, for its controller only', () => {
  main(); put('Chromatic Orrery'); for (let i = 0; i < 4; i++) { put('Forest'); put('Forest', 'p'); }
  assert.ok(R.payCost('{3}{R}', C.manaSources('ai'))); assert.ok(!R.payCost('{3}{R}', C.manaSources('p')));
});
