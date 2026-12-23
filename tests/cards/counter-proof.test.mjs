// "… can't be countered": which spells each permanent protects.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import { uncounterable } from '../../public/js/permits.js';
const { S } = T;
T.loadPool();
const put = (n, p = 'ai', z = 'battlefield') => { const c = T.card(T.put(n, p, z)); S.G.s.bfv = (S.G.s.bfv || 0) + 1; return c; };
const safe = (board, spell, who = 'ai') => { T.fresh(); if (board) put(board); return uncounterable(put(spell, who, 'hand')); };
test('spells that can\'t be countered', () => {
  assert.ok(!safe(null, 'Grizzly Bears')); assert.ok(safe(null, 'Supreme Verdict')); assert.ok(!safe(null, 'Rhythm of the Wild')); assert.ok(!safe(null, 'Gaea\'s Herald'));
  for (const [b, yes, no] of [['Rhythm of the Wild', 'Grizzly Bears', 'Divination'], ['Allosaurus Shepherd', 'Grizzly Bears', 'Hill Giant'], ['Destiny Spinner', 'Glorious Anthem', 'Sol Ring'], ['Taigam, Ojutai Master', 'Shivan Dragon', 'Grizzly Bears'],
    ['Sphinx of the Final Word', 'Murder', 'Grizzly Bears'], ['Root Sliver', 'Muscle Sliver', 'Grizzly Bears'], ['Spellbreaker Behemoth', 'Shivan Dragon', 'Grizzly Bears'], ['Thryx, the Sudden Storm', 'Shivan Dragon', 'Grizzly Bears'],
    ['Cunning Nightbonder', 'Brazen Borrower // Petty Theft', 'Grizzly Bears'], ['Benevolent Geist', 'Grizzly Bears', 'Grizzly Bears'], ['Goldbug, Scrappy Scout', 'Grizzly Bears', 'Grizzly Bears']]) {
    if (yes !== no) assert.ok(safe(b, yes), `${b}: ${yes}`);
    if (!/Geist|Goldbug/.test(b)) assert.ok(!safe(b, no), `${b}: ${no}`);
  }
  assert.ok(safe('Lier, Disciple of the Drowned', 'Hill Giant', 'p')); assert.ok(safe('Spider-Punk', 'Hill Giant', 'p')); assert.ok(!safe('Rhythm of the Wild', 'Hill Giant', 'p')); assert.ok(safe('Gaea\'s Herald', 'Hill Giant', 'p'));
  T.fresh(); const b = put('Banefire', 'ai', 'hand'); b.xPaid = 3; assert.ok(!uncounterable(b)); b.xPaid = 5; assert.ok(uncounterable(b));
});
