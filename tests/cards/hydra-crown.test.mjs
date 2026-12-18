// Vastwood Hydra, Hylda's Crown of Winter
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Vastwood Hydra passes on the counters it died with', async () => {
  T.fresh({ active: 'p' });
  const h = T.put('Vastwood Hydra', 'p');
  T.S.addCounters(h, '+1/+1', 4);
  const b = T.put('Grizzly Bears', 'p');
  T.S.sacrifice(h.iid);
  await T.settle(10);
  assert.equal((b.counters || {})['+1/+1'], 4);
});

test("Hylda's Crown of Winter costs {1} less on your turn", () => {
  T.fresh({ active: 'p' });
  const c = T.put("Hylda's Crown of Winter", 'p');
  const ab = () => T.E.activatedAbilities(c).find((a) => /Tap target creature/.test(a.text));
  assert.equal(ab().mana, '');
  assert.equal(ab().text, 'Tap target creature.');
  T.G.s.active = 'ai';
  assert.equal(ab().mana, '{1}');
});
