// Cards that must respect what their text allows: sizes, kinds, zones and whole conditions.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const { S, E } = T;
T.loadPool();
const zone = (c) => T.card(c).zone;
const setup = (o = {}) => { T.fresh({ active: 'ai', library: 20, ...o }); S.G.s.step = 'main1'; };
const plains = (n, l = 'Plains') => { for (let i = 0; i < n; i++) T.put(l, 'ai'); };
const cast = async (name) => {
  const c = T.card(T.put(name, 'ai', 'hand'));
  await T.C.castSpell('ai', c.iid, T.C.castOptions('ai', c)[0], T.env('ai'));
  await T.settle();
  return c;
};

test('Approach of the Second Sun wins on the second cast, not the first', async () => {
  setup(); plains(7);
  const a = await cast('Approach of the Second Sun');
  assert.ok(!S.G.s.winner);
  assert.equal(S.G.s.players.ai.life, 47);
  const lib = S.zoneOf('ai', 'library');
  assert.equal(lib.length - lib.indexOf(a.iid), 7);
  for (const c of S.cardsIn('ai', 'battlefield')) c.tapped = false;
  await cast('Approach of the Second Sun');
  assert.equal(S.G.s.winner, 'ai');
});

test('mana value X: only a target of that size', async () => {
  setup();
  const big = T.put('Hill Giant', 'p'), small = T.put('Grizzly Bears', 'p');
  await T.resolve('Gain control of target creature with mana value X.', T.put('Entrancing Melody', 'ai', 'graveyard'), 'ai', { x: 2 });
  assert.equal(T.card(big).controller, 'p');
  assert.equal(T.card(small).controller, 'ai');
  setup();
  const wurm = T.put('Craw Wurm', 'ai', 'graveyard');
  await T.resolve('Return target creature card with mana value X from your graveyard to the battlefield.', T.put('Postmortem Lunge', 'ai', 'graveyard'), 'ai', { x: 2 });
  assert.equal(zone(wurm), 'graveyard');
});

test('the AI picks the X that fits its target', async () => {
  setup(); plains(8, 'Island');
  const g = T.put('Hill Giant', 'p');
  const c = await cast('Repeal');
  assert.equal(zone(g), 'hand');
  assert.equal(zone(c), 'graveyard');
});

test('tutors respect creature types and sizes', async () => {
  setup({ library: 0 });
  const giant = T.put('Hill Giant', 'ai', 'library');
  const lackey = T.put('Goblin Lackey', 'ai', 'library');
  await T.resolve('Search your library for a Goblin card, reveal it, put it into your hand, then shuffle.', T.put('Goblin Matron', 'ai'));
  assert.equal(zone(giant), 'library');
  assert.equal(zone(lackey), 'hand');
});

test('Isochron Scepter can only imprint a cheap instant', async () => {
  setup();
  const g = T.put('Hill Giant', 'ai', 'hand');
  const s = T.put('Isochron Scepter', 'ai');
  const text = 'you may exile an instant card with mana value 2 or less from your hand.';
  await T.resolve(text, s);
  assert.equal(zone(g), 'hand');
  const b = T.put('Lightning Bolt', 'ai', 'hand');
  await T.resolve(text, s);
  assert.equal(zone(b), 'exile');
});

test('Mirage Mirror and Thespian\'s Stage really copy', async () => {
  setup();
  T.put('Craw Wurm', 'p');
  const m = T.put('Mirage Mirror', 'ai');
  await T.resolve('~ becomes a copy of target artifact, creature, enchantment, or land until end of turn.', m);
  assert.equal(S.cardName(T.card(m)), 'Craw Wurm');
  setup();
  T.put('Island', 'p');
  const t = T.put("Thespian's Stage", 'ai');
  await T.resolve('~ becomes a copy of target land, except it has this ability.', t);
  assert.equal(S.cardName(T.card(t)), 'Island');
});

test('"A and B" needs both, and tribes added later are known', () => {
  setup();
  const c = T.card(T.put('Hill Giant', 'ai'));
  const env = { me: 'ai', src: c, did: [], unknown: [] };
  S.G.s.players.ai.life = 40;
  assert.equal(E.evalCond('you have 30 or more life and an opponent has 10 or less life', env), false);
  S.G.s.players.p.life = 5;
  assert.equal(E.evalCond('you have 30 or more life and an opponent has 10 or less life', env), true);
  for (const w of ['army', 'servo', 'germ', 'romulan']) assert.equal(E.matchesFilter(c, w), false, w);
});

test('Seasons Past goes to the bottom of the library', async () => {
  setup(); plains(6, 'Forest');
  T.put('Hill Giant', 'ai', 'graveyard');
  const c = await cast('Seasons Past');
  assert.equal(S.zoneOf('ai', 'library').indexOf(c.iid), 0);
});

test('Volo\'s Journal notes types and counts them; changelings are creature types only', async () => {
  setup();
  const v = T.put('Volo, Itinerant Scholar', 'ai');
  await T.resolve(T.TR.triggersOf(T.card(v))[0].text, v);
  const j = S.cardsIn('ai', 'battlefield').find((x) => x.token);
  assert.equal(S.cardName(j), "Volo's Journal");
  const g = T.put('Hill Giant', 'ai', 'hand');
  await T.resolve(T.TR.triggersOf(j)[0].text, j, 'ai', { event: { iid: g.iid } });
  const n = S.cardsIn('ai', 'hand').length;
  await T.resolve(E.activatedAbilities(T.card(v))[0].text, v);
  assert.equal(S.cardsIn('ai', 'hand').length, n + 1);
  const f = T.card(T.put('Firdoch Core', 'ai'));
  assert.ok(T.R.hasSubtype(f, 'Elf'));
  assert.ok(!T.R.hasSubtype(f, 'Attraction') && !T.R.hasSubtype(f, 'Equipment'));
});
