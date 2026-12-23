// "The same is true for …" keyword sharing, Flagbearers, Blue Loyal Raptor, The Master Multiplied, Viridian Betrayers.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, R } = T;
T.loadPool();
const G = () => S.G.s;
const main = (active = 'ai') => { T.fresh({ active, library: 0 }); G().step = 'main1'; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const enter = async (n, p = 'ai') => { const c = put(n, p, 'hand'); S.toBattlefield(c.iid, p); await T.settle(); return T.card(c.iid); };
const kws = (c, l) => l.filter((k) => R.hasKw(c, k));
const ALL = ['flying', 'first strike', 'vigilance', 'trample', 'lifelink', 'haste', 'reach'];

test('Cairn Wanderer reads every graveyard, with protection and landwalk', () => {
  main(); const c = put('Cairn Wanderer');
  assert.deepEqual(kws(c, ALL), []);
  put('Serra Angel', 'p', 'graveyard'); put('Black Knight', 'ai', 'graveyard'); put('Bog Wraith', 'ai', 'graveyard');
  assert.deepEqual(kws(c, ALL), ['flying', 'first strike', 'vigilance']);
  assert.ok(R.hasKw(c, 'swampwalk')); assert.ok(R.protections(c).includes('white'));
});
test('exiled cards: Death-Mask Duplicant, Eater of Virtue, Rayami', async () => {
  main(); const d = put('Death-Mask Duplicant'); const k = put('White Knight', 'ai', 'graveyard');
  S.move(k.iid, 'exile'); T.card(k).exiledWith = d.iid; G().bfv++;
  assert.ok(R.hasKw(d, 'first strike')); assert.ok(R.protections(d).includes('black')); assert.ok(!R.hasKw(d, 'flying'));
  main(); const r = put('Rayami, First of the Fallen'); const a = put('Serra Angel', 'p');
  S.destroy(a.iid); await T.settle();
  assert.equal(T.card(a).zone, 'exile'); G().bfv++;
  assert.deepEqual(kws(r, ALL), ['flying', 'vigilance']);
  main(); const e = put('Eater of Virtue'), b = put('Grizzly Bears'), x = put('Serra Angel', 'ai', 'graveyard');
  T.E.attachTo(e, b); S.move(x.iid, 'exile'); T.card(x).exiledWith = e.iid; G().bfv++;
  assert.deepEqual(kws(b, ALL), ['flying', 'vigilance']); assert.equal(R.power(b), 4);
});
test('Soulflayer takes keywords from what it delved away', async () => {
  main(); const s = put('Soulflayer', 'ai', 'hand'); for (let i = 0; i < 2; i++) put('Swamp');
  for (const n of ['Serra Angel', 'Colossal Dreadmaw', 'Shock', 'Opt']) put(n, 'ai', 'graveyard');
  const o = C.castOptions('ai', s)[0]; assert.ok(o);
  await T.withTimeout(C.castSpell('ai', s.iid, o, T.env('ai'))); await T.settle();
  assert.equal(T.card(s).zone, 'battlefield'); G().bfv++;
  assert.deepEqual(kws(T.card(s), ['flying', 'vigilance', 'trample']), ['flying', 'vigilance', 'trample']);
});
test('Escaped Shapeshifter copies keywords from opponents\' creatures', () => {
  main(); const c = put('Escaped Shapeshifter'); assert.ok(!R.hasKw(c, 'flying')); put('Serra Angel', 'p'); put('White Knight', 'p'); put('Escaped Shapeshifter', 'p');
  assert.ok(R.hasKw(c, 'flying')); assert.ok(R.hasKw(c, 'first strike')); assert.ok(R.protections(c).includes('black')); assert.ok(!R.hasKw(c, 'vigilance'));
});
test('Flagbearers have to be targeted by spells, not by triggers', async () => {
  main(); put('Serra Angel', 'p'); const f = put('Standard Bearer', 'p');
  await T.resolve('Destroy target creature.', put('Murder', 'ai', 'hand'));
  await T.settle(); assert.equal(T.card(f).zone, 'graveyard'); assert.ok(T.names('p').includes('Serra Angel'));
  main(); put('Serra Angel', 'p'); const g = put('Standard Bearer', 'p');
  await T.resolve('Destroy target creature.', put('Murder', 'ai', 'hand'), 'ai', { triggered: true });
  assert.equal(T.card(g).zone, 'battlefield');
  main(); const l = T.life('p'); const h = put('Standard Bearer', 'p');
  await T.resolve('~ deals 3 damage to any target.', put('Lightning Bolt', 'ai', 'hand')); S.stateBased(); await T.settle();
  assert.equal(T.life('p'), l); assert.equal(T.card(h).zone, 'graveyard');
});
test('Blue, Loyal Raptor shares its kinds of counters with entering Dinosaurs', async () => {
  main(); const b = put('Blue, Loyal Raptor'); S.addCounters(b, '+1/+1', 3); S.addCounters(b, 'flying', 1);
  const d = await enter('Colossal Dreadmaw'); assert.equal(d.counters['+1/+1'], 1); assert.equal(d.counters.flying, 1);
  assert.deepEqual((await enter('Grizzly Bears')).counters, {});
});
test('The Master, Multiplied keeps creature tokens your triggers would sacrifice or exile', async () => {
  main(); const m = put('The Master, Multiplied'); await T.resolve('Create a 1/1 white Soldier creature token.', m);
  const tok = S.cardsIn('ai', 'battlefield').find((c) => c.token);
  await T.resolve('Sacrifice a creature token.', m, 'ai', { triggered: true }); assert.equal(T.card(tok) && T.card(tok).zone, 'battlefield');
  G().effectTrig = false; S.sacrifice(tok.iid); assert.ok(!T.card(tok) || T.card(tok).zone !== 'battlefield');
});
test('Viridian Betrayers have infect while an opponent is poisoned', () => {
  main(); const v = put('Viridian Betrayers'); assert.ok(!R.hasKw(v, 'infect')); G().players.p.counters.poison = 1; G().bfv++; assert.ok(R.hasKw(v, 'infect'));
});

// Until now a card's own protection was missed whenever its line carried reminder text or named a creature type.
test('protection printed on the card itself', async () => {
  main(); const from = (n) => R.protections(put(n));
  assert.deepEqual(from('White Knight'), ['black']); assert.deepEqual(from('Paladin en-Vec'), ['black', 'red']);
  assert.deepEqual(from('Baneslayer Angel'), ['Demons', 'Dragons']); assert.deepEqual(from('Riftmarked Knight'), ['black']);
  assert.deepEqual(from('Hunted Horror'), []); assert.deepEqual(from('Mother of Runes'), []);
  const no = (a, b) => R.isProtectedFrom(put(a), put(b, 'p'));
  assert.ok(no('White Knight', 'Black Knight')); assert.ok(!no('White Knight', 'Hill Giant'));
  assert.ok(no('Baneslayer Angel', 'Shivan Dragon')); assert.ok(no('Yawgmoth, Thran Physician', 'Elite Vanguard')); assert.ok(no("Nath's Buffoon", 'Llanowar Elves'));
  assert.ok(no('Mistmeadow Skulk', 'Hill Giant')); assert.ok(!no('Mistmeadow Skulk', 'Grizzly Bears'));
  assert.ok(no('Tsabo Tavoc', 'Isamaru, Hound of Konda')); assert.ok(!no('Tsabo Tavoc', 'Grizzly Bears'));
  assert.ok(no('Harbinger of Spring', 'Grizzly Bears')); assert.ok(no('Commander Eesha', 'Grizzly Bears')); assert.ok(!no('Commander Eesha', 'Sol Ring'));
  assert.ok(R.canBlock ? !R.canBlock(put('Black Knight', 'p'), put('White Knight')) : true);
});
test('conditional protection: Etched Champion, Pristine Angel, Mystic Familiar, Earnest Fellowship', () => {
  main(); const e = put('Etched Champion'); const g = put('Hill Giant', 'p'); assert.ok(!R.isProtectedFrom(e, g)); put('Sol Ring'); put('Mind Stone'); assert.ok(R.isProtectedFrom(e, g));
  const a = put('Pristine Angel'); assert.ok(R.isProtectedFrom(a, g)); assert.ok(R.isProtectedFrom(a, put('Ornithopter', 'p'))); a.tapped = true; G().bfv++; assert.ok(!R.isProtectedFrom(a, g));
  const m = put('Mystic Familiar'), k = put('Black Knight', 'p'); assert.ok(!R.isProtectedFrom(m, k)); for (let i = 0; i < 7; i++) put('Forest', 'ai', 'graveyard'); assert.ok(R.isProtectedFrom(m, k));
  put('Earnest Fellowship'); assert.ok(R.isProtectedFrom(put('Serra Angel'), put('White Knight', 'p')));
});
test('two protections from one source: the Swords, Akroma\'s Memorial, Masked Gorgon', () => {
  main(); const b = put('Grizzly Bears'), s = put('Sword of Fire and Ice'); T.E.attachTo(s, b); G().bfv++;
  assert.ok(R.isProtectedFrom(b, put('Hill Giant', 'p'))); assert.ok(R.isProtectedFrom(b, put('Air Elemental', 'p'))); assert.ok(!R.isProtectedFrom(b, put('Serra Angel', 'p')));
  main(); const c = put('Serra Angel'); put("Akroma's Memorial"); assert.ok(R.isProtectedFrom(c, put('Hill Giant', 'p'))); assert.ok(R.isProtectedFrom(c, put('Black Knight', 'p')));
});
test('"hexproof from" only stops what it names', () => {
  main(); const no = (n, s, z = 'hand') => !T.E.canTarget(put(n, 'p'), 'ai', put(s, 'ai', z));
  assert.ok(no('Knight of Grace', 'Murder')); assert.ok(!no('Knight of Grace', 'Lightning Bolt')); assert.ok(!R.hasKw(put('Knight of Grace'), 'hexproof'));
  assert.ok(no('Nevinyrral, Urborg Tyrant', 'Hill Giant', 'battlefield')); assert.ok(!no('Nevinyrral, Urborg Tyrant', 'Murder'));
  assert.ok(no('Niv-Mizzet, Supreme', 'Murder')); assert.ok(!no('Niv-Mizzet, Supreme', 'Lightning Helix'));
  assert.ok(no('Volatile Stormdrake', 'Hill Giant', 'battlefield')); assert.ok(!no('Volatile Stormdrake', 'Murder'));
  assert.ok(T.E.canTarget(put('Knight of Grace'), 'ai', put('Murder', 'ai', 'hand')));
  put('Tam, Mindful First-Year', 'p'); G().bfv++; const a = put('Serra Angel', 'p');
  assert.ok(!T.E.canTarget(a, 'ai', put('Swords to Plowshares', 'ai', 'hand'))); assert.ok(T.E.canTarget(a, 'ai', put('Murder', 'ai', 'hand')));
});
