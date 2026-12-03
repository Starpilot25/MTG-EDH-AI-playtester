import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
test('kit loads cards and resolves a simple effect', async () => {
  T.fresh({ library: 5 });
  const src = T.put('Grizzly Bears', 'ai');
  const r = await T.resolve('Draw two cards.', src);
  assert.equal(T.count('ai', 'hand'), 2);
  assert.deepEqual(r.byHand, []);
});
