// The most-played precon cards, cast for real: what each one actually does to the board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, R, E, C, G } = T;

const board = (opts = {}) => {
  T.fresh({ active: 'ai', library: 30, ...opts });
  for (const l of ['Forest', 'Island', 'Swamp', 'Mountain', 'Plains']) for (let i = 0; i < 4; i++) T.put(l, 'ai');
};
const cast = async (name) => {
  const h = T.put(name, 'ai', 'hand');
  await C.castSpell('ai', h.iid, C.castOptions('ai', T.card(h))[0], T.env('ai'));
  await T.settle();
  return T.card(h.iid);
};
const field = (p, n) => T.names(p).filter((x) => x === n).length;

test('Wheel of Fortune: every player discards their hand and draws seven', async () => {
  board();
  for (let i = 0; i < 3; i++) { T.put('Shock', 'p', 'hand'); T.put('Shock', 'ai', 'hand'); }
  await cast('Wheel of Fortune');
  assert.equal(T.count('p', 'hand'), 7);
  assert.equal(T.count('ai', 'hand'), 7);
  assert.equal(T.count('p', 'graveyard'), 3);
});
test("Sphinx's Revelation: gain X life and draw X cards", async () => {
  board();
  const life = T.life('ai');
  await cast("Sphinx's Revelation");
  const x = T.life('ai') - life;
  assert.ok(x > 5);
  assert.equal(T.count('ai', 'hand'), x);
});
test('Decree of Pain: a card for each creature destroyed', async () => {
  board();
  for (let i = 0; i < 3; i++) { T.put('Hill Giant', 'p'); T.put('Hill Giant', 'ai'); }
  await cast('Decree of Pain');
  assert.equal(field('p', 'Hill Giant') + field('ai', 'Hill Giant'), 0);
  assert.equal(T.count('ai', 'hand'), 6);
});
test('Hex: six targets', async () => {
  board();
  for (let i = 0; i < 7; i++) T.put('Hill Giant', 'p');
  await cast('Hex');
  assert.equal(field('p', 'Hill Giant'), 1);
});
test('Martial Coup: the Soldiers it makes survive; Phyrexian Rebirth keeps its Horror', async () => {
  board();
  T.put('Hill Giant', 'p'); T.put('Hill Giant', 'ai');
  await cast('Martial Coup');
  assert.equal(field('p', 'Hill Giant') + field('ai', 'Hill Giant'), 0);
  assert.ok(field('ai', 'Soldier') >= 5);
  board();
  T.put('Hill Giant', 'p'); T.put('Hill Giant', 'ai');
  await cast('Phyrexian Rebirth');
  const h = S.cardsIn('ai', 'battlefield').find((c) => c.token);
  assert.ok(h);
  assert.equal(R.power(h), 2);
});
test('Lavalanche hits one player and their creatures only', async () => {
  board();
  T.put('Hill Giant', 'p'); T.put('Hill Giant', 'ai');
  await cast('Lavalanche');
  assert.equal(field('p', 'Hill Giant'), 0);
  assert.equal(field('ai', 'Hill Giant'), 1);
});
test('creatures that enter with a counted number of +1/+1 counters', async () => {
  board();
  T.put('Craw Wurm', 'ai');
  const z = await cast('Prime Speaker Zegana');
  assert.equal(R.power(z), 7);
  assert.equal(T.count('ai', 'hand'), 7);
  board();
  T.put('Shock', 'p', 'hand'); T.put('Shock', 'p', 'hand');
  assert.equal(R.power(await cast('Realm Seekers')), 2);
});
test('Altered Ego copies with X extra counters; Nissa, Steward of Elements enters with X loyalty', async () => {
  board();
  T.put('Craw Wurm', 'p');
  const a = await cast('Altered Ego');
  assert.equal(S.cardName(a), 'Craw Wurm');
  assert.ok(R.power(a) > 12);
  board();
  const n = await cast('Nissa, Steward of Elements');
  assert.equal(n.zone, 'battlefield');
  assert.ok(n.counters.loyalty > 5);
});
test('Auras and Equipment that take abilities away', async () => {
  for (const [n, p] of [['Lignify', 'p'], ['Fresh Start', 'p'], ['Colossus Hammer', 'ai']]) {
    board();
    const a = T.put('Serra Angel', p);
    if (n === 'Colossus Hammer') {
      const h = T.put(n, 'ai');
      await C.activateAbility('ai', T.card(h), E.activatedAbilities(T.card(h))[0], T.env('ai'));
      await T.settle();
      assert.equal(R.power(T.card(a)), 14);
      assert.ok(R.hasKw(T.card(a), 'vigilance'));
    } else {
      await cast(n);
      assert.ok(!R.hasKw(T.card(a), 'vigilance'), n);
    }
    assert.ok(!R.hasKw(T.card(a), 'flying'), n);
  }
});
test('Benevolent Offering and Evolutionary Escalation do both halves', async () => {
  board();
  T.put('Hill Giant', 'p');
  const l = [T.life('p'), T.life('ai')];
  await cast('Benevolent Offering');
  assert.equal(T.life('p') - l[0], 8);
  assert.equal(T.life('ai') - l[1], 6);
  board();
  const mine = T.put('Hill Giant', 'ai'), theirs = T.put('Hill Giant', 'p');
  await T.resolve('Put three +1/+1 counters on target creature you control and three +1/+1 counters on target creature an opponent controls.', T.put('Evolutionary Escalation', 'ai'));
  assert.equal(T.card(mine).counters['+1/+1'], 3);
  assert.equal(T.card(theirs).counters['+1/+1'], 3);
});
test('the AI keeps the good half for itself', async () => {
  board();
  T.put('Serra Angel', 'ai'); T.put('Serra Angel', 'p');
  await cast('Domineering Will');
  assert.equal(field('ai', 'Serra Angel'), 2);
  board();
  const mine = T.put('Serra Angel', 'ai'); T.put('Serra Angel', 'p');
  await cast("Hunter's Prowess");
  assert.equal(R.power(T.card(mine)), 7);
  board();
  T.put('Hill Giant', 'p');
  await cast('Crux of Fate');
  assert.equal(field('p', 'Hill Giant'), 0);
});
test('Meteor Blast and Disorder in the Court: X is the number of targets', async () => {
  board();
  T.put('Hill Giant', 'p'); T.put('Hill Giant', 'ai');
  const l = T.life('p');
  await cast('Meteor Blast');
  assert.equal(field('p', 'Hill Giant'), 0);
  assert.equal(field('ai', 'Hill Giant'), 1);
  assert.equal(l - T.life('p'), 4);
  board();
  T.put('Hill Giant', 'p'); T.put('Craw Wurm', 'p');
  await cast('Disorder in the Court');
  assert.equal(field('ai', 'Clue'), 2);
});

// ---- "As ~ enters, …"
test('"as this enters" sizes: Sutured Ghoul, Living Lore, Ixidron, Neverwinter Hydra, Primal Clay', async () => {
  board();
  T.put('Craw Wurm', 'ai', 'graveyard'); T.put('Hill Giant', 'ai', 'graveyard');
  const g = await cast('Sutured Ghoul');
  assert.deepEqual([R.power(g), R.toughness(g)], [9, 7]);
  board();
  T.put('Decree of Pain', 'ai', 'graveyard');
  assert.equal(R.power(await cast('Living Lore')), 8);
  board();
  const f = T.put('Serra Angel', 'p'); T.put('Hill Giant', 'ai');
  assert.equal(R.power(await cast('Ixidron')), 2);
  assert.equal(R.power(T.card(f)), 2);
  assert.ok(!R.hasKw(T.card(f), 'flying'));
  board();
  assert.ok(R.power(await cast('Neverwinter Hydra')) >= 5);
  board();
  assert.equal(R.power(await cast('Primal Clay')), 3);
});
test('The Mimeoplasm becomes one creature card with counters for the other, and triggers as it', async () => {
  board();
  T.put('Craw Wurm', 'p', 'graveyard'); T.put('Mulldrifter', 'ai', 'graveyard');
  const m = await cast('The Mimeoplasm');
  assert.equal(m.zone, 'battlefield');
  assert.equal(T.count('p', 'graveyard'), 0);
  assert.ok(['Craw Wurm', 'Mulldrifter'].includes(S.cardName(m)));
  assert.ok(m.counters['+1/+1'] >= 2);
  if (S.cardName(m) === 'Mulldrifter') assert.equal(T.count('ai', 'hand'), 2);
});
test('Archangel of Strife, Phylactery Lich, Lich', async () => {
  board();
  const g = T.put('Hill Giant', 'ai');
  const a = await cast('Archangel of Strife');
  assert.equal(R.power(T.card(g)), a.sides.ai === 'war' ? 6 : 3);
  assert.equal(R.toughness(T.card(g)), a.sides.ai === 'war' ? 3 : 6);
  board();
  const s = T.put('Mind Stone', 'ai');
  assert.equal((await cast('Phylactery Lich')).zone, 'battlefield');
  assert.equal(T.card(s).counters.phylactery, 1);
  board();
  await cast('Lich');
  assert.equal(T.life('ai'), 0);
  assert.ok(!G.s.players.ai.lost);
});
test('cards that enter under an opponent\'s control', async () => {
  board();
  await cast('Xantcha, Sleeper Agent');
  assert.equal(field('p', 'Xantcha, Sleeper Agent'), 1);
  await cast('Captive Audience');
  assert.equal(field('p', 'Captive Audience'), 1);
});
test('Alhammarret stops only its opponents; Null Chamber stops both names', async () => {
  board();
  const x = T.put('Craw Wurm', 'p', 'hand');
  const a = await cast('Alhammarret, High Arbiter');
  assert.equal(a.chosenName, 'Craw Wurm');
  assert.ok(R.nameSpellBanned(T.card(x), 'p'));
  assert.ok(!R.nameSpellBanned(T.put('Craw Wurm', 'ai', 'hand'), 'ai'));
  board();
  T.put('Craw Wurm', 'p'); T.put('Serra Angel', 'ai');
  await cast('Null Chamber');
  assert.ok(R.nameSpellBanned(T.put('Craw Wurm', 'p', 'hand'), 'p'));
  assert.ok(R.nameSpellBanned(T.put('Serra Angel', 'ai', 'hand'), 'ai'));
});
test('Displaced Dinosaurs: historic permanents enter as 7/7 Dinosaurs', async () => {
  board();
  T.put('Displaced Dinosaurs', 'ai');
  const m = await cast('Mind Stone');
  assert.ok(R.isCreature(m));
  assert.equal(R.power(m), 7);
  assert.ok(R.isType(m, 'Artifact'));
});
test('an AI aims burn from an ability at something it kills', async () => {
  board();
  T.put('Serra Angel', 'p'); const e = T.put('Elvish Mystic', 'p'); T.put('Memnite', 'ai');
  const b = T.put('Goblin Bombardment', 'ai');
  await C.activateAbility('ai', T.card(b), E.activatedAbilities(T.card(b))[0], T.env('ai'));
  await T.settle();
  assert.equal(T.card(e).zone, 'graveyard');
});
test('three different targets: Incremental Blight, Cone of Flame', async () => {
  board();
  for (const n of ['Craw Wurm', 'Serra Angel', 'Hill Giant']) T.put(n, 'p');
  await cast('Incremental Blight');
  const left = S.cardsIn('p', 'battlefield').concat(S.cardsIn('p', 'graveyard'));
  assert.equal(left.filter((c) => (c.counters || {})['-1/-1']).length + S.cardsIn('p', 'graveyard').length, 3);
  board();
  T.put('Elvish Mystic', 'p'); T.put('Goblin Guide', 'p');
  const l = T.life('p');
  await cast('Cone of Flame');
  assert.equal(T.count('p', 'graveyard'), 2);
  assert.equal(l - T.life('p'), 3);
});
test("White Sun's Twilight wipes the board after making its Mites", async () => {
  board();
  T.put('Craw Wurm', 'p'); T.put('Hill Giant', 'ai');
  await cast("White Sun's Twilight");
  assert.equal(field('p', 'Craw Wurm') + field('ai', 'Hill Giant'), 0);
  assert.ok(field('ai', 'Phyrexian Mite') >= 5);
});
test('"the exiled card" is the one exiled to pay for the ability', async () => {
  board();
  T.put('Shock', 'ai', 'hand');
  const j = T.card(T.put('Jhoira of the Ghitu', 'ai'));
  await C.activateAbility('ai', j, E.activatedAbilities(j)[0], T.env('ai'));
  const s = S.cardsIn('ai', 'exile')[0];
  assert.equal(s.counters.time, 4);
  assert.ok(s.suspended);
  board();
  T.put('Craw Wurm', 'ai', 'graveyard');
  const d = T.card(T.put('Dollhouse of Horrors', 'ai'));
  await C.activateAbility('ai', d, E.activatedAbilities(d)[0], T.env('ai'));
  await T.settle();
  const w = S.cardsIn('ai', 'battlefield').find((c) => c.token);
  assert.equal(R.power(w), 1);
  assert.ok(R.isType(w, 'Artifact'));
});
test('Grilka takes the best creature; both of Pike\'s abilities are there', async () => {
  board();
  T.put('Elvish Mystic', 'p'); T.put('Serra Angel', 'p');
  await cast('Grilka, Widowed Warrior');
  assert.equal(field('ai', 'Serra Angel'), 1);
  assert.equal(E.activatedAbilities(T.put('Fleet Captain Christopher Pike', 'ai')).length, 2);
});
test('Jon Irenicus gives a creature away with counters, tapped and goaded, and never puts the counters on himself', async () => {
  board();
  const g = T.put('Hill Giant', 'ai');
  const j = T.put('Jon Irenicus, Shattered One', 'ai');
  const text = T.TR.triggersOf(T.card(j))[0].text;
  await T.resolve(text, T.card(j));
  assert.equal(T.card(g).controller, 'p');
  assert.equal(T.card(g).counters['+1/+1'], 2);
  assert.ok(T.card(g).tapped);
  await T.resolve(text, T.card(j));
  assert.ok(!(T.card(j).counters || {})['+1/+1']);
});
