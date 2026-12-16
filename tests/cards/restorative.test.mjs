// Restorative Technique: the targeted player gains the life and searches their own library
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const TEXT = 'Target player gains 2 life, then searches their library for a basic land card, puts it onto the battlefield tapped, then shuffles.';
for (const who of ['p', 'ai']) {
  test(`Restorative Technique on ${who === 'p' ? 'yourself' : 'an opponent'}`, async () => {
    T.fresh({ active: 'p' });
    for (const pid of ['p', 'ai']) { T.put('Forest', pid, 'library'); T.put('Island', pid, 'library'); }
    const src = T.put('Restorative Technique', 'p', 'hand');
    const before = T.life(who);
    await T.resolve(TEXT, src, 'p', { forcePickPlayer: who });
    assert.equal(T.life(who), before + 2);
    const lands = T.S.cardsIn(who, 'battlefield').filter((c) => /Forest|Island/.test(T.S.cardName(c)));
    assert.equal(lands.length, 1);
    assert.ok(lands[0].tapped);
    const other = who === 'p' ? 'ai' : 'p';
    assert.equal(T.S.cardsIn(other, 'battlefield').filter((c) => /Forest|Island/.test(T.S.cardName(c))).length, 0);
  });
}
