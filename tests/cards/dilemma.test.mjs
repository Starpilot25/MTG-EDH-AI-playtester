// "You face a dilemma as you choose one or more modes for a spell or ability." (rule 700.17, Star Trek release notes)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, G, C, E } = T;
T.loadPool();
const faced = (pid) => (G.s.ts[pid] || {}).dilemmas || 0;
const start = (pid = 'p') => { T.fresh({ active: pid, library: 12 }); G.s.step = 'main1'; T.put('Hill Giant', pid === 'p' ? 'ai' : 'p'); T.put('Sol Ring', pid === 'p' ? 'ai' : 'p'); };
const cast = async (n, pid = 'p', env = {}) => { const c = T.put(n, pid, 'hand'); const ok = await C.castSpell(pid, c.iid, { mode: 'free', cost: '', free: true }, { ...T.env(pid), free: true, ...env }); await T.settle(); return [c, ok]; };

for (const pid of ['p', 'ai']) test(`Seven of Nine draws once for each modal spell, however many modes (${pid})`, async () => {
  start(pid); T.put('Seven of Nine', pid); const hand = () => T.count(pid, 'hand');
  await cast('Abrade', pid); assert.equal(hand(), 1, 'choose one');
  await cast('Farewell', pid); assert.equal(faced(pid), 2, 'choose one or more');
  start(pid); T.put('Seven of Nine', pid); await cast('Divination', pid); assert.equal(hand(), 2, 'not modal: just its two cards'); assert.equal(faced(pid), 0);
});
test('it triggers as the modes are chosen: before the spell resolves, and even if the spell is countered', async () => {
  start(); T.put('Seven of Nine', 'p'); const mk = T.logMark(); await cast('Abrade'); const L = T.logs(mk), at = (re) => L.findIndex((l) => re.test(l));
  assert.ok(at(/Seven of Nine/) >= 0 && at(/Seven of Nine/) < at(/Hill Giant|Sol Ring/), L.join(' / '));
  start(); T.put('Seven of Nine', 'p'); await cast('Abrade', 'p', { aiCounter: async () => true });
  assert.equal(T.count('p', 'hand'), 1, 'countered, but the dilemma was faced'); assert.equal(faced('p'), 1); assert.equal(T.count('ai', 'battlefield'), 2);
});
test('only the player who chose faces it', async () => {
  start('ai'); T.put('Seven of Nine', 'p'); await cast('Abrade', 'ai'); assert.equal(T.count('p', 'hand'), 0); assert.equal(faced('ai'), 1);
  start(); T.put('Seven of Nine', 'ai'); await cast('Misfortune', 'p'); assert.equal(faced('p'), 0); assert.equal(faced('ai'), 1, 'an opponent chose the mode'); assert.equal(T.count('ai', 'hand'), 1);
});
test('a copy keeps the modes of the original and is no new dilemma', async () => {
  start(); T.put('Seven of Nine', 'p'); G.s.copyNext = [{ pid: 'p', turn: G.s.turn, types: ['Instant'], n: 1 }]; const mk = T.logMark(); await cast('Abrade');
  assert.ok(T.logs(mk).some((l) => /Copy of/.test(l))); assert.equal(faced('p'), 1); assert.equal(T.count('p', 'hand'), 1);
});
test('no dilemma: votes, Sieges, random modes, choosing no modes, or no legal mode', async () => {
  start(); await cast('Capital Punishment'); assert.equal(faced('p'), 0, 'votes');
  start(); await cast('Outpost Siege'); assert.equal(faced('p'), 0, 'Khans or Dragons');
  start(); const u = T.put('Cult of Skaro', 'p'); await T.resolve(T.TR.triggersOf(u).find((t) => /•/.test(t.text)).text, u); assert.equal(faced('p'), 0, 'at random');
  start(); const b = T.put('Bumi, King of Three Trials', 'p'); await T.settle(); assert.equal(faced('p'), 0, 'up to zero'); void b;
  T.fresh({ active: 'p' }); const s = T.put('Sol Ring', 'p'); await T.resolve('Choose one —\n• Destroy target creature.\n• Destroy target enchantment.', s); assert.equal(faced('p'), 0, 'no legal target for any mode');
  T.put('Hill Giant', 'ai'); await T.resolve('Choose one —\n• Destroy target creature.\n• Destroy target enchantment.', s); assert.equal(faced('p'), 1);
});
test('modal triggers and activated abilities count too', async () => {
  start(); T.put('Seven of Nine', 'p'); const j = T.put('Junji, the Midnight Sky', 'p'); await T.settle(); S.move(j.iid, 'graveyard'); await T.settle(); assert.equal(faced('p'), 1); assert.equal(T.count('p', 'hand'), 1);
  start(); T.put('Seven of Nine', 'p'); const g = T.put('Gnostro, Voice of the Crags', 'p'); g.sick = false; const ab = E.activatedAbilities(g).find((a) => /•/.test(a.text)); assert.ok(await C.activateAbility('p', g, ab, T.env('p'))); await T.settle(); assert.equal(faced('p'), 1); assert.equal(T.count('p', 'hand'), 1);
});
test('Captain Benjamin Sisko: an Officer for each dilemma this turn, and none next turn', async () => {
  start(); const k = T.put('Captain Benjamin Sisko', 'p'), end = () => T.resolve(T.TR.triggersOf(k)[0].text, k), officers = () => S.cardsIn('p', 'battlefield').filter((c) => c.token).length;
  await end(); assert.equal(officers(), 0); for (let i = 0; i < 3; i++) await cast('Abrade'); await end(); assert.equal(officers(), 3);
  const o = S.cardsIn('p', 'battlefield').find((c) => c.token); assert.deepEqual([T.R.power(o), T.R.toughness(o), T.R.hasSubtype(o, 'Officer'), T.R.colorsOf(o).join()], [1, 1, true, 'R']);
  G.s.ts = S.freshTurnStats(); await end(); assert.equal(officers(), 3);
});
test('the other payoffs: Garak, Adjudicator, Reno, Operative, Tell Me What You See, Lorca, the Caretaker', async () => {
  start(); T.put('Elim Garak, Simple Tailor', 'p'); T.put('Obsidian Order Operative', 'p'); const m = T.put('Melkotian Adjudicator', 'p'), r = T.put('Jett Reno, Problem Solver', 'p'); await cast('Abrade');
  assert.equal(T.life('ai'), 37); assert.equal(T.life('p'), 43); assert.equal(T.card(m).counters['+1/+1'], 1); assert.equal(T.card(r).counters['+1/+1'], 1);
  start(); const t = T.put('Tell Me What You See', 'p'); await T.settle(); await cast('Abrade'); assert.equal(T.card(t).zone, 'hand');
  start(); T.put('Swamp', 'p'); const l = T.put('Gabriel Lorca, Mirror Menace', 'p', 'graveyard'); await cast('Abrade'); assert.equal(T.card(l).zone, 'hand');
  start(); const c = T.put('The Caretaker', 'p'), go = () => T.resolve(T.TR.triggersOf(c)[0].text, c); T.put('Shivan Dragon', 'ai', 'library'); await go(); assert.equal(T.count('ai', 'exile'), 0, 'no dilemma yet'); await cast('Abrade'); await go(); assert.ok(T.names('p').includes('Shivan Dragon'), T.names('p').join());
});
test('Hawkeye, Master Marksman: pay, then choose that many arrows', async () => {
  start(); for (let i = 0; i < 3; i++) T.put('Forest', 'p'); const h = T.put('Hawkeye, Master Marksman', 'p'); await T.resolve(T.TR.triggersOf(h).find((t) => /•/.test(t.text)).text, h); assert.ok(T.life('ai') === 38 || T.life('p') === 38); assert.equal(faced('p'), 1);
});
test('every modal spell in the game is exactly one dilemma', async () => {
  const bad = []; let n = 0;
  for (const c of T.pool) for (const [face, f] of (c.card_faces || [c]).entries()) {
    const o = f.oracle_text || '', head = o.split('•')[0]; if (!/Instant|Sorcery/.test(f.type_line || c.type_line || '') || !/•/.test(o) || /opponent chooses|at random|Choose X|\{0\}/i.test(head) || /— \{0\} —/.test(o)) continue;
    n++; start(); for (const q of ['p', 'ai']) for (const x of ['Grizzly Bears', 'Pacifism', 'Forest', 'Island', 'Serra Angel']) T.put(x, q); T.put('Shivan Dragon', 'p', 'graveyard'); T.put('Divination', 'p', 'graveyard'); await T.settle(); G.s.ts.p.dilemmas = 0;
    const x = T.put(c.name, 'p', 'hand'); await T.withTimeout(C.castSpell('p', x.iid, { mode: 'free', face, cost: '', free: true }, { ...T.env('p'), free: true }), 8000).catch((e) => bad.push(`${f.name}: ${e.message || e.constructor.name}`)); await T.settle();
    if (G.s.ts.p && faced('p') !== 1) bad.push(`${f.name}: ${faced('p')}`);
  }
  assert.deepEqual(bad, []); assert.ok(n > 450, String(n));
});
test('a modal spell cast by another effect: the draw comes before it resolves, and the outer effect still finishes', async () => {
  start(); T.put('Seven of Nine', 'p'); const src = T.put('Sol Ring', 'p'), a = T.put('Abrade', 'p', 'hand'); const mk = T.logMark();
  const life = T.life('p'), env = T.env('p'); S.queueEvent({ type: 'runText', iid: src.iid, pid: 'p', text: 'You may cast an instant spell from your hand without paying its mana cost. You gain 3 life.', why: 'test' }); void env; await T.settle();
  const L = T.logs(mk), at = (re) => L.findIndex((l) => re.test(l)); assert.equal(T.card(a).zone, 'graveyard', L.join(' / ')); assert.equal(faced('p'), 1); assert.equal(T.count('p', 'hand'), 1); assert.equal(T.life('p'), life + 3);
  assert.ok(at(/Seven of Nine/) >= 0 && at(/Seven of Nine/) < at(/Hill Giant|the AI's Sol Ring/), L.join(' / '));
});
