// The built-in decks: 100 cards, one of each, in the commander's colors, and every card known to the engine
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const by = new Map(); for (const c of T.loadPool() || T.pool) { by.set(c.name, c); if (!by.has(c.name.split(' // ')[0])) by.set(c.name.split(' // ')[0], c); }
for (const k of ['fliers', 'bears', 'angels', 'krakens', 'goad', 'equipment']) test(`built-in deck: ${k}`, () => {
  const q = T.D.parseDecklist(T.D.SAMPLE_DECKS[k].text), all = [...q.commanders, ...q.main]; assert.equal(q.commanders.length, 1);
  assert.equal(all.reduce((a, e) => a + (e.qty || 1), 0), 100);
  const ci = by.get(q.commanders[0].name).color_identity, seen = new Set();
  for (const e of all) { const c = by.get(e.name); assert.ok(c, e.name); assert.ok(c.color_identity.every((x) => ci.includes(x)), `${e.name}: color`); if (!/Basic/.test(c.type_line)) { assert.equal(e.qty || 1, 1, e.name); assert.ok(!seen.has(e.name), e.name); } seen.add(e.name); }
});
