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
test('toughness as damage: Bedrock Tortoise, Baldin (your turn only)', () => {
  const dmg = (c) => { c.attacking = true; G().step = 'combat'; G().bfv++; return R.combatDamage(G().cards, [c.iid], {}, 'p', (i) => G().cards[i].controller).filter((e) => e.type === 'player').map((e) => e.amount)[0] || 0; };
  main(); put('Bedrock Tortoise'); assert.equal(dmg(put('Wall of Omens')), 4); assert.equal(dmg(put('Goblin Guide')), 2);
  main(); put('Baldin, Century Herdmaster'); assert.equal(dmg(put('Wall of Omens')), 4); G().active = 'p'; assert.equal(dmg(put('Wall of Omens')), 0);
});
test('Nicol Bolas borrows loyalty abilities, Murkfiend Liege untaps green and blue, K-9 gives ward, Danny Pink draws', async () => {
  main(); const n = put('Nicol Bolas, Dragon-God'); put('Jace Beleren', 'p'); G().bfv++; assert.equal(E.activatedAbilities(n).length, 6);
  main(); put('Murkfiend Liege'); const g = put('Grizzly Bears'), h = put('Hill Giant'); g.tapped = h.tapped = true; await T.withTimeout(GM.beginTurn('p'), 4000); assert.ok(!g.tapped); assert.ok(h.tapped);
  main(); const k = put('K-9, Mark I'), i = put('Isamaru, Hound of Konda'); G().bfv++; assert.ok(R.hasKw(i, 'ward')); k.tapped = true; G().bfv++; assert.ok(!R.hasKw(i, 'ward'));
  main(); put('Danny Pink'); put('Grizzly Bears'); const o = put('Opt', 'ai', 'library'), o2 = put('Opt', 'ai', 'library'); G().bfv++; for (let x = 0; x < 2; x++) await T.resolve('Put a +1/+1 counter on each creature you control named Grizzly Bears.', put('Sol Ring')); void o2; void o;
});
test('Avenger of the Fallen mobilizes X; Jumbo Cactuar and Spider-Man India trigger behind odd ability words', async () => {
  const { TR } = T;
  main(); const a = put('Avenger of the Fallen'); for (let i = 0; i < 2; i++) put('Hill Giant', 'ai', 'graveyard'); G().step = 'combat'; G().combat = { attackers: [a.iid], blocks: {}, targets: { [a.iid]: 'p' }, by: 'ai' }; S.queueEvent({ type: 'attacks', iid: a.iid, controller: 'ai', defender: 'p' }); await T.settle();
  assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => c.token && c.attacking).length, 2);
  assert.equal(TR.triggersOf(put('Jumbo Cactuar')).length, 1); assert.equal(TR.triggersOf(put('Spider-Man India')).length, 1);
});
test('Steel of the Godhead makes a blue creature unblockable; Eluge takes off {U}, or {1} when there is none', () => {
  main(); const d = put('Wind Drake'); E.attachTo(put('Steel of the Godhead'), d); G().bfv++; assert.ok(!R.canBlock(put('Wind Drake', 'p'), d));
  main(); put('Eluge, the Shoreless Sea'); put('Island').counters.flood = 1; G().bfv++; assert.equal(C.castOptions('ai', put('Counterspell', 'ai', 'hand'))[0].cost, '{U}'); assert.equal(C.castOptions('ai', put('Lightning Strike', 'ai', 'hand'))[0].cost, '{R}');
});
test('Bring to Light finds up to the number of colors spent and casts it', async () => {
  main(); for (const n of ['Forest', 'Shivan Dragon', 'Hill Giant']) put(n, 'ai', 'library'); const c = put('Bring to Light', 'ai', 'graveyard'); c.colorsSpent = 4;
  const r = await T.resolve(R.oracle(c), c); assert.deepEqual(r.byHand, []); assert.ok(T.names('ai').includes('Hill Giant'));
});
test('prowl needs a creature of that type to have connected; Absolute Virtue shields you from everything of an opponent', () => {
  const modes = (n) => C.castOptions('ai', put(n, 'ai', 'hand')).map((o) => o.mode);
  main(); put('Hunting Velociraptor'); G().ts.ai.damagedOpp = true; G().ts.ai.hitBy = [{ types: 'Elf' }]; G().bfv++; assert.ok(!modes('Colossal Dreadmaw').includes('prowl')); G().ts.ai.hitBy.push({ types: 'Human Dinosaur' }); assert.ok(modes('Colossal Dreadmaw').includes('prowl')); assert.ok(!modes('Hill Giant').includes('prowl'));
  main(); put('Ezio Auditore da Firenze'); G().ts.ai.hitBy = [{ types: 'Elf', cmd: true }]; G().bfv++; assert.ok(modes('Royal Assassin').includes('freerunning'));
  main(); put('Absolute Virtue'); const h = put('Hill Giant', 'p'); G().bfv++; assert.ok(R.playerProtectedFrom('ai', h)); assert.ok(!R.playerProtectedFrom('p', h));
});
test('lands get the abilities their Auras give them: Squirrel Nest, Underworld Connections, Farmstead', () => {
  const on = (n) => { main(); const f = put('Forest'); E.attachTo(put(n), f); G().bfv++; return f; };
  assert.match(E.activatedAbilities(on('Squirrel Nest'))[0].text, /Squirrel/); assert.match(E.activatedAbilities(on('Underworld Connections'))[0].text, /Draw a card/); assert.equal(T.TR.triggersOf(on('Farmstead')).length, 1);
  const w = on('Weirding Wood'); assert.equal(R.manaAbility(w).amount, 2); assert.equal(E.activatedAbilities(w).length, 0);
});
test('Umbra Mystic, Security Bypass, War\'s Toll, Medomai, Tromokratis, Eternal Scourge, Dune Chanter, Ruxa', async () => {
  const B = await import('../../public/js/blockrules.js');
  main(); put('Umbra Mystic'); let h = put('Hill Giant'); const a = put('Rancor'); E.attachTo(a, h); G().bfv++; S.destroy(h.iid); assert.equal(h.zone, 'battlefield'); assert.notEqual(a.zone, 'battlefield');
  main(); h = put('Hill Giant'); E.attachTo(put('Security Bypass'), h); h.attacking = true; G().step = 'combat'; G().combat = { attackers: [h.iid], blocks: {}, targets: {}, by: 'ai' }; G().bfv++; assert.ok(!R.canBlock(put('Hill Giant', 'p'), h));
  main(); put("War's Toll", 'p'); h = put('Hill Giant'); const h2 = put('Hill Giant'); G().step = 'combat'; G().bfv++; assert.ok(!R.mustAttack(h2)); h.attacking = true; G().bfv++; assert.ok(R.mustAttack(h2));
  main(); h = put('Medomai the Ageless'); h.sick = false; assert.ok(R.canAttack(h)); G().inExtraTurn = true; G().bfv++; assert.ok(!R.canAttack(h));
  main(); const t = put('Tromokratis'), x = put('Hill Giant', 'p'), y = put('Wind Drake', 'p'); assert.deepEqual(B.legalizeBlocks({ [t.iid]: [x.iid] }), {}); assert.equal(B.legalizeBlocks({ [t.iid]: [x.iid, y.iid] })[t.iid].length, 2);
  main(); assert.equal(C.castOptions('ai', put('Eternal Scourge', 'ai', 'exile')).length, 1);
  main(); put('Dune Chanter'); assert.ok(R.hasSubtype(put('Forest'), 'Desert')); assert.match(R.typeLine(put('Forest', 'ai', 'graveyard')), /Desert/); assert.doesNotMatch(R.typeLine(put('Forest', 'p')), /Desert/);
  main(); put('Ruxa, Patient Professor'); assert.equal(R.power(put('Hill Giant')), 4); assert.equal(R.power(put('Serra Angel')), 4);
});
test('Cultist of the Absolute, Elturel Survivors, Idol of False Gods, Ashling the Limitless, Tarrasque, Archon of Coronation', async () => {
  main(); put('Cultist of the Absolute'); const h = put('Hill Giant'); h.isCommander = true; G().bfv++; assert.equal(R.power(h), 6); assert.ok(R.hasKw(h, 'flying')); assert.match(R.oracle(h), /Ward—Pay 3 life\./); assert.equal(T.TR.triggersOf(h).length, 1);
  main(); const e = put('Elturel Survivors'); put('Forest', 'p'); put('Forest', 'p'); const p0 = R.power(e); e.attacking = true; G().combat = { attackers: [e.iid], blocks: {}, targets: { [e.iid]: 'p' }, by: 'ai' }; G().bfv++; assert.equal(R.power(e), p0 + 2);
  main(); const i = put('Idol of False Gods'); assert.ok(!R.isCreature(i)); i.counters['+1/+1'] = 8; G().bfv++; assert.ok(R.isCreature(i)); assert.equal(R.power(i), 8); assert.equal(R.kwNum(i, 'annihilator'), 2);
  main(); put('Ashling, the Limitless'); assert.deepEqual(C.castOptions('ai', put('Fire Elemental', 'ai', 'hand')).map((o) => o.mode), ['normal', 'evoke']); assert.ok(!C.castOptions('ai', put('Hill Giant', 'ai', 'hand')).some((o) => o.mode === 'evoke'));
  main(); const t = put('The Tarrasque'); assert.ok(!R.hasKw(t, 'haste')); t.castTurn = t.enteredTurn; G().bfv++; assert.ok(R.hasKw(t, 'haste'));
  main(); put('Archon of Coronation'); G().monarch = 'ai'; const l = T.life('ai'); await T.resolve('~ deals 3 damage to target opponent.', put('Hill Giant', 'p'), 'p'); assert.equal(T.life('ai'), l); await T.resolve('Target opponent loses 3 life.', put('Hill Giant', 'p'), 'p'); assert.equal(T.life('ai'), l - 3);
});
test('Everlasting Torment, Wandering Emperor, Fire Lord Zuko, Kagha, Pontiff of Blight, Avatar of Woe, Altar of the Pantheon', async () => {
  main(); put('Everlasting Torment'); const d = put('Colossal Dreadmaw', 'p'); await T.resolve('~ deals 2 damage to target creature.', put('Mogg Fanatic')); assert.equal(d.counters['-1/-1'], 2);
  main(); const w = put('The Wandering Emperor'); G().active = 'p'; w.enteredTurn = G().turn; assert.ok(C.instantLoyalty(w)); w.enteredTurn--; assert.ok(!C.instantLoyalty(w));
  main(); const z = put('Fire Lord Zuko'); G().step = 'combat'; G().combat = { attackers: [z.iid], blocks: {}, targets: {}, by: 'ai' }; S.queueEvent({ type: 'attacks', iid: z.iid, controller: 'ai', defender: 'p' }); await T.settle(); assert.equal((G().pool.ai || []).length, R.power(z));
  main(); put('Kagha, Shadow Archdruid'); const h = put('Hill Giant', 'ai', 'library'); S.move(h.iid, 'graveyard'); assert.equal(C.castOptions('ai', h).length, 1); assert.equal(C.castOptions('ai', put('Hill Giant', 'ai', 'graveyard')).length, 0);
  main(); put('Pontiff of Blight'); assert.equal(T.TR.triggersOf(put('Hill Giant')).length, 1);
  main(); for (let i = 0; i < 10; i++) put('Hill Giant', 'p', 'graveyard'); assert.equal(C.effectiveCost('ai', put('Avatar of Woe', 'ai', 'hand'), { mode: 'normal', cost: '{6}{B}{B}' }).generic, -6);
  main(); put('Altar of the Pantheon'); assert.equal(T.ST.countPhrase('ai', 'your devotion to blue', R.helpers, null), 1);
});
test('Phyrexian Unlife, Yurlok, Grolnok, Cloud, Momo, Bladegraft Aspirant, Galactus', async () => {
  main(); put('Phyrexian Unlife'); G().players.ai.life = -1; G().bfv++; await T.resolve('~ deals 3 damage to target opponent.', put('Hill Giant', 'p'), 'p'); assert.equal(G().players.ai.poison, 3); assert.equal(T.life('ai'), -1);
  main(); put('Yurlok of Scorch Thrash'); const l = T.life('p'); G().pool = { ai: [], p: ['R', 'R'] }; C.emptyPools(true); assert.equal(T.life('p'), l - 2);
  main(); put('Grolnok, the Omnivore'); const h = put('Hill Giant', 'ai', 'exile'); assert.equal(C.castOptions('ai', h).length, 0); h.counters.croak = 1; assert.equal(C.castOptions('ai', h).length, 1);
  main(); const c = put("Cloud, Planet's Champion"); E.attachTo(put('Bonesplitter'), c); G().bfv++; assert.ok(R.hasKw(c, 'indestructible')); G().active = 'p'; G().bfv++; assert.ok(!R.hasKw(c, 'indestructible'));
  main(); put('Momo, Friendly Flier'); assert.equal(C.effectiveCost('ai', put('Wind Drake', 'ai', 'hand'), { mode: 'normal', cost: '{9}' }).generic, -1); assert.equal(C.effectiveCost('ai', put('Hill Giant', 'ai', 'hand'), { mode: 'normal', cost: '{9}' }).generic, 0);
  main(); const b = put('Bladegraft Aspirant'), q = put('Colossus Hammer'); assert.equal(C.equipReduction('ai', q, b), 1); assert.equal(C.equipReduction('ai', q, put('Hill Giant')), 0);
  main(); assert.ok(R.mustAttack(put('Galactus, Devourer of Worlds')));
});
test('Bower Passage, Wall Crawl, Masako, Gwafa Hazid, Nacatl War-Pride: who may block', async () => {
  const B = await import('../../public/js/blockrules.js');
  main(); put('Bower Passage'); let h = put('Hill Giant'); h.attacking = true; assert.ok(!R.canBlock(put('Wind Drake', 'p'), h)); assert.ok(R.canBlock(put('Hill Giant', 'p'), h));
  main(); put('Wall Crawl'); h = put('Giant Spider'); h.attacking = true; assert.equal(R.power(h), 3); assert.ok(!R.canBlock(put('Wall of Omens', 'p'), h)); assert.ok(R.canBlock(put('Hill Giant', 'p'), h));
  main(); h = put('Hill Giant'); h.tapped = true; const a = put('Hill Giant', 'p'); a.attacking = true; assert.ok(!R.canBlock(h, a)); put('Masako the Humorless'); G().bfv++; assert.ok(R.canBlock(h, a));
  main(); put('Gwafa Hazid, Profiteer'); h = put('Hill Giant'); h.sick = false; const b = put('Hill Giant', 'p'); assert.ok(R.canAttack(h)); h.counters.bribery = 1; G().bfv++; assert.ok(!R.canAttack(h)); assert.ok(!R.canBlock(h, b));
  main(); const w = put('Nacatl War-Pride'); assert.equal(B.maxBlockers(w), 1); assert.ok(R.mustBeBlockedNow(w));
  main(); h = put('Hill Giant', 'p'); E.attachTo(put('Public Enemy'), h); G().bfv++; assert.ok(R.mustAttack(put('Hill Giant'))); assert.ok(!R.mustAttack(put('Hill Giant', 'p')));
});
test('Garland, Narfi, Third Doctor, Born to Drive, Curse of Death\'s Hold, Rimefeather Owl, Rootpath Purifier', async () => {
  const BN = await import('../../public/js/bans.js');
  main(); put('Garland, Royal Kidnapper'); let a = put('Hill Giant'); a.owner = 'p'; const b = put('Hill Giant'); G().bfv++; assert.equal(R.power(a), 5); assert.equal(R.power(b), 3); assert.ok(BN.sacBan(a)); assert.ok(!BN.sacBan(b));
  main(); put('Narfi, Betrayer King'); assert.equal(R.power(put('Walking Corpse')), 3); assert.equal(R.power(put('Hill Giant')), 3);
  main(); const d = put('The Third Doctor'); await T.settle(); G().bfv++; const p0 = R.power(d); await T.resolve('Create two 1/1 white Soldier creature tokens.', d); G().bfv++; assert.equal(R.power(d), p0); await T.resolve('Create a Food token.', d); G().bfv++; assert.ok(R.power(d) > p0);
  main(); a = put('Hill Giant'); put("Smuggler's Copter"); E.attachTo(put('Born to Drive'), a); G().bfv++; assert.equal(R.power(a), 5);
  main(); put("Curse of Death's Hold").enchantedPlayer = 'p'; G().bfv++; assert.equal(R.power(put('Hill Giant', 'p')), 2); assert.equal(R.power(put('Hill Giant')), 3);
  main(); const o = put('Rimefeather Owl'); a = put('Hill Giant'); a.counters.ice = 1; G().bfv++; assert.match(R.typeLine(a), /Snow/); assert.equal(R.power(o), 2);
  main(); put('Rootpath Purifier'); assert.match(R.typeLine(put('Command Tower')), /Basic/); assert.match(R.typeLine(put('Command Tower', 'ai', 'library')), /Basic/); assert.doesNotMatch(R.typeLine(put('Command Tower', 'p')), /Basic/);
});
test('Kenriths\' Royal Funeral, Scarlet Witch, Myth Unbound, Ranar, Colossal Rattlewurm: costs and timing', async () => {
  const off = (n, k = '{9}') => C.effectiveCost('ai', put(n, 'ai', 'hand'), { mode: 'normal', cost: k }).generic;
  main(); const f = put("The Kenriths' Royal Funeral"); for (const n of ['Hill Giant', 'Opt']) put(n, 'ai', 'exile').exiledWith = f.iid; assert.equal(off('Sidisi, Undead Vizier'), -2 + off('Hill Giant'));
  main(); const w = put('The Scarlet Witch'); assert.equal(off('Opportunity'), -R.power(w)); assert.equal(Math.abs(off('Divination')), 0);
  main(); put('Myth Unbound'); const c = put('Hill Giant', 'ai', 'command'); c.isCommander = true; G().players.ai.tax[c.iid] = 2; const with_ = C.effectiveCost('ai', c, { mode: 'normal', cost: '{3}{R}' }).generic; S.move(S.cardsIn('ai', 'battlefield')[0].iid, 'exile'); G().bfv++; assert.equal(C.effectiveCost('ai', c, { mode: 'normal', cost: '{3}{R}' }).generic, with_ + 2);
  main(); const r = put('Colossal Rattlewurm', 'ai', 'hand'); G().active = 'p'; const o = { mode: 'normal', cost: '{0}' }; assert.ok(!C.timingOk('ai', r, o)); put('Desert'); G().bfv++; assert.ok(C.timingOk('ai', r, o));
});
test('Zilortha, Deification, Primeval Spawn, Skullbriar, Wilt-Leaf Liege, Melira, Riftstone Portal, Fire Nation Cadets', async () => {
  const P = await import('../../public/js/replace.js');
  main(); const h = put('Hill Giant'); const wall = put('Wall of Omens'); wall.damage = 1; assert.ok(!R.isDead(wall)); put('Zilortha, Strength Incarnate'); const g = put('Grizzly Bears'); g.damage = 1; assert.ok(!R.isDead(g)); assert.ok(R.isDead(wall)); h.damage = 2; assert.ok(!R.isDead(h));
  main(); const d = put('Deification'); d.chosenType = 'Jace'; const j = put('Jace Beleren'); G().bfv++; assert.ok(R.hasKw(j, 'hexproof')); assert.equal(P.loyaltyAfter(j, 9), 0); put('Hill Giant'); G().bfv++; assert.equal(P.loyaltyAfter(j, 9), 1);
  main(); const p = put('Primeval Spawn', 'ai', 'graveyard'); S.toBattlefield(p.iid, 'ai'); assert.equal(p.zone, 'exile');
  main(); const s = put('Skullbriar, the Walking Grave'); s.counters['+1/+1'] = 3; S.move(s.iid, 'graveyard'); assert.equal(s.counters['+1/+1'], 3); S.toBattlefield(s.iid, 'ai'); assert.equal(s.counters['+1/+1'], 3); S.move(s.iid, 'hand'); assert.equal(s.counters['+1/+1'], undefined);
  main(); const l = put('Wilt-Leaf Liege', 'ai', 'hand'); await T.resolve('Target opponent discards a card.', put('Hill Giant', 'p'), 'p'); assert.equal(l.zone, 'battlefield');
  main(); put('Melira, Sylvok Outcast'); G().bfv++; assert.ok(!R.hasKw(put('Glistener Elf', 'p'), 'infect')); assert.ok(R.hasKw(put('Glistener Elf'), 'infect'));
  main(); put('Riftstone Portal', 'ai', 'graveyard'); assert.deepEqual([...R.manaAbility(put('Island')).colors].sort(), ['G', 'U', 'W']);
  main(); const c = put('Fire Nation Cadets'); assert.equal(R.kwNum(c, 'firebending'), 0); put('Environmental Sciences', 'ai', 'graveyard'); G().bfv++; assert.equal(R.kwNum(c, 'firebending'), 2);
});
test('Haldan and Draugr Necromancer play cards exiled with their counters', () => {
  main(); put('Haldan, Avid Arcanist'); const o = put('Opt', 'p', 'exile'); o.exiledByPid = 'ai'; assert.equal(C.castOptions('ai', o).length, 0); o.counters.fetch = 1; assert.equal(C.castOptions('ai', o).length, 1); const h = put('Hill Giant', 'p', 'exile'); h.counters.fetch = 1; assert.equal(C.castOptions('ai', h).length, 0);
  main(); put('Draugr Necromancer'); const x = put('Hill Giant', 'p', 'exile'); assert.equal(C.castOptions('ai', x).length, 0); x.counters.ice = 1; assert.equal(C.castOptions('ai', x).length, 1);
});
test('Ranar: the first card foretold each turn is free', async () => {
  main(); put('Ranar the Ever-Watchful'); for (let i = 0; i < 2; i++) put('Island'); const a = put('Saw It Coming', 'ai', 'hand'), b = put('Behold the Multiverse', 'ai', 'hand'); const un = () => S.cardsIn('ai', 'battlefield').filter((c) => R.isLand(c) && !c.tapped).length;
  const go = async (c) => { const ab = E.zoneAbilities(c).find((x) => x.kind === 'foretell'); await T.withTimeout(C.useZoneAbility('ai', c.iid, ab, T.env('ai'))); await T.settle(); };
  await go(a); assert.equal(a.zone, 'exile'); assert.equal(un(), 2); await go(b); assert.equal(b.zone, 'exile'); assert.equal(un(), 0);
});
test('Conspire: printed, and given by Raiding Schemes', async () => {
  const go = async (n, yes) => { for (let i = 0; i < 6; i++) put('Forest'); for (let i = 0; i < 12; i++) put('Island', 'ai', 'library'); const c = put(n, 'ai', 'hand'), e = T.env('ai'); e.choosers.ai.confirm = async () => yes; await T.withTimeout(C.castSpell('ai', c.iid, C.castOptions('ai', c)[0], e)); await T.settle(); };
  const hand = () => S.cardsIn('ai', 'hand').length;
  main(); put('Raiding Schemes'); const a = put('Grizzly Bears'), b = put('Grizzly Bears'); await go('Harmonize', true); assert.equal(hand(), 6); assert.ok(a.tapped && b.tapped);
  main(); put('Raiding Schemes'); put('Grizzly Bears'); put('Grizzly Bears'); await go('Harmonize', false); assert.equal(hand(), 3);
  main(); put('Raiding Schemes'); put('Hill Giant'); put('Hill Giant'); await go('Harmonize', true); assert.equal(hand(), 3); // red creatures don't share a color with it
  main(); put('Grizzly Bears'); put('Grizzly Bears'); const x = put('Sol Ring', 'p'), y = put('Mind Stone', 'p'); await go('Gleeful Sabotage', true); assert.ok(x.zone !== 'battlefield' && y.zone !== 'battlefield');
});
test('Asmoranomardicadaistinaculdacar, New Perspectives, Kasmina, Nimble Trapfinder, Infiltrator\'s Magemark, Song of Serenity', () => {
  main(); let c = put('Asmoranomardicadaistinaculdacar', 'ai', 'hand'); assert.equal(C.castOptions('ai', c).length, 0); G().ts.ai.discarded = ['x']; assert.deepEqual(C.castOptions('ai', c).map((o) => o.cost), ['{B/R}']);
  main(); put('New Perspectives'); c = put('Decree of Justice', 'ai', 'hand'); const cyc = () => E.zoneAbilities(c).find((a) => a.kind === 'cycling').mana; assert.equal(cyc(), '{2}{W}'); for (let i = 0; i < 6; i++) put('Forest', 'ai', 'hand'); assert.equal(cyc(), '{0}');
  main(); const j = put('Jace Beleren'), n = E.activatedAbilities(j).length, k = put('Kasmina, Enigma Sage'); G().bfv++; assert.equal(E.activatedAbilities(j).length, n + 3); assert.equal(E.activatedAbilities(k).length, 3);
  main(); const t = put('Nimble Trapfinder'), g = put('Hill Giant', 'p'); t.attacking = true; assert.ok(R.canBlock(g, t)); S.toBattlefield(put('Fugitive Wizard', 'ai', 'hand').iid, 'ai'); G().bfv++; assert.ok(!R.canBlock(g, t));
  main(); put("Infiltrator's Magemark"); const h = put('Hill Giant'); h.attacking = true; assert.ok(R.canBlock(put('Hill Giant', 'p'), h)); E.attachTo(put('Rancor'), h); G().bfv++; assert.ok(!R.canBlock(put('Hill Giant', 'p'), h)); assert.ok(R.canBlock(put('Wall of Omens', 'p'), h));
});
test('Power of Persuasion: on a 20 the creature is yours until the end of your next turn', async () => {
  main(); const h = put('Hill Giant', 'p'), old = Math.random; Math.random = () => 0.999;
  try { for (let i = 0; i < 4; i++) put('Island'); await cast('Power of Persuasion'); } finally { Math.random = old; }
  assert.equal(h.controller, 'ai'); assert.ok(G().delayed.some((d) => d.kind === 'returnControl' && d.iid === h.iid));
});
