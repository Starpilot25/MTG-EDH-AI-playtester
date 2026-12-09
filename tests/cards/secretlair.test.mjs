// Secret Lair originals (cards first printed in Secret Lair drops).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Walker tokens are 2/2 black Zombies; Hansk draws when a Zombie an opponent controls dies', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const h = T.put('Hansk, Slayer Zealot', 'ai');
  await T.resolve('Target opponent creates three Walker tokens.', h);
  const ws = T.S.cardsIn('p', 'battlefield').filter((c) => c.token);
  assert.equal(ws.length, 3);
  assert.equal(T.R.power(ws[0]), 2);
  assert.ok(T.R.hasSubtype(ws[0], 'Zombie'));
  const n0 = T.count('ai', 'hand');
  T.S.destroy(ws[0].iid);
  await T.settle();
  assert.equal(T.count('ai', 'hand'), n0 + 1);
});

test('Arden Angel returns on a 1; Storm gives the next spell storm', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const a = T.put('Arden Angel', 'ai', 'graveyard');
  for (let i = 0; i < 60 && T.card(a.iid).zone === 'graveyard'; i++) await T.resolve('If ~ is in your graveyard, roll a four-sided die. If the result is 1, return ~ from your graveyard to the battlefield.', a);
  assert.equal(T.card(a.iid).zone, 'battlefield');
  await T.resolve('The next instant or sorcery spell you cast this turn has storm.', T.put('Storm, Force of Nature', 'ai'));
  assert.equal(T.G.s.nextStorm.pid, 'ai');
});

test('Malik, Black Panther, Shai-Hulud, Reverend Mother Jessica', async () => {
  T.fresh({ active: 'ai' });
  T.put('Serra Angel', 'p'); T.put('Grizzly Bears', 'p');
  await T.resolve('You and target opponent each secretly choose a creature that player controls. Then those choices are revealed, and that player sacrifices those creatures.', T.put('Malik, Grim Manipulator', 'ai'));
  assert.equal(T.S.cardsIn('p', 'battlefield').length, 0);
  T.fresh({ active: 'ai', library: 3 });
  const f = T.put('Forest', 'ai'); f.counters = { '+1/+1': 3 };
  const b = T.put('Grizzly Bears', 'ai');
  const l = T.life('ai');
  await T.resolve('Move all +1/+1 counters from target land you control onto target creature. If one or more +1/+1 counters are moved this way, you gain that much life and draw a card.', T.put('Black Panther, Wakandan King', 'ai'));
  assert.equal(T.S.cardsIn('ai', 'battlefield').filter((c) => T.R.isCreature(c)).reduce((a, c) => a + ((c.counters || {})['+1/+1'] || 0), 0), 3);
  void b;
  assert.equal(T.life('ai'), l + 3);
  T.fresh({ active: 'ai' });
  T.put('Sol Ring', 'p'); T.put('Forest', 'ai', 'library');
  await T.resolve('Destroy all artifacts and enchantments. For each player who controlled a permanent destroyed this way, search your library for a basic land card or a Desert card. Put those cards onto the battlefield tapped, then shuffle.', T.put('Shai-Hulud', 'ai'));
  assert.ok(T.names('ai').includes('Forest'));
  T.fresh({ active: 'ai' });
  const g = T.put('Llanowar Elves', 'p');
  await T.resolve('For each opponent, tap up to one target creature that player controls with lesser power and goad it.', T.put('Reverend Mother Jessica', 'ai'));
  assert.ok(g.tapped);
});

test('Arvinox is only a creature with three permanents you don\'t own; Immard modes; Jin Sakai', async () => {
  T.fresh({ active: 'ai' });
  const a = T.put('Arvinox, the Mind Flail', 'ai');
  assert.equal(T.R.isCreature(a), false);
  T.fresh({ active: 'ai' });
  const im = T.put('Immard, the Stormcleaver', 'ai');
  im.counters = { charge: 1 };
  const l = T.life('p');
  await T.resolve(T.TR.triggersOf(im)[0].text, im);
  assert.equal(T.life('p'), l - 4);
  T.fresh({ active: 'ai' });
  const j = T.put('Jin Sakai, Ghost of Tsushima', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  b.attacking = true;
  T.G.s.combat = { attackers: [b.iid], targets: { [b.iid]: 'p' } };
  await T.resolve(T.TR.triggersOf(j).find((t) => /choose/.test(t.text)).text, j, 'ai', { it: b });
  assert.ok(T.R.hasKw(b, 'double strike') || b.unblockableTurn === T.G.s.turn || b.unblockableUntil);
});

test('The Fourteenth Doctor enters as a copy of a Doctor milled this turn, with haste', async () => {
  T.fresh({ active: 'ai', library: 0 });
  T.put('The Tenth Doctor', 'ai', 'library');
  for (let i = 0; i < 5; i++) T.put('Forest', 'ai', 'library');
  const d = T.put('The Fourteenth Doctor', 'ai', 'hand');
  await T.castFree('ai', d);
  await T.settle();
  assert.equal(T.S.cardName(T.card(d.iid)), 'The Tenth Doctor');
  assert.ok(T.R.hasKw(T.card(d.iid), 'haste'));
});

test('Kratos, Stoic Father gets experience when any God dies', async () => {
  T.fresh({ active: 'ai' });
  T.put('Kratos, Stoic Father', 'ai');
  const g = T.put('Kratos, God of War', 'p');
  const L = T.logMark();
  T.S.destroy(g.iid);
  await T.settle();
  assert.ok(T.logs(L).some((l) => /experience/.test(l)));
});

test('Shadow the Hedgehog: spells paid with artifact mana have split second', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Shadow the Hedgehog', 'ai');
  const sr = T.put('Sol Ring', 'ai');
  const isl = T.put('Island', 'ai');
  const d = T.put('Divination', 'ai', 'hand');
  const e = T.env('ai');
  e.pay = async () => ({ payers: [sr.iid, isl.iid], x: 0, sacs: [], special: [], pains: [], energies: [], unitsUsed: [], genericUnits: [], leftover: [] });
  const L = T.logMark();
  await T.withTimeout(T.C.castSpell('ai', d.iid, {}, e));
  assert.ok(T.logs(L).some((l) => /split second/.test(l)));
});

test('Chaos Control also counts artifact mana floated in the pool first', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Shadow the Hedgehog', 'ai');
  const d = T.put('Divination', 'ai', 'hand');
  T.G.s.pool.ai = ['C', 'C', 'U'];
  T.G.s.artPool = { ai: 2 };
  const e = T.env('ai');
  e.pay = async () => ({ payers: [], x: 0, sacs: [], special: [{ iid: 'pool:0', kind: 'pool' }, { iid: 'pool:1', kind: 'pool' }, { iid: 'pool:2', kind: 'pool' }], pains: [], energies: [], unitsUsed: [], genericUnits: [], leftover: [] });
  const L = T.logMark();
  await T.withTimeout(T.C.castSpell('ai', d.iid, {}, e));
  assert.ok(T.logs(L).some((l) => /split second/.test(l)));
});
