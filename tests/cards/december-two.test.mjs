// The second December burst: popular cards that had a missing piece.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, R } = T;
const start = (o = {}) => T.fresh({ pod: 2, active: 'ai', library: 20, ...o });
const spell = async (n, extra) => { const c = T.put(n, 'ai', 'hand'); const r = await T.resolve(T.E.spellText(c), c, 'ai', extra); assert.deepEqual(r.byHand, [], n); return [c, r]; };
const ability = async (c, re, extra) => { const t = [...T.TR.triggersOf(c), ...T.E.activatedAbilities(c)].map((x) => x.text).find((x) => re.test(x || '')); assert.ok(t, 'no text ' + re); const r = await T.resolve(t, c, 'ai', extra); assert.deepEqual(r.byHand, [], t); return r; };

test('Wave of Vitriol, Divine Reckoning-style board wipes', async () => {
  start(); for (const x of ['Sol Ring', 'Glorious Anthem', 'Forest', 'Command Tower']) T.put(x, 'p'); await spell('Wave of Vitriol');
  assert.ok(T.names('p').includes('Forest')); assert.ok(!T.names('p').includes('Sol Ring')); assert.ok(!T.names('p').includes('Command Tower'));
});
test('Oath of Druids only helps the player with fewer creatures', async () => {
  start(); T.put('Shivan Dragon', 'p', 'library'); const o = T.put('Oath of Druids', 'ai'); T.put('Grizzly Bears', 'ai');
  T.forceChoose('p', () => 0); await ability(o, /chooses target player/, { thatPlayer: 'p' });
});
test('Hypergenesis empties hands onto the battlefield', async () => {
  start(); T.put('Shivan Dragon', 'ai', 'hand'); T.put('Serra Angel', 'ai', 'hand'); T.put('Forest', 'ai2', 'hand'); await spell('Hypergenesis');
  assert.ok(T.names('ai').includes('Shivan Dragon') && T.names('ai').includes('Serra Angel') && T.names('ai2').includes('Forest'));
});
test('Arbiter of Knollridge raises everyone to the highest life total', async () => {
  start(); S.G.s.players.p.life = 12; S.G.s.players.ai2.life = 55; T.put('Arbiter of Knollridge', 'ai'); await T.settle();
  assert.deepEqual([T.life('p'), T.life('ai'), T.life('ai2')], [55, 55, 55]);
});
test('Morality Shift swaps the graveyard and library', async () => {
  start(); for (let i = 0; i < 3; i++) T.put('Forest', 'ai', 'graveyard'); await spell('Morality Shift'); assert.equal(T.count('ai', 'library'), 3); assert.equal(T.count('ai', 'graveyard'), 20);
});
test('Nomads en-Kor: combat damage goes to the other creature', async () => {
  start(); const nk = T.put('Nomads en-Kor', 'ai'), w = T.put('Palace Guard', 'ai'), a = T.put('Grizzly Bears', 'p');
  await ability(nk, /next 1 damage/, { forcePick: w.iid });
  const ev = R.combatDamage(S.G.s.cards, [a.iid], { [a.iid]: [nk.iid] }, 'ai', (c) => c.owner);
  assert.equal(ev.filter((e) => e.to === w.iid).reduce((n, e) => n + e.amount, 0), 1);
});
test('Kellan levels up only in order', async () => {
  start(); const k = T.put('Kellan, Planar Trailblazer', 'ai');
  await ability(k, /is a Detective/); assert.ok(!R.hasKw(T.card(k), 'double strike'));
  await ability(k, /is a Scout/); assert.ok(R.hasSubtype(T.card(k), 'Detective')); await ability(k, /is a Detective/); assert.ok(R.hasKw(T.card(k), 'double strike')); assert.equal(R.power(T.card(k)), 3);
});
test('The Master, Transcendent takes only a milled creature', async () => {
  start(); const m = T.put('The Master, Transcendent', 'ai'); await T.settle(); const old = T.put('Shivan Dragon', 'p', 'graveyard');
  await ability(m, /milled this turn/); assert.equal(T.card(old).zone, 'graveyard');
  const d = T.put('Serra Angel', 'p', 'library'); S.move(d.iid, 'graveyard'); await ability(m, /milled this turn/); assert.equal(T.card(d).controller, 'ai'); assert.equal(R.power(T.card(d)), 3);
});
test('Bumi: only lands can attack in the extra combat', async () => {
  start(); const b = T.put('Bumi, Unleashed', 'ai'); T.S.eventQueue.length = 0; const bear = T.put('Grizzly Bears', 'ai'); S.G.s.combatNo = { ai: 1 };
  await ability(b, /untap all lands/); assert.equal(R.canAttack(bear), true); S.G.s.combatNo.ai = 2; assert.equal(R.canAttack(bear), false);
});
test('Ral Zarek: skipped turns', async () => {
  start(); const r = T.put('Ral Zarek, Guest Lecturer', 'ai'); const rnd = Math.random; Math.random = () => 0.1; try { await ability(r, /Flip five coins/); } finally { Math.random = rnd; }
  assert.equal(Object.values(S.G.s.skipTurns)[0], 5);
});
test('Suspend Aggression lets each owner play their card', async () => {
  start(); const t = T.put('Serra Angel', 'p'); await spell('Suspend Aggression', { forcePick: t.iid }); assert.equal(T.card(t).zone, 'exile'); assert.equal(T.card(t).mayPlay, 'p');
});
test('Highcliff Felidar destroys the strongest creature of each opponent', async () => {
  start(); T.put('Shivan Dragon', 'p'); T.put('Grizzly Bears', 'p'); T.put('Serra Angel', 'ai2'); T.put('Highcliff Felidar', 'ai'); await T.settle();
  assert.deepEqual(T.names('p'), ['Grizzly Bears']); assert.deepEqual(T.names('ai2'), []);
});
test('Clash results are used', async () => {
  start(); T.put('Shivan Dragon', 'ai', 'library'); const h = T.put('Serra Angel', 'p'); const g = T.put('Captivating Glance', 'ai'); g.attachedTo = h.iid; T.S.eventQueue.length = 0;
  await ability(g, /clash/); assert.equal(T.card(h).controller, 'ai');
});
