// Sliver lords that give abilities in quotes
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Harmonic Sliver: every Sliver, on either side, gets its enters trigger', async () => {
  T.fresh({ active: 'p' });
  T.put('Harmonic Sliver', 'ai');
  await T.settle();
  const ring = T.put('Sol Ring', 'ai');
  const m = T.put('Muscle Sliver', 'p', 'hand');
  await T.castFree('p', m);
  assert.equal(T.S.card(ring.iid).zone, 'graveyard');
  const bear = T.put('Grizzly Bears', 'p');
  assert.doesNotMatch(T.R.oracle(bear), /destroy target/);
});

test('Sliver creatures you control have an activated ability (Scuttling Sliver)', () => {
  T.fresh({ active: 'p' });
  T.put('Scuttling Sliver', 'p');
  const mine = T.put('Muscle Sliver', 'p');
  const theirs = T.put('Muscle Sliver', 'ai');
  assert.match(T.R.oracle(mine), /\{2\}: Untap ~/);
  assert.doesNotMatch(T.R.oracle(theirs), /Untap/);
});
