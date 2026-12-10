// Library searches with alternatives: "an Aura or Equipment card", "a Treefolk or Forest card",
// "a snow permanent card, a legendary card, or a Saga card", "a card named X or an Equipment card"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const LIB = ['Pacifism', 'Bonesplitter', 'Forest', 'Snow-Covered Forest', 'Island', 'Plains', 'Desert', 'Llanowar Elves', 'Sol Ring', 'Opt', 'Rancor', 'Lightning Bolt', 'Swords to Plowshares', 'Liliana of the Veil', 'Treefolk Harbinger', "Smuggler's Copter", 'Brazen Borrower'];
async function offered(name, line) {
  T.fresh({ active: 'p' });
  for (const l of LIB) T.put(l, 'p', 'library');
  const s = T.put(name, 'p');
  let got = null;
  const p = new Proxy({}, { get: (_, k) => async (o) => { if (o && o.cards && !got) got = o.cards.map((i) => T.S.cardName(T.S.card(i))).sort(); return o && o.cards ? [] : true; } });
  await T.resolve(line, s, 'p', { choosers: { p } });
  return got;
}

test('type and color alternatives in a library search', async () => {
  assert.deepEqual(await offered('Open the Armory', 'Search your library for an Aura or Equipment card, reveal it, put it into your hand, then shuffle.'), ['Bonesplitter', 'Pacifism', 'Rancor']);
  assert.deepEqual(await offered('Enlightened Tutor', 'Search your library for an artifact or enchantment card, reveal it, then shuffle and put that card on top.'), ['Bonesplitter', 'Pacifism', 'Rancor', "Smuggler's Copter", 'Sol Ring']);
  assert.deepEqual(await offered('Treefolk Harbinger', 'Search your library for a Treefolk or Forest card, reveal it, then shuffle and put that card on top.'), ['Forest', 'Snow-Covered Forest', 'Treefolk Harbinger']);
  assert.deepEqual(await offered('Sunforger', 'Search your library for a red or white instant card with mana value 4 or less and cast that card without paying its mana cost.'), ['Lightning Bolt', 'Swords to Plowshares']);
  assert.deepEqual(await offered('Search for Glory', 'Search your library for a snow permanent card, a legendary card, or a Saga card, reveal it, put it into your hand, then shuffle.'), ['Liliana of the Veil', 'Snow-Covered Forest']);
  assert.deepEqual(await offered('Mystical Teachings', 'Search your library for an instant card or a card with flash, reveal it, put it into your hand, then shuffle.'), ['Brazen Borrower', 'Lightning Bolt', 'Opt', 'Swords to Plowshares']);
  assert.deepEqual(await offered('Forging the Tyrite Sword', 'Search your library for a card named Halvar, God of Battle or an Equipment card, reveal it, put it into your hand, then shuffle.'), ['Bonesplitter']);
  assert.deepEqual(await offered('Dance of the Tumbleweeds', 'Search your library for a basic land card or a Desert card, put it onto the battlefield, then shuffle.'), ['Desert', 'Forest', 'Island', 'Plains', 'Snow-Covered Forest']);
});

test("Machinist's Arsenal: +2/+2 for each artifact you control", async () => {
  T.fresh({ active: 'p' });
  T.put('Sol Ring', 'p');
  await T.castFree('p', T.put("Machinist's Arsenal", 'p', 'hand'));
  const hero = T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Hero');
  assert.equal(T.R.power(hero), 5);
  T.put('Sol Ring', 'p');
  assert.equal(T.R.toughness(hero), 7);
});

test('Sunforger casts the found instant straight from the library', async () => {
  T.fresh({ active: 'p' });
  for (const l of ['Lightning Bolt', 'Opt']) T.put(l, 'p', 'library');
  const s = T.put('Sunforger', 'p');
  const p = new Proxy({}, { get: () => async (o) => (o && o.cards ? [o.cards[0]] : true) });
  await T.resolve('Search your library for a red or white instant card with mana value 4 or less and cast that card without paying its mana cost. Then shuffle.', s, 'p', { choosers: { p } });
  assert.deepEqual(T.names('p', 'graveyard'), ['Lightning Bolt']);
  assert.equal(T.life('ai'), 37);
});

test('"for each creature with defender you control" (Wingmantle Chaplain): either word order counts', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Wall of Omens', 'ai');
  T.put('Grizzly Bears', 'ai');
  await T.castFree('ai', T.put('Wingmantle Chaplain', 'ai', 'hand'));
  await T.settle();
  assert.equal(T.S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 2);
});
