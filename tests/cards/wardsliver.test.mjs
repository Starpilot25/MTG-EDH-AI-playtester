// "All Slivers have protection from the chosen color."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Ward Sliver gives every Sliver protection from the chosen color', async () => {
  T.fresh({ active: 'p' });
  T.forceChoose('p', (req) => req.options.findIndex((o) => /red/i.test(o.label)));
  const mine = T.put('Muscle Sliver', 'p');
  const theirs = T.put('Muscle Sliver', 'ai');
  const bear = T.put('Grizzly Bears', 'p');
  const w = T.put('Ward Sliver', 'p', 'hand');
  await T.castFree('p', w);
  const bolt = T.put('Lightning Bolt', 'ai', 'hand');
  for (const c of [T.S.card(w.iid), mine, theirs]) assert.equal(T.R.isProtectedFrom(c, bolt), true, T.S.cardName(c));
  assert.equal(T.R.isProtectedFrom(bear, bolt), false);
  assert.equal(T.R.isProtectedFrom(mine, T.put('Giant Growth', 'ai', 'hand')), false);
});
