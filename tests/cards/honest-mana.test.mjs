// Mana sources make what their text allows right now, and pay what it asks.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const { S, R } = T;
T.loadPool();
const start = () => T.fresh({ active: 'ai', library: 12 });
const mana = (c) => R.manaAbility(T.card(c));
const put = (n, ...a) => T.put(n, 'ai', ...a);

test('Mox Opal needs metalcraft, Mox Amber needs a legend', () => {
  start();
  const o = put('Mox Opal'), a = put('Mox Amber');
  assert.equal(mana(o), null);
  assert.equal(mana(a), null);
  put('Mind Stone');
  put('Isamaru, Hound of Konda');
  assert.equal(mana(o).colors.length, 5);
  assert.deepEqual(mana(a).colors, ['W']);
});

test('lands with a paid second ability give colorless for free and colors for {1}', () => {
  start();
  const h = put('Study Hall');
  assert.deepEqual(mana(h).colors, ['C']);
  assert.equal(mana(h).filterAlt.activation, 1);
  for (const n of ['Phyrexian Tower', 'Three Tree City', 'Holdout Settlement', 'Cascading Cataracts']) assert.deepEqual(mana(put(n)).colors, ['C'], n);
  const p = put('Prophetic Prism');
  assert.equal(mana(p).activation, 1);
});

test('two-basic checks: Nimbus Maze', () => {
  start();
  const m = put('Nimbus Maze');
  assert.deepEqual(mana(m).colors, ['C']);
  put('Plains');
  assert.deepEqual([...mana(m).colors].sort(), ['C', 'U']);
});

test('ordinary sources are unchanged', () => {
  start();
  assert.deepEqual(mana(put('Sol Ring')), { ...mana(put('Sol Ring')), colors: ['C'], amount: 2 });
  assert.equal(mana(put('Forbidden Orchard')).colors.length, 5);
  assert.equal(mana(put('Dimir Signet')).activation, 1);
  for (let i = 0; i < 4; i++) put('Swamp');
  assert.equal(mana(put('Cabal Coffers')).amount, 2);
  assert.ok(mana(put('City of Brass')).colors.length === 5);
});

test('Study Hall scries when its colored mana casts your commander', async () => {
  start();
  put('Study Hall'); put('Island');
  for (let i = 0; i < 3; i++) put('Plains');
  const k = T.card(put('Talrand, Sky Summoner', 'command'));
  k.isCommander = true;
  const l0 = S.G.s.log.length;
  await T.C.castSpell('ai', k.iid, T.C.castOptions('ai', k)[0], T.env('ai'));
  await T.settle();
  assert.match(T.logs(l0).join('\n'), /Study Hall: scry 1/);
});
