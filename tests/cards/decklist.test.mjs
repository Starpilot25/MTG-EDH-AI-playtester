// Reading pasted decklists
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDecklist as P } from '../../public/js/data.js';

const names = (l) => l.map((e) => e.name);

test('category headings end the Commander section and are not cards', () => {
  const p = P('Commander (1)\n1 Rhys the Redeemed\n\nCreatures (30)\n1 Llanowar Elves\n\nLands (36)\n1 Command Tower\n16 Forest');
  assert.deepEqual(names(p.commanders), ['Rhys the Redeemed']);
  assert.deepEqual(names(p.main), ['Llanowar Elves', 'Command Tower', 'Forest']);
  const q = P('Commander\n1 Rhys the Redeemed\nCreatures\n1 Llanowar Elves\nLands\n16 Forest');
  assert.deepEqual(names(q.commanders), ['Rhys the Redeemed']);
  assert.equal(q.main.length, 2);
});

test('a blank line ends the Commander section; bare partner names still work', () => {
  assert.deepEqual(names(P('Commander\n1 Xenagos, God of Revels\n\n1 Sol Ring\n1 Forest').commanders), ['Xenagos, God of Revels']);
  const p = P('Commander\nThrasios, Triton Hero\nTymna the Weaver\nDeck\nSol Ring');
  assert.deepEqual(names(p.commanders), ['Thrasios, Triton Hero', 'Tymna the Weaver']);
  assert.deepEqual(names(p.main), ['Sol Ring']);
  const s = P('Commander:\n1 A\n1 B\n\nDeck:\n1 C\nSideboard (2)\n1 D');
  assert.deepEqual(names(s.commanders), ['A', 'B']);
  assert.equal(s.sideboard.length, 1);
});
