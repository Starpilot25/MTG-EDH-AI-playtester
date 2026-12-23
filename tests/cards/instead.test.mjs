// "If … would …, … instead", "Prevent all …", "Double all …": replacement effects read from the card's own line
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import * as Q from '../../public/js/replace.js';
const { S, C, E, R } = T;
const card = T.card;
const main = (active = 'ai') => { T.fresh({ active, library: 40 }); S.G.s.step = 'main1'; };
const say = (text, pid = 'ai', src = 'Sol Ring') => T.resolve(text, T.put(src, pid), pid);
const tokens = (pid = 'ai') => S.cardsIn(pid, 'battlefield').filter((c) => c.token).map((c) => S.cardName(c)).sort();

test('tokens: Mondrak doubles, Ojer Taq triples creatures only, Queen Allenal and Peregrin Took add one', async () => {
  for (const [name, text, want] of [
    ['Mondrak, Glory Dominus', 'Create two 1/1 white Soldier creature tokens.', ['Soldier', 'Soldier', 'Soldier', 'Soldier']],
    ['Ojer Taq, Deepest Foundation', 'Create a 1/1 white Soldier creature token.', ['Soldier', 'Soldier', 'Soldier']],
    ['Ojer Taq, Deepest Foundation', 'Create a Treasure token.', ['Treasure']],
    ['Queen Allenal of Ruadach', 'Create a 2/2 green Bear creature token.', ['Bear', 'Soldier']],
    ['Peregrin Took', 'Create a Treasure token.', ['Food', 'Treasure']],
    ['Draconic Visitor', 'Create a Treasure token.', ['Dragon']],
  ]) { main(); T.put(name, 'ai'); await say(text); await T.settle(); assert.deepEqual(tokens(), want, `${name}: ${text}`); }
});

test('Jinnie Fay: the AI turns a Clue into a creature, and keeps a bigger token', async () => {
  main(); T.put("Jinnie Fay, Jetmir's Second", 'ai');
  await say('Create a Clue token.');
  assert.ok(['Cat', 'Dog'].includes(tokens()[0]), tokens().join());
  main(); T.put("Jinnie Fay, Jetmir's Second", 'ai');
  await say('Create a 5/5 red Dragon creature token with flying.');
  assert.deepEqual(tokens(), ['Dragon']);
});

test('damage: Torbran, Furnace of Rath, Fiendish Duo, Solphim and Obosh', async () => {
  const hit = async (name, src, pid = 'ai') => { main(); T.put(name, 'ai'); const foe = pid === 'ai' ? 'p' : 'ai', l = T.life(foe); await T.resolve('~ deals 3 damage to target opponent.', T.put(src, pid, src === 'Shock' ? 'hand' : 'battlefield'), pid); return l - T.life(foe); };
  assert.equal(await hit('Torbran, Thane of Red Fell', 'Shock'), 5);
  assert.equal(await hit('Torbran, Thane of Red Fell', 'Prodigal Sorcerer'), 3);
  assert.equal(await hit('Furnace of Rath', 'Shock', 'p'), 6);
  assert.equal(await hit('Fiendish Duo', 'Prodigal Sorcerer'), 6);
  assert.equal(await hit('Solphim, Mayhem Dominus', 'Prodigal Sorcerer'), 6);
  assert.equal(await hit('Obosh, the Preypiercer', 'Prodigal Sorcerer'), 6); // mana value 3
  main(); T.put('Solphim, Mayhem Dominus', 'ai');
  assert.equal(R.damageMods(3, card(T.put('Hill Giant', 'ai')), 'p', { combat: true }), 3); // not combat damage
});

test('prevention: Iroas for attackers only, Fog Bank both ways, Hyperion all but one, Phytohydra grows', async () => {
  main(); T.put('Iroas, God of Victory', 'ai');
  const a = card(T.put('Grizzly Bears', 'ai')), b = card(T.put('Hill Giant', 'p'));
  assert.equal(R.damageMods(3, b, 'ai', { combat: true, victim: a }), 3);
  a.attacking = true;
  assert.equal(R.damageMods(3, b, 'ai', { combat: true, victim: a }), 0);
  const f = card(T.put('Fog Bank', 'ai'));
  assert.equal(R.damageMods(3, b, 'ai', { combat: true, victim: f }), 0); assert.equal(R.damageMods(3, f, 'p', { combat: true }), 0);
  main(); T.put('Hyperion, Supreme Hero', 'ai');
  assert.equal(R.damageMods(5, card(T.put('Hill Giant', 'p')), 'ai', { combat: true }), 1);
  main(); const y = card(T.put('Phytohydra', 'ai'));
  E.damagePermanent({ me: 'p', did: [] }, card(T.put('Prodigal Sorcerer', 'p')), y, 3);
  assert.equal(y.damage || 0, 0); assert.equal(y.counters['+1/+1'], 3);
});

test('Pariah takes your damage; Worship keeps you at 1; Purity turns it into life', async () => {
  main(); const g = card(T.put('Ghalta, Primal Hunger', 'ai')); card(T.put('Pariah', 'ai')).attachedTo = g.iid;
  let l = T.life('ai');
  await T.resolve('~ deals 3 damage to target opponent.', T.put('Prodigal Sorcerer', 'p'), 'p');
  assert.equal(T.life('ai'), l); assert.equal(g.damage, 3);
  main(); T.put('Worship', 'ai'); T.put('Hill Giant', 'ai'); S.G.s.players.ai.life = 5;
  await T.resolve('~ deals 9 damage to target opponent.', T.put('Prodigal Sorcerer', 'p'), 'p');
  assert.equal(T.life('ai'), 1);
  main(); T.put('Purity', 'ai'); l = T.life('ai');
  await T.resolve('~ deals 3 damage to target opponent.', T.put('Prodigal Sorcerer', 'p'), 'p'); await T.settle();
  assert.equal(T.life('ai'), l + 3);
});

test('life: Tainted Remedy, Sulfuric Vortex, Bloodletter only on your turn', async () => {
  main(); T.put('Tainted Remedy', 'ai'); let l = T.life('p'); S.changeLife('p', 4); assert.equal(T.life('p'), l - 4);
  main(); T.put('Sulfuric Vortex', 'ai'); l = T.life('ai'); S.changeLife('ai', 4); assert.equal(T.life('ai'), l);
  main('ai'); T.put('Bloodletter of Aclazotz', 'ai'); l = T.life('p'); S.changeLife('p', -3); assert.equal(T.life('p'), l - 6);
  main('p'); T.put('Bloodletter of Aclazotz', 'ai'); l = T.life('p'); S.changeLife('p', -3); assert.equal(T.life('p'), l - 3);
});

test('counters: only the kinds and permanents the card names', () => {
  const put = (name, on, kind = '+1/+1', pid = 'ai') => { main(); T.put(name, 'ai'); const c = card(T.put(on, pid)); S.addCounters(c, kind, 2, { by: pid }); return (c.counters || {})[kind] || 0; };
  assert.equal(put('Branching Evolution', 'Hill Giant'), 4);
  assert.equal(put('Mauhúr, Uruk-hai Captain', 'Raging Goblin'), 3);
  assert.equal(put('Mauhúr, Uruk-hai Captain', 'Hill Giant'), 2);
  assert.equal(put('Primal Vigor', 'Hill Giant', '+1/+1', 'p'), 4);
  assert.equal(put('Vorinclex, Monstrous Raider', 'Hill Giant', '+1/+1', 'p'), 1);
  assert.equal(put('Vizier of Remedies', 'Ghalta, Primal Hunger', '-1/-1'), 1);
  assert.equal(put('Loading Zone', 'Hill Giant', '+1/+1', 'p'), 2);
});

test('dying: Kalitas makes a Zombie, Blightsteel shuffles away, Dryad Militant exiles spells, no dies triggers under exile', async () => {
  main(); T.put('Kalitas, Traitor of Ghet', 'ai'); T.put('Blood Artist', 'p');
  const g = T.put('Hill Giant', 'p'), l = T.life('ai'); S.destroy(g.iid); await T.settle();
  assert.equal(card(g).zone, 'exile'); assert.deepEqual(tokens(), ['Zombie']); assert.equal(T.life('ai'), l);
  main(); const b = T.put('Blightsteel Colossus', 'ai', 'hand'); S.move(b.iid, 'graveyard');
  assert.equal(card(b).zone, 'library');
  main(); T.put('Dryad Militant', 'p'); const x = T.put('Shock', 'ai', 'hand'), y = T.put('Hill Giant', 'ai', 'hand'); S.move(x.iid, 'graveyard'); S.move(y.iid, 'graveyard');
  assert.equal(card(x).zone, 'exile'); assert.equal(card(y).zone, 'graveyard');
  main(); T.put('Rest in Peace', 'ai'); T.put('Blood Artist', 'ai'); const z = T.put('Hill Giant', 'ai'), l2 = T.life('ai'); S.eventQueue.length = 0; S.destroy(z.iid); await T.settle();
  assert.equal(T.life('ai'), l2);
});

test('Containment Priest exiles uncast creatures, not cast ones or tokens', async () => {
  main(); T.put('Containment Priest', 'p');
  const g = T.put('Hill Giant', 'ai', 'graveyard'); S.toBattlefield(g.iid, 'ai');
  assert.equal(card(g).zone, 'exile');
  await say('Create a 1/1 white Soldier creature token.');
  assert.deepEqual(tokens(), ['Soldier']);
  for (let i = 0; i < 4; i++) T.put('Forest', 'ai');
  const h = card(T.put('Grizzly Bears', 'ai', 'hand'));
  await C.castSpell('ai', h.iid, C.castOptions('ai', h)[0], T.env('ai')); await T.settle();
  assert.equal(h.zone, 'battlefield');
});

test('mill, draws and searches: Bruvac, Alms Collector, Eruth, Aven Mindcensor', async () => {
  main(); T.put('Bruvac the Grandiloquent', 'ai'); S.mill('p', 3); assert.equal(T.count('p', 'graveyard'), 6);
  main(); T.put('Alms Collector', 'ai'); S.draw('p', 3); assert.equal(T.count('p', 'hand'), 1); assert.equal(T.count('ai', 'hand'), 1);
  main(); T.put('Eruth, Tormented Prophet', 'ai'); S.draw('ai', 1); assert.equal(T.count('ai', 'hand'), 0); assert.equal(S.cardsIn('ai', 'exile').filter((c) => c.mayPlay === 'ai').length, 2);
  main(); T.put('Aven Mindcensor', 'p'); assert.equal(Q.searchTop('ai'), 4); assert.equal(Q.searchTop('p'), Infinity);
});

test('Trinisphere, extra turns, losing the game', () => {
  main(); T.put('Trinisphere', 'p');
  const r = card(T.put('Sol Ring', 'ai', 'hand')), e = C.effectiveCost('ai', r, C.castOptions('ai', r)[0]);
  assert.equal(e.generic, 2);
  main(); T.put('Stranglehold', 'ai'); assert.ok(Q.extraTurnSkipped('p')); assert.equal(Q.extraTurnSkipped('ai'), null);
  main(); const a = T.put('Exquisite Archangel', 'ai'); S.G.s.players.ai.life = 0; S.checkLoss('ai');
  assert.ok(!S.G.s.players.ai.lost); assert.equal(card(a).zone, 'exile'); assert.equal(T.life('ai'), 40);
});
