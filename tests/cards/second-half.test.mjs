// "… and you gain 3 life", "… for each creature you control": the second half and the multiplier used to be dropped silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const cast = async (name, pid = 'ai') => { const c = T.put(name, pid, 'hand'); await T.castFree(pid, c); return c; };
const lines = [
  // [text, your life change, opponent's life change, cards you draw]
  ['~ deals 3 damage to target opponent and you gain 3 life.', 3, -3, 0],
  ['You gain 1 life for each creature you control.', 4, 0, 0],
  ['Each opponent loses 1 life for each creature you control.', 0, -4, 0],
  ['Each opponent loses 1 life for each creature they control.', 0, -2, 0],
  ['Target opponent loses 2 life for each creature card in their graveyard.', 0, -2, 0],
  ['You draw a card and each opponent loses 1 life.', 0, -1, 1],
  ['You draw two cards, lose 2 life, and get {E}{E}.', -2, 0, 2],
  ['Draw a card for each creature you control.', 0, 0, 4],
  ['Target player sacrifices a creature of their choice and loses 1 life.', 0, -1, 0],
  ['~ gets +1/+1 until end of turn and deals 1 damage to each opponent.', 0, -1, 0],
];
for (const [text, me, foe, cards] of lines) test(text, async () => {
  T.fresh({ active: 'ai', library: 12 });
  const src = T.put('Grizzly Bears', 'ai');
  for (let i = 0; i < 3; i++) T.put('Grizzly Bears', 'ai');
  T.put('Serra Angel', 'p'); T.put('Grizzly Bears', 'p'); T.put('Serra Angel', 'p', 'graveyard');
  await T.settle();
  const a = T.life('ai'), b = T.life('p'), h = T.count('ai', 'hand');
  const r = await T.resolve(text, src, 'ai', { thatPlayer: 'p' });
  assert.deepEqual(r.byHand, []);
  assert.deepEqual([T.life('ai') - a, T.life('p') - b, T.count('ai', 'hand') - h], [me, foe, cards]);
});
test('Lightning Helix gains the life when it is really cast', async () => {
  T.fresh({ active: 'ai' });
  const a = T.life('ai');
  await cast('Lightning Helix');
  assert.equal(T.life('ai'), a + 3);
});
test('Fumigate counts what it destroyed', async () => {
  T.fresh({ active: 'ai' });
  for (const p of ['ai', 'p', 'p']) T.put('Grizzly Bears', p);
  const a = T.life('ai');
  await cast('Fumigate');
  assert.equal(T.life('ai'), a + 3);
});
test('Sword of Feast and Famine: discard and untap', async () => {
  T.fresh({ active: 'ai' });
  T.put('Forest', 'p', 'hand');
  const l = T.put('Forest', 'ai'), s = T.put('Sword of Feast and Famine', 'ai');
  l.tapped = true;
  await T.resolve(T.TR.triggersOf(s)[0].text, s, 'ai', { thatPlayer: 'p' });
  assert.equal(T.count('p', 'hand'), 0);
  assert.equal(T.card(l).tapped, false);
});
test('Ancient Adamantoise leaves ten Treasures', async () => {
  T.fresh({ active: 'ai' });
  const a = T.put('Ancient Adamantoise', 'ai');
  T.S.sacrifice(a.iid);
  await T.settle();
  assert.equal(T.card(a).zone, 'exile');
  assert.equal(T.names('ai').filter((n) => n === 'Treasure').length, 10);
});
test('Battlegate Mimic grows and gains first strike', async () => {
  T.fresh({ active: 'ai' });
  const m = T.put('Battlegate Mimic', 'ai');
  await T.resolve('~ has base power and toughness 4/2 until end of turn and gains first strike until end of turn.', m, 'ai');
  assert.equal(T.R.power(T.card(m)), 4);
  assert.equal(T.R.hasKw(T.card(m), 'first strike'), true);
});
test('Unexpectedly Absent goes under the top X cards', async () => {
  T.fresh({ active: 'ai', library: 6 });
  const v = T.put('Serra Angel', 'p'), src = T.put('Grizzly Bears', 'ai');
  await T.resolve("Put target nonland permanent into its owner's library just beneath the top X cards of that library.", src, 'ai', { x: 2, forcePick: v.iid });
  const lib = T.S.zoneOf('p', 'library');
  assert.equal(lib.length - 1 - lib.indexOf(v.iid), 2);
});
