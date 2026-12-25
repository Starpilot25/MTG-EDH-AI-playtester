// "Match my deck": deck scores, picking opponents, and learning from your results
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const mem = {}; globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
T.loadPool();
const { D, S } = T;
const X = await import('../../public/js/strength.js'), { RATINGS, MODEL } = await import('../../public/js/ratings.js'), P = await import('../../public/js/report.js');
const load = (text) => { const q = D.parseDecklist(text); return { name: 'x', commanders: q.commanders.filter((e) => T.byName[e.name]).map((e) => T.id(e.name)), cards: q.main.filter((e) => T.byName[e.name]).flatMap((e) => Array(e.qty || 1).fill(e.name)).map((n) => T.id(n)) }; };

test('every score belongs to a deck in the app, and nearly every deck has one', () => {
  for (const k of Object.keys(RATINGS)) { const [kind, key] = [k.split(':')[0], k.slice(k.indexOf(':') + 1)]; assert.ok((kind === 'sample' ? D.SAMPLE_DECKS : D.PRECON_DECKS)[key], k); assert.ok(RATINGS[k] >= 1 && RATINGS[k] <= 99, k); }
  for (const k of Object.keys(D.SAMPLE_DECKS)) assert.ok(`sample:${k}` in RATINGS, k);
  assert.ok(Object.keys(RATINGS).length >= Object.keys(D.SAMPLE_DECKS).length + Object.keys(D.PRECON_DECKS).length - 5);
});
test('a measured deck keeps its score, a changed copy gets an estimate', () => {
  const d = load(D.SAMPLE_DECKS.bears.text), s = X.strengthOf(d, 'sample:bears'); assert.ok(s.known); assert.equal(s.score, RATINGS['sample:bears']);
  const e = X.strengthOf(load(D.SAMPLE_DECKS.goad.text), 'sample:bears'); assert.ok(!e.known); assert.ok(e.score >= 1 && e.score <= 99);
  assert.equal(X.strengthOf(d, 'sample:bears', 10).score, Math.min(99, RATINGS['sample:bears'] + 10));
});
test('a bracket 4 deck is not weak in your hands', () => { const d = load(D.SAMPLE_DECKS.kinnan.text); assert.ok(X.strengthOf(d, 'sample:kinnan', 0, true).score >= 72); assert.equal(X.strengthOf(d, 'sample:kinnan').score, RATINGS['sample:kinnan']); });
test('an empty or tiny list does not break the estimate', () => { for (const d of [{ cards: [], commanders: [] }, { cards: [T.id('Forest')], commanders: [] }]) { const s = X.strengthOf(d, ''); assert.ok(Number.isFinite(s.score)); } });
test('opponents: different decks, never yours, near the wanted strength', () => {
  const avg = (how, me) => { let t = 0; for (let i = 0; i < 40; i++) { const p = X.pickOpponents(me, how, 3, { not: ['sample:gruul'] }); assert.equal(new Set(p).size, 3); assert.ok(!p.includes('sample:gruul')); t += p.reduce((a, k) => a + RATINGS[k], 0) / 3; } return t / 40; };
  assert.ok(Math.abs(avg('even', 50) - 50) < 4); assert.ok(avg('easier', 50) < avg('even', 50) - 8); assert.ok(avg('harder', 50) > avg('even', 50) + 8);
  assert.equal(X.pickOpponents(99, 'harder', 3).length, 3); assert.equal(X.pickOpponents(1, 'easier', 3).length, 3);
});
test('win chance: even tables are fair', () => { assert.equal(X.winChance(50, [50]), 0.5); assert.equal(X.winChance(50, [50, 50, 50]), 0.25); assert.ok(X.winChance(70, [50]) > 0.5); assert.ok(MODEL.scale > 5); });
test('your results move your score, and an undone ending is taken back', () => {
  T.fresh({ active: 'p' }); const s = S.G.s; s.phase = 'play'; s.turn = 9; s.stats = { id: 'g1', seats: {}, cards: {} }; s.decks = { p: { name: 'Mine' }, ai: { name: 'Theirs' } }; s.odds = 0.5;
  s.winner = 'p'; P.recordResult(s); assert.equal(P.recordFor('mine').adj, 4.5); assert.equal(P.recordFor('theirs').adj, 0);
  s.winner = 'ai'; P.recordResult(s); assert.equal(P.recordFor('mine').adj, -4.5); assert.equal(P.recordFor('mine').w, 0); assert.equal(P.recordFor('mine').l, 1);
});
test('a tuned list scores well above the same list without its powerhouses, more so in your hands', () => {
  const plain = load(D.SAMPLE_DECKS.goad.text), hot = { ...plain, cards: [...plain.cards.slice(9), ...['Mana Vault', 'Demonic Tutor', 'Vampiric Tutor', 'Necropotence', "Jeska's Will", 'Deflecting Swat', 'Underworld Breach', 'Ancient Tomb', 'Orcish Bowmasters'].map((n) => T.id(n))] };
  assert.equal(X.powerCards(plain).length, 0); assert.equal(X.powerCards(hot).length, 9);
  const s = (d, you) => X.strengthOf(d, '', 0, you).score; assert.ok(s(hot, true) >= s(plain, true) + 25 || s(hot, true) === 99); assert.ok(s(hot, false) < s(hot, true)); assert.ok(s(hot, false) > s(plain, false));
});
