// Ongoing text that used to do nothing, found by tools/dev/dead-lines.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, E, R, C, put } = T;
const G = () => S.G.s;
const bump = () => { G().bfv++; };
const main = (pod = 1) => { T.fresh({ active: 'ai', library: 0, pod }); G().step = 'main1'; for (const p of S.seats()) for (const x of ['Forest', 'Hill Giant', 'Opt', 'Serra Angel', 'Island', 'Sol Ring', 'Wind Drake']) put(x, p, 'library'); };
const lands = (o) => { for (const [n, k] of Object.entries(o)) for (let i = 0; i < k; i++) put(n); bump(); };
const on = (a, h) => { const x = put(a), y = typeof h === 'string' ? put(h) : h; E.attachTo(x, y); bump(); return y; };
const pt = (c) => `${R.power(c)}/${R.toughness(c)}`;
const castC = async (c, at) => { bump(); const e = T.env('ai'), ch = Object.create(e.choosers.ai); if (at) ch.target = async () => ({ iid: at.iid }); const [o] = C.castOptions('ai', c); assert.ok(o, 'no way to cast it'); await T.withTimeout(C.castSpell('ai', c.iid, o, { ...e, choosers: { ...e.choosers, ai: ch } })); await T.settle(); bump(); return S.card(c.iid); };
const cast = (n, at) => castC(put(n, 'ai', 'hand'), at);

test('Fear of Death shrinks by the cards in your graveyard', () => { main(); for (let i = 0; i < 3; i++) put('Opt', 'ai', 'graveyard'); assert.equal(pt(on('Fear of Death', 'Shivan Dragon')), '2/5'); });
test('Gravity Sphere grounds everything; Dense Canopy stops fliers blocking walkers', () => {
  main(); const w = put('Wind Drake'); bump(); assert.ok(R.hasKw(w, 'flying')); put('Gravity Sphere'); bump(); assert.ok(!R.hasKw(w, 'flying'));
  main(); const g = put('Grizzly Bears'), v = put('Serra Angel'), f = put('Wind Drake', 'p'), h = put('Hill Giant', 'p'); bump(); assert.ok(R.canBlock(f, g)); put('Dense Canopy'); bump(); assert.ok(!R.canBlock(f, g)); assert.ok(R.canBlock(f, v)); assert.ok(R.canBlock(h, g));
});
test('Snow landwalk needs a snow land', () => { main(); const c = put('Zombie Musher'), g = put('Grizzly Bears', 'p'); put('Forest', 'p'); bump(); assert.ok(R.canBlock(g, c)); put('Snow-Covered Forest', 'p'); bump(); assert.ok(!R.canBlock(g, c)); });
test('Essence of the Wild: your other creatures enter as copies', async () => { main(); lands({ Forest: 4 }); put('Essence of the Wild'); const c = await cast('Grizzly Bears'); assert.equal(S.cardName(c), 'Essence of the Wild'); assert.equal(pt(c), '6/6'); S.move(c.iid, 'graveyard'); assert.equal(S.cardName(S.card(c.iid)), 'Grizzly Bears'); });
test('Bronze Horse ignores spells that target it while it has company', async () => { for (const [n, d] of [[1, 0], [0, 2]]) { main(); lands({ Mountain: 1 }); const h = put('Bronze Horse', 'p'); if (n) put('Grizzly Bears', 'p'); await cast('Shock', h); assert.equal(h.damage || 0, d); } });
test('Scotty beams a spell up from the graveyard', async () => {
  main(); lands({ Mountain: 2 }); const s = put('Scotty, Miracle Worker'), c = put('Shock', 'ai', 'graveyard'); bump(); assert.equal(C.castOptions('ai', c).length, 0); // needs another creature
  const g = put('Grizzly Bears'); await castC(c); assert.equal(c.zone, 'exile'); assert.equal(g.zone, 'hand'); assert.equal(s.zone, 'battlefield');
});
test('The Holodeck: one permanent card from your graveyard each turn', async () => { main(); lands({ Forest: 6 }); put('The Holodeck'); const a = put('Grizzly Bears', 'ai', 'graveyard'), b = put('Hill Giant', 'ai', 'graveyard'); await castC(a); assert.equal(a.zone, 'battlefield'); assert.equal(C.castOptions('ai', b).length, 0); });
test('Dream Leash takes only a tapped permanent', async () => { main(); lands({ Island: 5 }); const g = put('Grizzly Bears', 'p'), h = put('Serra Angel', 'p'); g.tapped = true; await cast('Dream Leash'); assert.equal(g.controller, 'ai'); assert.equal(h.controller, 'p'); });
test('Guardian Archon reveals its chosen player for protection, once', async () => { main(); const c = put('Guardian Archon'); await T.settle(); bump(); const x = put('Shock', 'p', 'hand'), ab = () => E.activatedAbilities(c).find((a) => /protection/.test(a.text)); await C.activateAbility('ai', c, ab(), T.env('ai')); await T.settle(); assert.ok(R.playerProtectedFrom('ai', x)); assert.ok(R.isProtectedFrom(S.cardsIn('ai', 'battlefield').find((y) => y.protPlayer), x)); });
test('Devour is remembered: cards that count what they ate', async () => {
  const eat = async (n, l) => { main(); lands(l); await T.resolve('Create two 1/1 white Soldier creature tokens.', put('Opt', 'ai', 'graveyard')); for (let i = 0; i < 4; i++) put('Opt', 'p', 'hand'); return [T.count('ai', 'hand'), T.life('ai'), T.count('p', 'hand'), await cast(n)]; };
  let r = await eat('Skullmulcher', { Forest: 6 }); assert.equal(T.count('ai', 'hand'), r[0] + 2);
  r = await eat('Marrow Chomper', { Forest: 3, Swamp: 3 }); assert.equal(T.life('ai'), r[1] + 4);
  r = await eat('Tar Fiend', { Swamp: 7 }); assert.equal(T.count('p', 'hand'), r[2] - 2);
  r = await eat('Hellkite Hatchling', { Forest: 4, Mountain: 4 }); assert.ok(R.hasKw(r[3], 'flying'));
});
test('conditions on the board: Angelic Voices, Homicidal Seclusion, Guardian Beast, Relic Runner', async () => {
  main(); put('Angelic Voices'); const a = put('Serra Angel'); bump(); assert.equal(pt(a), '5/5'); put('Hill Giant'); bump(); assert.equal(pt(a), '4/4');
  main(); put('Homicidal Seclusion'); const b = put('Grizzly Bears'); bump(); assert.equal(pt(b), '5/3'); assert.ok(R.hasKw(b, 'lifelink')); put('Hill Giant'); bump(); assert.equal(pt(b), '2/2');
  main(); const g = put('Guardian Beast'), s = put('Sol Ring'); bump(); assert.ok(R.hasKw(s, 'indestructible')); g.tapped = true; bump(); assert.ok(!R.hasKw(s, 'indestructible'));
  main(); lands({ Mountain: 1 }); const r = put('Relic Runner'), h = put('Hill Giant', 'p'); bump(); assert.ok(R.canBlock(h, r)); await cast('Sol Ring'); assert.ok(!R.canBlock(h, r));
});
test('Auras that count: Aspect of Wolf, Snowblind, Song of Stupefaction, Animate Artifact, Transmogrifying Licid', () => {
  main(); lands({ Forest: 5 }); assert.equal(pt(on('Aspect of Wolf', 'Grizzly Bears')), '4/5');
  main(); for (let i = 0; i < 2; i++) put('Snow-Covered Forest', 'p'); assert.equal(pt(on('Snowblind', put('Serra Angel', 'p'))), '2/2'); for (let i = 0; i < 3; i++) put('Snow-Covered Forest', 'p'); assert.equal(pt(on('Snowblind', put('Serra Angel', 'p'))), '-1/1');
  main(); put('Hill Giant', 'ai', 'graveyard'); put('Sol Ring', 'ai', 'graveyard'); assert.equal(pt(on('Song of Stupefaction', 'Serra Angel')), '2/4');
  main(); const l = on('Animate Artifact', 'Gilded Lotus'); assert.ok(R.isCreature(l)); assert.equal(pt(l), '5/5');
  main(); assert.match(R.typeLine(on('Transmogrifying Licid', 'Hill Giant')), /Artifact/);
});
test('shadow walls, Mystic Decree, Guardians of Oboro', () => {
  for (const n of ['Wall of Diffusion', 'Aetherflame Wall']) { main(); const w = put(n, 'p'), s = put('Dauthi Slayer'); bump(); assert.ok(R.canBlock(w, s), n); assert.ok(!R.canBlock(put('Hill Giant', 'p'), s)); }
  main(); put('Mystic Decree'); const i = put('Segovian Leviathan'); bump(); assert.ok(!R.hasKw(i, 'islandwalk'));
  main(); put('Guardians of Oboro'); const w = put('Wall of Stone'); w.sick = false; bump(); assert.ok(!R.canAttack(w)); on('Bonesplitter', w); assert.ok(R.canAttack(w));
});
test('mana of another kind: Naked Singularity, Reality Twist, Sunglasses of Urza, Case File Auditor', async () => {
  const col = (l, x) => { main(); const f = put(l); put(x); bump(); return R.manaAbility(f).colors.join(''); };
  assert.equal(col('Forest', 'Naked Singularity'), 'B'); assert.equal(col('Plains', 'Naked Singularity'), 'R'); assert.equal(col('Mountain', 'Reality Twist'), 'W'); assert.equal(col('Island', 'Reality Twist'), 'U');
  main(); lands({ Plains: 1 }); put('Sunglasses of Urza'); const v = T.life('p'); await cast('Lightning Bolt'); assert.equal(T.life('p'), v - 3);
  main(); lands({ Island: 2 }); put('Case File Auditor'); assert.equal((await cast('Case of the Gateway Express')).zone, 'battlefield');
});
test('Volrath\'s Shapeshifter is the creature on top of your graveyard', async () => {
  main(); const c = put("Volrath's Shapeshifter"); put('Serra Angel', 'ai', 'graveyard'); await T.settle(); bump(); assert.equal(pt(c), '4/4'); assert.ok(R.hasKw(c, 'flying')); assert.ok(E.activatedAbilities(c).some((a) => /discard/i.test(a.text)));
  put('Opt', 'ai', 'graveyard'); await T.settle(); bump(); assert.equal(pt(c), '0/1'); put('Hill Giant', 'ai', 'graveyard'); await T.settle(); S.move(c.iid, 'hand'); assert.equal(S.cardName(S.card(c.iid)), "Volrath's Shapeshifter");
});
test("lands and untapping: Illusionary Terrain, Sheltered Valley, Shimmer, Freyalise's Winds, Gaea's Liege, Lost Order of Jarkeld", async () => {
  main(); const t = put('Illusionary Terrain'); await T.settle(); t.chosenType = 'Forest'; t.chosenType2 = 'Island'; const f = put('Forest'); bump(); assert.match(R.typeLine(f), /Island/);
  main(); const a = put('Sheltered Valley'), b = put('Sheltered Valley'); assert.deepEqual([a.zone, b.zone], ['graveyard', 'battlefield']);
  main(); const s = put('Shimmer'); await T.settle(); s.chosenType = 'Forest'; const g = put('Forest'), h = put('Island'); T.GM.phasing('ai'); assert.ok(g.phasedOut); assert.ok(!h.phasedOut);
  main(); put("Freyalise's Winds"); const w = put('Hill Giant'); w.tapped = true; w.counters.wind = 2; S.untapAll('ai'); assert.ok(w.tapped); assert.ok(!w.counters.wind); S.untapAll('ai'); assert.ok(!w.tapped);
  main(); lands({ Forest: 3 }); const l = put("Gaea's Liege"); for (let i = 0; i < 5; i++) put('Forest', 'p'); bump(); assert.equal(pt(l), '3/3'); l.attacking = true; G().combat = { by: 'ai', attackers: [l.iid], blocks: {}, targets: { [l.iid]: 'p' } }; bump(); assert.equal(pt(l), '5/5');
  main(); put('Hill Giant', 'p'); const o = put('Lost Order of Jarkeld'); await T.settle(); bump(); assert.equal(pt(o), '2/2');
});
test('Null Summoner casts what it exiled; Retriever Phoenix comes back instead of learning', async () => {
  main(); lands({ Swamp: 9, Island: 9 }); put('Serra Angel', 'p', 'hand'); await cast('Null Summoner'); const [x] = S.cardsIn('p', 'exile'); bump(); assert.equal(C.castOptions('ai', x).length, 0); for (let i = 0; i < 7; i++) put('Opt', 'ai', 'graveyard'); bump(); assert.equal(C.castOptions('ai', x).length, 1);
  main(); const p = put('Retriever Phoenix', 'ai', 'graveyard'); await T.resolve('Learn.', put('Opt', 'ai', 'graveyard')); assert.equal(p.zone, 'battlefield');
});
test('landwalk that can be blocked anyway: Great Wall, Lord Magnus, Gosta Dirk', () => {
  for (const [n, l, a] of [['Great Wall', 'Plains', 'Zodiac Rooster'], ['Lord Magnus', 'Forest', 'Chatterfang, Squirrel General'], ['Gosta Dirk', 'Island', 'Cold-Eyed Selkie']]) { main(); put(l, 'p'); const x = put(a), g = put('Hill Giant', 'p'); bump(); assert.ok(!R.canBlock(g, x), a); put(n); bump(); assert.ok(R.canBlock(g, x), n); }
});
test('abilities a creature has only while enchanted: Freewind Equenaut, Flaring Flame-Kin', () => {
  main(); const f = put('Freewind Equenaut'); bump(); assert.equal(E.activatedAbilities(f).length, 0); on('Holy Strength', f); assert.equal(E.activatedAbilities(f).length, 1);
  main(); const k = on('Holy Strength', 'Flaring Flame-Kin'); assert.equal(pt(k), '5/6'); assert.ok(R.hasKw(k, 'trample')); assert.equal(E.activatedAbilities(k).length, 1);
});
test('Yavimaya Kavu, Rock Hydra, Mirror Golem, Thick-Skinned Goblin', async () => {
  main(); put('Hill Giant'); put('Hill Giant'); put('Elvish Mystic'); const k = put('Yavimaya Kavu'); bump(); assert.equal(pt(k), '3/2');
  main(); const h = put('Rock Hydra', 'p'); h.counters['+1/+1'] = 5; bump(); await T.resolve('~ deals 2 damage to target creature an opponent controls.', put('Hill Giant')); await T.settle(); assert.equal(h.counters['+1/+1'], 3); assert.equal(h.damage || 0, 0);
  main(); const g = put('Mirror Golem'), x = put('Shock', 'ai', 'exile'); x.exiledWith = g.iid; bump(); assert.ok(R.isProtectedFrom(g, put('Shock', 'p', 'hand'))); assert.ok(!R.isProtectedFrom(g, put('Hill Giant', 'p')));
  main(); put('Thick-Skinned Goblin'); const e = put('Mogg War Marshal'); await T.settle(); await T.GM.upkeepKeywords('ai'); assert.equal(e.zone, 'battlefield');
});
test('cards that count copies of themselves in graveyards: Kindle, Flame Burst, Muscle Burst, Accumulated Knowledge', async () => {
  for (const n of ['Kindle', 'Flame Burst']) { main(); lands({ Mountain: 2 }); put(n, 'p', 'graveyard'); put(n, 'ai', 'graveyard'); const l = T.life('p'); await cast(n); assert.equal(T.life('p'), l - 4, n); }
  main(); lands({ Mountain: 2 }); put('Pardic Firecat', 'ai', 'graveyard'); const l = T.life('p'); await cast('Flame Burst'); assert.equal(T.life('p'), l - 3);
  main(); lands({ Forest: 2 }); put('Muscle Burst', 'p', 'graveyard'); const g = put('Grizzly Bears'); await cast('Muscle Burst'); assert.equal(R.power(g), 6);
});
test('colors on the board: Sulam Djinn, Common Cause, Alloy Golem, Melting, Haunting Apparition', async () => {
  main(); const d = put('Sulam Djinn'); bump(); assert.equal(pt(d), '4/4'); put('Hill Giant'); put('Hill Giant'); bump(); assert.equal(pt(d), '6/6');
  main(); put('Common Cause'); const g = put('Grizzly Bears'); bump(); assert.equal(pt(g), '4/4'); put('Hill Giant'); bump(); assert.equal(pt(g), '2/2');
  main(); const a = put('Alloy Golem'); await T.settle(); a.chosenColor = 'R'; bump(); assert.deepEqual(R.colorsOf(a), ['R']);
  main(); put('Melting'); const f = put('Snow-Covered Forest'); bump(); assert.ok(!/Snow/.test(R.typeLine(f)));
  main(); const h = put('Haunting Apparition'); await T.settle(); put('Grizzly Bears', 'p', 'graveyard'); put('Hill Giant', 'p', 'graveyard'); bump(); assert.equal(R.power(h), 2);
});
test('combat: Talruum Piper, Marble Priest, Viashino Bey, Ekundu Cyclops, Rampaging Cyclops, Ogre Enforcer', async () => {
  const B = await import('../../public/js/blockrules.js'), K = await import('../../public/js/combatcost.js');
  main(); const t = put('Talruum Piper'), m = put('Marble Priest'), w = put('Wind Drake', 'p'), h = put('Hill Giant', 'p'), s = put('Wall of Stone', 'p'); bump();
  assert.ok(B.drawnTo(w, t)); assert.ok(!B.drawnTo(h, t)); assert.ok(B.drawnTo(s, m)); assert.ok(!B.drawnTo(h, m));
  const att = (c) => { c.attacking = true; G().step = 'combat'; G().combat = { by: 'ai', attackers: [c.iid], blocks: {}, targets: { [c.iid]: 'p' } }; bump(); };
  main(); const b = put('Viashino Bey'), g = put('Hill Giant'); assert.ok(!K.mustAttackBy(g)); att(b); assert.ok(K.mustAttackBy(g));
  main(); const e = put('Ekundu Cyclops'), g2 = put('Hill Giant'); att(g2); assert.ok(K.mustAttackBy(e));
  main(); const r = put('Rampaging Cyclops'); att(r); assert.equal(R.power(r), 4); G().combat.blocks[r.iid] = [put('Hill Giant', 'p').iid, put('Hill Giant', 'p').iid]; bump(); assert.equal(R.power(r), 2);
  main(); const o = put('Ogre Enforcer', 'p'); for (const n of ['Hill Giant', 'Shivan Dragon']) { await T.resolve('~ deals 3 damage to target creature an opponent controls.', put(n)); await T.settle(); } assert.equal(o.zone, 'battlefield'); await T.resolve('~ deals 4 damage to target creature an opponent controls.', put('Serra Angel')); await T.settle(); assert.equal(o.zone, 'graveyard');
});
test('Harsh Judgment sends the damage back; Stabilizer stops cycling', async () => {
  main(); lands({ Mountain: 1 }); const c = put('Harsh Judgment', 'p'); c.chosenColor = 'R'; const a = T.life('ai'), p = T.life('p'); await cast('Lightning Bolt'); assert.equal(T.life('p'), p); assert.equal(T.life('ai'), a - 3);
  main(); const k = put('Krosan Tusker', 'ai', 'hand'); assert.equal(E.zoneAbilities(k).length, 1); put('Stabilizer'); assert.equal(E.zoneAbilities(k).length, 0);
});
test('Tide Shaper: the land is an Island until Tide Shaper leaves', async () => {
  main(); lands({ Island: 2 }); const l = put('Mountain', 'p'), t = put('Tide Shaper'); t.kicked = true; await T.settle(); bump(); assert.match(R.typeLine(l), /Island/); assert.equal(pt(t), '2/2'); S.move(t.iid, 'graveyard'); await T.settle(); bump(); assert.match(R.typeLine(l), /Mountain/);
});
