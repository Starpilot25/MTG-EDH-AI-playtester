// General damage prevention shields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('prevent the next 3 damage to target creature', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const a = T.put('Serra Angel', 'ai');
  await T.resolve('Prevent the next 3 damage that would be dealt to target creature you control this turn.', T.put('Grizzly Bears', 'ai'));
  const shield = (T.G.s.shields || []).find((s) => s.to && s.to.iid);
  assert.ok(shield, 'a shield on a creature');
  const victim = T.card(shield.to.iid);
  assert.equal(T.R.damageMods(4, T.put('Goblin Rabblemaster', 'p'), victim.controller, { real: true, victim }), 1);
});
test('prevent all damage ~ would deal this turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const b = T.put('Grizzly Bears', 'p');
  await T.resolve('Prevent all damage ~ would deal this turn.', b, 'p');
  assert.ok((T.G.s.shields || []).some((s) => s.from && s.from.iid === b.iid && s.n === Infinity));
  assert.equal(T.R.damageMods(5, b, 'ai', { real: true }), 0);
});
test('Circle of Protection: next damage from the chosen source to you is prevented once', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const g = T.put('Goblin Rabblemaster', 'ai');
  await T.resolve('The next time a red source of your choice would deal damage to you this turn, prevent that damage.', T.put('Island', 'p'), 'p');
  assert.equal(T.R.damageMods(3, g, 'p', { real: true }), 0);
  assert.equal(T.R.damageMods(3, g, 'p', { real: true }), 3);
});
test('prevent all combat damage that would be dealt to players this turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const g = T.put('Grizzly Bears', 'ai');
  await T.resolve('Prevent all combat damage that would be dealt to players this turn.', T.put('Island', 'p'), 'p');
  assert.equal(T.R.damageMods(2, g, 'p', { real: true, combat: true }), 0);
  assert.equal(T.R.damageMods(2, g, 'p', { real: true }), 2);
});
