// Abilities other cards give to spells and to cards in your hand or graveyard: "Artifact spells you cast have convoke", Underworld Breach …
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, E, R } = T;
T.loadPool();
const G = () => S.G.s;
const main = (active = 'ai') => { T.fresh({ active, library: 0 }); G().step = 'main1'; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const lands = (n = 4) => { for (const l of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) for (let i = 0; i < n; i++) put(l); };
const modes = (c) => C.castOptions('ai', c).map((o) => o.mode);
const cast = async (c, mode) => { const o = C.castOptions('ai', c).find((x) => !mode || x.mode === mode); assert.ok(o, `no way to cast ${S.cardName(c)}${mode ? ` with ${mode}` : ''}`); await T.withTimeout(C.castSpell('ai', c.iid, o, T.env('ai'))); await T.settle(); };

test('Underworld Breach, Lier and Return the Past: cast from the graveyard', async () => {
  main(); lands();
  const giant = put('Hill Giant', 'ai', 'graveyard'), bolt = put('Divination', 'ai', 'graveyard');
  for (let i = 0; i < 3; i++) put('Grizzly Bears', 'ai', 'graveyard');
  assert.ok(!modes(giant).includes('escape'));
  put('Underworld Breach');
  assert.ok(modes(giant).includes('escape'));
  await cast(giant, 'escape');
  assert.equal(giant.zone, 'battlefield');
  put('Lier, Disciple of the Drowned');
  assert.ok(modes(bolt).includes('flashback'));
});
test('convoke, improvise and delve given to spells', () => {
  main();
  put('Chief Engineer');
  assert.ok(R.hasKw(put('Sol Ring', 'ai', 'hand'), 'convoke'));
  assert.ok(!R.hasKw(put('Shock', 'ai', 'hand'), 'convoke'));
  put('Inspiring Statuary');
  assert.ok(R.hasKw(put('Hill Giant', 'ai', 'hand'), 'improvise'));
  assert.ok(!R.hasKw(put('Sol Ring', 'p', 'hand'), 'convoke'), 'only your own spells');
});
test('affinity given to spells lowers the cost', () => {
  main();
  const c = put('Hill Giant', 'ai', 'hand');
  put('Tezzeret, Master of the Bridge'); put('Sol Ring'); put('Sol Ring');
  assert.equal(C.effectiveCost('ai', c, C.castOptions('ai', c)[0]).generic, -2);
});
test('cascade from Quandrix and The First Sliver', async () => {
  main(); lands();
  put('Forest', 'ai', 'library'); const elf = put('Llanowar Elves', 'ai', 'library');
  put('The First Sliver');
  await cast(put('Muscle Sliver', 'ai', 'hand'));
  assert.equal(elf.zone, 'battlefield');
});
test('unearth, scavenge and cycling given to cards', () => {
  main();
  const g = put('Hill Giant', 'ai', 'graveyard'), h = put('Hill Giant', 'ai', 'hand');
  put('Sedris, the Traitor King'); put('Rhet-Tomb Mystic'); put('Varolz, the Scar-Striped');
  const kinds = (c) => E.zoneAbilities(c).map((a) => a.kind).sort();
  assert.deepEqual(kinds(g), ['scavenge', 'unearth']);
  assert.deepEqual(kinds(h), ['cycling']);
});
test('the first spell each turn: Maelstrom Nexus', async () => {
  main(); lands();
  put('Maelstrom Nexus');
  const a = put('Shock', 'ai', 'hand'), b = put('Hill Giant', 'ai', 'hand');
  assert.ok(R.hasKw(a, 'cascade'));
  await cast(b);
  G().bfv++;
  assert.ok(!R.hasKw(a, 'cascade'));
});
test('Prismari gives storm; Cast Through Time gives rebound', async () => {
  main(); lands();
  for (let i = 0; i < 12; i++) put('Forest', 'ai', 'library');
  put('Prismari, the Inspiration');
  await cast(put('Grizzly Bears', 'ai', 'hand'));
  const before = G().players.ai.zones.hand.length;
  await cast(put('Divination', 'ai', 'hand'));
  assert.equal(G().players.ai.zones.hand.length, before + 4, 'the original and one storm copy');
  main(); lands();
  for (let i = 0; i < 6; i++) put('Forest', 'ai', 'library');
  put('Cast Through Time');
  const d = put('Divination', 'ai', 'hand');
  await cast(d);
  assert.equal(d.zone, 'exile');
});
test('abilities given to your creatures: Tyvar the Bellicose, Cursed Wombat, Extraction Integrant', async () => {
  main(); put('Tyvar the Bellicose'); const e = put('Llanowar Elves'); const bears = put('Grizzly Bears', 'ai', 'hand'); put('Forest');
  await cast(bears); assert.equal(T.card(e).counters['+1/+1'], 1);
  main(); put('Cursed Wombat'); const b = put('Grizzly Bears'); S.addCounters(b, '+1/+1', 1); await T.settle(); assert.equal(T.card(b).counters['+1/+1'], 2);
  S.addCounters(b, '+1/+1', 1); await T.settle(); assert.equal(T.card(b).counters['+1/+1'], 3);
  main(); put('Extraction Integrant'); const o = put('Ornithopter'), g = put('Hill Giant', 'p'); assert.ok(R.hasKw(o, 'menace'));
  S.queueEvent({ type: 'blocks', iid: g.iid, attacker: o.iid, defender: 'p' }); await T.settle(); assert.equal(R.power(T.card(g)), 2);
});
