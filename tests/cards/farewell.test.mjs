// How creatures and planeswalkers leave the table, as the rare animations hear it (state.js: farewell)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S } = T, F = S.farewell;
const go = async (name, fn, pid = 'p') => { T.fresh({ active: 'p' }); const c = T.put(name, pid); F.list.length = 0; F.on = true; try { await fn(c); S.stateBased(); } finally { F.on = false; } return F.list.map((x) => x.how).join(); };
test('each way out has its own name', async () => {
  assert.equal(await go('Craw Wurm', (c) => S.destroy(c.iid)), 'destroy');
  assert.equal(await go('Craw Wurm', (c) => S.sacrifice(c.iid)), 'sacrifice');
  assert.equal(await go('Craw Wurm', (c) => S.move(c.iid, 'exile')), 'exile');
  assert.equal(await go('Craw Wurm', (c) => { c.damage = 4; }), 'damage');
  assert.equal(await go('Craw Wurm', (c) => { c.damage = 1; c.deathtouched = true; }), 'deathtouch');
  assert.equal(await go('Craw Wurm', (c) => { S.addCounters(c, '-1/-1', 4); }), 'shrink');
  assert.equal(await go('Jace Beleren', (c) => { c.counters.loyalty = 0; }), 'loyalty');
  assert.equal(await go('Darksteel Colossus', (c) => S.destroy(c.iid)), 'indestructible');
  assert.equal(await go('Darksteel Colossus', (c) => { c.damage = 20; }), '', 'damage on an indestructible creature is not a destroy spell');
  assert.equal(await go('Craw Wurm', (c) => S.move(c.iid, 'hand')), '', 'bounced');
  assert.equal(await go('Sol Ring', (c) => S.destroy(c.iid)), '', 'only creatures and planeswalkers');
});
test('nothing is noted unless the app asks', async () => { T.fresh({ active: 'p' }); F.list.length = 0; S.destroy(T.put('Craw Wurm', 'p').iid); assert.equal(F.list.length, 0); });
test('only the big ones are worth an animation', async () => {
  const { pickMoment, RARE } = await import('../../public/js/moments.js');
  const x = (o) => ({ how: 'destroy', iid: 'a', name: 'X', power: 2, ...o }), gone = () => false, half = () => 0.5;
  assert.equal(pickMoment([x()], gone, half), null);
  assert.equal(pickMoment([x({ power: 7 })], gone, half).kind, 'destroy');
  assert.equal(pickMoment([x({ commander: true, how: 'exile' })], gone, half).kind, 'exile');
  assert.equal(pickMoment([x({ commander: true, how: 'exile' })], gone, () => 0).kind, 'saucer');
  assert.equal(pickMoment([x({ commander: true, how: 'exile' })], () => true, half), null, 'blinked: it is back already');
  assert.equal(pickMoment([x({ power: 9, how: 'indestructible' })], () => true, half).kind, 'indestructible');
  assert.equal(pickMoment(Array.from({ length: RARE.wipe }, () => x()), gone, half).kind, 'wipe');
});
test('a big creature shrunk to nothing still counts as big', async () => {
  await go('Craw Wurm', (c) => { S.addCounters(c, '-1/-1', 4); }); assert.equal(F.list[0].how, 'shrink'); assert.equal(F.list[0].power, 6);
});
