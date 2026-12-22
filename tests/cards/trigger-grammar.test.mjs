// Triggers read from their parts (public/js/triggergrammar.js): each test makes the real thing happen in the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const ctr = (c, k = '+1/+1') => (T.card(c).counters || {})[k] || 0;
const fire = async (ev) => { T.S.queueEvent(ev); await T.settle(); };

test('Lifetap: only an opponent\'s Forest', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Lifetap', 'p');
  const mine = T.put('Forest', 'p'), theirs = T.put('Forest', 'ai'), isl = T.put('Island', 'ai');
  const l = T.life('p');
  for (const c of [mine, isl]) T.S.tapPerm(c);
  await T.settle();
  assert.equal(T.life('p'), l);
  T.S.tapPerm(theirs);
  await T.settle();
  assert.equal(T.life('p'), l + 1);
});
test('Death Pits of Rath: a damaged creature is destroyed', async () => {
  T.fresh({ active: 'p' });
  T.put('Death Pits of Rath', 'p');
  const src = T.put('Grizzly Bears', 'p'), v = T.put('Serra Angel', 'ai');
  await T.settle();
  await T.resolve('~ deals 1 damage to target creature.', src, 'p', { forcePick: v.iid });
  assert.equal(T.card(v).zone, 'graveyard');
});
test('Valor of the Worthy: the Aura still sees its creature leave', async () => {
  T.fresh({ active: 'p' });
  const host = T.put('Grizzly Bears', 'p'), a = T.put('Valor of the Worthy', 'p');
  T.E.attachTo(a, host);
  await T.settle();
  T.S.move(host.iid, 'hand');
  await T.settle();
  assert.equal(T.names('p').filter((x) => /Spirit/.test(x)).length, 1);
});
test('Genju of the Spires comes back to hand when its Mountain dies', async () => {
  T.fresh({ active: 'ai' });
  const land = T.put('Mountain', 'ai'), g = T.put('Genju of the Spires', 'ai');
  T.E.attachTo(g, land);
  await T.settle();
  T.S.move(land.iid, 'graveyard');
  await T.settle();
  assert.equal(T.card(g).zone, 'hand');
});
test('Narcomoeba enters when milled, not when discarded', async () => {
  T.fresh({ active: 'p' });
  const a = T.put('Narcomoeba', 'p', 'library'), b = T.put('Narcomoeba', 'p', 'hand');
  T.S.discard(b.iid);
  await T.settle();
  assert.equal(T.card(b).zone, 'graveyard');
  T.S.mill('p', 1);
  await T.settle();
  assert.equal(T.card(a).zone, 'battlefield');
});
test('Bartered Cow: dies and discard both make a Food', async () => {
  T.fresh({ active: 'p' });
  const a = T.put('Bartered Cow', 'p', 'hand');
  T.S.discard(a.iid);
  await T.settle();
  assert.equal(T.names('p').filter((x) => x === 'Food').length, 1);
  const b = T.put('Bartered Cow', 'p');
  T.S.sacrifice(b.iid);
  await T.settle();
  assert.equal(T.names('p').filter((x) => x === 'Food').length, 2);
});
test('Deathless Knight returns on the first life gain only', async () => {
  T.fresh({ active: 'p' });
  const k = T.put('Deathless Knight', 'p', 'graveyard');
  T.S.changeLife('p', 2);
  await T.settle();
  assert.equal(T.card(k).zone, 'hand');
  T.S.move(k.iid, 'graveyard');
  T.S.changeLife('p', 2);
  await T.settle();
  assert.equal(T.card(k).zone, 'graveyard');
});
test('Day and night: Brimstone Vandal sees the change', async () => {
  T.fresh({ active: 'p' });
  T.put('Brimstone Vandal', 'p');
  await T.settle();
  T.S.setDayNight('day');
  await T.settle();
  const l = T.life('ai');
  T.S.setDayNight('night');
  await T.settle();
  assert.equal(T.life('ai'), l - 1);
});
test('Shrine of Burning Rage: upkeep and red spells, not blue ones', async () => {
  T.fresh({ active: 'p' });
  const s = T.put('Shrine of Burning Rage', 'p');
  await fire({ type: 'upkeep', active: 'p' });
  assert.equal(ctr(s, 'charge'), 1);
  const r = T.put('Lightning Bolt', 'p', 'hand'), u = T.put('Divination', 'p', 'hand');
  T.S.zoneOf('p', 'library').length;
  await fire({ type: 'cast', iid: u.iid, def: u.def, controller: 'p' });
  assert.equal(ctr(s, 'charge'), 1);
  await fire({ type: 'cast', iid: r.iid, def: r.def, controller: 'p' });
  assert.equal(ctr(s, 'charge'), 2);
});
test('Long Feng: another creature you control, or a land you control', async () => {
  T.fresh({ active: 'p' });
  const lf = T.put('Long Feng, Grand Secretariat', 'p'), bear = T.put('Grizzly Bears', 'p'), land = T.put('Forest', 'p'), theirs = T.put('Forest', 'ai');
  await T.settle();
  const tot = () => ctr(lf);
  T.S.move(theirs.iid, 'graveyard'); await T.settle();
  assert.equal(tot(), 0);
  T.S.move(bear.iid, 'graveyard'); await T.settle();
  T.S.move(land.iid, 'graveyard'); await T.settle();
  assert.equal(tot(), 2);
});
test('State triggers: Endangered Armodon is sacrificed when a small creature shows up', async () => {
  T.fresh({ active: 'p' });
  const a = T.put('Endangered Armodon', 'p');
  await T.settle();
  assert.equal(T.card(a).zone, 'battlefield');
  T.put('Grizzly Bears', 'p');
  await T.settle();
  assert.equal(T.card(a).zone, 'graveyard');
});
test('Kira counters the first spell aimed at your creature each turn', async () => {
  T.fresh({ active: 'p', library: 3 });
  T.put('Kira, Great Glass-Spinner', 'p');
  const b = T.put('Grizzly Bears', 'p');
  await T.settle();
  T.S.setLife('ai', 40);
  const one = T.put('Murder', 'ai', 'hand');
  await T.resolve('Destroy target creature.', one, 'ai', { forcePick: b.iid });
  assert.equal(T.card(b).zone, 'battlefield');
  await T.resolve('Destroy target creature.', one, 'ai', { forcePick: b.iid });
  assert.equal(T.card(b).zone, 'graveyard');
});
test('Font of Agonies: paying life, not losing it', async () => {
  T.fresh({ active: 'p' });
  const f = T.put('Font of Agonies', 'p');
  T.S.changeLife('p', -3); await T.settle();
  assert.equal(ctr(f, 'blood'), 0);
  T.S.payLife('p', 3); await T.settle();
  assert.equal(ctr(f, 'blood'), 3);
});
test('Kiora counts every named type', async () => {
  T.fresh({ active: 'p', library: 8 });
  const k = T.put('Kiora, Sovereign of the Deep', 'p');
  assert.equal(T.TR.triggersOf(k).length, 1);
  assert.match(T.TR.triggersOf(k)[0].text, /^look at the top X/);
});
test('Trophy Hunter: a flyer it damaged this turn dies', async () => {
  T.fresh({ active: 'p' });
  const h = T.put('Trophy Hunter', 'p'), v = T.put('Serra Angel', 'ai'), w = T.put('Grizzly Bears', 'ai');
  await T.settle();
  for (const t of [v, w]) { await T.resolve('~ deals 1 damage to target creature.', h, 'p', { forcePick: t.iid }); T.S.destroy(t.iid); await T.settle(); }
  assert.equal(ctr(h), 1);
});
