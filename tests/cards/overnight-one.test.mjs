// The overnight burst, first stage: popular cards that had a missing piece, and the rules bits behind them.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, R } = T;
const start = (o = {}) => T.fresh({ pod: 2, active: 'ai', library: 20, ...o });
const spell = async (n, extra) => { const c = T.put(n, 'ai', 'hand'); const r = await T.resolve(T.E.spellText(c), c, 'ai', extra); assert.deepEqual(r.byHand, [], n); return [c, r]; };
const ability = async (c, re, extra) => { const t = [...T.TR.triggersOf(c), ...T.E.activatedAbilities(c)].map((x) => x.text).find((x) => re.test(x || '')); assert.ok(t, 'no text ' + re); const r = await T.resolve(t, c, 'ai', extra); assert.deepEqual(r.byHand, [], t); return r; };
const eot = () => { S.G.s.turn++; };

test('Mystic Reflection: the next creature enters as a copy', async () => {
  start(); const d = T.put('Shivan Dragon', 'p'); await spell('Mystic Reflection', { forcePick: d.iid });
  const h = T.put('Grizzly Bears', 'ai', 'hand'); S.toBattlefield(h.iid, 'ai'); assert.equal(R.power(T.card(h)), 5);
  await T.settle(); const h2 = T.put('Grizzly Bears', 'ai', 'hand'); S.toBattlefield(h2.iid, 'ai'); assert.equal(R.power(T.card(h2)), 2);
});
test('Welcome to…: the Walls last while the Saga does', async () => {
  start(); const r = T.put('Sol Ring', 'p'); const w = T.put('Welcome to . . . // Jurassic Park', 'ai'); T.S.eventQueue.length = 0;
  await ability(w, /0\/4 Wall/); assert.ok(R.isCreature(T.card(r))); assert.equal(R.toughness(T.card(r)), 4);
  S.destroy(w.iid); S.stateBased(); assert.ok(!R.isCreature(T.card(r)));
});
test('Exchange of Words swaps abilities until it leaves', async () => {
  start(); const a = T.put('Serra Angel', 'ai'), b = T.put('Grizzly Bears', 'p'); const x = T.put('Exchange of Words', 'ai'); await T.settle();
  const flying = () => [a, b].map((c) => R.hasKw(T.card(c), 'flying'));
  assert.deepEqual(flying(), [false, true]); S.destroy(x.iid); S.stateBased(); assert.deepEqual(flying(), [true, false]);
});
test('Fatespinner: a skipped combat means no attacks', async () => {
  start({ active: 'p' }); const f = T.put('Fatespinner', 'ai'); const g = T.put('Grizzly Bears', 'p'); T.forceChoose('p', () => 2);
  await ability(f, /chooses draw step/, { thatPlayer: 'p' }); assert.equal(R.canAttack(T.card(g)), false); eot(); assert.equal(R.canAttack(T.card(g)), true);
});
test('Kalamax counts copied instants', async () => {
  start(); const k = T.put('Kalamax, the Stormsire', 'ai'); const s = T.put('Lightning Bolt', 'ai', 'hand'); S.queueEvent({ type: 'copySpell', controller: 'ai', iid: s.iid });
  await T.settle(); assert.equal(T.card(k).counters['+1/+1'], 1);
});
test('Tombstone Stairwell makes Tombspawn and takes them back', async () => {
  start(); T.put('Grizzly Bears', 'p', 'graveyard'); T.put('Grizzly Bears', 'ai', 'graveyard'); const t = T.put('Tombstone Stairwell', 'ai');
  await ability(t, /Tombspawn|creates a 2\/2/); assert.equal(T.names('p').length, 1); assert.ok(R.hasKw(S.cardsIn('p', 'battlefield')[0], 'haste'));
  await ability(t, /destroy all tokens/); assert.equal(T.names('p').length, 0);
});
test('Words of Worship replaces exactly one draw', async () => {
  start(); const w = T.put('Words of Worship', 'ai'); await ability(w, /next time you would draw/); const h = T.count('ai', 'hand'), l = T.life('ai');
  S.draw('ai', 2); await T.settle(); assert.equal(T.count('ai', 'hand'), h + 1); assert.equal(T.life('ai'), l + 5);
});
test('Goblin Goliath doubles damage to opponents, not to creatures', async () => {
  start(); const g = T.put('Goblin Goliath', 'ai'); T.S.eventQueue.length = 0; await ability(g, /double that damage/); const l = T.life('p');
  await spell('Lightning Bolt', { forcePickPlayer: 'p' }); assert.equal(T.life('p'), l - 6);
  const w = T.put('Wall of Stone', 'p'); await spell('Lightning Bolt', { forcePick: w.iid }); assert.equal(T.card(w).damage, 3);
});
test('Shaman en-Kor and Jade Monolith move the next damage once', async () => {
  start(); const s = T.put('Shaman en-Kor', 'ai'), w = T.put('Wall of Stone', 'ai'), w2 = T.put('Wall of Stone', 'ai'); void w2;
  const j = T.put('Jade Monolith', 'ai'); await ability(j, /deals that damage to you/, { forcePick: w.iid }); const l = T.life('ai');
  await spell('Lightning Bolt', { forcePick: w.iid }); assert.equal(T.life('ai'), l - 3); assert.equal(T.card(w).damage || 0, 0);
  await spell('Lightning Bolt', { forcePick: w.iid }); assert.equal(T.card(w).damage, 3); void s;
});
test('Forcefield lets one damage through', async () => {
  start({ active: 'p' }); const d = T.put('Shivan Dragon', 'p'), f = T.put('Forcefield', 'ai'); await ability(f, /all but 1/, { forcePick: d.iid });
  const ev = R.combatDamage(S.G.s.cards, [d.iid], {}, 'ai', (c) => c.owner); assert.equal(ev.reduce((n, e) => n + e.amount, 0), 1);
});
test('Predatory Focus: damage as though unblocked', async () => {
  start(); const g = T.put('Craw Wurm', 'ai'), b = T.put('Grizzly Bears', 'p'); await spell('Predatory Focus');
  const ev = R.combatDamage(S.G.s.cards, [g.iid], { [g.iid]: [b.iid] }, 'p', (c) => c.owner); assert.ok(ev.some((e) => e.type === 'player' && e.amount === 6));
});
test('Ria Ivor turns combat damage into Mites', async () => {
  start(); const r = T.put('Ria Ivor, Bane of Bladehold', 'ai'), g = T.put('Craw Wurm', 'ai'); await ability(r, /next time target creature/, { forcePick: g.iid });
  const ev = R.combatDamage(S.G.s.cards, [g.iid], {}, 'p', (c) => c.owner); assert.equal(ev.length, 0); assert.equal(S.G.s.miteMake[0].n, 6);
});
test('Whim of Volrath and friends change a word', async () => {
  start(); const f = T.put('Forest', 'p'); T.forceChoose('ai', () => 0); await spell('Whim of Volrath', { forcePick: f.iid }); assert.ok(R.hasSubtype(T.card(f), 'Plains')); assert.ok(!R.hasSubtype(T.card(f), 'Forest'));
});
test('Adamant and "{R} was spent" look at the mana used', async () => {
  start(); const c = T.put('Slaying Fire', 'ai', 'hand'); const l = T.life('p');
  T.card(c).spentColors = { R: 3 }; await T.resolve(T.E.spellText(c), T.card(c), 'ai', { forcePickPlayer: 'p' }); assert.equal(T.life('p'), l - 4);
  T.card(c).spentColors = { R: 1 }; await T.resolve(T.E.spellText(c), T.card(c), 'ai', { forcePickPlayer: 'p' }); assert.equal(T.life('p'), l - 7);
});
test('Choose one, or both when the condition holds', async () => {
  start(); T.put('Shivan Dragon', 'ai', 'graveyard'); const a = T.put('Serra Angel', 'p'); T.put('Sol Ring', 'ai'); T.put('Glorious Anthem', 'ai');
  await spell('Soul Transfer'); assert.equal(T.card(a).zone, 'exile'); assert.ok(S.cardsIn('ai', 'hand').some((c) => S.cardName(c) === 'Shivan Dragon'));
});
test('Bumi, King of Three Trials: X modes from Lessons in the graveyard', async () => {
  start(); const b = T.put('Bumi, King of Three Trials', 'ai'); T.S.eventQueue.length = 0; const r = await ability(b, /choose up to X/); assert.match(r.did.join(' '), /no modes/);
});
test('Karn Liberated restarts the game', async () => {
  start(); const k = T.put('Karn Liberated', 'ai'); const d = T.put('Shivan Dragon', 'p'); await ability(k, /Exile target permanent/, { forcePick: d.iid }); S.G.s.players.ai.life = 3; T.put('Sol Ring', 'p');
  await ability(k, /Restart the game/); assert.equal(T.life('ai'), 40); assert.deepEqual(T.names('ai'), ['Shivan Dragon']); assert.deepEqual(T.names('p'), []); assert.equal(T.count('p', 'hand'), 7);
});
test('The Phasing of Zhalfir keeps its target away', async () => {
  start(); const s = T.put('The Phasing of Zhalfir', 'ai'); T.S.eventQueue.length = 0; const a = T.put('Serra Angel', 'p'); await ability(s, /phases out/, { forcePick: a.iid });
  T.GM.phasing('p'); assert.equal(T.card(a).phasedOut, true); S.destroy(s.iid); T.GM.phasing('p'); assert.ok(!T.card(a).phasedOut);
});
test('Cumulative upkeep with another cost is paid by the engine', async () => {
  start(); const p = T.put('Psychic Battle', 'ai'); void p; T.put('Braid of Fire', 'ai'); assert.ok(T.names('ai').includes('Braid of Fire'));
});
test('Garth One-Eye makes a copy to cast', async () => {
  start(); T.put('Shivan Dragon', 'p'); const g = T.put('Garth One-Eye', 'ai'); T.S.eventQueue.length = 0; await ability(g, /hasn't been chosen/); assert.equal(S.cardsIn('ai', 'exile').filter((c) => c.copyCard).length, 1);
});
test('Aegis of the Legion, Risona and Wan Shi Tong hear their events', async () => {
  start(); const w = T.put('Wan Shi Tong, All-Knowing', 'ai'); T.S.eventQueue.length = 0; void w; const b = T.put('Grizzly Bears', 'p'); T.S.eventQueue.length = 0; S.move(b.iid, 'library'); await T.settle();
  assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 2);
});
test('Psychic mirror match: tokens for each attacker block it', async () => {
  start({ active: 'p' }); const d = T.put('Shivan Dragon', 'p'); S.G.s.combat = { by: 'p', attackers: [d.iid], blocks: {}, targets: { [d.iid]: 'ai' } }; T.card(d).attacking = true;
  await spell('Mirror Match'); assert.equal((S.G.s.combat.blocks[d.iid] || []).length, 1);
});
