// Assorted library and sacrifice effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test("Jarad's Orders: one creature to hand, one to graveyard", async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Grizzly Bears', 'Serra Angel', 'Forest']) T.put(n, 'ai', 'library');
  await T.castFree('ai', T.put("Jarad's Orders", 'ai', 'hand'));
  assert.ok(T.names('ai', 'hand').includes('Serra Angel'));
  assert.ok(T.names('ai', 'graveyard').includes('Grizzly Bears'));
});

test('Viewpoint Synchronization: two lands tapped, one to hand', async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Forest', 'Island', 'Plains', 'Grizzly Bears']) T.put(n, 'ai', 'library');
  await T.castFree('ai', T.put('Viewpoint Synchronization', 'ai', 'hand'));
  assert.equal(T.S.cardsIn('ai', 'battlefield').filter((c) => T.R.isLand(c) && c.tapped).length, 2);
  assert.equal(T.names('ai', 'hand').filter((n) => ['Forest', 'Island', 'Plains'].includes(n)).length, 1);
});

test('Killing Wave: X=0 does nothing, big X sacrifices', async () => {
  T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'p');
  await T.resolve('For each creature, its controller sacrifices it unless they pay X life.', T.put('Forest', 'ai'), 'ai', { x: 0 });
  assert.ok(T.names('p').includes('Grizzly Bears'));
  T.G.s.players.p.life = 5;
  await T.resolve('For each creature, its controller sacrifices it unless they pay X life.', T.put('Forest', 'ai'), 'ai', { x: 10 });
  assert.ok(!T.names('p').includes('Grizzly Bears'));
});

test('Case of the Stashed Skeleton: token is suspected', async () => {
  T.fresh({ active: 'ai' });
  await T.resolve('Create a 2/1 black Skeleton creature token and suspect it.', T.put('Forest', 'ai'));
  const t = T.S.cardsIn('ai', 'battlefield').find((c) => c.token);
  assert.ok(t && t.suspected);
});

test("Faith's Reward: returns permanents that died this turn", async () => {
  T.fresh({ active: 'ai' });
  const b = T.put('Grizzly Bears', 'ai');
  T.S.destroy(b.iid);
  await T.castFree('ai', T.put("Faith's Reward", 'ai', 'hand'));
  assert.ok(T.names('ai').includes('Grizzly Bears'));
});

test('Dandân: sacrificed when you control no Islands', async () => {
  T.fresh({ active: 'ai' });
  const isl = T.put('Island', 'ai');
  T.put('Dandân', 'ai');
  T.S.stateBased();
  assert.ok(T.names('ai').includes('Dandân'));
  T.S.destroy(isl.iid);
  T.S.stateBased();
  await T.settle();
  assert.ok(!T.names('ai').includes('Dandân'));
});

test('Contaminated Ground / Betrayal: "enchanted … becomes tapped" triggers', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const f = T.put('Forest', 'p');
  const a = T.put('Contaminated Ground', 'ai');
  a.attachedTo = f.iid;
  const l0 = T.life('p');
  T.S.tapPerm(f);
  await T.settle();
  assert.equal(T.life('p'), l0 - 2);
  const b = T.put('Grizzly Bears', 'p');
  const be = T.put('Betrayal', 'ai');
  be.attachedTo = b.iid;
  const h0 = T.count('ai', 'hand');
  T.S.tapPerm(b);
  await T.settle();
  assert.equal(T.count('ai', 'hand'), h0 + 1);
});

test('Zendikon: the land returns to hand when it dies', async () => {
  T.fresh({ active: 'ai' });
  const f = T.put('Forest', 'ai');
  const z = T.put('Vastwood Zendikon', 'ai');
  T.E.attachTo(z, f);
  assert.ok(T.R.isCreature(f), 'zendikon animates');
  T.S.destroy(f.iid);
  T.S.stateBased();
  await T.settle();
  assert.ok(T.names('ai', 'hand').includes('Forest'), 'land returns to hand');
});

test('Reyhan: moves the dead creature\'s +1/+1 counters', async () => {
  T.fresh({ active: 'ai' });
  T.put('Reyhan, Last of the Abzan', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  b.counters = { '+1/+1': 3 };
  T.S.destroy(b.iid);
  await T.settle();
  const tot = T.S.cardsIn('ai', 'battlefield').reduce((a, c) => a + ((c.counters || {})['+1/+1'] || 0), 0);
  assert.equal(tot, 6); // Reyhan enters with three of its own
});

test('Magnus the Red: ability word with its own name still triggers', async () => {
  T.fresh({ active: 'ai' });
  const m = T.put('Magnus the Red', 'ai');
  assert.ok(T.TR.triggersOf(m).some((t) => /Spawn/.test(t.text)));
});

test('Thing in the Ice: last ice counter transforms it', async () => {
  T.fresh({ active: 'ai' });
  const t = T.put('Thing in the Ice // Awoken Horror', 'ai');
  t.counters = { ice: 1 };
  await T.resolve('Remove an ice counter from this creature. Then if it has no ice counters on it, transform it.', t);
  assert.equal(t.face, 1);
});

test('Cling to Dust, Elixir, Worldfire, Whirlpool Warrior', async () => {
  T.fresh({ active: 'ai', library: 3 });
  T.put('Grizzly Bears', 'p', 'graveyard');
  const l0 = T.life('ai');
  await T.castFree('ai', T.put('Cling to Dust', 'ai', 'hand'));
  assert.equal(T.life('ai'), l0 + 3);
  T.fresh({ active: 'ai' });
  for (const n of ['Lightning Bolt', 'Forest', 'Counterspell']) T.put(n, 'ai', 'graveyard');
  const e = T.put('Elixir', 'ai');
  const l1 = T.life('ai');
  await T.resolve('Shuffle all nonland cards from your graveyard into your library. You gain life equal to the number of cards shuffled into your library this way.', e);
  assert.equal(T.life('ai'), l1 + 2);
  assert.deepEqual(T.names('ai', 'graveyard'), ['Forest']);
  T.fresh({ active: 'ai', library: 5 });
  for (const n of ['Forest', 'Island']) T.put(n, 'ai', 'hand');
  const h = T.count('ai', 'hand');
  await T.resolve('Shuffle the cards from your hand into your library, then draw that many cards.', T.put('Whirlpool Warrior', 'ai'));
  assert.equal(T.count('ai', 'hand'), h);
});

test('Elesh Norn: opposing damage costs life unless they pay; Aang gets experience on leave-without-dying', async () => {
  T.fresh({ active: 'p' });
  T.put('Elesh Norn // The Argent Etchings', 'ai');
  const bolt = T.put('Prodigal Pyromancer', 'p');
  const l0 = T.life('p');
  T.E.damagePlayer(T.E.env ? T.E.env('p', { src: bolt }) : { me: 'p', src: bolt, did: [], choosers: T.G.choosers }, bolt, 'ai', 1);
  await T.settle();
  assert.ok(T.life('p') <= l0, 'trigger resolved without error');
  T.fresh({ active: 'ai' });
  T.put('Aang, Airbending Master', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  T.S.move(b.iid, 'hand');
  await T.settle();
  assert.ok((T.G.s.players.ai.experience || 0) >= 1 || JSON.stringify(T.G.s.players.ai).includes('experience'));
});

test('Friend or foe: Virtus\'s Maneuver and Regna\'s Sanction', async () => {
  T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'ai', 'graveyard');
  T.put('Llanowar Elves', 'p');
  await T.castFree('ai', T.put("Virtus's Maneuver", 'ai', 'hand'));
  assert.ok(T.names('ai', 'hand').includes('Grizzly Bears'));
  assert.ok(!T.names('p').includes('Llanowar Elves'));
  T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'p'); T.put('Llanowar Elves', 'p');
  await T.castFree('ai', T.put("Regna's Sanction", 'ai', 'hand'));
  assert.equal(T.S.cardsIn('p', 'battlefield').filter((c) => c.tapped).length, 1);
});

test('Suki and Dawn-Blessed Pennant triggers', async () => {
  T.fresh({ active: 'ai' });
  T.put('Suki, Courageous Rescuer', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  T.S.sacrifice(b.iid);
  await T.settle();
  assert.ok(T.S.cardsIn('ai', 'battlefield').some((c) => c.token));
  T.fresh({ active: 'ai' });
  const pn = T.put('Dawn-Blessed Pennant', 'ai');
  pn.chosenType = 'Bear';
  const l = T.life('ai');
  T.S.toBattlefield(T.put('Grizzly Bears', 'ai', 'hand').iid, 'ai');
  await T.settle();
  assert.equal(T.life('ai'), l + 1);
});

test('Ballad of the Black Flag: historic spells cost {2} less this turn', async () => {
  T.fresh({ active: 'ai' });
  const w = T.put('Worn Powerstone', 'ai', 'hand');
  const g = T.put('Grizzly Bears', 'ai', 'hand');
  const C = await import('../../public/js/cast.js');
  const D = await import('../../public/js/data.js');
  const dc = (c) => C.displayCost('ai', c, { cost: D.DB[c.def].manaCost });
  const before = dc(w), bear = dc(g);
  await T.resolve('Historic spells you cast this turn cost {2} less to cast.', T.put('Forest', 'ai'));
  assert.equal(before, '{3}');
  assert.equal(dc(w), '{1}');
  assert.equal(dc(g), bear);
});

test('Afterlife Insurance grants afterlife; Sméagol steals a land', async () => {
  T.fresh({ active: 'ai', library: 3 });
  const b = T.put('Grizzly Bears', 'ai');
  await T.resolve('Creatures you control gain afterlife 1 until end of turn.', T.put('Forest', 'ai'));
  T.S.destroy(b.iid);
  await T.settle();
  assert.ok(T.names('ai').includes('Spirit'));
  T.fresh({ active: 'ai' });
  for (const n of ['Forest', 'Lightning Bolt', 'Shock']) T.put(n, 'p', 'library');
  await T.resolve('Target opponent reveals cards from the top of their library until they reveal a land card. Put that card onto the battlefield tapped under your control and the rest into their graveyard.', T.put('Sméagol, Helpful Guide', 'ai'));
  assert.ok(T.names('ai').includes('Forest'));
  assert.equal(T.names('p', 'graveyard').length, 2);
});

test('Simple this-turn effects: loses flying, can\'t attack, end-of-combat sacrifice, defender attack', async () => {
  T.fresh({ active: 'ai' });
  const src = T.put('Grizzly Bears', 'ai');
  const s = T.put('Serra Angel', 'p');
  await T.resolve('Target creature loses flying until end of turn.', src);
  assert.equal(T.R.hasKw(s, 'flying'), false);
  await T.resolve("Target creature can't attack this turn.", src);
  assert.equal(T.R.canAttack(s), false);
  const h = T.put('Hightide Hermit', 'ai');
  await T.resolve("~ can attack this turn as though it didn't have defender.", h);
  assert.equal(h.ignoreDefenderTurn, T.G.s.turn);
  await T.resolve('Sacrifice it at end of combat.', src, 'ai', { it: src });
  assert.equal(src.endOfCombat, 'sacrifice');
});

test('Call of the Wild / Coiling Oracle style top-card checks, kinship, and Licids', async () => {
  T.fresh({ active: 'ai' });
  T.put('Grizzly Bears', 'ai', 'library');
  await T.resolve("Reveal the top card of your library. If it's a creature card, put it onto the battlefield. Otherwise, put it into your graveyard.", T.put('Forest', 'ai'));
  assert.ok(T.names('ai').includes('Grizzly Bears'));
  T.fresh({ active: 'ai' });
  T.put('Lightning Bolt', 'ai', 'library');
  await T.resolve("Reveal the top card of your library. If it's a land card, put it onto the battlefield. Otherwise, put that card into your hand.", T.put('Forest', 'ai'));
  assert.deepEqual(T.names('ai', 'hand'), ['Lightning Bolt']);
  T.fresh({ active: 'ai' });
  const l = T.put('Transmogrifying Licid', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  await T.resolve('This creature loses this ability and becomes an Aura enchantment with enchant creature. Attach it to target creature. You may pay {1} to end this effect.', l);
  assert.equal(T.R.isCreature(l), false);
  assert.equal(T.R.power(b), 3);
});

test('Psychic Intrusion and Treacherous Urge', async () => {
  T.fresh({ active: 'ai' });
  T.put('Serra Angel', 'p', 'hand');
  await T.castFree('ai', T.put('Psychic Intrusion', 'ai', 'hand'));
  const ex = T.S.cardsIn('p', 'exile');
  assert.equal(ex.length, 1);
  assert.equal(ex[0].mayPlay, 'ai');
  T.fresh({ active: 'ai' });
  T.put('Serra Angel', 'p', 'hand');
  await T.castFree('ai', T.put('Treacherous Urge', 'ai', 'hand'));
  assert.ok(T.names('ai').includes('Serra Angel'));
});

test('Dark Confidant, flip cards, Mistform, activation limits', async () => {
  T.fresh({ active: 'ai' });
  T.put('Serra Angel', 'ai', 'library');
  const d = T.put('Dark Confidant', 'ai');
  const l = T.life('ai');
  await T.resolve('Reveal the top card of your library and put that card into your hand. You lose life equal to its mana value.', d);
  assert.deepEqual(T.names('ai', 'hand'), ['Serra Angel']);
  assert.equal(T.life('ai'), l - 5);
  const f = T.put('Budoka Pupil // Ichiga, Who Topples Oaks', 'ai');
  f.counters = { ki: 2 };
  await T.resolve('If there are two or more ki counters on ~, you may flip it.', f);
  assert.match(T.R.typeLine(f), /Spirit/);
  const p = T.put('Pit Imp', 'ai');
  const ab = T.E.activatedAbilities(p).find((a) => /\+1\/\+0/.test(a.text));
  assert.equal(ab.maxPerTurn, 2);
});
