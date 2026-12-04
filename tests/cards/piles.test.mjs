// Pile splits and "an opponent chooses one of them".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const zone = (p, z) => T.names(p, z);

test('Steam Augury: AI splits, opponent picks, piles go to hand and graveyard', async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Sol Ring', 'Forest', 'Island', 'Grizzly Bears', 'Llanowar Elves']) T.put(n, 'ai', 'library');
  const h0 = zone('ai', 'hand').length;
  await T.castFree('ai', T.put('Steam Augury', 'ai', 'hand'));
  const got = zone('ai', 'hand').length - h0, gy = zone('ai', 'graveyard').filter((n) => n !== 'Steam Augury').length;
  assert.equal(got + gy, 5);
  assert.ok(got >= 1 && gy >= 1);
});

test('Intrude on the Mind: Thopter gets a counter per card binned', async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Sol Ring', 'Forest', 'Island', 'Grizzly Bears', 'Llanowar Elves']) T.put(n, 'ai', 'library');
  await T.castFree('ai', T.put('Intrude on the Mind', 'ai', 'hand'));
  const gy = zone('ai', 'graveyard').filter((n) => n !== 'Intrude on the Mind').length;
  const th = T.S.cardsIn('ai', 'battlefield').find((c) => c.token);
  assert.ok(th, 'thopter created');
  assert.equal((th.counters || {})['+1/+1'] || 0, gy);
});

test('Murmurs from Beyond: one to graveyard, rest to hand', async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Sol Ring', 'Forest', 'Island']) T.put(n, 'ai', 'library');
  const h0 = zone('ai', 'hand').length;
  await T.castFree('ai', T.put('Murmurs from Beyond', 'ai', 'hand'));
  assert.equal(zone('ai', 'hand').length - h0, 2);
});

test('Karn, Scion of Urza: +1 exiles with silver, -1 gets it back', async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Sol Ring', 'Forest']) T.put(n, 'ai', 'library');
  const k = T.put('Karn, Scion of Urza', 'ai');
  await T.resolve('Reveal the top two cards of your library. An opponent chooses one of them. Put that card into your hand and exile the other with a silver counter on it.', k);
  const ex = T.S.cardsIn('ai', 'exile');
  assert.equal(ex.length, 1);
  assert.equal(ex[0].counters.silver, 1);
  await T.resolve('Put a card you own with a silver counter on it from exile into your hand.', k);
  assert.equal(T.S.cardsIn('ai', 'exile').length, 0);
});

test('Aether Vial: puts a creature with mana value equal to its charge counters', async () => {
  T.fresh({ active: 'ai' });
  const v = T.put('Aether Vial', 'ai');
  v.counters = { charge: 2 };
  for (const n of ['Llanowar Elves', 'Grizzly Bears', 'Serra Angel']) T.put(n, 'ai', 'hand');
  await T.resolve('You may put a creature card with mana value equal to the number of charge counters on ~ from your hand onto the battlefield.', v);
  assert.ok(T.names('ai').includes('Grizzly Bears'));
  assert.ok(!T.names('ai').includes('Llanowar Elves') && !T.names('ai').includes('Serra Angel'));
});

test('Mindwrack Liege: "a blue or red creature card"', async () => {
  T.fresh({ active: 'ai' });
  const s = T.put('Mindwrack Liege', 'ai');
  for (const n of ['Grizzly Bears', 'Goblin Guide']) T.put(n, 'ai', 'hand');
  await T.resolve('You may put a blue or red creature card from your hand onto the battlefield.', s);
  assert.ok(T.names('ai').includes('Goblin Guide'));
  assert.ok(!T.names('ai').includes('Grizzly Bears'));
});
