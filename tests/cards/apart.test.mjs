// "Each mode must target a different player."
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, G } = T;
T.loadPool();
const go = async (n, { pid = 'p', pod = 3, modes, players, setup } = {}) => {
  T.fresh({ active: pid, pod, library: 10 }); const c = T.put(n, pid); S.eventQueue.length = 0; if (setup) setup(c); S.eventQueue.length = 0; G.s.ts[pid].dilemmas = 0; const asked = [], ch = T.TR.T.choosers[pid], was = [ch.chooseModes, ch.target];
  if (modes) { ch.chooseModes = async (q) => { asked.push(q); return modes; }; let i = 0; ch.target = async (q) => { asked.push(q); return { player: players[i++] }; }; }
  try { const tr = T.TR.triggersOf(c).find((t) => /•/.test(t.text)); const r = await T.resolve(tr.text, c); await T.settle(); return { asked, c, did: r.did, hand: r.byHand }; } finally { [ch.chooseModes, ch.target] = was; }
};
const tokens = (p) => S.cardsIn(p, 'battlefield').filter((x) => x.token).length;
test('Shadrix Silverquill: two modes, two different players', async () => {
  const { asked, c } = await go('Shadrix Silverquill', { modes: [0, 2], players: ['ai', 'p'] });
  assert.equal(asked[0].max, 2); assert.ok(asked[0].twoOrNone); assert.deepEqual([...asked[1].players].sort(), ['ai', 'ai2', 'ai3', 'p']); assert.match(asked[1].prompt, /Inkling/); assert.ok(!asked[2].players.includes('ai'), 'the second mode needs somebody else');
  assert.equal(tokens('ai'), 1); assert.equal(tokens('p'), 0); assert.equal(T.card(c).counters['+1/+1'], 1); assert.equal(G.s.ts.p.dilemmas, 1);
});
test('it is two or none', async () => {
  for (const modes of [[], [1]]) { const { asked } = await go('Shadrix Silverquill', { modes, players: ['p'] }); assert.equal(asked.length, 1); assert.equal(T.count('p', 'hand'), 0); assert.equal(G.s.ts.p.dilemmas || 0, 0); }
});
test('the AI takes the good half and gives away the weaker one', async () => {
  for (const pod of [1, 3]) { const { c } = await go('Shadrix Silverquill', { pid: 'ai', pod, setup: () => { for (const q of S.seats()) for (let i = 0; i < 3; i++) T.put('Grizzly Bears', q); T.put('Grizzly Bears', 'ai'); } }); assert.equal(T.card(c).counters['+1/+1'], 1); assert.equal(S.cardsIn('ai', 'battlefield').filter((x) => (x.counters || {})['+1/+1']).length, 5); assert.equal(G.s.ts.ai.dilemmas, 1); }
});
test('Vindictive Lich and Balor: at most one mode per opponent', async () => {
  let r = await go('Vindictive Lich', { pod: 1, modes: [2], players: [] }); assert.equal(r.asked[0].max, 1, 'one opponent, one mode'); assert.equal(T.life('ai'), 35);
  r = await go('Vindictive Lich', { modes: [0, 1, 2], players: ['ai', 'ai2'], setup: () => { T.put('Hill Giant', 'ai'); T.put('Forest', 'ai2', 'hand'); T.put('Forest', 'ai2', 'hand'); } });
  assert.equal(T.count('ai', 'graveyard'), 1); assert.equal(T.count('ai2', 'hand'), 0); assert.equal(T.life('ai3'), 35); assert.equal(T.life('ai'), 40);
  r = await go('Balor', { modes: [1, 2], players: ['ai', 'ai2'], setup: () => { T.put('Sol Ring', 'ai'); for (let i = 0; i < 4; i++) T.put('Forest', 'ai2', 'hand'); } }); assert.equal(T.count('ai', 'graveyard'), 1); assert.equal(T.life('ai2'), 36);
});
test('the pairs from Ninja Turtles', async () => {
  let r = await go('Splinter & Leo, Father & Son', { modes: [0, 1], players: ['ai', 'p'], setup: () => T.put('Grizzly Bears', 'p') }); assert.equal(tokens('ai'), 1); assert.equal(S.cardsIn('p', 'battlefield').filter((x) => (x.counters || {})['+1/+1']).length, 1, r.did.join());
  r = await go('Donnie & April, Adorkable Duo', { modes: [0, 1], players: ['p', 'ai'], setup: () => T.put('Sol Ring', 'ai', 'graveyard') }); assert.equal(T.count('p', 'hand'), 2, r.did.join()); assert.deepEqual(T.names('ai', 'hand'), ['Sol Ring']);
  r = await go('Mikey & Mona, Mutant Sitters', { modes: [0, 1], players: ['p', 'ai'], setup: () => T.put('Grizzly Bears', 'ai', 'graveyard') }); assert.equal(S.cardsIn('p', 'battlefield').reduce((a, x) => a + ((x.counters || {})['+1/+1'] || 0), 0), 2, r.did.join()); assert.deepEqual(T.names('ai', 'hand'), ['Grizzly Bears']);
  r = await go('Casey & Raph, Hotheads', { modes: [0, 1], players: ['ai', 'p'] }); assert.equal(T.count('ai', 'exile'), 1, r.did.join()); assert.equal(tokens('p'), 2);
});
test('nothing left to do by hand, for the AI either', async () => { for (const n of ['Shadrix Silverquill', 'Balor', 'Vindictive Lich', 'Splinter & Leo, Father & Son', 'Donnie & April, Adorkable Duo', 'Mikey & Mona, Mutant Sitters', 'Casey & Raph, Hotheads']) for (const pid of ['p', 'ai']) for (const pod of [1, 3]) { const r = await go(n, { pid, pod, setup: () => { for (const q of S.seats()) for (const x of ['Hill Giant', 'Sol Ring']) { T.put(x, q); T.put(x, q, 'graveyard'); T.put(x, q, 'hand'); } } }); assert.deepEqual(r.hand, [], n); assert.ok(r.did.length, n); } });
test('damage equal to the number of cards in their hand counts the player it hits', async () => {
  for (const n of ['Runeflare Trap', 'Sudden Impact', 'Storm Seeker', 'Gaze of Adamaro']) for (const pid of ['p', 'ai']) { T.fresh({ active: pid }); const f = pid === 'p' ? 'ai' : 'p'; for (let i = 0; i < 4; i++) T.put('Forest', f, 'hand'); const c = T.put(n, pid, 'graveyard'); await T.resolve(T.R.oracle(c).split('\n').pop(), c, pid, { forcePickPlayer: f }); assert.equal(T.life(f), 36, n + pid); }
  T.fresh({ active: 'p' }); T.put('Reliquary Tower', 'ai'); T.put('Forest', 'ai'); const a = T.put('Anathemancer', 'p'); S.eventQueue.length = 0; await T.resolve(T.TR.triggersOf(a)[0].text, a, 'p', { forcePickPlayer: 'ai' }); assert.equal(T.life('ai'), 39);
});
