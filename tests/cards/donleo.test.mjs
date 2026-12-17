// Don & Leo, Problem Solvers: two separate "up to one target" picks, then both return
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Don & Leo flickers an artifact and a creature you control', async () => {
  T.fresh({ active: 'p' });
  const d = T.put('Don & Leo, Problem Solvers', 'p');
  const ring = T.put('Sol Ring', 'p');
  const elf = T.put('Llanowar Elves', 'p');
  ring.tapped = true; elf.tapped = true; // a flickered permanent comes back untapped
  const did = await T.resolve("Exile up to one target artifact you control and up to one target creature you control. Then return them to the battlefield under their owners' control.", d, 'p');
  const txt = JSON.stringify(did);
  assert.match(txt, /flickers/);
  assert.equal(T.S.card(ring.iid).zone, 'battlefield');
  assert.equal(T.S.card(elf.iid).zone, 'battlefield');
  assert.equal(T.S.card(ring.iid).tapped, false);
  assert.equal(T.S.card(elf.iid).tapped, false);
});
