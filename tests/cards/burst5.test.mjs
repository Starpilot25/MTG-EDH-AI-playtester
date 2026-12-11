// Coverage burst 5
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Curse of Hospitality: the attacker\'s controller may play the exiled card', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const cu = T.put('Curse of Hospitality', 'ai');
  cu.enchantedPlayer = 'p';
  const a = T.put('Grizzly Bears', 'ai');
  T.S.queueEvent({ type: 'combatDamagePlayer', iid: a.iid, controller: 'ai', player: 'p', amount: 2 });
  await T.settle();
  const ex = T.S.cardsIn('p', 'exile')[0];
  assert.ok(ex && ex.mayPlay === 'ai' && ex.anyColorMana);
});

test("Azor's Elocutors loses a filibuster counter when you're dealt damage", async () => {
  T.fresh({ active: 'ai', library: 5 });
  const az = T.put("Azor's Elocutors", 'ai');
  az.counters = { filibuster: 3 };
  T.E.damagePlayer({ ...T.env('p'), did: [] }, T.put('Shock', 'p', 'graveyard'), 'ai', 2);
  await T.settle();
  assert.equal(az.counters.filibuster, 2);
});

test('Belbe: the active player adds {C}{C} per opponent of yours who lost life', async () => {
  T.fresh({ active: 'p', library: 5 });
  const b = T.put('Belbe, Corrupted Observer', 'ai');
  T.G.s.ts.p.lifeLost = 3;
  await T.resolve('The active player adds {C}{C} for each of your opponents who lost life this turn.', b, 'ai');
  assert.deepEqual(T.G.s.pool.p, ['C', 'C']);
});

test('Cemetery Gatekeeper punishes the shared card type', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Lightning Bolt', 'p', 'graveyard');
  const g = T.put('Cemetery Gatekeeper', 'ai', 'hand');
  await T.castFree('ai', g);
  await T.settle();
  assert.ok(g.gatekeeperCard);
  const life = T.life('p');
  await T.castFree('p', T.put('Opt', 'p', 'hand'));
  await T.settle();
  assert.equal(T.life('p'), life - 2);
});

test('Moonshadow sheds a -1/-1 counter when a permanent card hits your graveyard', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const m = T.put('Moonshadow', 'ai');
  m.counters = { '-1/-1': 6 };
  T.S.move(T.put('Grizzly Bears', 'ai', 'hand').iid, 'graveyard');
  await T.settle();
  assert.equal(m.counters['-1/-1'], 5);
  T.S.move(T.put('Opt', 'ai', 'hand').iid, 'graveyard');
  await T.settle();
  assert.equal(m.counters['-1/-1'], 5, 'an instant is not a permanent card');
});

test('Plague Reaver returns under the opponent at their upkeep', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const pr = T.put('Plague Reaver', 'ai');
  await T.resolve("Choose target opponent. Return this creature to the battlefield under that player's control at the beginning of their next upkeep.", pr, 'ai');
  const d = T.G.s.delayed.find((x) => x.iid === pr.iid);
  assert.ok(d && d.at === 'upkeep' && d.turnOf === 'p' && d.fromGy);
});

test('Lotuslight Dancers bins one card of each color', async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const n of ['Duress', 'Llanowar Elves', 'Opt', 'Lightning Bolt']) T.put(n, 'ai', 'library');
  const l = T.put('Lotuslight Dancers', 'ai', 'hand');
  await T.resolve('Search your library for a black card, a green card, and a blue card. Put those cards into your graveyard, then shuffle.', l, 'ai');
  assert.deepEqual(T.names('ai', 'graveyard').sort(), ['Duress', 'Llanowar Elves', 'Opt']);
});

test('Geth puts a card with mana value X from an opponent\'s graveyard onto the battlefield tapped', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Serra Angel', 'p', 'graveyard'); T.put('Grizzly Bears', 'p', 'graveyard');
  const g = T.put('Geth, Lord of the Vault', 'ai');
  await T.resolve("Put target artifact or creature card with mana value X from an opponent's graveyard onto the battlefield tapped under your control. Then that player mills X cards.", g, 'ai', { x: 2 });
  const b = T.S.cardsIn('ai', 'battlefield').find((c) => T.S.cardName(c) === 'Grizzly Bears');
  assert.ok(b && b.tapped);
});

test('Savor the Moment skips the untap step of the extra turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const sm = T.put('Savor the Moment', 'ai', 'hand');
  await T.resolve(T.E.spellText(sm), sm, 'ai');
  assert.equal(T.G.s.extraTurns.ai, 1);
  assert.deepEqual(T.G.s.skipUntapExtra, ['ai']);
});
