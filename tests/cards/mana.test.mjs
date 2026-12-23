// Mana production and cost changes: Kinnan, Mirari's Wake, Chrome Mox, Urza, Power Artifact, Saheeli, Doran, Flute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const amt = (c) => (T.R.manaAbility(c) || { amount: 0 }).amount;

test('Kinnan: nonland permanents make one more mana, lands do not', () => {
  T.fresh({ active: 'p' });
  T.put('Kinnan, Bonder Prodigy', 'p');
  assert.equal(amt(T.put('Sol Ring', 'p')), 3);
  assert.equal(amt(T.put('Llanowar Elves', 'p')), 2);
  assert.equal(amt(T.put('Basalt Monolith', 'p')), 4);
  assert.equal(amt(T.put('Forest', 'p')), 1);
});

test("Mirari's Wake: lands make double, stacks with Kinnan on nonlands only", () => {
  T.fresh({ active: 'p' });
  T.put("Mirari's Wake", 'p');
  assert.equal(amt(T.put('Forest', 'p')), 2);
  assert.equal(amt(T.put('Sol Ring', 'p')), 2);
  T.put('Kinnan, Bonder Prodigy', 'p');
  assert.equal(amt(T.put('Sol Ring', 'p')), 3);
});

test('Chrome Mox: imprints a nonartifact, nonland card and taps for its color', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Lightning Bolt', 'p', 'hand');
  T.put('Mind Stone', 'p', 'hand');
  const mox = T.put('Chrome Mox', 'p', 'hand');
  await T.castFree('p', mox);
  assert.equal(T.count('p', 'exile'), 1);
  assert.deepEqual(T.R.manaAbility(T.card(mox)).colors, ['R']);
});

test('Urza: Construct token is made and taps for blue via Urza', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Sol Ring', 'p');
  const u = T.put('Urza, Lord High Artificer', 'p', 'hand');
  await T.castFree('p', u);
  const tok = T.S.cardsIn('p', 'battlefield').find((c) => c.token);
  assert.ok(tok, 'Construct token created');
  assert.equal(T.R.power(tok), 2, 'two artifacts: Sol Ring + itself');
  const src = T.C.manaSources('p', {}).find((m) => m.iid === tok.iid);
  assert.deepEqual(src && src.colors, ['U']);
});

test('Power Artifact: Grim Monolith untaps for {2}', () => {
  T.fresh({ active: 'p' });
  const gm = T.put('Grim Monolith', 'p');
  const pa = T.put('Power Artifact', 'p');
  T.E.attachTo(pa, gm);
  const ab = T.E.activatedAbilities(gm).find((a) => /Untap/.test(a.text));
  assert.equal(T.C.reducedAbilityCost('p', gm, ab, ab.mana), '{2}');
});

test('Training Grounds: never reduces below one mana', () => {
  T.fresh({ active: 'p' });
  T.put('Training Grounds', 'p');
  const costs = (n) => T.E.activatedAbilities(T.card(T.put(n, 'p'))).map((a) => a.mana);
  assert.ok(costs('Morphling').includes('{1}')); // "{1}: Morphling gets +1/-1"
  assert.equal(costs('Walking Ballista')[0], '{2}');
});

test('Saheeli: next spell has affinity for artifacts', async () => {
  T.fresh({ active: 'p' });
  for (const n of ['Sol Ring', 'Mind Stone', 'Ornithopter']) T.put(n, 'p');
  const w = T.put('Wurmcoil Engine', 'p', 'hand');
  const before = T.C.effectiveCost('p', w, { mode: 'normal' }).generic;
  await T.resolve('The next spell you cast this turn has affinity for artifacts.', T.put('Grizzly Bears', 'p'));
  assert.equal(T.C.effectiveCost('p', w, { mode: 'normal' }).generic, before - 3);
});

test('Doran, Besieged by Time: discount only when toughness > power', () => {
  T.fresh({ active: 'p' });
  T.put('Doran, Besieged by Time', 'p');
  assert.equal(T.C.effectiveCost('p', T.put('Wall of Omens', 'p', 'hand'), { mode: 'normal' }).generic, -1);
  assert.equal(T.C.effectiveCost('p', T.put('Grizzly Bears', 'p', 'hand'), { mode: 'normal' }).generic, 0);
});

test('Disruptor Flute: named spell costs {3} more', () => {
  T.fresh({ active: 'p' });
  const f = T.put('Disruptor Flute', 'p');
  f.chosenName = 'Lightning Bolt';
  T.G.s.namedAny = true;
  assert.equal(T.C.effectiveCost('ai', T.put('Lightning Bolt', 'ai', 'hand'), { mode: 'normal' }).generic, 3);
});
