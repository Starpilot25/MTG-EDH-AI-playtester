// Najeela, the Blade-Blossom: any player's attacking Warrior makes its controller a tapped, attacking 1/1 Warrior
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Najeela: a Warrior attacks, its controller gets a tapped attacking Warrior token', async () => {
  T.fresh({ active: 'p' });
  T.put('Najeela, the Blade-Blossom', 'p');
  const w = T.put('Mardu Hordechief', 'p'); // a Human Warrior
  T.G.s.combat = { attackers: [w.iid], targets: { [w.iid]: 'ai' }, blocks: {} };
  w.attacking = true; w.tapped = true;
  T.S.queueEvent({ type: 'attacks', iid: w.iid, controller: 'p', defender: 'ai' });
  await T.settle(10);
  const toks = T.S.cardsIn('p', 'battlefield').filter((c) => c.token && /Warrior/.test(T.R.typeLine(c)));
  assert.equal(toks.length, 1);
  assert.ok(toks[0].tapped && toks[0].attacking);
  assert.ok(T.G.s.combat.attackers.includes(toks[0].iid));
  const bear = T.put('Grizzly Bears', 'p'); // not a Warrior: no token
  T.S.queueEvent({ type: 'attacks', iid: bear.iid, controller: 'p', defender: 'ai' });
  await T.settle(10);
  assert.equal(T.S.cardsIn('p', 'battlefield').filter((c) => c.token).length, 1);
});

test('Grand Warlord Radha: mana equal to the number of attackers', async () => {
  T.fresh({ active: 'p' });
  const r = T.put('Grand Warlord Radha', 'p');
  const a = [T.put('Grizzly Bears', 'p'), T.put('Llanowar Elves', 'p'), r];
  T.G.s.combat = { attackers: a.map((c) => c.iid), targets: {}, blocks: {} };
  await T.resolve('Add that much mana in any combination of {R} and/or {G}.', r, 'p');
  assert.equal(T.G.s.pool.p.length, 3);
});
