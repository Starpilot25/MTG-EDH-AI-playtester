// "Search your library for a Forest card and a Plains card"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Krosan Verge fetches one Forest and one Plains, tapped', async () => {
  T.fresh({ active: 'p' });
  const v = T.put('Krosan Verge', 'p');
  for (const n of ['Island', 'Plains', 'Forest']) T.put(n, 'p', 'library');
  await T.resolve('Search your library for a Forest card and a Plains card, put them onto the battlefield tapped, then shuffle.', v, 'p');
  const got = T.S.cardsIn('p', 'battlefield').filter((c) => c.iid !== v.iid);
  assert.deepEqual(got.map((c) => T.S.cardName(c)).sort(), ['Forest', 'Plains']);
  assert.ok(got.every((c) => c.tapped));
});
