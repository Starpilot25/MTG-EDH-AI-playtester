// Board-wide "have base power and toughness" statics
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Kudo: every other creature, on both sides, is a 2/2 Bear', () => {
  T.fresh({});
  const k = T.put('Kudo, King Among Bears', 'p');
  const mine = T.put('Serra Angel', 'p');
  const theirs = T.put('Colossal Dreadmaw', 'ai');
  for (const c of [mine, theirs]) {
    assert.equal(T.R.power(c), 2);
    assert.equal(T.R.toughness(c), 2);
    assert.match(T.R.typeLine(c), /\bBear\b/);
  }
  assert.equal(T.R.power(k), 2);
  T.S.addCounters(theirs, '+1/+1', 1);
  assert.equal(T.R.power(theirs), 3); // counters still apply on top
});

test('Graaz and Harmonious Archon', () => {
  T.fresh({});
  T.put('Graaz, Unstoppable Juggernaut', 'p');
  const mine = T.put('Serra Angel', 'p');
  const theirs = T.put('Colossal Dreadmaw', 'ai');
  assert.equal(T.R.power(mine), 5);
  assert.equal(T.R.toughness(mine), 3);
  assert.match(T.R.typeLine(mine), /Juggernaut/);
  assert.equal(T.R.power(theirs), 6); // only your creatures
  T.fresh({});
  const arch = T.put('Harmonious Archon', 'ai');
  const bear = T.put('Grizzly Bears', 'p');
  assert.equal(T.R.power(bear), 3);
  assert.equal(T.R.power(arch), 4); // an Archon itself is unaffected
});
