// The game report, deck records and the opening-hand odds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const mem = {};
globalThis.localStorage = { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; }, removeItem: (k) => delete mem[k] };
const R = await import('../../public/js/report.js');
const H = await import('../../public/js/testhands.js');

test('the report credits damage, drains, draws and kills to the card that did it', async () => {
  const s = T.fresh({ active: 'ai', library: 9 });
  const bear = T.put('Grizzly Bears', 'ai'), v = T.put('Grizzly Bears', 'p');
  await T.settle();
  await T.resolve('~ deals 5 damage to target opponent.', bear, 'ai');
  await T.resolve('Each opponent loses 2 life.', bear, 'ai');
  await T.resolve('Draw two cards.', bear, 'ai');
  await T.resolve('Destroy target creature.', bear, 'ai', { forcePick: v.iid });
  const m = R.mvp(s);
  assert.equal(m.name, 'Grizzly Bears');
  assert.deepEqual([m.pid, m.dmg, m.draw, m.kills], ['ai', 7, 2, 1]);
  assert.equal(s.stats.seats.p.taken, 5);
  assert.equal(s.stats.line.at(-1).p, 33);
});
test('a result is recorded once, and undoing to another ending corrects it', () => {
  const s = T.fresh({ active: 'ai' });
  s.decks.p.name = 'Goblins'; s.decks.ai.name = 'Elves';
  T.S.changeLife('p', -1);
  assert.equal(R.recordResult(s), false);
  s.winner = 'p';
  assert.equal(R.recordResult(s), true);
  assert.equal(R.recordResult(s), false);
  assert.deepEqual(R.recordFor('goblins'), { w: 1, l: 0, aw: 0, al: 0, adj: 0 });
  assert.deepEqual(R.recordFor('Elves'), { w: 0, l: 0, aw: 0, al: 1, adj: 0 });
  s.winner = 'ai'; s.players.p.lost = 'x';
  R.recordResult(s);
  assert.deepEqual(R.recordFor('Goblins'), { w: 0, l: 1, aw: 0, al: 0, adj: 0 });
  assert.deepEqual(R.recordFor('Elves'), { w: 0, l: 0, aw: 1, al: 0, adj: 0 });
  R.renameRecord('Goblins', 'Red deck');
  assert.equal(R.recordLabel('Red deck'), '0–1 (0%)');
  assert.equal(R.recordLabel('Goblins'), '');
});
test('land odds match the known numbers for 37 lands in 99', () => {
  const lib = Array.from({ length: 99 }, (_, i) => ({ land: i < 37 }));
  const o = H.landOdds(lib);
  assert.ok(Math.abs(o.hand.reduce((a, x) => a + x, 0) - 1) < 1e-9);
  assert.ok(Math.abs(o.avg - 2.616) < 0.01);
  assert.ok(o.hand[0] > 0.025 && o.hand[0] < 0.036);
  assert.equal(H.keepable([1, 1, 1, 0, 0, 0, 0].map((x) => ({ land: !!x }))), true);
  assert.equal(H.keepable([1, 0, 0, 0, 0, 0, 0].map((x) => ({ land: !!x }))), false);
});
