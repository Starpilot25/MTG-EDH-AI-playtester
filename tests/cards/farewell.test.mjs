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
test('a mass exile and a board wipe are different scenes', async () => {
  const { pickMoment } = await import('../../public/js/moments.js');
  const many = (n, how) => Array.from({ length: n }, (_, i) => ({ how, iid: how + i, name: 'X', power: 2 })), gone = () => false;
  assert.equal(pickMoment(many(9, 'exile'), gone).kind, 'hole'); assert.equal(pickMoment(many(9, 'destroy'), gone).kind, 'wipe');
  assert.equal(pickMoment([...many(7, 'destroy'), ...many(2, 'exile')], gone).kind, 'wipe'); assert.equal(pickMoment(many(7, 'exile'), gone), null);
});
test('milestones are noticed when the real cards reach them, once each', async () => {
  const { newMilestones, MILESTONES } = await import('../../public/js/moments.js');
  const g = T.fresh({ active: 'p' }) || S.G.s, s = S.G.s, seen = () => newMilestones(s, ['p', 'ai']).map((m) => m.kind + ':' + m.pid).join(); void g;
  const src = T.put('Craw Wurm', 'p'); assert.equal(seen(), '');
  for (let i = 0; i < 3; i++) await T.resolve('The Ring tempts you.', src); assert.equal(seen(), '');
  await T.resolve('The Ring tempts you.', src); assert.equal(seen(), 'ring:p');
  await T.resolve('The Ring tempts you.', src); assert.equal(seen(), '', 'a fifth time is not news');
  await T.resolve('You become the monarch.', src); assert.equal(seen(), 'monarch:p');
  const his = T.put('Craw Wurm', 'ai'); await T.resolve('You become the monarch.', his); assert.equal(seen(), 'monarch:ai');
  await T.resolve('You become the monarch.', src); assert.equal(seen(), '', 'taking it back is not news');
  T.put('Wayward Swordtooth', 'p'); for (let i = 0; i < 9; i++) T.put('Forest', 'p'); S.stateBased(); await T.settle(); assert.equal(seen(), 'city:p');
  T.id('Brisela, Voice of Nightmares'); const gi = T.put('Gisela, the Broken Blade', 'ai'); T.put('Bruna, the Fading Light', 'ai'); await T.resolve(T.TR.triggersOf(gi)[0].text, gi); assert.equal(seen(), 'meld:ai');
  for (let i = 0; i < 40 && !s.players.p.dungeonsCompleted; i++) { await T.resolve('Venture into the dungeon.', src); await T.settle(); S.stateBased(); } assert.equal(seen(), 'dungeon:p');
  s.players.p.speed = 3; assert.equal(seen(), ''); s.players.p.speed = 4; assert.equal(seen(), 'speed:p');
  const odds = ['meld', 'speed', 'ring', 'dungeon', 'city', 'monarch'].map((k) => MILESTONES[k].chance); assert.deepEqual(odds, [...odds].sort((a, b) => b - a));
});
