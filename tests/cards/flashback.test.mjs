// Casting instants and sorceries from graveyards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Dreadhorde Arcanist: casts a cheap instant from the graveyard for free and exiles it', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const a = T.put('Dreadhorde Arcanist', 'ai');
  T.put('Opt', 'ai', 'graveyard');
  T.put('Counterspell', 'ai', 'graveyard');
  const h0 = T.count('ai', 'hand');
  await T.resolve("You may cast target instant or sorcery card with mana value less than or equal to Dreadhorde Arcanist's power from your graveyard without paying its mana cost. If that spell would be put into your graveyard, exile it instead.".replace("Dreadhorde Arcanist's", "~'s"), a);
  await T.settle();
  assert.ok(T.names('ai', 'exile').includes('Opt'), 'Opt cast and exiled');
  assert.ok(T.count('ai', 'hand') >= h0 + 1, 'drew from Opt');
  assert.ok(T.names('ai', 'graveyard').includes('Counterspell'), 'too expensive one stays');
});

test('Iron Apprentice: passes its counters on when it dies', async () => {
  T.fresh({ active: 'ai' });
  const a = T.put('Iron Apprentice', 'ai');
  a.counters = { '+1/+1': 2 };
  const b = T.put('Grizzly Bears', 'ai');
  T.S.destroy(a.iid);
  await T.settle();
  assert.equal((b.counters || {})['+1/+1'], 2);
});

test('Elspeth Resplendent +1 and Agrus Kos: "choose up to one target creature. …"', async () => {
  T.fresh({ active: 'ai' });
  const e = T.put('Elspeth Resplendent', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  await T.resolve('Choose up to one target creature. Put a +1/+1 counter and a counter from among flying, first strike, lifelink, or vigilance on it.', e);
  assert.equal(b.counters['+1/+1'], 1);
  assert.ok(T.R.hasKw(b, 'flying'));
  T.fresh({ active: 'ai' });
  const k = T.put('Agrus Kos, Spirit of Justice', 'ai');
  const o = T.put('Serra Angel', 'p');
  await T.resolve("Choose up to one target creature. If it's suspected, exile it. Otherwise, suspect it.", k);
  assert.ok(o.suspected || !T.names('p').includes('Serra Angel'));
});

test('Coalstoke Gearhulk reanimates with a finality counter; Tenacious Dead returns tapped', async () => {
  T.fresh({ active: 'ai' });
  const g = T.put('Coalstoke Gearhulk', 'ai');
  T.put('Grizzly Bears', 'p', 'graveyard');
  T.put('Craterhoof Behemoth', 'p', 'graveyard');
  await T.resolve('Put target creature card with mana value 4 or less from a graveyard onto the battlefield under your control with a finality counter on it.', g);
  const b = T.S.cardsIn('ai', 'battlefield').find((c) => T.S.cardName(c) === 'Grizzly Bears');
  assert.ok(b && b.counters.finality === 1);
  T.fresh({ active: 'ai' });
  const t = T.put('Tenacious Dead', 'ai');
  T.S.destroy(t.iid);
  T.G.s.players.ai.pool = { B: 1 };
  await T.resolve("Return it to the battlefield tapped under its owner's control.", t, 'ai', { it: t });
  assert.ok(T.names('ai').includes('Tenacious Dead') && T.card(t).tapped);
});

test("Kruphix's Insight: up to three enchantments to hand, rest to graveyard", async () => {
  T.fresh({ active: 'ai' });
  for (const x of ['Rancor', 'Forest', 'Doubling Season', 'Oblivion Ring', 'Island', 'Mountain']) T.put(x, 'ai', 'library');
  await T.castFree('ai', T.put("Kruphix's Insight", 'ai', 'hand'));
  assert.equal(T.count('ai', 'hand'), 3);
  assert.equal(T.names('ai', 'graveyard').length, 4);
});

test('Fallback conditions: counter parity and "if it\'s a … card"', async () => {
  T.fresh({ active: 'ai', library: 4 });
  const s = T.put('Sab-Sunen, Luxa Embodied', 'ai');
  s.counters = { '+1/+1': 3 };
  const h = T.count('ai', 'hand');
  await T.resolve('Then if it has an odd number of counters on it, draw two cards.', s);
  assert.equal(T.count('ai', 'hand'), h + 2);
  const d = T.put('Druidic Satchel', 'ai');
  T.put('Lightning Bolt', 'ai', 'library');
  const l = T.life('ai');
  await T.resolve("Reveal the top card of your library. If it's a noncreature, nonland card, you gain 2 life.", d);
  assert.equal(T.life('ai'), l + 2);
});

test('Solidarity of Heroes, Command the Dreadhorde, Tamiyo −X', async () => {
  T.fresh({ active: 'ai' });
  const b = T.put('Grizzly Bears', 'ai'); b.counters = { '+1/+1': 2 };
  await T.castFree('ai', T.put('Solidarity of Heroes', 'ai', 'hand'));
  assert.equal(b.counters['+1/+1'], 4);
  T.fresh({ active: 'ai' });
  T.put('Serra Angel', 'p', 'graveyard');
  const l = T.life('ai');
  await T.castFree('ai', T.put('Command the Dreadhorde', 'ai', 'hand'));
  assert.ok(T.names('ai').includes('Serra Angel'));
  assert.equal(T.life('ai'), l - 5);
  T.fresh({ active: 'ai' });
  T.put('Sol Ring', 'ai', 'graveyard');
  await T.resolve("Exile target nonland permanent card with mana value X from your graveyard. Create a token that's a copy of that card.", T.put('Tamiyo, Compleated Sage', 'ai'), 'ai', { x: 1 });
  assert.ok(T.names('ai').includes('Sol Ring') && T.names('ai', 'exile').includes('Sol Ring'));
});

test('Klothys: land gives mana, nonland drains', async () => {
  T.fresh({ active: 'ai' });
  T.put('Serra Angel', 'p', 'graveyard');
  const k = T.put('Klothys, God of Destiny', 'ai');
  const l = T.life('p');
  await T.resolve('Exile target card from a graveyard. If it was a land card, add {R} or {G}. Otherwise, you gain 2 life and Klothys deals 2 damage to each opponent.'.replace('Klothys deals', '~ deals'), k);
  assert.equal(T.life('p'), l - 2);
});

test('Staff of Eden reanimates a legend; Jace −2 tail draws', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Sol Ring', 'p', 'graveyard');
  T.put('Isamaru, Hound of Konda', 'p', 'graveyard');
  await T.resolve("Put target legendary permanent card not named Staff of Eden, Vault's Key from a graveyard onto the battlefield under your control.", T.put("Staff of Eden, Vault's Key", 'ai'));
  assert.ok(T.names('ai').includes('Isamaru, Hound of Konda'));
  const h = T.count('ai', 'hand');
  await T.resolve('Target player mills three cards. Then if a graveyard has twenty or more cards in it, you draw three cards. Otherwise, you draw a card.', T.put('Jace, the Perfected Mind', 'ai'));
  assert.equal(T.count('ai', 'hand'), h + 1);
});

test('Memory Jar: new seven, old hand back at end step', async () => {
  T.fresh({ active: 'ai', library: 20 });
  T.put('Lightning Bolt', 'ai', 'hand');
  const j = T.put('Memory Jar', 'ai');
  await T.resolve('Each player exiles all cards from their hand face down and draws seven cards. At the beginning of the next end step, each player discards their hand and returns to their hand each card they exiled this way.', j);
  assert.equal(T.count('ai', 'hand'), 7);
  assert.ok(T.G.s.delayed.some((d) => d.kind === 'memoryJar'));
});

test('Kindred Charge copies each creature of the chosen type', async () => {
  T.fresh({ active: 'ai' });
  T.put('Llanowar Elves', 'ai'); T.put('Elvish Mystic', 'ai'); T.put('Grizzly Bears', 'ai');
  await T.castFree('ai', T.put('Kindred Charge', 'ai', 'hand'));
  assert.equal(T.S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 2);
});

test('Impulse draw (singular) and exile-until-nonland free cast', async () => {
  T.fresh({ active: 'ai', library: 5 });
  await T.resolve('Exile the top card of your library. Until the end of your next turn, you may play that card.', T.put('Forest', 'ai'));
  const ex = T.S.cardsIn('ai', 'exile');
  assert.equal(ex.length, 1);
  assert.equal(ex[0].mayPlay, 'ai');
  T.fresh({ active: 'ai' });
  for (const n of ['Lightning Bolt', 'Forest', 'Island']) T.put(n, 'ai', 'library');
  const l = T.life('p');
  await T.resolve('Exile cards from the top of your library until you exile a nonland card. You may cast that card without paying its mana cost.', T.put('Nico Minoru, Runaway', 'ai'));
  await T.settle();
  assert.ok(T.names('ai', 'graveyard').includes('Lightning Bolt'));
});
