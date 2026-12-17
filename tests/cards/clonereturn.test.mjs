// A clone returned to the battlefield by an effect chooses what to copy before state-based actions see it as 0/0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Temporal Tribulation on Colossal Clone Master: it comes back as a copy, not a dead 0/0', async () => {
  T.fresh({ active: 'p' });
  for (const n of ['Mountain', 'Island', 'Command Tower']) T.put(n, 'p');
  const sp = T.put('Commander Spock', 'p');
  T.put('Colossal Dreadmaw', 'ai');
  const cc = T.put('Colossal Clone Master', 'p', 'hand');
  T.forceChoose('p', () => 0);
  await T.castFree('p', cc);
  await T.settle(10);
  const tt = T.put('Temporal Tribulation', 'p', 'hand');
  await T.resolve("Exile two target permanents you control. Return those cards to the battlefield under their owner's control at the beginning of the next end step.", tt, 'p', { forcePick: cc.iid });
  assert.equal(T.S.card(cc.iid).zone, 'exile');
  await T.GM.endStepThings('p');
  await T.settle(10);
  const c = T.S.card(cc.iid);
  assert.equal(c.zone, 'battlefield');
  assert.equal(T.R.toughness(c), 3); // differently named lands
  assert.equal(T.S.card(sp.iid).zone, 'battlefield');
});
