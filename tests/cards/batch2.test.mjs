// Assorted library and sacrifice effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test("Jarad's Orders: one creature to hand, one to graveyard", async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Grizzly Bears', 'Serra Angel', 'Forest']) T.put(n, 'ai', 'library');
  await T.castFree('ai', T.put("Jarad's Orders", 'ai', 'hand'));
  assert.ok(T.names('ai', 'hand').includes('Serra Angel'));
  assert.ok(T.names('ai', 'graveyard').includes('Grizzly Bears'));
});

test('Viewpoint Synchronization: two lands tapped, one to hand', async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Forest', 'Island', 'Plains', 'Grizzly Bears']) T.put(n, 'ai', 'library');
  await T.castFree('ai', T.put('Viewpoint Synchronization', 'ai', 'hand'));
  assert.equal(T.S.cardsIn('ai', 'battlefield').filter((c) => T.R.isLand(c) && c.tapped).length, 2);
  assert.equal(T.names('ai', 'hand').filter((n) => ['Forest', 'Island', 'Plains'].includes(n)).length, 1);
});

test('Killing Wave: X=0 does nothing, big X sacrifices', async () => {
  T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'p');
  await T.resolve('For each creature, its controller sacrifices it unless they pay X life.', T.put('Forest', 'ai'), 'ai', { x: 0 });
  assert.ok(T.names('p').includes('Grizzly Bears'));
  T.G.s.players.p.life = 5;
  await T.resolve('For each creature, its controller sacrifices it unless they pay X life.', T.put('Forest', 'ai'), 'ai', { x: 10 });
  assert.ok(!T.names('p').includes('Grizzly Bears'));
});

test('Case of the Stashed Skeleton: token is suspected', async () => {
  T.fresh({ active: 'ai' });
  await T.resolve('Create a 2/1 black Skeleton creature token and suspect it.', T.put('Forest', 'ai'));
  const t = T.S.cardsIn('ai', 'battlefield').find((c) => c.token);
  assert.ok(t && t.suspected);
});

test("Faith's Reward: returns permanents that died this turn", async () => {
  T.fresh({ active: 'ai' });
  const b = T.put('Grizzly Bears', 'ai');
  T.S.destroy(b.iid);
  await T.castFree('ai', T.put("Faith's Reward", 'ai', 'hand'));
  assert.ok(T.names('ai').includes('Grizzly Bears'));
});

test('Dandân: sacrificed when you control no Islands', async () => {
  T.fresh({ active: 'ai' });
  const isl = T.put('Island', 'ai');
  T.put('Dandân', 'ai');
  T.S.stateBased();
  assert.ok(T.names('ai').includes('Dandân'));
  T.S.destroy(isl.iid);
  T.S.stateBased();
  await T.settle();
  assert.ok(!T.names('ai').includes('Dandân'));
});

test('Contaminated Ground / Betrayal: "enchanted … becomes tapped" triggers', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const f = T.put('Forest', 'p');
  const a = T.put('Contaminated Ground', 'ai');
  a.attachedTo = f.iid;
  const l0 = T.life('p');
  T.S.tapPerm(f);
  await T.settle();
  assert.equal(T.life('p'), l0 - 2);
  const b = T.put('Grizzly Bears', 'p');
  const be = T.put('Betrayal', 'ai');
  be.attachedTo = b.iid;
  const h0 = T.count('ai', 'hand');
  T.S.tapPerm(b);
  await T.settle();
  assert.equal(T.count('ai', 'hand'), h0 + 1);
});

test('Zendikon: the land returns to hand when it dies', async () => {
  T.fresh({ active: 'ai' });
  const f = T.put('Forest', 'ai');
  const z = T.put('Vastwood Zendikon', 'ai');
  T.E.attachTo(z, f);
  assert.ok(T.R.isCreature(f), 'zendikon animates');
  T.S.destroy(f.iid);
  T.S.stateBased();
  await T.settle();
  assert.ok(T.names('ai', 'hand').includes('Forest'), 'land returns to hand');
});
