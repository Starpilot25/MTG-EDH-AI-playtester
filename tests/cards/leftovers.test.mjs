// Cases, Classes, Strive, the Runes and a list of single cards that were known to be wrong
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, E, R, C, TR, put } = T;
const G = () => S.G.s;
const main = (pod = 1) => { T.fresh({ active: 'ai', library: 0, pod }); G().step = 'main1'; for (const p of S.seats()) for (const x of ['Forest', 'Hill Giant', 'Opt', 'Serra Angel', 'Island', 'Sol Ring', 'Wind Drake']) put(x, p, 'library'); };
const ev = async (e) => { S.queueEvent(e); await T.settle(); };
const bump = () => { G().bfv++; };
const lands = (o) => { for (const [n, k] of Object.entries(o)) for (let i = 0; i < k; i++) put(n); };
const cast = async (n) => { const c = put(n, 'ai', 'hand'), [o] = C.castOptions('ai', c); await T.withTimeout(C.castSpell('ai', c.iid, o, T.env('ai'))); await T.settle(); return S.card(c.iid); };
const untapped = () => S.cardsIn('ai', 'battlefield').filter((c) => R.isLand(c) && !c.tapped).length;

test('Cases: solved at your end step when the condition is met, and only then does the solved text work', async () => {
  main(); const c = put('Case of the Locked Hothouse'); await ev({ type: 'endStep', active: 'ai' }); assert.ok(!c.solved);
  lands({ Forest: 7 }); await ev({ type: 'endStep', active: 'p' }); assert.ok(!c.solved); assert.ok(!/top of your library/.test(R.oracle(c)));
  await ev({ type: 'endStep', active: 'ai' }); assert.ok(c.solved); assert.ok(/top of your library/.test(R.oracle(c)));
  main(); const g = put('Case of the Gateway Express'), b = put('Grizzly Bears'); bump(); assert.equal(R.power(b), 2);
  for (const n of ['Hill Giant', 'Serra Angel', 'Wind Drake']) await ev({ type: 'attacks', iid: put(n).iid, defender: 'p', controller: 'ai' });
  await ev({ type: 'endStep', active: 'ai' }); assert.ok(g.solved); bump(); assert.equal(R.power(b), 3);
  main(); const k = put("Case of the Gorgon's Kiss"); bump(); assert.equal(R.isCreature(k), false); k.solved = true; bump(); assert.equal(R.isCreature(k), true); assert.equal(R.power(k), 4); assert.ok(R.hasKw(k, 'deathtouch'));
  for (const c0 of T.pool.filter((x) => /^Case of/.test(x.name))) { const cond = c0.oracle_text.match(/To solve — (.+?)\. \(/)[1]; main(); assert.notEqual(E.evalCond(cond, { me: 'ai', src: put(c0.name) }), null, cond); }
});
test('Classes offer their next level, one at a time', async () => {
  main(); lands({ Forest: 10 }); const c = put('Druid Class'); bump(); const lv = () => E.activatedAbilities(c).filter((a) => a.kind === 'classlevel').map((a) => a.level);
  assert.deepEqual(lv(), [2]); await C.activateAbility('ai', c, E.activatedAbilities(c).find((a) => a.kind === 'classlevel'), T.env('ai')); await T.settle(); assert.equal(c.classLevel, 2); assert.deepEqual(lv(), [3]);
  for (const x of T.pool.filter((y) => /\bClass\b/.test(y.type_line || '') && /: Level 2/.test(y.oracle_text || ''))) { main(); const k = put(x.name); bump(); assert.ok(E.activatedAbilities(k).some((a) => a.kind === 'classlevel'), x.name); }
});
test('Strive: each target after the first is paid for', async () => {
  main(); lands({ Mountain: 2 }); for (const n of ['Serra Angel', 'Grizzly Bears', 'Hill Giant']) put(n); await cast('Twinflame'); assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 1);
  main(); lands({ Mountain: 5 }); for (const n of ['Serra Angel', 'Grizzly Bears', 'Hill Giant']) put(n); await cast('Twinflame'); assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 2); assert.equal(untapped(), 0);
  main(); lands({ Swamp: 7 }); for (const n of ['Serra Angel', 'Shivan Dragon', 'Hill Giant']) put(n, 'p'); await cast('Silence the Believers'); assert.equal(T.count('p', 'battlefield'), 1);
  main(3); lands({ Plains: 5 }); for (const o of S.opponents('ai')) put('Grizzly Bears', o); await cast('Call the Coppercoats'); assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 2);
});
test('Fireball splits X evenly and costs {1} more per extra target', async () => {
  main(); lands({ Mountain: 6 }); put('Grizzly Bears', 'p'); put('Wind Drake', 'p'); await cast('Fireball'); assert.deepEqual(T.names('p'), []); assert.equal(untapped(), 0);
});
test('Runes work on an Equipment as well, whichever came first, and stop when they leave', async () => {
  for (const first of [0, 1]) {
    main(); const r = put('Rune of Might'), q = put('Bonesplitter'), g = put('Grizzly Bears');
    if (first) { E.attachTo(r, q); E.attachTo(q, g); } else { E.attachTo(q, g); E.attachTo(r, q); }
    bump(); assert.equal(R.power(g), 5); assert.ok(R.hasKw(g, 'trample'));
    S.move(r.iid, 'graveyard'); await T.settle(); bump(); assert.equal(R.power(g), 4); assert.ok(!R.hasKw(g, 'trample'));
  }
});
test('Clone Shell, Hide in Plain Sight, Conduit of Storms, Oblivious Bookworm, Mindstorm Crown', async () => {
  main(); const c = put('Clone Shell'); await T.settle(); assert.equal(S.cardsIn('ai', 'exile').filter((x) => x.faceDown).length, 1); assert.equal(T.count('ai', 'hand'), 0); S.move(c.iid, 'graveyard'); await T.settle(); assert.deepEqual(T.names('ai').length, 1);
  main(); const h = await T.resolve('Look at the top five cards of your library, cloak two of them, and put the rest on the bottom of your library in a random order.', put('Hide in Plain Sight', 'ai', 'graveyard')); assert.deepEqual(h.byHand, []); assert.equal(S.cardsIn('ai', 'battlefield').filter((x) => x.faceDown && x.wardTwo).length, 2); assert.equal(T.count('ai', 'library'), 5);
  main(); await ev({ type: 'attacks', iid: put('Conduit of Storms').iid, defender: 'p', controller: 'ai' }); assert.equal(((G().pool || {}).ai || []).length, 0); await ev({ type: 'main2', active: 'ai' }); assert.deepEqual(G().pool.ai, ['R']);
  main(); const b = put('Oblivious Bookworm'), t = TR.triggersOf(b)[0].text; await T.resolve(t, b); assert.equal(T.count('ai', 'hand'), 0); G().ts.ai.turnedUp = true; await T.resolve(t, b); assert.equal(T.count('ai', 'hand'), 1);
  main(); const m = put('Mindstorm Crown'), x = TR.triggersOf(m)[0].text; G().handAtStart = { ai: 0 }; await T.resolve(x, m); assert.equal(T.count('ai', 'hand'), 1); G().handAtStart = { ai: 1 }; await T.resolve(x, m); assert.equal(T.count('ai', 'hand'), 1); assert.equal(T.life('ai'), 39);
});
test('Immovable Rod holds a permanent only while it stays tapped; Modify Memory really swaps', async () => {
  main(); const r = put('Immovable Rod'), a = put('Serra Angel', 'p'); r.tapped = true; await T.resolve(E.activatedAbilities(r)[0].text, r); bump(); assert.ok(!R.hasKw(a, 'flying')); assert.ok(!R.canAttack(a)); r.tapped = false; bump(); assert.ok(R.hasKw(a, 'flying')); assert.ok(R.canAttack(a));
  const text = 'Exchange control of two target creatures controlled by different players. If you control neither creature, draw three cards.';
  main(); put('Grizzly Bears'); put('Serra Angel', 'p'); await T.resolve(text, put('Modify Memory', 'ai', 'graveyard')); assert.deepEqual(T.names('ai'), ['Serra Angel']); assert.equal(T.count('ai', 'hand'), 0);
  main(2); const [o1, o2] = S.opponents('ai'); put('Grizzly Bears', o1); put('Serra Angel', o2); await T.resolve(text, put('Modify Memory', 'ai', 'graveyard')); assert.equal(T.count('ai', 'hand'), 3);
});
test('Sunfire Torch, Kotose, Barbara Wright, Emblazoned Golem, Party Dude, Professor Hojo', async () => {
  main(); const q = put('Sunfire Torch'), g = put('Grizzly Bears'); E.attachTo(q, g); bump(); await ev({ type: 'attacks', iid: g.iid, defender: 'p', controller: 'ai' }); assert.equal(q.zone, 'graveyard'); assert.equal(T.life('p'), 38);
  main(); put('Opt', 'p', 'graveyard'); const k = put('Kotose, the Silent Spider'); await T.settle(); lands({ Forest: 2 }); bump(); const ex = S.cardsIn('p', 'exile'); assert.equal(ex.length, 2); assert.ok(ex.every((c) => C.castOptions('ai', c).length)); await C.castSpell('ai', ex[0].iid, C.castOptions('ai', ex[0])[0], T.env('ai')); await T.settle(); assert.equal(C.castOptions('ai', ex[1]).length, 0); assert.ok(k);
  main(); put('Barbara Wright'); let asked = ''; T.forceChoose('ai', (r) => { if (/Read ahead/.test(r.prompt)) { asked = r.prompt; return 2; } }); const sg = put('The Eldest Reborn'); await T.settle(); assert.ok(asked); assert.ok(sg);
  main(); lands({ Forest: 7, Plains: 1 }); assert.equal(R.power(await cast('Emblazoned Golem')), 3); // {2}, then only {G}{W} can go to X
  main(); const pd = put('Party Dude'); pd.classLevel = 3; bump(); assert.ok(TR.triggersOf(pd).some((t) => /target attacking creature/.test(t.text)));
  main(); put('Professor Hojo'); put('Grizzly Bears'); const w = put('Loxodon Warhammer'), w2 = put('Loxodon Warhammer'); lands({ Forest: 4 }); bump(); for (const e of [w, w2]) await C.activateAbility('ai', e, E.activatedAbilities(e).find((a) => a.kind === 'equip'), T.env('ai')); await T.settle(); assert.equal(untapped(), 0); assert.ok(w.attachedTo && w2.attachedTo); // {1}, then {3}
});
test('Lure: everything that can block it does, printed on the creature, an Aura or an Equipment', async () => {
  const { planBlocks } = await import('../../public/js/aicombat.js');
  for (const [n, worn] of [['Nessian Boar'], ['Hill Giant', 'Lure'], ['Hill Giant', 'Nemesis Mask'], ['Hill Giant', null]]) {
    main(); G().active = 'p'; const a = put(n, 'p'); if (worn) E.attachTo(put(worn, 'p'), a); put('Shivan Dragon', 'p'); put('Llanowar Elves'); put('Elvish Mystic'); bump();
    G().combat = { by: 'p', attackers: [a.iid], targets: {}, blocks: {} };
    assert.equal(Object.values(planBlocks('ai', [a.iid])).flat().length, worn === null ? 0 : 2, `${n} ${worn}`);
  }
});
test('opening hands: Leylines start on the battlefield, the Chancellors do their thing at the first upkeep', async () => {
  const open = async (n, first = 'ai') => { main(); G().first = first; const c = put(n, 'ai', 'hand'); put('Hill Giant', 'ai', 'hand'); await T.GM.openingHands(); return c; };
  assert.equal((await open('Leyline of Sanctity')).zone, 'battlefield'); assert.equal((await open('Quicksilver, Brash Blur')).zone, 'battlefield'); assert.equal((await open('Hill Giant')).zone, 'hand');
  assert.equal((await open('Gemstone Caverns')).zone, 'hand'); const g = await open('Gemstone Caverns', 'p'); assert.equal(g.zone, 'battlefield'); assert.equal(g.counters.luck, 1); assert.equal(T.count('ai', 'hand'), 0);
  await open('Chancellor of the Dross'); await ev({ type: 'upkeep', active: 'p' }); assert.equal(T.life('p'), 37); assert.equal(T.life('ai'), 43); await ev({ type: 'upkeep', active: 'ai' }); assert.equal(T.life('p'), 37);
  await open('Chancellor of the Tangle'); await ev({ type: 'mainPhase', active: 'ai' }); assert.deepEqual(G().pool.ai, ['G']);
  await open('Chancellor of the Annex'); G().active = 'p'; const e = put('Memnite', 'p', 'hand'); bump(); await C.castSpell('p', e.iid, C.castOptions('p', e)[0], T.env('p')); await T.settle(); assert.equal(e.zone, 'graveyard');
  const e2 = put('Memnite', 'p', 'hand'); bump(); await C.castSpell('p', e2.iid, C.castOptions('p', e2)[0], T.env('p')); await T.settle(); assert.equal(e2.zone, 'battlefield');
});
test('abilities given to others: outlast, modular, living weapon; Weftwalking, Gavi, Triarch Stalker, Ashes of the Fallen, Sanctuary Blade', async () => {
  main(); put('Arcus Acolyte'); const o = put('Grizzly Bears'); bump(); assert.equal(E.activatedAbilities(o).length, 1); o.counters['+1/+1'] = 1; bump(); assert.equal(E.activatedAbilities(o).length, 0);
  main(); put('Blaster, Combat DJ'); bump(); const st = put('Steel Overseer'); await T.settle(); assert.equal(st.counters['+1/+1'], 1);
  main(); put('Ekthi, Contaminator Priest'); bump(); const eq = put('Bonesplitter'); await T.settle(); assert.ok(eq.attachedTo);
  main(); put('Weftwalking'); const d = put('Shivan Dragon', 'ai', 'hand'), h = put('Hill Giant', 'ai', 'hand'); bump(); await C.castSpell('ai', d.iid, C.castOptions('ai', d).find((x) => x.free), T.env('ai')); await T.settle(); bump(); assert.equal(d.zone, 'battlefield'); assert.ok(!C.castOptions('ai', h).some((x) => x.free));
  main(); put('Gavi, Nest Warden'); const w = put('Windcaller Aven', 'ai', 'hand'); bump(); assert.equal(E.zoneAbilities(w)[0].mana, '{0}'); await ev({ type: 'cycle', iid: w.iid, pid: 'ai' }); assert.equal(E.zoneAbilities(w)[0].mana, '{U}');
  main(); const t = put('Triarch Stalker'), x = put('Hill Giant'); await T.resolve('choose an opponent.', t); G().combat = { by: 'ai', attackers: [x.iid], blocks: {}, targets: { [x.iid]: 'p' } }; x.attacking = true; bump(); assert.ok(R.hasKw(x, 'menace'));
  main(); put('Ashes of the Fallen').chosenType = 'Kavu'; const y = put('Hill Giant', 'ai', 'graveyard'); bump(); assert.ok(R.hasSubtype(y, 'Kavu'));
  main(); const q = put('Sanctuary Blade'), z = put('Hill Giant'), dr = put('Shivan Dragon', 'p'); E.attachTo(q, z); await T.settle(); bump(); assert.equal(q.chosenColor, 'red'); assert.equal(E.canTarget(z, 'p', put('Lightning Bolt', 'p', 'hand')), false); assert.equal(E.canTarget(z, 'p', put('Murder', 'p', 'hand')), true); assert.ok(dr);
});
test('Dark Matter Manipulator counts sevens; Sagas gain abilities as printed; energy is really paid', async () => {
  main(); const c = put('Dark Matter Manipulator'), p0 = R.power(c); for (let i = 0; i < 15; i++) put('Forest', 'ai', 'graveyard'); bump(); assert.equal(R.power(c), p0 + 4);
  main(); const s = put('Down in the Valley'); await T.resolve(TR.triggersOf(s)[1].text, s); bump(); put('Forest'); await T.settle(); assert.ok(T.names('ai').some((n) => /Elf/.test(n)));
  main(); const h = put('Huatli, Poet of Unity'); h.face = 1; bump(); await T.resolve(TR.triggersOf(h)[1].text, h); bump(); assert.ok(R.manaAbility(put('Grizzly Bears')));
  main(); const v = put('Vault 112: Sadistic Simulation'); await T.settle(); G().players.ai.counters.energy = 4; await T.resolve('Pay any amount of {E}. If you paid one or more {E} this way, shuffle your library, then exile that many cards from the top. You may play one of those cards without paying its mana cost.', v); assert.equal(G().players.ai.counters.energy, 0);
});
test("Titania's Song, Enduring Renewal, Circu, Lymph Sliver, Kosei, Magnigoth Treefolk, Heart of Kiran, Unpredictable Cyclone", async () => {
  main(); put("Titania's Song"); const r = put('Sol Ring'); bump(); assert.ok(R.isCreature(r)); assert.equal(R.power(r), 1); assert.equal(R.manaAbility(r), null);
  main(); put('Enduring Renewal'); put('Hill Giant', 'ai', 'library'); bump(); S.draw('ai', 1); assert.deepEqual(T.names('ai', 'graveyard'), ['Hill Giant']); put('Forest', 'ai', 'library'); S.draw('ai', 1); assert.equal(T.count('ai', 'hand'), 1);
  main(); const ci = put('Circu, Dimir Lobotomist'); put('Opt', 'p', 'exile').exiledWith = ci.iid; const o = put('Opt', 'p', 'hand'), g = put('Ponder', 'p', 'hand'); G().active = 'p'; put('Island', 'p'); bump(); assert.equal(C.castOptions('p', o).length, 0); assert.ok(C.castOptions('p', g).length);
  main(); put('Lymph Sliver'); const s = put('Muscle Sliver'); bump(); await T.resolve('~ deals 2 damage to target creature.', put('Shock', 'p', 'graveyard'), 'p'); assert.equal(S.cardsIn('ai', 'battlefield').reduce((a, c) => a + c.damage, 0), 1); assert.equal(s.zone, 'battlefield');
  main(); const k = put('Kosei, Penitent Warlord'); E.attachTo(put('Bonesplitter'), k); E.attachTo(put('Rancor'), k); bump(); assert.equal(TR.triggersOf(k).length, 0); k.counters['+1/+1'] = 1; bump(); assert.equal(TR.triggersOf(k).length, 1);
  main(); const m = put('Magnigoth Treefolk'), b = put('Hill Giant', 'p'); lands({ Forest: 1 }); put('Island', 'p'); bump(); assert.ok(R.canBlock(b, m)); put('Forest', 'p'); bump(); assert.ok(!R.canBlock(b, m));
  main(); const h = put('Heart of Kiran'), w = put('Jace Beleren'); put('Memnite'); w.counters.loyalty = 4; bump(); await C.activateAbility('ai', h, E.activatedAbilities(h)[0], T.env('ai')); bump(); assert.equal(w.counters.loyalty, 3); assert.ok(R.isCreature(h));
  main(); put('Unpredictable Cyclone'); lands({ Island: 3 }); const c = put('Windcaller Aven', 'ai', 'hand'); put('Hill Giant', 'ai', 'library'); put('Forest', 'ai', 'library'); bump(); await C.useZoneAbility('ai', c.iid, E.zoneAbilities(c)[0], T.env('ai')); await T.settle(); assert.ok(T.names('ai').includes('Hill Giant')); assert.equal(T.count('ai', 'hand'), 0);
});
test('Recover, Meatsqueak, Warmonger\'s Chariot, Mechan Shieldmate, Crackling Emergence, Gift of the Deity, Kaya, Leechcraft, Cursed Rack', async () => {
  main(); lands({ Swamp: 4 }); const gh = put('Grim Harvest', 'ai', 'graveyard'); S.destroy(put('Hill Giant').iid); await T.settle(); assert.equal(gh.zone, 'hand'); assert.equal(untapped(), 1);
  main(); const g2 = put('Grim Harvest', 'ai', 'graveyard'); S.destroy(put('Hill Giant').iid); await T.settle(); assert.equal(g2.zone, 'exile');
  main(); put('Meatsqueak, Hoard Lord'); const sq = put('Toski, Bearer of Secrets'); S.createToken(S.genericTokenDef(0, 0, 'Food'), 'ai', 13); await T.settle(); bump(); assert.equal(R.power(sq), 4);
  main(); const w = put('Wall of Omens'); bump(); assert.ok(!R.canAttack(w)); E.attachTo(put("Warmonger's Chariot"), w); bump(); assert.ok(R.canAttack(w));
  main(); const l = put('Forest'), au = put('Crackling Emergence'); E.attachTo(au, l); bump(); S.destroy(l.iid); await T.settle(); assert.equal(l.zone, 'battlefield'); assert.equal(au.zone, 'graveyard');
  main(); const el = put('Llanowar Elves'), gd = put('Gift of the Deity'); E.attachTo(gd, el); bump(); assert.equal(R.power(el), 2); const { lures } = await import('../../public/js/blockrules.js'); assert.ok(lures(el)); const bk = put('Black Knight'); E.attachTo(gd, bk); bump(); assert.ok(!lures(bk));
  main(); const bg = put('Slippery Bogle', 'p'), mu = put('Murder', 'ai', 'hand'); assert.ok(!E.canTarget(bg, 'ai', mu)); put('Kaya, Bane of the Dead'); bump(); assert.ok(E.canTarget(bg, 'ai', mu));
  main(); const h = put('Hill Giant'); E.attachTo(put('Bewitching Leechcraft'), h); h.tapped = true; h.counters['+1/+1'] = 1; S.untapAll('ai'); assert.ok(!h.tapped); h.tapped = true; S.untapAll('ai'); assert.ok(h.tapped);
  main(); put('Cursed Rack'); await T.settle(); bump(); assert.equal(T.ST.maxHandSize('p'), 4);
});
test('Auras that change a land: Spreading Seas, Lush Growth, Nylea\'s Presence; exploit given by Henry Wu', () => {
  const on = (n) => { main(); const f = put('Wasteland'), a = put(n); E.attachTo(a, f); bump(); return f; };
  const s = on('Spreading Seas'); assert.ok(R.hasSubtype(s, 'Island')); assert.deepEqual(R.manaAbility(s).colors, ['U']); assert.equal(E.activatedAbilities(s).filter((a) => a.kind === 'ability').length, 0);
  const l = on('Lush Growth'); assert.deepEqual([...R.manaAbility(l).colors].sort(), ['G', 'R', 'W']);
  const n = on("Nylea's Presence"); assert.equal(R.manaAbility(n).colors.length >= 5, true);
  main(); put('Henry Wu, InGen Geneticist'); const h = put('Thalia, Guardian of Thraben'), g = put('Hill Giant'); bump(); assert.ok(R.hasKw(h, 'exploit')); assert.ok(!R.hasKw(g, 'exploit'));
});
