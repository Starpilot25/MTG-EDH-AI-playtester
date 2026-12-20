// Ensign Pavel Chekov
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Ensign Pavel Chekov exiles X from each opponent and lets you play a chosen land', async () => {
  T.fresh({ active: 'p' });
  for (const n of ['Forest', 'Island', 'Command Tower']) T.put(n, 'p'); // X = 3
  for (const n of ['Swamp', 'Lightning Bolt', 'Grizzly Bears', 'Mountain', 'Plains', 'Shock', 'Opt', 'Ponder', 'Brainstorm', 'Forest']) T.put(n, 'ai', 'library');
  const x = new Set(T.S.cardsIn('p', 'battlefield').filter((c) => /Land/.test(T.R.typeLine(c))).map((c) => T.S.cardName(c))).size;
  T.put('Ensign Pavel Chekov', 'p'); // its enters trigger
  await T.settle(10);
  const ex = T.S.cardsIn('ai', 'exile');
  assert.equal(ex.length, x);
  const playable = ex.filter((c) => c.mayPlay === 'p');
  assert.equal(playable.length, 1);
  assert.match(T.R.typeLine(playable[0]), /Land/);
});
