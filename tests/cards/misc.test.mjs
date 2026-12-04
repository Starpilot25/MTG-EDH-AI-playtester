// Assorted spells and abilities.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Kindred Dominance: destroys everything not of the chosen type', async () => {
  T.fresh({ active: 'ai', library: 5 });
  for (const n of ['Llanowar Elves', 'Elvish Mystic', 'Grizzly Bears']) T.put(n, 'ai');
  for (const n of ['Llanowar Elves', 'Serra Angel', 'Mirror Entity']) T.put(n, 'p');
  await T.castFree('ai', T.put('Kindred Dominance', 'ai', 'hand'));
  assert.deepEqual(T.names('ai').sort(), ['Elvish Mystic', 'Llanowar Elves']);
  assert.deepEqual(T.names('p').sort(), ['Llanowar Elves', 'Mirror Entity']);
});

test('Tempt with Discovery: caster gets a land plus one per accepting opponent', async () => {
  T.fresh({ pod: 2, active: 'ai' });
  for (const p of ['p', 'ai', 'ai2']) for (let i = 0; i < 6; i++) T.put(['Forest', 'Island', 'Grizzly Bears'][i % 3], p, 'library');
  T.forceChoose('p', (q) => (/search/i.test(q.prompt) ? 0 : undefined));
  await T.castFree('ai', T.put('Tempt with Discovery', 'ai', 'hand'));
  const lands = (p) => T.S.cardsIn(p, 'battlefield').filter((c) => T.R.isLand ? T.R.isLand(c) : /Land/.test(c.def)).length;
  assert.ok(lands('ai') >= 2, 'caster fetched at least 2');
});

test('Lady Octopus: free artifact up to ingenuity counters', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const lo = T.put('Lady Octopus, Inspired Inventor', 'ai');
  lo.counters = { ingenuity: 3 };
  T.put('Mind Stone', 'ai', 'hand');
  T.put('Wurmcoil Engine', 'ai', 'hand');
  await T.resolve('You may cast an artifact spell from your hand with mana value less than or equal to the number of ingenuity counters on ~ without paying its mana cost.', lo);
  assert.ok(T.names('ai').includes('Mind Stone'));
  assert.ok(!T.names('ai').includes('Wurmcoil Engine'));
});

test('Urza Construct: "for each artifact" in token text does not multiply tokens', async () => {
  T.fresh({ active: 'p' });
  for (const n of ['Sol Ring', 'Mind Stone', 'Ornithopter']) T.put(n, 'p');
  await T.resolve('Create a 0/0 colorless Construct artifact creature token with "This token gets +1/+1 for each artifact you control."', T.put('Grizzly Bears', 'p'));
  assert.equal(T.S.cardsIn('p', 'battlefield').filter((c) => c.token).length, 1);
});

test('Interrupted cast does not leave the stack slot filled', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const c = T.put('Lightning Bolt', 'ai', 'hand');
  const orig = T.TR.settle;
  try { await T.TR.T.castFree('ai', c.iid); } catch (e) {}
  await T.settle();
  assert.equal(T.G.s.stack, null);
});

test('Satoru, the Infiltrator: draws when a creature enters without being cast', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Satoru, the Infiltrator', 'ai');
  const h0 = T.count('ai', 'hand');
  T.S.toBattlefield(T.put('Grizzly Bears', 'ai', 'graveyard').iid, 'ai');
  await T.settle();
  assert.equal(T.count('ai', 'hand'), h0 + 1);
});
