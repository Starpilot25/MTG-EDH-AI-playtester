import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, R, put } = T;
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai' }); G().step = 'main1'; };
const go = async (text, src, x) => { const r = await T.resolve(text, src, src.controller, x); G().bfv++; assert.deepEqual(r.byHand, []); return r; };

test('the second instruction of a sentence happens too', async () => {
  main(); const g = put('Guide of Souls'); await go('you gain 1 life and get {E}.', g); assert.equal(G().players.ai.counters.energy, 1);
  main(); const h = put('Hill Giant', 'p'); await go('Target artifact or creature loses all abilities and becomes a green Elk creature with base power and toughness 3/3.', put('Oko, Thief of Crowns')); assert.match(R.typeLine(h), /Elk$/); assert.deepEqual(R.colorsOf(h), ['G']);
  main(); const b = put('Hill Giant', 'ai', 'graveyard'); await go('you gain 3 life and you may return up to one target creature card from your graveyard to your hand.', put('Sword of Light and Shadow')); assert.equal(T.card(b).zone, 'hand');
  main(); const e = put('Llanowar Elves'); await go('Until end of turn, each Elf creature you control has base power and toughness 5/5 and becomes a Dinosaur in addition to its other creature types.', put('Allosaurus Shepherd')); assert.equal(R.power(e), 5); assert.ok(R.hasSubtype(e, 'Dinosaur'));
  main(); put('Hill Giant'); await go('put a +1/+1 counter on target creature and goad it.', put('Bhaal, Lord of Murder')); assert.ok(S.cardsIn('ai', 'battlefield').concat(S.cardsIn('p', 'battlefield')).some((c) => c.goaded));
});
test('a discard, a draw or a mill in the middle of a list isn\'t skipped: Smallpox, Faithful Mending, Ugin', async () => {
  main(); for (const p of ['ai', 'p']) { put('Hill Giant', p); put('Forest', p); put('Opt', p, 'hand'); }
  await go('Each player loses 1 life, discards a card, sacrifices a creature of their choice, then sacrifices a land of their choice.', put('Smallpox', 'ai', 'graveyard'));
  for (const p of ['ai', 'p']) { assert.equal(S.cardsIn(p, 'hand').length, 0); assert.equal(S.cardsIn(p, 'battlefield').length, 0); }
  main(); for (let i = 0; i < 4; i++) put('Forest', 'ai', 'library'); await go('You gain 2 life, draw two cards, then discard two cards.', put('Faithful Mending', 'ai', 'graveyard')); assert.equal(S.cardsIn('ai', 'library').length, 2); assert.equal(S.cardsIn('ai', 'hand').length, 0);
});
test('a basic land put on top of the library stays there; a card goes third from the top', async () => {
  main(); for (const n of ['Opt', 'Forest', 'Shock', 'Hill Giant']) put(n, 'ai', 'library');
  await go('you may search your library for a basic land card, reveal it, then shuffle and put that card on top.', put('Fountainport Bell')); assert.equal(S.cardName(S.cardsIn('ai', 'library').pop()), 'Forest'); assert.equal(S.cardsIn('ai', 'hand').length, 0);
  await go('Search your library for a card, then shuffle and put that card third from the top.', put('Long-Term Plans', 'ai', 'graveyard')); assert.equal(S.cardsIn('ai', 'library').length, 4); assert.equal(S.cardsIn('ai', 'hand').length, 0);
});
test('copies with exceptions: Myrkul, Kinzu, Rebuild the City', async () => {
  const last = () => S.cardsIn('ai', 'battlefield').filter((c) => c.token).pop();
  main(); let g = put('Hill Giant', 'ai', 'exile'); await go("create a token that's a copy of that card, except it's an enchantment and loses all other card types.", put('Myrkul, Lord of Bones'), { it: { iid: g.iid } }); assert.ok(!R.isCreature(last())); assert.ok(R.isType(last(), 'Enchantment'));
  main(); g = put('Hill Giant', 'ai', 'exile'); await go("create a token that's a copy of that creature, except it's 1/1 and has toxic 1.", put('Kinzu of the Bleak Coven'), { it: { iid: g.iid } }); assert.equal(R.power(last()), 1); assert.equal(R.kwNum(last(), 'toxic'), 1); assert.match(R.typeLine(last()), /Giant/);
  main(); put('Forest'); put('Forest', 'p'); await go("Choose target land. Create three tokens that are copies of it, except they're 3/3 creatures in addition to their other types and they have vigilance and menace.", put('Rebuild the City', 'ai', 'graveyard')); assert.equal(R.power(last()), 3); assert.ok(R.hasKw(last(), 'menace')); assert.ok(R.isLand(last())); assert.ok(R.hasSubtype(last(), 'Forest')); assert.ok(!R.hasSubtype(last(), 'Creatures'));
});
