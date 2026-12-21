// "Untap up to N lands" (Cloud of Faeries, Peregrine Drake, Frantic Search, Snap…)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Cloud of Faeries untaps two of your lands', async () => {
  T.fresh({ active: 'p' });
  const c = T.put('Cloud of Faeries', 'p');
  await T.settle(); // (its own enters trigger, with nothing tapped yet)
  const ls = ['Island', 'Island', 'Plains'].map((n) => { const x = T.put(n, 'p'); x.tapped = true; return x; });
  const theirs = T.put('Swamp', 'ai'); theirs.tapped = true;
  await T.resolve('Untap up to two lands.', c, 'p');
  assert.equal(ls.filter((l) => !l.tapped).length, 2);
  assert.equal(theirs.tapped, true);
});

test('Peregrine Drake untaps all of them when you have fewer than five tapped', async () => {
  T.fresh({ active: 'p' });
  const ls = ['Island', 'Island', 'Plains'].map((n) => { const c = T.put(n, 'p'); c.tapped = true; return c; });
  await T.resolve('Untap up to five lands.', T.put('Peregrine Drake', 'p'), 'p');
  assert.ok(ls.every((l) => !l.tapped));
});

test('Finale of Revelation: untap and the rest of the sentence', async () => {
  T.fresh({ active: 'p' });
  const l = T.put('Island', 'p'); l.tapped = true;
  const r = await T.resolve('Untap up to five lands, and you have no maximum hand size for the rest of the game.', T.put('Finale of Revelation', 'p', 'hand'), 'p');
  assert.equal(l.tapped, false);
  assert.ok(r.did.some((d) => /no maximum hand size/.test(d)));
});
