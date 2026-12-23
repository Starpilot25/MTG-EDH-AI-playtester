// Found by comparing what every card says with what it did (tools/dev/says-does.mjs and friends).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, R, E, C, G } = T;

const board = (opts = {}) => {
  T.fresh({ active: 'ai', library: 30, ...opts });
  for (const l of ['Forest', 'Island', 'Swamp', 'Mountain', 'Plains']) for (let i = 0; i < 4; i++) T.put(l, 'ai');
};
const cast = async (name) => {
  const h = T.put(name, 'ai', 'hand');
  await C.castSpell('ai', h.iid, C.castOptions('ai', T.card(h))[0], T.env('ai'));
  await T.settle();
  return T.card(h.iid);
};
const field = (p, n) => T.names(p).filter((x) => x === n).length;
const pt = (c) => `${R.power(T.card(c))}/${R.toughness(T.card(c))}`;
const cond = (q, src) => E.evalCond(q, { me: 'ai', src, it: { iid: src.iid }, did: [], unknown: [] });
const spell = () => T.card(T.put('Shock', 'ai', 'graveyard'));
const ct = (c, k = '+1/+1') => (T.card(c).counters || {})[k] || 0;

test('"create …, then …" does both halves (United Front)', async () => {
  board();
  await cast('United Front');
  const allies = S.cardsIn('ai', 'battlefield').filter((c) => c.token);
  assert.ok(allies.length > 0);
  assert.ok(allies.every((c) => ct(c) === 1));
});
test('X is counted after the tokens arrive (Rolling Hamsphere)', async () => {
  board();
  const before = T.life('p');
  await T.resolve('Create three 1/1 red Hamster creature tokens, then you gain X life, where X is the number of Hamsters you control.', spell(), 'ai');
  assert.equal(T.life('p'), before);
  assert.equal(T.life('ai'), 43);
});
test('Elves, Dwarves and Wolves are counted (Jagged-Scar Archers)', () => {
  board();
  T.put('Elvish Mystic', 'ai');
  assert.equal(pt(T.put('Jagged-Scar Archers', 'ai')), '2/2');
});
test('"A plus the number of B" adds both (Abomination of Llanowar)', () => {
  board();
  T.put('Elvish Mystic', 'ai');
  T.put('Elvish Mystic', 'ai', 'graveyard');
  assert.equal(pt(T.put('Abomination of Llanowar', 'ai')), '3/3');
});
test('lords of types whose plural has no s', () => {
  for (const [lord, one] of [['Merfolk Mistbinder', 'Merfolk of the Pearl Trident'], ['Mabel, Heir to Cragflame', 'Heartfire Hero'], ['Champion of the Clachan', 'Goldmeadow Harrier']]) {
    board();
    const c = T.put(one, 'ai');
    assert.equal(pt(c), '1/1');
    T.put(lord, 'ai');
    assert.equal(pt(c), '2/2', lord);
  }
});
test('"for each basic Island" and domain Auras', () => {
  board();
  assert.equal(pt(T.put('Tempest Djinn', 'ai')), '4/4');
  const g = T.put('Hill Giant', 'ai');
  E.attachTo(T.card(T.put('Strength of Unity', 'ai')), T.card(g));
  assert.equal(pt(g), '8/8');
});
test('delirium counts card types, not cards', () => {
  board();
  const src = T.card(T.put('Hill Giant', 'ai'));
  for (let i = 0; i < 6; i++) T.put('Hill Giant', 'ai', 'graveyard');
  T.put('Forest', 'ai', 'graveyard');
  const q = 'there are four or more card types among cards in your graveyard';
  assert.equal(cond(q, src), false);
  for (const x of ['Shock', 'Mind Stone']) T.put(x, 'ai', 'graveyard');
  assert.equal(cond(q, src), true);
});
test('Field of the Dead needs different names; snow and "named" are read', () => {
  T.fresh({ active: 'ai', library: 5 });
  const src = T.card(T.put('Hill Giant', 'ai'));
  for (let i = 0; i < 9; i++) T.put('Forest', 'ai');
  assert.equal(cond('you control seven or more lands with different names', src), false);
  assert.equal(cond('you control three or more snow permanents', src), false);
  assert.equal(cond('you control a creature named bogbrew witch', src), false);
  assert.equal(cond('you control thirty or more artifacts', src), false);
  assert.equal(cond('that creature is equipped', src), false);
  E.attachTo(T.card(T.put('Short Sword', 'ai')), src);
  assert.equal(cond('that creature is equipped', src), true);
});
test('a sacrificed token still has its power (Life\'s Legacy)', async () => {
  board();
  await T.resolve('Create a 3/3 green Beast creature token.', spell(), 'ai');
  await cast("Life's Legacy");
  assert.equal(T.count('ai', 'hand'), 3);
});
test('"… to target creature. Tap that creature" (Stun Sniper, Puncture Bolt)', async () => {
  board();
  const a = T.put('Serra Angel', 'p');
  await T.resolve('~ deals 1 damage to target creature. Tap that creature. Put a stun counter on it.', spell(), 'ai');
  assert.equal(T.card(a).damage, 1);
  assert.equal(T.card(a).tapped, true);
  assert.equal(ct(a, 'stun'), 1);
});
test('Garruk Relentless: the creature hits him back', async () => {
  board();
  const g = T.put('Garruk Relentless', 'ai'), a = T.put('Serra Angel', 'p');
  const was = T.card(g).counters.loyalty = 10;
  await T.resolve('Garruk deals 3 damage to target creature. That creature deals damage equal to its power to him.', T.card(g), 'ai');
  assert.equal(T.card(a).damage, 3);
  assert.equal(T.card(g).counters.loyalty, was - 4);
});
test('"instead" keeps the target of the sentence it replaces', async () => {
  const say = async (t) => { board(); T.put('Hill Giant', 'ai'); const r = await T.resolve(t, spell(), 'ai'); assert.equal(r.byHand.length, 0, t); return r; };
  await say('Target creature gets +2/+2 until end of turn. If you control a creature, it gets +4/+4 until end of turn instead.');
  assert.equal(R.power(S.cardsIn('ai', 'battlefield').find((c) => S.cardName(c) === 'Hill Giant')), 7);
  await say('Look at the top three cards of your library. Put one of them into your hand and the rest on the bottom of your library in any order. If you control a creature, instead put two of them into your hand and the rest on the bottom of your library in any order.');
  assert.equal(T.count('ai', 'hand'), 2);
  await say('Put five +1/+1 counters on target creature. If you control a creature, put ten +1/+1 counters on that creature instead.');
  assert.equal(ct(S.cardsIn('ai', 'battlefield').find((c) => S.cardName(c) === 'Hill Giant')), 10);
  await say('Create a 3/3 colorless Robot artifact creature token. If you control a creature, instead create that token and a Treasure token.');
  assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 2);
  await say('Create two tapped 2/2 black Horror creature tokens. If you control a creature, instead create X of those tokens, where X is the number of creatures you control.');
  assert.equal(field('ai', 'Horror'), 1);
});
test('Searing Blaze with landfall deals 3 and 3', async () => {
  board();
  const a = T.put('Serra Angel', 'p');
  await T.resolve('Searing Blaze deals 1 damage to target player or planeswalker and 1 damage to target creature that player or that planeswalker\'s controller controls. If you control a land, Searing Blaze deals 3 damage to that player or planeswalker and 3 damage to that creature instead.', T.card(T.put('Searing Blaze', 'ai', 'graveyard')), 'ai');
  assert.equal(T.life('p'), 37);
  assert.equal(T.card(a).damage, 3);
});
test('two chosen creatures fight each other (Joust, Longstalk Brawl)', async () => {
  board();
  const g = T.put('Craw Wurm', 'ai'), a = T.put('Hill Giant', 'p');
  await cast('Joust');
  assert.equal(T.count('p', 'battlefield'), 0);
  assert.equal(T.card(g).damage, 3);
  void a;
});
test('greatest power "… this way" (Discerning Taste, Ill-Timed Explosion)', async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const x of ['Hill Giant', 'Serra Angel', 'Craw Wurm', 'Hill Giant']) T.put(x, 'ai', 'library');
  await T.resolve(R.oracle(T.card(T.put('Discerning Taste', 'ai', 'graveyard'))), spell(), 'ai');
  assert.ok(T.life('ai') >= 44);
});
test('"except for" and "entered this turn" (The Argent Etchings, Embrose)', async () => {
  board();
  T.put('Hill Giant', 'p'); T.put('Mind Stone', 'p');
  const n = T.put('Elesh Norn // The Argent Etchings', 'ai');
  await T.resolve('Destroy all other permanents except for artifacts, lands, and Phyrexians.', T.card(n), 'ai');
  assert.deepEqual(T.names('p'), ['Mind Stone']);
  assert.equal(T.count('ai', 'battlefield'), 21);
  board();
  const old = T.put('Hill Giant', 'ai'), now = T.put('Craw Wurm', 'ai'), foe = T.put('Craw Wurm', 'p');
  T.card(old).enteredTurn = G.s.turn - 1; T.card(now).enteredTurn = G.s.turn; T.card(foe).enteredTurn = G.s.turn;
  await T.resolve('Put a +1/+1 counter on each creature that entered the battlefield under your control this turn.', spell(), 'ai');
  assert.deepEqual([ct(old), ct(now), ct(foe)], [0, 1, 0]);
});
test('targets: greatest power, unblocked, damage dealt to you', () => {
  board();
  const src = spell(), w = T.put('Craw Wurm', 'p'), h = T.put('Hill Giant', 'p');
  const can = (p) => E.legalTargets(p, 'ai', src).map((c) => c.iid);
  assert.deepEqual(can('target creature with the greatest power among creatures on the battlefield'), [w.iid]);
  assert.deepEqual(can('target unblocked creature'), []);
  assert.deepEqual(can('target creature that dealt damage to you this turn'), []);
  S.noteHurt(h.iid, 'ai');
  assert.deepEqual(can('target creature that dealt damage to you this turn'), [h.iid]);
});
test('"return two target creature cards" returns two; half of one kind only', async () => {
  board();
  for (let i = 0; i < 3; i++) T.put('Hill Giant', 'ai', 'graveyard');
  await T.resolve('Return two target creature cards from your graveyard to your hand.', spell(), 'ai');
  assert.equal(T.count('ai', 'hand'), 2);
  for (let i = 0; i < 4; i++) T.put('Hill Giant', 'p');
  T.put('Mind Stone', 'p');
  await T.resolve('Each opponent sacrifices half the creatures they control of their choice, rounded up.', spell(), 'ai');
  assert.equal(field('p', 'Hill Giant'), 2);
  assert.equal(field('p', 'Mind Stone'), 1);
});
test('"~ also deals …" and populate, devotion, token counts', async () => {
  board();
  T.put('Serra Angel', 'p');
  await T.resolve("~ deals 2 damage to target creature. ~ also deals 3 damage to that creature's controller.", spell(), 'ai');
  assert.equal(T.life('p'), 37);
  const m = await cast('Master of Waves');
  assert.ok(field('ai', 'Elemental') >= 1);
  void m;
});
test('library searches put the cards where the card says', async () => {
  const lib = (...xs) => { T.fresh({ active: 'ai', library: 0 }); for (const x of xs) T.put(x, 'ai', 'library'); };
  lib('Forest', 'Island', 'Swamp', 'Plains');
  T.put('Forest', 'ai'); T.put('Forest', 'ai');
  await T.resolve('Search your library for up to X basic land cards, where X is the number of lands you control, put them onto the battlefield tapped, then shuffle.', spell(), 'ai');
  assert.equal(T.count('ai', 'battlefield'), 4);
  assert.equal(T.count('ai', 'hand'), 0);
  lib('Forest', 'Island');
  await T.resolve('Search your library for a land card, put it into your graveyard, then shuffle.', spell(), 'ai');
  assert.equal(T.count('ai', 'graveyard'), 2); // the source and the land
  lib('Walking Corpse', 'Swamp', 'Forest');
  await T.resolve('Search your library for a Zombie card and a Swamp card, reveal them, put them into your hand, then shuffle.', spell(), 'ai');
  assert.deepEqual(T.names('ai', 'hand').sort(), ['Swamp', 'Walking Corpse']);
  lib('Serra Angel', 'Hill Giant', 'Shock');
  await T.resolve('Search your library for up to two creature and/or planeswalker cards, put them onto the battlefield, then shuffle.', spell(), 'ai');
  assert.equal(T.count('ai', 'battlefield'), 2);
});
test('excess damage, "two plus the number of", all but three', async () => {
  board();
  T.put('Goblin Guide', 'p');
  await T.resolve('~ deals 5 damage to target creature. Create a number of 1/1 red Goblin creature tokens equal to the amount of excess damage dealt to that creature this way.', spell(), 'ai');
  assert.equal(field('ai', 'Goblin'), 3);
  board();
  await cast('Goblin Gathering');
  assert.equal(field('ai', 'Goblin'), 2);
  T.fresh({ active: 'ai', library: 5 });
  for (let i = 0; i < 5; i++) { T.put('Forest', 'ai'); T.put('Forest', 'p'); }
  await T.resolve('Each player sacrifices all lands they control except for three.', spell(), 'ai');
  assert.deepEqual([field('ai', 'Forest'), field('p', 'Forest')], [3, 3]);
});
test('Faerie Artisans keeps the new token; Cleaver Skaab copies a sacrificed token', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Faerie Artisans', 'ai');
  for (const x of ['Hill Giant', 'Craw Wurm']) { S.toBattlefield(T.put(x, 'p', 'hand').iid, 'p'); await T.settle(); assert.deepEqual(T.names('ai'), ['Faerie Artisans', x]); }
  T.fresh({ active: 'ai', library: 5 });
  for (let i = 0; i < 4; i++) T.put('Swamp', 'ai');
  const c = T.card(T.put('Cleaver Skaab', 'ai'));
  c.sick = false;
  await T.resolve('Create a 2/2 black Zombie creature token.', c, 'ai');
  await C.activateAbility('ai', c, E.activatedAbilities(c)[0], T.env('ai'));
  await T.settle();
  assert.equal(field('ai', 'Zombie'), 2);
});
