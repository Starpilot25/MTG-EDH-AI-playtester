// "A and B spells you cast cost {1} less"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import { costDelta } from '../../public/js/statics.js';

test('Cid, Freeflier Pilot discounts Equipment and Vehicle spells', () => {
  T.fresh({ active: 'p' });
  T.put('Cid, Freeflier Pilot', 'p');
  const van = T.put("Cultivator's Caravan", 'p', 'hand');
  const sword = T.put('Bonesplitter', 'p', 'hand');
  const ring = T.put('Sol Ring', 'p', 'hand');
  assert.equal(costDelta('p', van, 'hand'), -1);
  assert.equal(costDelta('p', sword, 'hand'), -1);
  assert.equal(costDelta('p', ring, 'hand'), 0);
});
