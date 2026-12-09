// Equip abilities: granted equip (Puresteel Paladin, Astor, Syr Gwyn), cost reductions, free first equip, instant-speed
// equip, equip-only mana; Blazing Sunsteel; Storied ("enduring story")
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const equips = (e) => T.E.activatedAbilities(e).filter((x) => x.kind === 'equip');

test('Puresteel Paladin: Equipment have equip {0} with three or more artifacts', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Puresteel Paladin', 'p');
  T.put('Sol Ring', 'p');
  const e = T.put('Bonesplitter', 'p');
  assert.deepEqual(equips(e).map((x) => x.mana), ['{1}']);
  T.put('Mind Stone', 'p');
  assert.deepEqual(equips(e).map((x) => x.mana).sort(), ['{0}', '{1}']);
  T.G.s.step = 'main1';
  const paid = [];
  const env = { ...T.env('p'), pay: async (pid, cost) => { paid.push(cost); return { payers: [], x: 0 }; } };
  assert.ok(await T.withTimeout(T.C.activateAbility('p', e, equips(e).find((x) => x.mana === '{0}'), env)));
  assert.ok(e.attachedTo);
  assert.deepEqual(paid, []);
});

test('equip cost reductions and the free first equip', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Auriok Steelshaper', 'p');
  T.put('Bladehold War-Whip', 'p');
  const hammer = T.put('Loxodon Warhammer', 'p');
  const bears = T.put('Grizzly Bears', 'p');
  assert.equal(T.C.reducedAbilityCost('p', hammer, { kind: 'equip' }, '{3}', bears), '{1}');
  T.put('Fighter Class', 'p'); // its reduction is a level-2 ability
  assert.equal(T.C.equipReduction('p', hammer, bears), 2);

  T.fresh({ active: 'p', library: 5 });
  const sb = T.put('Strong Back', 'p');
  const b1 = T.put('Grizzly Bears', 'p');
  const b2 = T.put('Llanowar Elves', 'p');
  T.E.attachTo(sb, b1);
  const h2 = T.put('Loxodon Warhammer', 'p');
  assert.equal(T.C.equipReduction('p', h2, b1), 3);
  assert.equal(T.C.equipReduction('p', h2, b2), 0);
  const cloud = T.put("Cloud, Planet's Champion", 'p');
  assert.equal(T.C.equipReduction('p', h2, cloud), 2);
  const ghost = T.put('Ghostfire Blade', 'p');
  assert.equal(T.C.equipReduction('p', ghost, T.put('Ornithopter', 'p')), 2);
  assert.equal(T.C.equipReduction('p', ghost, b2), 0);
  T.put('Nahiri, Storm of Stone', 'p');
  assert.equal(T.C.equipReduction('p', h2, b2), 1);
  T.G.s.active = 'ai';
  assert.equal(T.C.equipReduction('p', h2, b2), 0, "Nahiri's only works during your turn");

  T.fresh({ active: 'p', library: 5 });
  T.put('Forge Anew', 'p');
  const bs = T.put('Bonesplitter', 'p');
  T.put('Grizzly Bears', 'p');
  assert.equal(T.C.freeFirstEquip('p'), true);
  assert.equal(equips(bs)[0].sorcery, false, 'instant speed during your turn');
  T.G.s.step = 'main1';
  const paid = [];
  const env = { ...T.env('p'), pay: async (pid, cost) => { paid.push(cost); return { payers: [], x: 0 }; } };
  assert.ok(await T.withTimeout(T.C.activateAbility('p', bs, equips(bs)[0], env)));
  assert.deepEqual(paid, [], 'first equip of the turn is free');
  assert.equal(T.C.freeFirstEquip('p'), false, 'only the first one');
  T.G.s.active = 'ai';
  assert.equal(equips(bs)[0].sorcery, true);
});

test('equip-only mana: Freya Crescent, Ronin', async () => {
  T.fresh({ active: 'p', library: 5 });
  const fr = T.put('Freya Crescent', 'p');
  assert.equal(T.R.manaAbility(fr).onlyFor, 'equipSpellOrAbility');
  const bs = T.put('Bonesplitter', 'p');
  const src = T.C.manaSources('p', { ability: true, equip: true }).find((x) => x.iid === fr.iid);
  assert.ok(src, 'pays for an equip ability');
  assert.ok(!T.C.manaSources('p', { ability: true }).find((x) => x.iid === fr.iid), 'not other abilities');
  const ro = T.put('Ronin, Shadow Stalker', 'p');
  const ab = T.E.activatedAbilities(ro).find((x) => /Add two mana/.test(x.text));
  const life = T.life('p');
  assert.ok(await T.withTimeout(T.C.activateAbility('p', ro, ab, T.env('p'))));
  assert.equal(T.life('p'), life - 2);
  assert.equal(T.G.s.pool.p.length, 2);
  assert.ok(T.G.s.pool.p.every((x) => /@equipSpellOrAbility$/.test(x)));
  void bs;
});

test('Storied: an enduring story for the rest of the game (Kíli, Fíli)', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Kíli the Resourceful', 'p');
  T.put('Sol Ring', 'p');
  T.S.stateBased();
  assert.ok(!T.G.s.players.p.enduringStory);
  assert.equal(T.C.freeFirstEquip('p'), false);
  const ms = T.put('Mind Stone', 'p');
  T.S.stateBased();
  assert.ok(T.G.s.players.p.enduringStory);
  T.S.move(ms.iid, 'graveyard');
  T.S.stateBased();
  assert.ok(T.G.s.players.p.enduringStory, 'for the rest of the game');
  assert.equal(T.C.freeFirstEquip('p'), true);
  const fili = T.put('Fíli the Pathfinder', 'p');
  assert.equal(T.R.power(fili), 3);
});

test('Blazing Sunsteel: +1/+0 per opponent; the equipped creature deals the damage it was dealt', async () => {
  T.fresh({ active: 'p', library: 5 });
  const hawk = T.put('Vampire Nighthawk', 'p');
  const e = T.put('Blazing Sunsteel', 'p');
  T.E.attachTo(e, hawk);
  assert.equal(T.R.power(hawk), 2 + T.S.opponents('p').length);
  const life = T.life('p');
  const shock = T.put('Shock', 'ai', 'graveyard');
  T.E.damagePermanent(T.env('ai'), shock, hawk, 1);
  await T.settle();
  assert.equal(T.life('p'), life + 1, 'the Nighthawk is the source: lifelink');
  const ai = T.life('ai');
  T.E.damagePermanent(T.env('ai'), shock, hawk, 2);
  await T.settle();
  assert.equal(hawk.zone, 'graveyard');
  assert.equal(T.life('ai'), ai - 2, 'still triggers when the damage kills it');
});
