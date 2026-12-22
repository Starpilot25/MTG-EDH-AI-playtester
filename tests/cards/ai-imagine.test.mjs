import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S } = T;
async function mainPhase(spell, mine, theirs) {
  T.fresh({ active: 'ai', library: 20 });
  S.G.settings.aiSpeed = 0; S.G.aiBrain = { ai: ['imagine'], p: [] };
  for (const x of ['Plains', 'Island', 'Swamp', 'Mountain']) for (let i = 0; i < 3; i++) T.put(x, 'ai');
  for (let i = 0; i < mine; i++) T.put('Craw Wurm', 'ai');
  for (let i = 0; i < theirs; i++) T.put('Craw Wurm', 'p');
  S.G.s.players.ai.life = 20;
  T.put(spell, 'ai', 'hand');
  await T.settle();
  const board = () => JSON.stringify({ c: S.G.s.cards, p: S.G.s.players, t: S.G.s.ts, log: S.G.s.log.length }).replace(/,?"(?:ts|aiSkip)":\d+/g, '');
  const before = board();
  try { await T.AI.asSeat('ai', () => T.AI.aiMainPhase(T.GM.hooks)); } finally { delete S.G.aiBrain; }
  return { cast: !T.names('ai', 'hand').includes(spell), same: board() === before, sim: S.G.simming };
}
test('the AI sweeps the board when it is losing', async () => {
  for (const n of ['Wrath of God', 'Curse of the Swine', 'Toxic Deluge']) assert.ok((await mainPhase(n, 0, 5)).cast, n);
});
test('it keeps the sweeper when it is ahead, and imagining it changes nothing', async () => {
  const r = await mainPhase('Wrath of God', 5, 0);
  assert.equal(r.cast, false);
  assert.ok(r.same, 'the game is exactly as it was');
  assert.ok(!r.sim);
});
test('the AI thinking setting: Normal keeps the quick ideas, Smarter adds the rest', () => {
  T.fresh({ active: 'ai' });
  S.G.settings.aiThinking = 'normal';
  assert.ok(S.idea('ai', 'fetch') && !S.idea('ai', 'imagine'));
  S.G.settings.aiThinking = 'smart';
  assert.ok(S.idea('ai', 'fetch') && S.idea('ai', 'imagine') && S.idea('ai', 'mana'));
  S.G.settings.aiThinking = 'normal';
});
