// Whole-pool safety net: no card may get worse than the saved snapshot (tests/pool/baseline.json).
// A card that got better is fine; refresh the snapshot with `node tests/pool/coverage.mjs --write`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanPool } from './coverage.mjs';

test('no card in the pool reads worse than the baseline', () => {
  const base = JSON.parse(readFileSync(new URL('./baseline.json', import.meta.url), 'utf8'));
  const now = scanPool();
  const worse = [];
  let better = 0;
  for (const [name, probs] of Object.entries(now)) {
    const was = new Set(base[name] || []);
    const extra = probs.filter((p) => !was.has(p));
    if (extra.length) worse.push(`${name}\n    ${extra.join('\n    ')}`);
  }
  for (const name of Object.keys(base)) if (!now[name] || now[name].length < base[name].length) better++;
  if (better) console.log(`# ${better} card(s) read better than the baseline: refresh it with node tests/pool/coverage.mjs --write`);
  assert.equal(worse.length, 0, `${worse.length} card(s) got worse:\n  ${worse.slice(0, 40).join('\n  ')}`);
});
