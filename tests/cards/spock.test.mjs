// Commander Spock, Planet Killer, Gimbal
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

async function spockWith(top) {
  T.fresh({ active: 'p' });
  for (const n of ['Mountain', 'Island', 'Command Tower', 'Mountain']) T.put(n, 'p'); // 3 differently named lands
  T.put('Plains', 'p', 'library');
  const c = T.put(top, 'p', 'library');
  const sp = T.put('Commander Spock', 'p', 'hand');
  await T.castFree('p', sp);
  await T.settle(10);
  return T.S.card(c.iid);
}
test('Commander Spock casts only what the different lands allow, otherwise draws it', async () => {
  assert.equal((await spockWith('Consecrated Sphinx')).zone, 'hand'); // mana value 6 > 3: drawn
  assert.notEqual((await spockWith('Rampant Growth')).zone, 'hand'); // mana value 2: cast
  assert.equal((await spockWith('Forest')).zone, 'battlefield');
});

test('Planet Killer counts the damaged player\'s lands', async () => {
  T.fresh({ active: 'p', pod: 2 });
  const pk = T.put('Planet Killer', 'p');
  for (let i = 0; i < 5; i++) T.put('Forest', 'p');
  for (let i = 0; i < 3; i++) T.put('Island', 'ai');
  for (let i = 0; i < 4; i++) T.put('Swamp', 'ai2');
  T.S.queueEvent({ type: 'combatDamagePlayer', iid: pk.iid, controller: 'p', player: 'ai', amount: 8 });
  await T.settle(10);
  assert.equal((T.S.card(pk.iid).counters || {})['+1/+1'], 3);
});

test('Gimbal counts differently named artifact tokens', async () => {
  T.fresh({ active: 'p' });
  const g = T.put('Gimbal, Gremlin Prodigy', 'p');
  await T.resolve('Create two 1/1 colorless Thopter artifact creature tokens with flying.', g, 'p');
  await T.resolve('Create a Treasure token.', g, 'p');
  await T.resolve('Create a 0/0 red Gremlin artifact creature token. Put X +1/+1 counters on it, where X is the number of differently named artifact tokens you control.', g, 'p');
  await T.settle();
  const gr = T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Gremlin');
  assert.equal((gr.counters || {})['+1/+1'], 3); // Thopter, Treasure, Gremlin
});
