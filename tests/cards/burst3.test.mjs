// Coverage burst 3
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test("Kaito's loyalty-twice only after its trigger; Oath of Teferi still gives two", async () => {
  T.fresh({ active: 'ai', library: 5 });
  const k = T.put('Kaito, Dancing Shadow', 'ai');
  assert.equal(T.C.loyaltyUsesLeft(k), 1);
  await T.resolve('You may activate loyalty abilities of ~ twice this turn rather than only once.', k, 'ai');
  assert.equal(T.C.loyaltyUsesLeft(k), 2);
  const c = T.put('Chandra, Torch of Defiance', 'ai');
  T.put('Oath of Teferi', 'ai');
  assert.equal(T.C.loyaltyUsesLeft(c), 2);
});

test('Rootweaver Druid: you get one of the lands, the searcher keeps the rest', async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (let i = 0; i < 4; i++) T.put('Forest', 'p', 'library');
  const d = T.put('Rootweaver Druid', 'ai', 'hand'); // run its ability directly
  const ch = { p: new Proxy({}, { get: (_, k) => async (o) => (k === 'confirm' ? true : o && o.cards ? o.cards.slice(0, o.max) : 0) }) };
  await T.resolve('Each opponent may search their library for up to three basic land cards. They each put one of those cards onto the battlefield tapped under your control and the rest onto the battlefield tapped under their control. Then each player who searched their library this way shuffles.', d, 'ai', { choosers: { ...ch, ai: T.env('ai').choosers.ai } });
  assert.equal(T.names('ai').filter((n) => n === 'Forest').length, 1);
  assert.equal(T.names('p').filter((n) => n === 'Forest').length, 2);
});

test('Sage of Hours: five counters removed → one extra turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const s = T.put('Sage of Hours', 'ai');
  s.counters = { '+1/+1': 11 };
  const ab = T.E.activatedAbilities(s).find((a) => /extra turn/.test(a.text));
  assert.ok(await T.withTimeout(T.C.activateAbility('ai', s, ab, T.env('ai'))));
  await T.settle();
  assert.ok(!s.counters['+1/+1']);
  assert.equal(T.G.s.extraTurns.ai, 2);
});

test('Icebreaker Kraken freezes the opponent\'s artifacts and creatures', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const b = T.put('Grizzly Bears', 'p'); const r = T.put('Sol Ring', 'p'); const f = T.put('Forest', 'p');
  await T.resolve("Artifacts and creatures target opponent controls don't untap during that player's next untap step.", T.put('Icebreaker Kraken', 'ai'), 'ai');
  assert.ok(b.noUntapUntil && r.noUntapUntil && !f.noUntapUntil);
});

test('Polymorph: the controller reveals until a creature and puts it onto the battlefield', async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const n of ['Island', 'Hill Giant', 'Opt']) T.put(n, 'p', 'library');
  T.put('Grizzly Bears', 'p');
  const pm = T.put('Polymorph', 'ai', 'hand');
  await T.resolve(T.E.spellText(pm), pm, 'ai');
  assert.deepEqual(T.names('p'), ['Hill Giant']);
  assert.equal(T.S.cardsIn('p', 'library').length, 2);
});

test("Outlaws' Merriment and Celebr-8000 read their tables", async () => {
  T.fresh({ active: 'ai', library: 5 });
  const om = T.put("Outlaws' Merriment", 'ai');
  const tr = T.TR.triggersOf(om)[0];
  await T.resolve(tr.text, om, 'ai');
  const tok = T.S.cardsIn('ai', 'battlefield').find((c) => c.token);
  assert.ok(tok && /Human (Warrior|Cleric|Rogue)/.test(T.R.typeLine(tok)));
  assert.deepEqual([...T.R.colorsOf(tok)].sort(), ['R', 'W']);
  const cb = T.put('Celebr-8000', 'ai');
  const r = await T.resolve(T.TR.triggersOf(cb).find((t) => /roll two/.test(t.text)).text, cb, 'ai');
  assert.match(r.did.join(' '), /rolls \d and \d/);
  assert.equal(r.byHand.length, 0);
});

test('Botanical Brawler: only the first +1/+1 counters on a permanent each turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const bb = T.put('Botanical Brawler', 'ai');
  await T.settle();
  const base = bb.counters['+1/+1'] || 0;
  const b = T.put('Grizzly Bears', 'ai');
  T.S.addCounters(b, '+1/+1', 1); await T.settle();
  T.S.addCounters(b, '+1/+1', 1); await T.settle();
  assert.equal(bb.counters['+1/+1'], base + 1);
});

test('Ketramose draws when cards leave a graveyard for exile on your turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Ketramose, the New Dawn', 'ai');
  const g = T.put('Grizzly Bears', 'p', 'graveyard');
  const h = T.names('ai', 'hand').length;
  T.S.move(g.iid, 'exile');
  await T.settle();
  assert.equal(T.names('ai', 'hand').length, h + 1);
});

test('Primo makes a Fractal with counters equal to the damage', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const pr = T.put('Primo, the Unbounded', 'ai');
  const z = T.put('Ornithopter', 'ai'); z.counters = { '+1/+1': 3 };
  T.S.queueEvent({ type: 'combatDamageOnce', controller: 'ai', player: 'p', sources: [{ iid: z.iid, amount: 3 }] });
  await T.settle();
  const f = T.S.cardsIn('ai', 'battlefield').find((c) => c.token && T.R.hasSubtype(c, 'Fractal'));
  assert.ok(f && f.counters['+1/+1'] === 3);
  void pr;
});
