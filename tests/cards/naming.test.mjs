// "Choose a card name" (Pithing Needle and friends).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Pithing Needle: AI names something on entering and blocks its abilities', async () => {
  T.fresh({ active: 'p', library: 5 });
  const gm = T.put('Grim Monolith', 'p');
  gm.tapped = true;
  const pn = T.put('Pithing Needle', 'ai', 'hand');
  await T.castFree('ai', pn);
  assert.equal(T.card(pn).chosenName, 'Grim Monolith');
  const ab = T.E.activatedAbilities(gm).find((a) => /Untap/.test(a.text));
  assert.ok(T.R.nameLockedAbility(gm, ab));
  // mana abilities still work under Needle
  assert.equal(T.R.nameLockedAbility(gm, { kind: 'mana' }), null);
});

test('Phyrexian Revoker: also names a card', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Grim Monolith', 'p');
  const r = T.put('Phyrexian Revoker', 'ai', 'hand');
  await T.castFree('ai', r);
  assert.ok(T.card(r).chosenName);
});

test('Meddling Mage: named spell cannot be cast', () => {
  T.fresh({ active: 'p' });
  const m = T.put('Meddling Mage', 'ai');
  m.chosenName = 'Lightning Bolt';
  T.G.s.namedAny = true;
  assert.ok(T.R.nameSpellBanned(T.put('Lightning Bolt', 'p', 'hand')));
  assert.equal(T.R.nameSpellBanned(T.put('Grizzly Bears', 'p', 'hand')), null);
});
