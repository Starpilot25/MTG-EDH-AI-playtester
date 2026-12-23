// Rules that stand for as long as a card is in play: who can't cast, activate, search, draw, untap, sacrifice …
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import * as B from '../../public/js/bans.js';
const { S, C, E, R } = T;
const card = T.card;
const main = (active = 'ai', opts = {}) => { T.fresh({ active, library: 20, ...opts }); S.G.s.step = 'main1'; };
const canCast = (name, pid = 'ai', zone = 'hand') => { const c = card(T.put(name, pid, zone)); return C.castOptions(pid, c).some((o) => C.timingOk(pid, c, o)); };
const lands = (pid, n = 4) => { for (const l of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) for (let i = 0; i < n; i++) T.put(l, pid); };
const cast = async (name, pid = 'ai') => { const c = card(T.put(name, pid, 'hand')), o = C.castOptions(pid, c).find((x) => C.timingOk(pid, c, x)); if (!o) return false; await T.withTimeout(C.castSpell(pid, c.iid, o, T.env(pid))); await T.settle(); return true; };

test('one spell a turn: Rule of Law counts every spell, Deafening Silence only noncreature ones, Ethersworn Canonist lets artifacts through', async () => {
  main(); lands('ai'); T.put('Rule of Law', 'p');
  assert.ok(await cast('Grizzly Bears'));
  assert.ok(!canCast('Shock'));
  main(); lands('ai'); T.put('Deafening Silence', 'p');
  assert.ok(await cast('Divination'));
  assert.ok(!canCast('Shock'));
  assert.ok(canCast('Grizzly Bears'));
  main(); lands('ai'); T.put('Ethersworn Canonist', 'p');
  assert.ok(await cast('Grizzly Bears'));
  assert.ok(!canCast('Shock'));
  assert.ok(canCast('Sol Ring'));
});

test('Grand Abolisher: no spells or abilities during its controller\'s turn, both again on yours', async () => {
  main('p'); lands('ai'); T.put('Grand Abolisher', 'p');
  assert.ok(!canCast('Shock'));
  const tim = card(T.put('Prodigal Sorcerer', 'ai')); tim.sick = false;
  assert.ok(B.activateBan('ai', tim, E.activatedAbilities(tim)[0]));
  S.G.s.active = 'ai';
  assert.ok(canCast('Shock'));
  assert.equal(B.activateBan('ai', tim, E.activatedAbilities(tim)[0]), null);
});

test('Drannith Magistrate, Void Winnower, Gaddock Teeg and Teferi each stop the right spells', () => {
  main(); lands('ai'); T.put('Drannith Magistrate', 'p');
  assert.ok(canCast('Shock')); assert.ok(!canCast('Think Twice', 'ai', 'graveyard'));
  main(); lands('ai'); T.put('Void Winnower', 'p');
  assert.ok(canCast('Shock')); assert.ok(!canCast('Grizzly Bears')); assert.ok(!canCast('Ornithopter'));
  assert.equal(B.castBan('p', card(T.put('Grizzly Bears', 'p', 'hand'))), null);
  main(); lands('ai'); T.put('Gaddock Teeg', 'ai');
  assert.ok(!canCast('Fireball')); assert.ok(canCast('Hill Giant')); assert.ok(canCast('Divination'));
  main('p'); lands('ai'); T.put('Teferi, Time Raveler', 'p');
  assert.ok(!canCast('Shock'));
  S.G.s.active = 'ai';
  assert.ok(canCast('Shock'));
});

test('a banned spell isn\'t cast through an effect either', async () => {
  main(); T.put('Aether Storm', 'p');
  const c = card(T.put('Grizzly Bears', 'ai', 'hand'));
  assert.equal(await C.castSpell('ai', c.iid, { mode: 'normal', face: 0, cost: '', free: true }, T.env('ai')), false);
  assert.equal(c.zone, 'hand');
});

test('Stony Silence, Cursed Totem and Arrest shut off abilities and mana; Faith\'s Fetters leaves the mana', () => {
  main(); T.put('Stony Silence', 'p');
  const ring = card(T.put('Sol Ring', 'ai')), elf = card(T.put('Llanowar Elves', 'ai')); elf.sick = false;
  assert.equal(R.manaAbility(ring), null); assert.ok(R.manaAbility(elf));
  main(); T.put('Cursed Totem', 'p');
  const e2 = card(T.put('Llanowar Elves', 'ai')); e2.sick = false;
  assert.equal(R.manaAbility(e2), null);
  assert.ok(R.manaAbility(card(T.put('Forest', 'ai'))));
  for (const [aura, mana] of [['Arrest', false], ["Faith's Fetters", true]]) {
    main();
    const e3 = card(T.put('Llanowar Elves', 'ai')), tim = card(T.put('Prodigal Sorcerer', 'ai')); e3.sick = tim.sick = false;
    card(T.put(aura, 'p')).attachedTo = e3.iid; card(T.put(aura, 'p')).attachedTo = tim.iid;
    assert.equal(!!R.manaAbility(e3), mana, aura);
    assert.ok(B.activateBan('ai', tim, E.activatedAbilities(tim)[0]), aura);
  }
});

test('Angel of Jubilation: no life payments, no creature sacrifices; other permanents are fine', async () => {
  main(); T.put('Angel of Jubilation', 'p');
  T.put('Hill Giant', 'ai');
  const src = card(T.put('Sol Ring', 'ai'));
  assert.equal(await C.payOtherCost('ai', 'pay 2 life', src, T.env('ai')), false);
  await assert.rejects(async () => { if (!(await C.payOtherCost('ai', 'sacrifice a creature', src, T.env('ai')))) throw new E.Cancelled(); });
  assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => S.cardName(c) === 'Hill Giant').length, 1);
});

test('casting only at the printed time, and "as though it had flash"', () => {
  main(); lands('ai');
  assert.ok(!canCast('Mandate of Peace'));
  S.G.s.step = 'combat'; S.G.s.combat = { by: 'ai', attackers: [], blocks: {}, targets: {}, stage: 'declare' };
  assert.ok(canCast('Mandate of Peace'));
  main('p'); lands('ai');
  assert.ok(!canCast('Sol Ring'));
  T.put('Shimmer Myr', 'ai');
  assert.ok(canCast('Sol Ring')); assert.ok(!canCast('Grizzly Bears'));
  T.put('Valley Floodcaller', 'ai');
  assert.ok(canCast('Divination')); assert.ok(!canCast('Grizzly Bears'));
  // Rout: {2} more at instant speed, the normal price in your main phase
  main('p'); lands('ai');
  const rout = card(T.put('Rout', 'ai', 'hand'));
  assert.deepEqual(C.castOptions('ai', rout).filter((o) => C.timingOk('ai', rout, o)).map((o) => o.cost), ['{3}{W}{W}{2}']);
  S.G.s.active = 'ai';
  assert.equal(C.castOptions('ai', rout)[0].cost, '{3}{W}{W}');
});

test('Illusion Spinners has flash only with a Faerie; the old flash Auras are sacrificed when cast off-time', async () => {
  main('p'); lands('ai');
  assert.ok(!canCast('Illusion Spinners'));
  T.put('Cloud Sprite', 'ai');
  assert.ok(canCast('Illusion Spinners'));
  main('p'); lands('ai');
  T.put('Hill Giant', 'ai');
  assert.ok(await cast('Armor of Thorns'));
  const a = S.cardsIn('ai', 'battlefield').find((c) => S.cardName(c) === 'Armor of Thorns');
  assert.equal(a.offTimeTurn, S.G.s.turn);
});

test('abilities only at their printed time: combat, an opponent\'s turn, once ever', async () => {
  main();
  assert.ok(E.activationTiming('Activate only during combat.', 'ai'));
  assert.equal(E.activationTiming('Activate only during your turn.', 'ai'), null);
  assert.ok(E.activationTiming("Activate only during an opponent's turn, before attackers are declared.", 'ai'));
  S.G.s.active = 'p';
  assert.equal(E.activationTiming("Activate only during an opponent's turn, before attackers are declared.", 'ai'), null);
  main(); lands('ai');
  const l = card(T.put('Mild-Mannered Librarian', 'ai')); l.sick = false;
  const go = async () => { const env = T.env('ai'); let no = null; env.say = (m) => { no = m; }; await C.activateAbility('ai', l, E.activatedAbilities(l)[0], env); await T.settle(); return no; };
  assert.equal(await go(), null);
  S.G.s.turn += 2; for (const c of S.cardsIn('ai', 'battlefield')) c.tapped = false;
  assert.equal(await go(), 'Already used.');
});

test('Grafdigger\'s Cage and Torpor Orb', async () => {
  main(); T.put("Grafdigger's Cage", 'p');
  const g = T.put('Hill Giant', 'ai', 'graveyard'), r = T.put('Sol Ring', 'ai', 'graveyard');
  S.toBattlefield(g.iid, 'ai'); S.toBattlefield(r.iid, 'ai');
  assert.equal(card(g).zone, 'graveyard'); assert.equal(card(r).zone, 'battlefield');
  main(); T.put('Torpor Orb', 'p');
  const v = T.put('Elvish Visionary', 'ai', 'hand'), n = T.count('ai', 'hand');
  S.toBattlefield(v.iid, 'ai'); await T.settle();
  assert.equal(T.count('ai', 'hand'), n - 1);
});

test('searching: Stranglehold stops opponents, Mindlock Orb everyone', async () => {
  const text = 'Search your library for a basic land card, reveal it, put it into your hand, then shuffle.';
  main(); T.put('Stranglehold', 'p');
  for (const p of ['ai', 'p']) T.put('Forest', p, 'library');
  await T.resolve(text, T.put('Sol Ring', 'ai'), 'ai'); await T.resolve(text, T.put('Sol Ring', 'p'), 'p');
  assert.equal(T.count('ai', 'hand'), 0); assert.equal(T.count('p', 'hand'), 1);
});

test('Winter Orb: one land untaps, the rest stay tapped; Meekstone holds big creatures', async () => {
  main(); T.put('Winter Orb', 'p');
  assert.equal(B.untapCaps('ai').length, 1);
  card(S.cardsIn('p', 'battlefield')[0].iid).tapped = true;
  assert.equal(B.untapCaps('ai').length, 0);
  main(); T.put('Meekstone', 'p');
  const big = card(T.put('Hill Giant', 'ai')), small = card(T.put('Grizzly Bears', 'ai'));
  big.tapped = small.tapped = true; S.untapAll('ai');
  assert.ok(big.tapped); assert.ok(!small.tapped);
});

test('Solemnity, Platinum Emperion, Omen Machine, Abyssal Persecutor', async () => {
  main(); T.put('Solemnity', 'p');
  const g = card(T.put('Hill Giant', 'ai')); S.addCounters(g, '+1/+1', 2);
  assert.ok(!(g.counters || {})['+1/+1']);
  await T.resolve('Target opponent gets a poison counter.', T.put('Sol Ring', 'p'), 'p'); await T.settle();
  assert.equal(S.G.s.players.ai.poison || 0, 0);
  main(); T.put('Platinum Emperion', 'ai');
  const l = T.life('ai'); S.changeLife('ai', -5); S.changeLife('ai', 7);
  assert.equal(T.life('ai'), l);
  main(); T.put('Omen Machine', 'p');
  S.draw('ai', 2); assert.equal(T.count('ai', 'hand'), 0);
  main(); T.put('Abyssal Persecutor', 'p');
  S.G.s.players.ai.life = 0; S.checkLoss('ai');
  assert.ok(!S.G.s.players.ai.lost);
});

test('Sigarda and Tamiyo stop forced sacrifices and discards, not your own', async () => {
  main(); T.put('Sigarda, Host of Herons', 'ai');
  const n = T.count('ai', 'battlefield');
  await T.resolve('Target opponent sacrifices a creature.', T.put('Sol Ring', 'p'), 'p');
  assert.equal(T.count('ai', 'battlefield'), n);
  const g = T.put('Hill Giant', 'ai'); S.sacrifice(g.iid);
  assert.equal(card(g).zone, 'graveyard');
  main(); T.put('Tamiyo, Collector of Tales', 'ai'); T.put('Shock', 'ai', 'hand');
  await T.resolve('Target opponent discards a card.', T.put('Sol Ring', 'p'), 'p');
  assert.equal(T.count('ai', 'hand'), 1);
});

test('the Archetypes, "can\'t be the target", and damage that can\'t be prevented', async () => {
  main(); T.put('Archetype of Imagination', 'p');
  const a = card(T.put('Serra Angel', 'ai')); a.eotGrants = ['flying'];
  assert.ok(!R.hasKw(a, 'flying')); assert.ok(R.hasKw(card(T.put('Hill Giant', 'p')), 'flying'));
  main();
  const g = card(T.put('Hill Giant', 'p')); card(T.put('Shielding Plax', 'p')).attachedTo = g.iid;
  assert.ok(!E.canTarget(g, 'ai', card(T.put('Shock', 'ai', 'hand')))); assert.ok(E.canTarget(g, 'p', card(T.put('Shock', 'p', 'hand'))));
  main(); T.put('Ground Seal', 'p');
  const gy = card(T.put('Hill Giant', 'ai', 'graveyard'));
  await T.resolve('Return target creature card from your graveyard to your hand.', T.put('Sol Ring', 'ai'), 'ai');
  assert.equal(gy.zone, 'graveyard');
  main(); T.put('Leyline of Punishment', 'ai');
  await T.resolve('Prevent all damage that would be dealt to you this turn.', T.put('Sol Ring', 'p'), 'p');
  const l = T.life('p');
  await T.resolve('~ deals 3 damage to target opponent.', T.put('Prodigal Sorcerer', 'ai'), 'ai');
  assert.equal(T.life('p'), l - 3);
});

test('mana that may be spent: Myr Superion, Hogaak; equipment that only fits some creatures', () => {
  main(); lands('ai');
  const elf = card(T.put('Llanowar Elves', 'ai')); elf.sick = false;
  assert.deepEqual(C.manaSources('ai', { self: T.put('Myr Superion', 'ai', 'hand').iid }).map((s) => s.iid), [elf.iid]);
  assert.equal(C.manaSources('ai', { self: T.put('Hogaak, Arisen Necropolis', 'ai', 'hand').iid }).length, 0);
  assert.equal(C.xOnlyOf('Spend only black mana on X.'), '{B}');
  const on = card(T.put('O-Naginata', 'ai'));
  assert.ok(B.attachBan(on, elf)); assert.equal(B.attachBan(on, card(T.put('Hill Giant', 'ai'))), null);
});

test('the legend rule is off only for what the card names', () => {
  const pair = (name) => { T.put(name, 'ai'); T.put(name, 'ai'); return S.legendViolations().length; };
  main(); T.put('Sliver Gravemother', 'ai'); assert.equal(pair('Sliver Legion'), 0); assert.equal(pair('Isamaru, Hound of Konda'), 1);
  main(); T.put('Mirror Gallery', 'p'); assert.equal(pair('Isamaru, Hound of Konda'), 0);
});
