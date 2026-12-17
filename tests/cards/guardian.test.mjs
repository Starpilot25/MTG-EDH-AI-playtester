// The Guardian of Forever
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('The Guardian of Forever brings the sacrificed creature back at the next end step', async () => {
  T.fresh({ active: 'p' });
  const g = T.put('The Guardian of Forever', 'p');
  const elf = T.put('Llanowar Elves', 'p');
  T.S.sacrifice(elf.iid);
  T.G.s.lastSacCost = { pid: 'p', turn: T.G.s.turn, iids: [elf.iid] };
  await T.resolve("Return that card to the battlefield under its owner's control at the beginning of the next end step.", g, 'p');
  assert.equal(T.S.card(elf.iid).zone, 'graveyard');
  assert.ok(T.G.s.delayed.some((d) => d.iid === elf.iid && d.at === 'endStep'));
});

test('…and it actually comes back at the end step', async () => {
  T.fresh({ active: 'p' });
  const g = T.put('The Guardian of Forever', 'p');
  const elf = T.put('Llanowar Elves', 'p');
  T.S.sacrifice(elf.iid);
  T.G.s.lastSacCost = { pid: 'p', turn: T.G.s.turn, iids: [elf.iid] };
  await T.resolve("Return that card to the battlefield under its owner's control at the beginning of the next end step.", g, 'p');
  await T.GM.endStepThings('p');
  await T.settle();
  assert.equal(T.S.card(elf.iid).zone, 'battlefield');
});
