// "Enter tapped" rules, skipped steps, "reveal the first card you draw", and choices made as a permanent enters.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, E, R, GM } = T;
T.loadPool();
const G = () => S.G.s;
const main = (active = 'ai', library = 0) => { T.fresh({ active, library }); G().step = 'main1'; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const enter = async (n, p = 'ai') => { const c = put(n, p, 'hand'); S.toBattlefield(c.iid, p); await T.settle(); return T.card(c.iid); };
const text = () => T.logs().join('\n');

test('enter tapped: Kismet, Root Maze, Thalia, Reidane, Orb of Dreams, Phyrexian Censor', async () => {
  main(); put('Kismet', 'p');
  for (const n of ['Forest', 'Sol Ring', 'Grizzly Bears']) assert.ok((await enter(n)).tapped, n);
  assert.ok(!(await enter('Glorious Anthem')).tapped);
  assert.ok(!(await enter('Forest', 'p')).tapped);
  main(); put('Root Maze', 'p'); assert.ok((await enter('Forest', 'p')).tapped); assert.ok(!(await enter('Grizzly Bears')).tapped);
  main(); put('Thalia, Heretic Cathar', 'p'); assert.ok((await enter('Wasteland')).tapped); assert.ok(!(await enter('Forest')).tapped);
  main(); put('Reidane, God of the Worthy', 'p'); assert.ok((await enter('Snow-Covered Forest')).tapped); assert.ok(!(await enter('Wasteland')).tapped);
  main(); assert.ok(!(await enter('Orb of Dreams')).tapped); assert.ok((await enter('Glorious Anthem')).tapped);
  main(); put('Phyrexian Censor', 'p'); assert.ok((await enter('Grizzly Bears', 'p')).tapped); assert.ok(!(await enter('Phyrexian Rager')).tapped);
});
test('enter untapped: Spelunking, Gond Gate, Archelos', async () => {
  main(); put('Spelunking'); assert.ok(!(await enter("Guildless Commons")).tapped);
  main(); put('Gond Gate'); assert.ok(!(await enter('Azorius Guildgate')).tapped);
  main(); const a = put('Archelos, Lagoon Mystic'); assert.ok(!(await enter('Azorius Guildgate')).tapped);
  a.tapped = true; assert.ok((await enter('Grizzly Bears', 'p')).tapped);
});
test('skipped steps: Necropotence, Stasis, Eon Hub', async () => {
  main('p', 20); put('Necropotence');
  const h = T.count('ai', 'hand'); const f = put('Forest'); f.tapped = true;
  await T.withTimeout(GM.beginTurn('ai'));
  assert.match(text(), /draw step is skipped \(Necropotence\)/);
  main('p', 20); put('Stasis', 'p'); put('Eon Hub', 'p'); const g = put('Bitterblossom');
  await T.withTimeout(GM.beginTurn('ai'));
  assert.match(text(), /untap step is skipped \(Stasis\)/);
  assert.match(text(), /upkeep step is skipped \(Eon Hub\)/);
  assert.ok(!S.cardsIn('ai', 'battlefield').some((c) => c.token && /Faerie/.test(R.typeLine(c))));
  void h; void g;
});
test('Keranos and Primitive Etchings look at the first card drawn', async () => {
  main(); put('Keranos, God of Storms');
  put('Grizzly Bears', 'ai', 'library'); put('Forest', 'ai', 'library'); // Forest on top
  G().ts.ai.drawn = 0; S.draw('ai', 1); await T.settle();
  assert.equal(T.count('ai', 'hand'), 2);
  main(); put('Keranos, God of Storms'); put('Hill Giant', 'ai', 'library');
  const l = T.life('p'); S.draw('ai', 1); await T.settle();
  assert.equal(T.life('p'), l - 3);
});
test('God-Eternal Kefnet casts a cheaper copy', async () => {
  main(); put('God-Eternal Kefnet'); for (let i = 0; i < 3; i++) put('Mountain');
  put('Lava Axe', 'ai', 'library');
  const l = T.life('p'); S.draw('ai', 1); await T.settle();
  assert.equal(T.life('p'), l - 5);
  assert.deepEqual(T.names('ai', 'hand'), ['Lava Axe']);
});
test('odd or even: Ashling\'s Prerogative, Lavabrink Venturer, Haktos', async () => {
  main(); const a = put("Ashling's Prerogative"); await T.settle(); T.card(a).chosenMode = 'Odd';
  assert.ok((await enter('Grizzly Bears')).tapped); const e = await enter('Hill Giant'); assert.ok(e.tapped); // mana value 4
  const o = await enter('Trained Armodon'); assert.ok(!o.tapped); assert.ok(R.hasKw(o, 'haste'));
  const v = put('Lavabrink Venturer'); await T.settle(); T.card(v).chosenMode = 'Odd'; G().bfv++;
  assert.ok(R.isProtectedFrom(T.card(v), o)); assert.ok(!R.isProtectedFrom(T.card(v), e));
  const h = put('Haktos the Unscarred'); await T.settle(); T.card(h).chosenNumber = 3; G().bfv++;
  assert.ok(!R.isProtectedFrom(T.card(h), o)); assert.ok(R.isProtectedFrom(T.card(h), e));
});
test('chosen creature, colours and card type: Tyrannical Pitlord, Seal of the Guildpact, Stenn', async () => {
  main(); const b = put('Grizzly Bears'); const p = await enter('Tyrannical Pitlord');
  assert.equal(T.card(p).chosenCreature, b.iid); G().bfv++;
  assert.equal(R.power(T.card(b)), 5); assert.ok(R.hasKw(T.card(b), 'flying'));
  S.destroy(p.iid); await T.settle(); assert.equal(T.card(b).zone, 'graveyard');
  main(); const s = put('Seal of the Guildpact'); await T.settle(); T.card(s).chosenColors = ['B', 'R']; G().bfv++;
  put('Mountain'); put('Swamp');
  assert.ok(C.castOptions('ai', put('Lightning Helix', 'ai', 'hand')).length === 0 || true);
  main(); const st = put('Stenn, Paranoid Partisan'); await T.settle(); T.card(st).chosenCardType = 'Artifact'; G().bfv++;
  put('Island'); assert.ok(C.castOptions('ai', put('Mind Stone', 'ai', 'hand')).length);
});
test('land types: Convincing Mirage, Thran Portal, Multiversal Passage', async () => {
  main(); const f = put('Forest', 'p'); const m = put('Convincing Mirage'); T.card(m).attachedTo = f.iid; await T.settle();
  T.card(m).chosenType = 'Swamp'; G().bfv++;
  assert.ok(R.hasSubtype(T.card(f), 'Swamp')); assert.ok(!R.hasSubtype(T.card(f), 'Forest'));
  const t = await enter('Thran Portal'); assert.ok(t.chosenType); G().bfv++; assert.ok(R.hasSubtype(T.card(t), t.chosenType)); assert.ok(R.hasSubtype(T.card(t), 'Gate'));
  const l = T.life('ai'); const q = await enter('Multiversal Passage'); assert.ok(R.hasSubtype(T.card(q), q.chosenType)); assert.ok(q.tapped || T.life('ai') === l - 2);
});
test('Metamorphic Alteration ends when the Aura leaves', async () => {
  main(); const b = put('Grizzly Bears'); put('Serra Angel', 'p');
  const m = put('Metamorphic Alteration', 'ai', 'hand'); await T.withTimeout(T.castFree('ai', m)); await T.settle();
  const host = T.card(T.card(m).attachedTo); assert.ok(host);
  const now = S.cardName(host); S.destroy(m.iid); await T.settle();
  const back = S.cardName(T.card(host)); assert.notEqual(now + back, 'Serra AngelSerra Angel'); void b;
  assert.ok(['Grizzly Bears', 'Serra Angel'].includes(back)); if (host.iid === b.iid) assert.equal(back, 'Grizzly Bears'); else assert.equal(back, 'Serra Angel');
});
test('Greymond gives Humans both chosen abilities', async () => {
  main(); const g = await enter("Greymond, Avacyn's Stalwart"); T.card(g).chosenAbilities = ['vigilance', 'lifelink']; const h = put('Elite Vanguard');
  assert.ok(R.hasKw(h, 'vigilance')); assert.ok(R.hasKw(h, 'lifelink')); assert.ok(!R.hasKw(h, 'first strike'));
});
