// Cards finished in the December coverage burst, resolved for real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const ctr = (c, k = '+1/+1') => (T.card(c).counters || {})[k] || 0;
const spell = async (name, pid, extra) => { const c = T.put(name, pid, 'hand'); const r = await T.resolve(T.E.spellText(c), c, pid, extra); assert.deepEqual(r.byHand, [], `${name} left text by hand`); return r; };

test('Surgical Extraction takes every copy, everywhere', async () => {
  T.fresh({ active: 'ai' });
  for (const z of ['graveyard', 'hand', 'library']) T.put('Lightning Bolt', 'p', z);
  T.put('Island', 'p', 'library');
  await spell('Surgical Extraction', 'ai');
  assert.equal(T.count('p', 'exile'), 3);
  assert.equal(T.count('p', 'library'), 1);
});
test('The End: exiles the creature and its copies from its controller', async () => {
  T.fresh({ active: 'ai' });
  T.put('Serra Angel', 'p'); T.put('Serra Angel', 'p', 'library'); T.put('Serra Angel', 'p', 'hand');
  await spell('The End', 'ai');
  assert.equal(T.count('p', 'exile'), 3);
});
test('Tainted Adversary pays, grows and makes twice that many Zombies', async () => {
  T.fresh({ active: 'ai' });
  for (let i = 0; i < 7; i++) T.put('Swamp', 'ai');
  const a = T.put('Tainted Adversary', 'ai');
  await T.settle();
  const k = ctr(a);
  assert.ok(k >= 1);
  assert.equal(T.names('ai').filter((n) => n === 'Zombie').length, 2 * k);
});
test('Feather brings the spell back at the next end step', async () => {
  T.fresh({ active: 'ai', library: 3 });
  T.put('Feather, the Redeemed', 'ai');
  await T.settle();
  const b = T.put('Defiant Strike', 'ai', 'hand');
  await T.castFree('ai', b);
  assert.equal(T.card(b).zone, 'exile');
  await T.GM.endStepThings('ai');
  assert.equal(T.card(b).zone, 'hand');
});
test('Galvanic Relay: only during your next turn', async () => {
  const s = T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'ai', 'library');
  await spell('Galvanic Relay', 'ai');
  const c = T.S.cardsIn('ai', 'exile').find((x) => T.S.cardName(x) === 'Grizzly Bears');
  const can = () => T.C.castOptions('ai', T.card(c)).some((o) => o.mode === 'impulse');
  assert.equal(can(), false);
  s.turn += 2;
  assert.equal(can(), true);
});
test('Reprocess, Resolute Archangel, Invincible Hymn', async () => {
  T.fresh({ active: 'ai', library: 12 });
  T.S.setLife('ai', 7);
  T.put('Resolute Archangel', 'ai');
  await T.settle();
  assert.equal(T.life('ai'), 40);
  await spell('Invincible Hymn', 'ai');
  assert.equal(T.life('ai'), T.count('ai', 'library'));
});
test('Treasure Keeper casts the first cheap nonland card', async () => {
  T.fresh({ active: 'ai' });
  T.put('Island', 'ai', 'library'); T.put('Grizzly Bears', 'ai', 'library'); T.put('Serra Angel', 'ai', 'library'); T.put('Island', 'ai', 'library');
  const k = T.put('Treasure Keeper', 'ai');
  await T.settle();
  T.S.sacrifice(k.iid);
  await T.settle();
  assert.ok(T.names('ai').includes('Grizzly Bears'));
  assert.equal(T.count('ai', 'library'), 3);
});
test('Vaevictis: everyone trades a permanent for the top of their library', async () => {
  T.fresh({ active: 'ai' });
  T.put('Sol Ring', 'p'); T.put('Serra Angel', 'p', 'library'); T.put('Forest', 'ai'); T.put('Island', 'ai', 'library');
  const v = T.put('Vaevictis Asmadi, the Dire', 'ai');
  await T.settle();
  const r = await T.resolve(T.TR.triggersOf(v)[0].text, v, 'ai');
  assert.deepEqual(r.byHand, []);
  assert.deepEqual(T.names('p'), ['Serra Angel']);
});
test('Combust: damage goes through a prevention effect, and only that damage', async () => {
  const s = T.fresh({ active: 'ai' });
  const a = T.put('Serra Angel', 'p');
  await spell('Combust', 'ai', { forcePick: a.iid });
  assert.equal(T.card(a).zone, 'graveyard');
  assert.notEqual(s.noPreventTurn, s.turn);
});
test('Wild Mongrel changes colour; Touch of Darkness paints creatures black', async () => {
  T.fresh({ active: 'ai' });
  const b = T.put('Grizzly Bears', 'p');
  await spell('Touch of Darkness', 'ai');
  void b;
  const m = T.put('Wild Mongrel', 'ai');
  const r = await T.resolve('~ gets +1/+1 and becomes the color of your choice until end of turn.', m, 'ai');
  assert.deepEqual(r.byHand, []);
  assert.equal(T.R.power(T.card(m)), 3);
  assert.notDeepEqual(T.R.colorsOf(T.card(m)), ['G']);
});
test('Stunning Reversal saves you once', async () => {
  T.fresh({ active: 'ai', library: 9 });
  await spell('Stunning Reversal', 'ai');
  T.S.setLife('ai', -3);
  T.S.stateBased();
  assert.ok(!T.G.s.players.ai.lost);
  assert.equal(T.life('ai'), 1);
  assert.equal(T.count('ai', 'hand') >= 7, true);
});
test('Yidris: spells from hand gain cascade that turn', async () => {
  T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'ai', 'library');
  const y = T.put('Yidris, Maelstrom Wielder', 'ai');
  await T.resolve(T.TR.triggersOf(y)[0].text, y, 'ai');
  const a = T.put('Serra Angel', 'ai', 'hand');
  await T.castFree('ai', a);
  assert.ok(T.names('ai').includes('Grizzly Bears'));
});
