// AI-vs-AI games must play out without crashing, hanging or engine errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playGames } from './sim.mjs';

for (const seed of [11, 42]) {
  test(`3-player AI game, seed ${seed}, 8 rounds`, { timeout: 240000 }, async () => {
    const [r] = await playGames({ seed, games: 1, turns: 8 });
    assert.equal(r.err, null, r.err);
    assert.deepEqual(r.errors, []);
  });
}
