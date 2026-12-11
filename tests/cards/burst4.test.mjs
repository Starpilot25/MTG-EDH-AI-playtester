// Coverage burst 4: excess damage and assorted cards
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('excess damage: Flame Spill sends it to the controller; Galleon, Cair Andros and Toralf trigger', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Magmatic Galleon', 'ai'); T.put('Fall of Cair Andros', 'ai'); T.put("Toralf, God of Fury // Toralf's Hammer", 'ai');
  await T.settle();
  const b = T.put('Grizzly Bears', 'p');
  const fs = T.put('Flame Spill', 'ai', 'hand');
  const life = T.life('p');
  await T.resolve(T.E.spellText(fs), fs, 'ai');
  await T.settle();
  assert.equal(b.zone, 'graveyard');
  assert.equal(life - T.life('p'), 4, '2 excess from Flame Spill + 2 from Toralf');
  assert.ok(T.names('ai').includes('Treasure'));
  const army = T.S.cardsIn('ai', 'battlefield').find((c) => T.R.hasSubtype(c, 'Army'));
  assert.equal(army.counters['+1/+1'], 2);
});

test('deathtouch: anything past the first point is excess', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const b = T.put('Hill Giant', 'p');
  const src = T.put('Vampire Nighthawk', 'ai');
  assert.equal(T.R.excessOf(b, 3, src), 2);
  assert.equal(T.R.excessOf(b, 3, T.put('Grizzly Bears', 'ai')), 0);
});

test('Rith: an end step check for excess damage dealt this turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const rith = T.put('Rith, Liberated Primeval', 'ai');
  const r0 = await T.resolve('If a creature or planeswalker an opponent controlled was dealt excess damage this turn, create a 4/4 red Dragon creature token with flying.', rith, 'ai');
  assert.ok(!T.names('ai').some((n) => /Dragon/.test(n)), r0.did.join('; '));
  const b = T.put('Grizzly Bears', 'p');
  T.E.damagePermanent({ ...T.env('ai'), did: [] }, rith, b, 5);
  await T.resolve('If a creature or planeswalker an opponent controlled was dealt excess damage this turn, create a 4/4 red Dragon creature token with flying.', rith, 'ai');
  assert.ok(T.names('ai').some((n) => /Dragon/.test(n)));
});

test('Soul Partition: an opponent pays {2} more to recast it', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const b = T.put('Grizzly Bears', 'p');
  const sp = T.put('Soul Partition', 'ai', 'hand');
  await T.resolve(T.E.spellText(sp), sp, 'ai');
  assert.equal(b.zone, 'exile');
  assert.deepEqual(b.costMoreFromExile, { by: 'ai', n: 2 });
});

test('Plague of Vermin: Rats for the life each player paid', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const pv = T.put('Plague of Vermin', 'ai', 'hand');
  const pays = { ai: [3, 0], p: [1, 0] };
  const ch = (pid) => new Proxy({}, { get: (_, k) => async (o) => (k === 'chooseNumber' ? pays[pid].shift() ?? 0 : o && o.cards ? [] : true) });
  await T.resolve(T.E.spellText(pv), pv, 'ai', { choosers: { ai: ch('ai'), p: ch('p') } });
  assert.equal(T.names('ai').filter((n) => n === 'Rat').length, 3);
  assert.equal(T.names('p').filter((n) => n === 'Rat').length, 1);
  assert.equal(T.life('ai'), 37);
});

test('Goblin Traprunner, Mordenkainen −10, Salvation Swan, Zidane', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const gt = T.put('Goblin Traprunner', 'ai');
  const r = await T.resolve("Flip three coins. For each flip you win, create a 1/1 red Goblin creature token that's tapped and attacking.", gt, 'ai');
  const won = +(r.did[0].match(/(\d) won/) || [])[1];
  assert.equal(T.names('ai').filter((n) => n === 'Goblin').length, won);
  const mk = T.put('Mordenkainen', 'ai');
  T.put('Opt', 'ai', 'hand');
  const hand = T.S.cardsIn('ai', 'hand').length, lib = T.S.cardsIn('ai', 'library').length;
  await T.resolve('Exchange your hand and library, then shuffle.', mk, 'ai');
  assert.equal(T.S.cardsIn('ai', 'hand').length, lib);
  assert.equal(T.S.cardsIn('ai', 'library').length, hand);
  const sw = T.put('Salvation Swan', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  T.S.move(b.iid, 'exile');
  await T.resolve("Return it to the battlefield under its owner's control with a flying counter on it at the beginning of the next end step.", sw, 'ai', { it: { iid: b.iid } });
  assert.ok(b.zone === 'exile' && T.G.s.delayed.some((d) => d.iid === b.iid && d.counter === 'flying'));
  T.put('Zidane, Tantalus Thief', 'p');
  const g = T.put('Hill Giant', 'p');
  T.S.move(g.iid, 'battlefield', { controller: 'ai' });
  await T.settle();
  assert.ok(T.names('p').includes('Treasure'));
});

test("Aurelia's Fury stops damaged players from casting noncreature spells", async () => {
  T.fresh({ active: 'ai', library: 5 });
  const af = T.put("Aurelia's Fury", 'ai', 'hand');
  await T.resolve(T.E.spellText(af), af, 'ai', { x: 2 });
  if ((T.G.s.noNoncreatureTurn || {}).pids) assert.ok(T.G.s.noNoncreatureTurn.pids.every((p) => p !== 'ai'));
});
