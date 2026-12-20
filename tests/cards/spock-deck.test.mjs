// Cards from a Commander Spock list
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Glistening Dawn makes two Incubators', async () => {
  T.fresh({ active: 'p' });
  for (const n of ['Mountain', 'Island', 'Plains']) T.put(n, 'p');
  await T.castFree('p', T.put('Glistening Dawn', 'p', 'hand'));
  await T.settle(10);
  const inc = T.S.cardsIn('p', 'battlefield').filter((c) => T.S.cardName(c) === 'Incubator');
  assert.equal(inc.length, 2);
  const lands = T.S.cardsIn('p', 'battlefield').filter((c) => /Land/.test(T.R.typeLine(c))).length;
  assert.ok(inc.every((c) => (c.counters || {})['+1/+1'] === lands));
});

test('Panharmonicon doubles Commander Spock\'s enters trigger', async () => {
  T.fresh({ active: 'p' });
  for (const n of ['Mountain', 'Island', 'Command Tower', 'Plains']) T.put(n, 'p');
  T.put('Panharmonicon', 'p');
  T.put('Forest', 'p', 'library'); T.put('Swamp', 'p', 'library');
  T.logMark();
  await T.castFree('p', T.put('Commander Spock', 'p', 'hand'));
  await T.settle(10);
  assert.equal(T.logs().filter((l) => /Commander Spock triggers/.test(l)).length, 2);
});

test('Ghost of Illyria exiles your permanent and brings it back at the end step', async () => {
  T.fresh({ active: 'p' });
  const r = T.put('Sol Ring', 'p');
  const g = T.put('Ghost of Illyria', 'p');
  await T.resolve("Exile up to one other target nonland permanent you control. Return that card to the battlefield under its owner's control at the beginning of the next end step.", g, 'p', { forcePick: r.iid });
  assert.equal(T.S.card(r.iid).zone, 'exile');
  await T.GM.endStepThings('p');
  await T.settle();
  assert.equal(T.S.card(r.iid).zone, 'battlefield');
});
