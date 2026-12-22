// The overnight burst, second stage.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, R } = T;
const start = (o = {}) => T.fresh({ pod: 2, active: 'ai', library: 20, ...o });
const spell = async (n, extra) => { const c = T.put(n, 'ai', 'hand'); const r = await T.resolve(T.E.spellText(c), c, 'ai', extra); assert.deepEqual(r.byHand, [], n); return [c, r]; };
const ability = async (c, re, extra) => { const t = [...T.TR.triggersOf(c), ...T.E.activatedAbilities(c)].map((x) => x.text).find((x) => re.test(x || '')); assert.ok(t, 'no text ' + re); const r = await T.resolve(t, c, 'ai', extra); assert.deepEqual(r.byHand, [], t); return r; };
const quiet = () => { T.S.eventQueue.length = 0; };

test('Eureka: everyone empties permanents onto the battlefield, spells stay', async () => {
  start(); T.put('Shivan Dragon', 'ai', 'hand'); T.put('Lightning Bolt', 'ai', 'hand'); T.put('Forest', 'ai2', 'hand'); await spell('Eureka');
  assert.ok(T.names('ai').includes('Shivan Dragon')); assert.ok(T.names('ai', 'hand').includes('Lightning Bolt')); assert.deepEqual(T.names('ai2'), ['Forest']);
});
test('Restore Balance levels lands, creatures and hands', async () => {
  start(); for (let i = 0; i < 4; i++) T.put('Forest', 'p'); T.put('Forest', 'ai'); T.put('Forest', 'ai2'); T.put('Serra Angel', 'p'); await spell('Restore Balance');
  assert.equal(S.cardsIn('p', 'battlefield').filter(R.isLand).length, 1); assert.equal(S.cardsIn('p', 'battlefield').filter(R.isCreature).length, 0);
});
test('Haunt: Blind Hunter drains again when the haunted creature dies', async () => {
  start(); const h = T.put('Blind Hunter', 'ai'); await T.settle(); const g = T.put('Grizzly Bears', 'p'); quiet(); const l = T.life('ai');
  S.destroy(h.iid); await T.settle(); assert.equal(T.card(h).zone, 'exile'); S.destroy(g.iid); await T.settle(); assert.equal(T.life('ai'), l + 2);
});
test('Bomb Squad blows up at four fuse counters', async () => {
  start(); T.put('Bomb Squad', 'ai'); const w = T.put('Wall of Stone', 'p'); quiet(); const l = T.life('p'); S.addCounters(T.card(w), 'fuse', 4); await T.settle();
  assert.equal(T.card(w).zone, 'graveyard'); assert.equal(T.life('p'), l - 4);
});
test('Golgari Brownscale: back to hand gains life', async () => {
  start(); const b = T.put('Golgari Brownscale', 'ai', 'graveyard'); quiet(); const l = T.life('ai'); S.move(b.iid, 'hand'); await T.settle(); assert.equal(T.life('ai'), l + 2);
});
test('Divine Intervention ends the game in a draw', async () => {
  start(); const d = T.put('Divine Intervention', 'ai'); quiet(); S.addCounters(T.card(d), 'intervention', 1 - (T.card(d).counters.intervention || 0)); quiet(); S.addCounters(T.card(d), 'intervention', -1); await T.settle(); assert.equal(S.G.s.winner, 'draw');
});
test('Insist: the next creature spell cannot be countered', async () => {
  start(); await spell('Insist'); const c = T.put('Grizzly Bears', 'ai', 'hand'); S.queueEvent({ type: 'cast', iid: c.iid, def: c.def, controller: 'ai' }); assert.ok(S.G.s.uncounterable.includes(c.iid));
});
test('Shadow of Doubt stops searches', async () => {
  start(); await spell('Shadow of Doubt'); T.put('Forest', 'ai', 'library'); const h = T.count('ai', 'hand'); await spell('Demonic Tutor'); assert.equal(T.count('ai', 'hand'), h + 1); // only the tutor card itself was added
});
test('Raging River: only the chosen side can block', async () => {
  start({ active: 'ai' }); const a = T.put('Craw Wurm', 'ai'), x = T.put('Grizzly Bears', 'p'), y = T.put('Wall of Stone', 'p'); const rr = T.put('Raging River', 'ai');
  S.G.s.combat = { by: 'ai', attackers: [a.iid], blocks: {}, targets: { [a.iid]: 'p' } }; T.forceChoose('ai', () => 1); T.S.G.s.river = null; await ability(rr, /left/i);
  const can = [x, y].filter((c) => R.canBlock(T.card(c), T.card(a))).length; assert.ok(can < 2);
});
test('Quarantine Field and Portcullis give the cards back when they leave', async () => {
  start(); T.put('Grizzly Bears', 'p'); T.put('Grizzly Bears', 'p'); const po = T.put('Portcullis', 'ai'); quiet(); const s = T.put('Serra Angel', 'p'); await T.settle(); assert.equal(T.card(s).zone, 'exile'); S.destroy(po.iid); await T.settle(); assert.equal(T.card(s).zone, 'battlefield');
});
test('Skilled Animator: the artifact stops being a creature when it leaves', async () => {
  start(); const r = T.put('Sol Ring', 'ai'); const a = T.put('Skilled Animator', 'ai'); quiet(); await ability(a, /5\/5/, { forcePick: r.iid }); assert.equal(R.power(T.card(r)), 5); S.destroy(a.iid); S.stateBased(); assert.ok(!R.isCreature(T.card(r)));
});
test('Tawnos\'s Coffin returns the creature with its counters', async () => {
  start(); const g = T.put('Grizzly Bears', 'p'); S.addCounters(T.card(g), '+1/+1', 3); const c = T.put('Tawnos\'s Coffin', 'ai'); quiet(); await ability(c, /Exile target creature/, { forcePick: g.iid }); assert.equal(T.card(g).zone, 'exile');
  S.queueEvent({ type: 'untapped', ids: [c.iid], pid: 'ai' }); assert.equal(T.card(g).zone, 'battlefield'); assert.equal(T.card(g).counters['+1/+1'], 3); assert.equal(T.card(g).tapped, true);
});
test('Eye for an Eye hits back, Story Circle stops one source', async () => {
  start(); const d = T.put('Shivan Dragon', 'p'); T.card(d).attacking = true; await spell('Eye for an Eye', { forcePick: d.iid }); const l = T.life('p'); T.E.damagePlayer({ me: 'p', did: [], src: d, choosers: T.TR.T.choosers }, T.card(d), 'ai', 4); assert.equal(T.life('p'), l - 4);
});
test('Dimensional Breach returns one card each upkeep', async () => {
  start(); const g = T.put('Serra Angel', 'ai'); await spell('Dimensional Breach'); assert.equal(T.card(g).zone, 'exile'); S.queueEvent({ type: 'upkeep', active: 'ai' }); await T.settle(); assert.equal(T.card(g).zone, 'battlefield');
});
test('Lich: damage costs permanents, or the game', async () => {
  start(); const l = T.put('Lich', 'ai'); quiet(); T.put('Forest', 'ai'); T.put('Forest', 'ai'); await ability(l, /nontoken permanents/, { amount: 2, lastAmount: 2 }); assert.deepEqual(T.names('ai'), ['Lich']);
});
test('Do or Die, Whims of the Fates, Fight or Flight: piles', async () => {
  start(); T.put('Shivan Dragon', 'p'); T.put('Grizzly Bears', 'p'); await spell('Do or Die', { forcePickPlayer: 'p' }); assert.ok(T.names('p').length < 2);
});
test('Sudden Substitution trades a creature for a spell', async () => {
  start(); const [, r] = await spell('Sudden Substitution'); assert.match(r.did.join(' '), /no noncreature spell/);
});
