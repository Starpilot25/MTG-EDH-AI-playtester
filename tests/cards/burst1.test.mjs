// Coverage burst 1: assorted cards whose effects used to be left for the player to do by hand
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const choosers = (o = {}) => ({ ai: new Proxy({}, { get: (_, k) => o[k] || (async (x) => (x && x.cards ? x.cards.slice(0, x.min || 1) : k === 'chooseNumber' ? x.ai ?? x.max : true)) }) });

test('Jace, the Perfected Mind: graveyard-size condition and mills three times X', async () => {
  T.fresh({ active: 'ai', library: 40 });
  const j = T.put('Jace, the Perfected Mind', 'ai');
  for (let i = 0; i < 20; i++) T.put('Island', 'p', 'graveyard');
  const h = T.names('ai', 'hand').length;
  await T.resolve('Target player mills three cards. Then if a graveyard has twenty or more cards in it, you draw three cards. Otherwise, you draw a card.', j, 'ai');
  assert.equal(T.names('ai', 'hand').length - h, 3);
  const g = T.S.cardsIn('ai', 'graveyard').length + T.S.cardsIn('p', 'graveyard').length;
  await T.resolve('Target player mills three times X cards.', j, 'ai', { x: 2 });
  assert.equal(T.S.cardsIn('ai', 'graveyard').length + T.S.cardsIn('p', 'graveyard').length - g, 6);
});

test('Gruff Triplets: dies → counters equal to its power on each other Gruff Triplets', async () => {
  T.fresh({ active: 'ai', library: 5 });
  await T.castFree('ai', T.put('Gruff Triplets', 'ai', 'hand'));
  await T.settle();
  const trips = T.S.cardsIn('ai', 'battlefield').filter((c) => T.S.cardName(c) === 'Gruff Triplets');
  assert.equal(trips.length, 3);
  T.E.destroyCard ? T.E.destroyCard(trips[0].iid) : T.S.destroy(trips[0].iid);
  await T.settle();
  const left = T.S.cardsIn('ai', 'battlefield').filter((c) => T.S.cardName(c) === 'Gruff Triplets');
  assert.deepEqual(left.map((c) => c.counters['+1/+1']), [3, 3]);
});

test('Grimoire of the Dead: the returned creatures are black Zombies', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const g = T.put('Grimoire of the Dead', 'ai');
  T.put('Serra Angel', 'p', 'graveyard');
  await T.resolve("Put all creature cards from all graveyards onto the battlefield under your control. They're black Zombies in addition to their other colors and types.", g, 'ai');
  const a = T.S.cardsIn('ai', 'battlefield').find((c) => T.S.cardName(c) === 'Serra Angel');
  assert.ok(T.R.hasSubtype(a, 'Zombie') && T.R.hasSubtype(a, 'Angel'));
  assert.deepEqual([...T.R.colorsOf(a)].sort(), ['B', 'W']);
});

test("Ugin's Binding: the graveyard trigger needs the card to still be there", async () => {
  T.fresh({ active: 'ai', library: 5 });
  const u = T.put("Ugin's Binding", 'ai', 'graveyard');
  T.put('Grizzly Bears', 'p');
  await T.resolve('You may exile this card from your graveyard. When you do, return each nonland permanent you don\'t control to its owner\'s hand.', u, 'ai');
  assert.equal(u.zone, 'exile');
  assert.deepEqual(T.names('p'), []);
});

test('Squandered Resources: mana of a type the sacrificed land could make', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const sr = T.put('Squandered Resources', 'ai');
  T.put('Island', 'ai');
  const ab = T.E.activatedAbilities(sr).find((a) => /sacrificed land/.test(a.text));
  assert.ok(await T.withTimeout(T.C.activateAbility('ai', sr, ab, T.env('ai'))));
  assert.deepEqual(T.G.s.pool.ai, ['U']);
});

test('Goldberry: takes one counter of each kind it lacks', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const gb = T.put('Goldberry, River-Daughter', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  b.counters = { '+1/+1': 2, shield: 1 };
  await T.resolve('Move a counter of each kind not on Goldberry from another target permanent you control onto Goldberry.', gb, 'ai');
  assert.equal(gb.counters['+1/+1'], 1);
  assert.equal(gb.counters.shield, 1);
  assert.equal(b.counters['+1/+1'], 1);
  assert.ok(!b.counters.shield);
});

test('Kotis: exiles as many cards as the damage and casts the cheap ones free', async () => {
  T.fresh({ active: 'ai', library: 0 });
  T.put('Lightning Bolt', 'p', 'library'); T.put('Serra Angel', 'p', 'library'); T.put('Opt', 'p', 'library');
  const k = T.put('Kotis, the Fangkeeper', 'ai');
  await T.resolve('Exile the top X cards of their library, where X is the amount of damage dealt. You may cast any number of spells with mana value X or less from among them without paying their mana costs.', k, 'ai', { thatPlayer: 'p', thatMuch: 2 });
  assert.equal(T.S.cardsIn('p', 'library').length, 1);
  assert.ok(T.names('p', 'graveyard').includes('Opt'));
});

test('Narset: exiles a cheaper noncreature card from a graveyard and casts a copy', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const n = T.put('Narset, Enlightened Exile', 'ai');
  const bolt = T.put('Lightning Bolt', 'p', 'graveyard');
  T.put('Wrath of God', 'p', 'graveyard');
  const life = T.life('p');
  await T.resolve("Exile target noncreature, nonland card with mana value less than Narset's power from a graveyard and copy it. You may cast the copy without paying its mana cost.", n, 'ai');
  assert.equal(bolt.zone, 'exile');
  assert.equal(T.life('p'), life - 3);
});

test('Winnowing: each player keeps only creatures sharing a type with the chosen one', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Llanowar Elves', 'p'); T.put('Elvish Mystic', 'p'); T.put('Grizzly Bears', 'p');
  T.put('Serra Angel', 'ai');
  const w = T.put('Winnowing', 'ai', 'hand');
  await T.resolve(T.E.spellText(w), w, 'ai');
  assert.deepEqual(T.names('p').sort(), ['Grizzly Bears']); // the AI picks the lone Bear for you: two Elves go
});

test('Grindstone repeats while the two milled cards share a color', async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const n of ['Island', 'Forest', 'Opt', 'Counterspell']) T.put(n, 'p', 'library'); // top: Counterspell, Opt (blue, blue) → again: Forest, Island
  const g = T.put('Grindstone', 'ai');
  await T.resolve('Target player mills two cards. If two cards that share a color were milled this way, repeat this process.', g, 'ai', { choosers: choosers({ pickPlayer: async () => 'p' }), forcePickPlayer: 'p' });
  assert.equal(T.S.cardsIn('p', 'library').length, 0);
});

test('Omenpath Journey: lands exiled with it, one comes back at random', async () => {
  T.fresh({ active: 'ai', library: 0 });
  T.put('Forest', 'ai', 'library'); T.put('Island', 'ai', 'library'); T.put('Forest', 'ai', 'library'); T.put('Opt', 'ai', 'library');
  const o = T.put('Omenpath Journey', 'ai', 'hand'); // its abilities are run directly below
  await T.resolve('Search your library for up to five land cards that have different names, exile them, then shuffle.', o, 'ai');
  assert.equal(T.S.cardsIn('ai', 'exile').length, 2);
  await T.resolve('Choose a card at random exiled with this enchantment and put it onto the battlefield tapped.', o, 'ai');
  const land = T.S.cardsIn('ai', 'battlefield').find((c) => T.R.isLand(c));
  assert.ok(land && land.tapped);
});

test('Yusri: five won flips make spells in hand free this turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.G.s.freeFromHand = { ai: T.G.s.turn };
  const s = T.put('Serra Angel', 'ai', 'hand');
  assert.ok(T.C.castOptions('ai', s).some((o) => o.free));
});

test("Sarkhan's Unsealing: power 4, 5 or 6 triggers the 4 damage", async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put("Sarkhan's Unsealing", 'ai');
  const L = T.logMark();
  await T.castFree('ai', T.put('Serra Angel', 'ai', 'hand')); // 4/4
  await T.settle();
  assert.ok(T.logs(L).some((l) => /Sarkhan's Unsealing triggers/.test(l)));
  const L2 = T.logMark();
  await T.castFree('ai', T.put('Grizzly Bears', 'ai', 'hand'));
  await T.settle();
  assert.ok(!T.logs(L2).some((l) => /Sarkhan's Unsealing triggers/.test(l)));
});

test('The Ring Goes South: lands up to the number of legendary creatures', async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const n of ['Forest', 'Opt', 'Island', 'Opt']) T.put(n, 'ai', 'library');
  T.put('Thalia, Guardian of Thraben', 'ai'); T.put('Isamaru, Hound of Konda', 'ai');
  const r = T.put('The Ring Goes South', 'ai', 'hand');
  await T.resolve(T.E.spellText(r), r, 'ai');
  assert.deepEqual(T.names('ai').filter((n) => n === 'Island' || n === 'Forest').sort(), ['Forest', 'Island']);
});
