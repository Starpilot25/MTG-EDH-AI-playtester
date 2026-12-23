// Boast (attacked this turn, once each turn), power-up and exhaust (once ever).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, E, R } = T;
T.loadPool();
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai', library: 12 }); G().step = 'main1'; for (const l of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) for (let i = 0; i < 6; i++) T.put(l, 'ai'); };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const use = async (c, k = 0) => { const a = E.activatedAbilities(c)[k]; const r = await T.withTimeout(C.activateAbility('ai', c, a, T.env('ai'))); await T.settle(); return r !== false && r !== undefined ? true : false; };
const tokens = () => S.cardsIn('ai', 'battlefield').filter((c) => c.token).length;
test('boast needs an attack and works once a turn, twice with Birgi', async () => {
  main(); const u = put('Usher of the Fallen'); await use(u); assert.equal(tokens(), 0);
  u.attackedTurn = G().turn; await use(u); assert.equal(tokens(), 1); await use(u); assert.equal(tokens(), 1);
  put('Birgi, God of Storytelling // Harnfel, Horn of Bounty'); G().turn++; u.attackedTurn = G().turn; for (let i = 0; i < 3; i++) await use(u); assert.equal(tokens(), 3);
});
test('power-up: once ever, cheaper the turn it enters', async () => {
  main(); const q = put('Quicksilver, Brash Blur'); q.enteredTurn = G().turn; const now = E.activatedAbilities(q)[0].mana; q.enteredTurn = 0; assert.equal(E.activatedAbilities(q)[0].mana, '{4}{R}'); assert.notEqual(now, '{4}{R}');
  await use(q); assert.equal(q.counters['+1/+1'], 1); G().turn += 2; await use(q); assert.equal(q.counters['+1/+1'], 1);
  put('Wonder Man, Hollywood Hero'); await use(q); assert.equal(q.counters['+1/+1'], 2); await use(q); assert.equal(q.counters['+1/+1'], 2);
});
test('exhaust: Elvish Refueler lets one be used again', async () => {
  main(); const r = put('Elvish Refueler'); await use(r); assert.equal(r.counters['+1/+1'], 1); await use(r); assert.equal(r.counters['+1/+1'], 1); G().ts.ai.exhausted = false; G().turn += 2; await use(r); assert.equal(r.counters['+1/+1'], 2);
});
