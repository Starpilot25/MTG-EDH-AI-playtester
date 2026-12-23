import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, E, R, C, GM, put } = T;
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai' }); G().step = 'main1'; };
const cast = async (n, pid = 'ai', mode = 'normal', from = 'hand') => { const c = typeof n === 'string' ? put(n, pid, from) : n; const o = C.castOptions(pid, c).find((x) => x.mode === mode); assert.ok(o, `${mode} ${S.cardName(c)}`); const e = T.env(pid); e.choosers[pid].budget = 9; await T.withTimeout(C.castSpell(pid, c.iid, o, e)); await T.settle(); return c; };

test('Vine Gecko: only the first kicked spell each turn is cheaper', async () => {
  main(); put('Vine Gecko'); for (let i = 0; i < 9; i++) put('Forest');
  const lands = () => S.cardsIn('ai', 'battlefield').filter((c) => R.isLand(c) && !c.tapped).length;
  await cast('Kavu Titan'); // {1}{G}, kicker {2}{G}
  assert.equal(lands(), 5);
});
test('Skyway Robber escapes with the ability to cast what it exiled', async () => {
  main(); for (let i = 0; i < 5; i++) put('Island'); for (const n of ['Opt', 'Sol Ring', 'Forest', 'Island', 'Divination']) put(n, 'ai', 'graveyard');
  const c = await cast('Skyway Robber', 'ai', 'escape', 'graveyard');
  assert.equal(c.zone, 'battlefield'); assert.match(R.oracle(c), /deals combat damage to a player, you may cast/);
  assert.equal(S.cardsIn('ai', 'exile').filter((x) => x.exiledWith === c.iid).length, 5);
});
test('Ray of Frost takes the abilities of a red creature only', () => {
  main(); const d = put('Shivan Dragon', 'p'), a = put('Serra Angel', 'p'); E.attachTo(put('Ray of Frost'), d); E.attachTo(put('Ray of Frost'), a); G().bfv++;
  assert.ok(!R.hasKw(d, 'flying')); assert.ok(R.hasKw(a, 'flying'));
});
test('Eidolon of Obstruction taxes loyalty abilities', async () => {
  main(); put('Eidolon of Obstruction', 'p'); const j = put('Jace Beleren'); const l = j.counters.loyalty; const ab = E.activatedAbilities(j)[0];
  await T.withTimeout(C.activateAbility('ai', j, ab, T.env('ai'))); assert.equal(j.counters.loyalty, l);
  const i = put('Island'); await T.withTimeout(C.activateAbility('ai', j, ab, T.env('ai'))); await T.settle(); assert.notEqual(j.counters.loyalty, l); assert.ok(i.tapped);
});
test('Drought: a Swamp for each black symbol', async () => {
  main(); put('Drought', 'p'); for (let i = 0; i < 3; i++) put('Swamp'); const m = put('Phyrexian Arena', 'ai', 'hand'); // {1}{B}{B}
  assert.ok(C.castOptions('ai', m).length); await cast(m); assert.equal(m.zone, 'battlefield'); assert.equal(S.cardsIn('ai', 'graveyard').length, 2);
  main(); put('Drought', 'p'); put('Swamp'); put('Plains'); put('Plains'); const m2 = put('Phyrexian Arena', 'ai', 'hand'); await T.withTimeout(C.castSpell('ai', m2.iid, { face: 0, from: 'hand', mode: 'normal', cost: '{1}{B}{B}' }, T.env('ai'))).catch(() => {}); assert.equal(m2.zone, 'hand');
});
test('Treacherous Link: damage to the creature goes to its controller', async () => {
  main(); const x = put('Hill Giant', 'p'); E.attachTo(put('Treacherous Link'), x); G().bfv++; const l = T.life('p');
  await T.resolve('~ deals 2 damage to target creature an opponent controls.', put('Mogg Fanatic')); assert.equal(T.life('p'), l - 2); assert.equal(x.damage || 0, 0);
});
test("Zur's Weirding, Breathstealer's Crypt and Island Sanctuary", async () => {
  main(); put("Zur's Weirding"); G().players.ai.life = 40; const d = put('Shivan Dragon', 'p', 'library'); await T.resolve('Draw a card.', put('Hill Giant', 'p'), 'p'); assert.equal(d.zone, 'graveyard'); assert.equal(T.life('ai'), 38);
  main(); put("Breathstealer's Crypt"); G().players.ai.life = 40; const e = put('Shivan Dragon', 'ai', 'library'); await T.resolve('Draw a card.', put('Hill Giant')); assert.equal(e.zone, 'hand'); assert.equal(T.life('ai'), 37);
  main(); put('Island Sanctuary'); put('Hill Giant', 'p'); put('Black Knight', 'p'); const w = put('Wind Drake', 'p'); for (let i = 0; i < 3; i++) put('Plains', 'ai', 'hand'); const f = put('Forest', 'ai', 'library'); G().step = 'draw';
  await T.resolve('Draw a card.', put('Sol Ring')); assert.equal(f.zone, 'library'); G().active = 'p'; G().step = 'main1'; G().bfv++; for (const c of S.cardsIn('p', 'battlefield')) c.sick = false;
  assert.deepEqual(S.cardsIn('p', 'battlefield').filter((c) => R.canAttack(c)).map((c) => c.iid), [w.iid]);
});
test('Guile exiles what you counter and casts it free', async () => {
  main(); put('Guile', 'p'); const isl = put('Island', 'p'), x = put('Hill Giant', 'ai', 'hand'); for (let i = 0; i < 4; i++) put('Mountain');
  const o = C.castOptions('ai', x)[0], e = T.env('ai'); let by; e.respond = async (iid) => { await T.resolve('Counter target spell.', isl, 'p', { stackTarget: iid }); by = G().stack.counteredBy; };
  await T.withTimeout(C.castSpell('ai', x.iid, o, e)); await T.settle(); assert.equal(by, 'p'); assert.equal(T.card(x).zone, 'battlefield'); assert.equal(T.card(x).controller, 'p');
});
test('Tetsuo hits for the greatest mana value among its Equipment; Fumiko counts attackers', async () => {
  main(); const t = put('Tetsuo, Imperial Champion'); E.attachTo(put('Argentum Armor'), t); G().bfv++; const l = T.life('p');
  const r = await T.resolve("if it's equipped, choose one —\n• Tetsuo deals damage equal to the greatest mana value among Equipment attached to it to any target.\n• You may cast an instant or sorcery spell from your hand with mana value less than or equal to the greatest mana value among Equipment attached to Tetsuo without paying its mana cost.", t); assert.equal(T.life('p'), l - 6); assert.deepEqual(r.byHand, []);
});
test('first and second spells each turn: Eluge, Zimone, Monk Class, Acolyte of Bahamut', () => {
  const eff = (n) => C.effectiveCost('ai', typeof n === 'string' ? put(n, 'ai', 'hand') : n, { mode: 'normal', cost: '{9}' });
  main(); put('Monk Class'); assert.equal(eff('Opt').generic, 0); G().ts.ai.castIids = [put('Opt', 'ai', 'graveyard').iid]; G().ts.ai.spells = 1; G().bfv++; assert.equal(eff('Opt').generic, -1);
  main(); const z = put('Zimone, Infinite Analyst'); z.counters['+1/+1'] = 2; G().bfv++; assert.equal(eff('Fireball').generic, -2); assert.equal(eff('Opt').generic, 0);
  main(); put('Acolyte of Bahamut'); put('Isamaru, Hound of Konda').isCommander = true; G().bfv++; assert.equal(eff('Shivan Dragon').generic, -2);
});
test('Silent Arbiter, Crawlspace, Mirri: how many creatures can attack or block', async () => {
  const B = await import('../../public/js/blockrules.js');
  main(); put('Silent Arbiter', 'p'); const a = [put('Grizzly Bears'), put('Shivan Dragon')].map((c) => c.iid), t = Object.fromEntries(a.map((i) => [i, 'p']));
  assert.match(B.tooMany(a, t), /no more than one/); assert.equal(B.tooMany([a[0]], t), null); assert.deepEqual(B.capAttackers({ attackers: a, targets: t }), [a[1]]);
  const b = [put('Hill Giant', 'p').iid, put('Black Knight', 'p').iid]; assert.equal(Object.values(B.legalizeBlocks({ [a[0]]: [b[0]], [a[1]]: [b[1]] })).flat().length, 1);
  main(); put('Crawlspace', 'p'); const c = [1, 2, 3].map(() => put('Grizzly Bears').iid); assert.ok(B.tooMany(c, Object.fromEntries(c.map((i) => [i, 'p'])))); assert.ok(!B.tooMany(c, Object.fromEntries(c.map((i) => [i, 'other']))));
  main(); const m = put('Mirri, Weatherlight Duelist', 'p'), d = [1, 2].map(() => put('Grizzly Bears').iid), td = Object.fromEntries(d.map((i) => [i, 'p'])); assert.ok(!B.tooMany(d, td)); m.tapped = true; G().bfv++; assert.ok(B.tooMany(d, td));
});
test('Moraug: +1/+0 for each time a creature has attacked this turn', () => {
  main(); put('Moraug, Fury of Akoum'); const g = put('Grizzly Bears'); g.attackCount = { turn: G().turn, n: 2 }; G().bfv++; assert.equal(R.power(g), 4); g.attackCount.turn--; G().bfv++; assert.equal(R.power(g), 2);
});
test('Combat Celebrant exerts once a turn for another combat; Themberchaud exerts "as he attacks"', async () => {
  main(); const c = put('Combat Celebrant'), g = put('Grizzly Bears'), t = put('Themberchaud'); G().step = 'combat'; G().combat = { attackers: [c.iid], blocks: {}, targets: { [c.iid]: 'p' }, by: 'ai' }; const n = G().extraCombats || 0;
  const hit = async (x) => { S.queueEvent({ type: 'attacks', iid: x.iid, controller: 'ai', defender: 'p' }); await T.settle(); };
  g.tapped = true; await hit(c); assert.ok(!g.tapped); assert.equal(G().extraCombats, n + 1); g.tapped = true; await hit(c); assert.ok(g.tapped); assert.equal(G().extraCombats, n + 1);
  await hit(t); assert.ok(R.hasKw(t, 'flying'));
});
test('Grist is a creature card everywhere but the battlefield; an attached Aetherspark can\'t be attacked', async () => {
  main(); const g = put('Grist, the Hunger Tide', 'ai', 'graveyard'); assert.ok(R.isCreature(g) || /Creature/.test(R.typeLine(g))); await T.resolve('Return target creature card from your graveyard to the battlefield.', put('Sol Ring'));
  assert.equal(g.zone, 'battlefield'); assert.ok(!R.isCreature(g)); assert.ok(g.counters.loyalty > 0); assert.ok(R.isType(g, 'Planeswalker')); S.stateBased(); assert.equal(g.zone, 'battlefield');
  main(); const a = put('The Aetherspark'); assert.equal(GM.attackOptions('p').length, 2); E.attachTo(a, put('Grizzly Bears')); G().bfv++; assert.equal(GM.attackOptions('p').length, 1);
});
test('Port Razer, Teferi Master of Time, Ashiok Dream Render, Library of Leng, Timely Ward', async () => {
  main(); const r = put('Port Razer'); r.sick = false; G().bfv++; assert.ok(R.canAttack(r)); r.attackedPids = { turn: G().turn, pids: ['p'] }; G().bfv++; assert.ok(!R.canAttack(r));
  main(); const t = put('Teferi, Master of Time'), j = put('Jace Beleren'); G().active = 'p'; G().bfv++; assert.ok(C.instantLoyalty(t)); assert.ok(!C.instantLoyalty(j));
  main(); put('Ashiok, Dream Render', 'p'); const f = put('Forest', 'ai', 'library'); await T.resolve('Search your library for a basic land card, put it onto the battlefield, then shuffle.', put('Sol Ring')); assert.equal(f.zone, 'library');
  main(); put('Library of Leng'); const o = put('Hill Giant', 'ai', 'hand'); await T.resolve('Discard a card.', put('Sol Ring')); assert.equal(o.zone, 'library');
  main(); const w = put('Timely Ward', 'ai', 'hand'); assert.equal(C.castOptions('ai', w).length, 1); put('Isamaru, Hound of Konda').isCommander = true; G().active = 'p'; G().bfv++; assert.ok(C.castOptions('ai', w).some((x) => C.timingOk('ai', w, x)));
});
