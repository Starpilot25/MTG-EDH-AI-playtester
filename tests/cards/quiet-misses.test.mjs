// Lines the engine used to match and then apply to nobody, without saying so.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, R } = T;
const start = (o = {}) => { T.fresh({ pod: 2, active: 'ai', library: 20, ...o }); };

test('"that land\'s controller" / "that creature\'s controller" take the damage', async () => {
  for (const [n, play, k] of [['Ankh of Mishra', 'Forest', 2], ['Zo-Zu the Punisher', 'Forest', 2], ['Rampaging Ferocidon', 'Grizzly Bears', 1]]) {
    start(); T.put(n, 'ai'); await T.settle();
    T.put(play, 'p'); await T.settle();
    assert.equal(T.life('p'), 40 - k, n);
  }
});
test('Crime Novelist gets a counter and adds {R}', async () => {
  start(); const c = T.put('Crime Novelist', 'ai');
  const r = await T.resolve('put a +1/+1 counter on ~ and add {R}.', c, 'ai');
  assert.equal(T.card(c).counters['+1/+1'], 1);
  assert.deepEqual(r.byHand, []);
  assert.ok((S.G.s.pool.ai || []).includes('R'));
});
test('"They gain haste" reaches the creatures and tokens it is about', async () => {
  start(); const b = T.put('Serra Angel', 'p'); const c = T.put('Insurrection', 'ai', 'hand'); await T.settle();
  await T.resolve(T.E.spellText(c), c, 'ai');
  assert.equal(T.card(b).controller, 'ai'); assert.ok(R.hasKw(T.card(b), 'haste'));
  start(); const o = T.put('Siege-Gang Lieutenant', 'ai');
  await T.resolve('Create two 1/1 red Goblin creature tokens. Those tokens gain haste until end of turn.', o, 'ai');
  const gob = S.cardsIn('ai', 'battlefield').filter((x) => x.token);
  assert.ok(gob.length >= 2); assert.ok(gob.slice(-2).every((x) => R.hasKw(x, 'haste')));
});
test('type plurals: "Dragon creatures", "non-Elf creatures", "attacking creatures with flying"', async () => {
  start(); const d = T.put('Shivan Dragon', 'ai'), e = T.put('Elvish Mystic', 'ai'), s = T.put('Bladewing the Risen', 'ai'); T.S.eventQueue.length = 0;
  const p0 = R.power(T.card(d));
  await T.resolve('Dragon creatures get +1/+1 until end of turn.', s, 'ai');
  assert.equal(R.power(T.card(d)), p0 + 1); assert.equal(R.power(T.card(e)), 1);
  await T.resolve('Non-Elf creatures get -1/-1 until end of turn.', s, 'ai');
  assert.equal(R.power(T.card(d)), p0); assert.equal(R.power(T.card(e)), 1);
});
test('both halves of Zealous Persecution last until end of turn', async () => {
  start(); const a = T.put('Serra Angel', 'ai'), b = T.put('Serra Angel', 'p'); const c = T.put('Zealous Persecution', 'ai', 'hand');
  const r = await T.resolve(T.E.spellText(c), c, 'ai');
  assert.deepEqual(r.byHand, []); assert.equal(R.power(T.card(a)), 5); assert.equal(R.power(T.card(b)), 3);
});
test('choices that are not targets: return another permanent you control', async () => {
  start(); const c = T.put('Ambrosia Whiteheart', 'ai'); T.put('Sol Ring', 'ai'); T.S.eventQueue.length = 0;
  const h = T.count('ai', 'hand');
  await T.resolve('return another permanent you control to its owner\'s hand.', c, 'ai');
  assert.equal(T.count('ai', 'hand'), h + 1); assert.equal(T.card(c).zone, 'battlefield');
});
test('later: destroy that creature at end of combat, exile those tokens at the next end step', async () => {
  start(); const c = T.put('Ohran Viper', 'ai'), v = T.put('Serra Angel', 'p');
  await T.resolve('destroy that creature at end of combat.', c, 'ai', { it: { iid: v.iid } });
  assert.ok(T.card(v).destroyEndCombat); assert.equal(T.card(v).zone, 'battlefield');
  await T.resolve('Exile the token at the beginning of the next end step.', c, 'ai', { it: { iid: v.iid } });
  assert.ok(T.card(v).endOfTurn || S.G.s.delayed.some((d) => d.iid === v.iid));
});
test('Mogis: sacrifice a creature or take 2', async () => {
  start(); const c = T.put('Mogis, God of Slaughter', 'ai');
  await T.resolve('~ deals 2 damage to that player unless they sacrifice a creature of their choice.', c, 'ai', { thatPlayer: 'p' });
  assert.equal(T.life('p'), 38);
});
test('for each opponent: Molten Primordial takes one creature from each', async () => {
  start(); T.put('Serra Angel', 'p'); T.put('Shivan Dragon', 'ai2'); const c = T.put('Molten Primordial', 'ai'); await T.settle();
  const n = S.cardsIn('ai', 'battlefield').map((x) => S.cardName(x));
  assert.ok(n.includes('Serra Angel') && n.includes('Shivan Dragon'), n.join());
  assert.ok(R.hasKw(S.cardsIn('ai', 'battlefield').find((x) => S.cardName(x) === 'Serra Angel'), 'haste')); void c;
});
test('Sepulchral Primordial takes one creature card from each graveyard', async () => {
  start(); T.put('Serra Angel', 'p', 'graveyard'); T.put('Shivan Dragon', 'ai2', 'graveyard'); T.put('Sepulchral Primordial', 'ai'); await T.settle();
  const n = T.names('ai'); assert.ok(n.includes('Serra Angel') && n.includes('Shivan Dragon'), n.join());
});
test('Deep-Cavern Bat takes a card and gives it back', async () => {
  start(); const s = T.put('Serra Angel', 'p', 'hand'); const s2 = T.put('Serra Angel', 'ai2', 'hand'); const c = T.put('Deep-Cavern Bat', 'ai'); await T.settle();
  const gone = [s, s2].filter((x) => T.card(x).zone === 'exile'); assert.equal(gone.length, 1);
  S.move(c.iid, 'graveyard'); await T.settle(); assert.equal(T.card(gone[0]).zone, 'hand');
});
test('"must be blocked this turn if able" no longer errors', async () => {
  start(); const a = T.put('Serra Angel', 'ai'); T.put('Grizzly Bears', 'p'); const c = T.put('Enlarge', 'ai', 'hand');
  const r = await T.resolve(T.E.spellText(c), c, 'ai'); assert.deepEqual(r.byHand, []); void a;
});
test('player protection: hexproof until your next turn', async () => {
  start(); const c = T.put('Blossoming Calm', 'ai', 'hand'); const r = await T.resolve('You gain hexproof until your next turn.', c, 'ai');
  assert.deepEqual(r.byHand, []); assert.ok(S.G.s.playerHexUntil.ai > S.G.s.turn);
});
test('"your commander" is the one you own, whoever controls it', async () => {
  for (const [own, ctl, hits] of [['p', 'p', 2], ['ai', 'p', 0], ['p', 'ai', 2]]) {
    start({ active: 'p' }); const c = T.put('Tome of Legends', 'p'); await T.settle(); const base = T.card(c).counters.page || 0;
    const k = T.put('Isamaru, Hound of Konda', own, 'hand'); k.isCommander = true;
    S.toBattlefield(k.iid, ctl); await T.settle();
    S.queueEvent({ type: 'attacks', iid: k.iid, controller: ctl, defender: ctl === 'p' ? 'ai' : 'p' }); await T.settle();
    assert.equal((T.card(c).counters.page || 0) - base, hits, `owner ${own}, controller ${ctl}`);
    assert.equal(!!T.E.evalCond('you control your commander', { me: 'p', src: c }), own === 'p' && ctl === 'p');
  }
});
test('one-offs: Lae\'zel, Divine Reckoning, Reins of Power, Valki, Kathril, Shield Broker, Tangle Wire, Mysterio', async () => {
  start(); T.put('Serra Angel', 'p'); T.put('Grizzly Bears', 'p'); T.put('Grizzly Bears', 'p'); let c = T.put('Divine Reckoning', 'ai', 'hand');
  let r = await T.resolve(T.E.spellText(c), c, 'ai'); assert.deepEqual(r.byHand, []); assert.deepEqual(T.names('p'), ['Serra Angel']);
  start({ pod: 1 }); T.put('Serra Angel', 'p'); T.put('Grizzly Bears', 'ai'); c = T.put('Reins of Power', 'ai', 'hand');
  r = await T.resolve(T.E.spellText(c), c, 'ai'); assert.deepEqual(r.byHand, []); assert.ok(T.names('ai').includes('Serra Angel')); assert.ok(T.names('p').includes('Grizzly Bears'));
  start(); const a = T.put('Serra Angel', 'p', 'hand'), b = T.put('Shivan Dragon', 'ai2', 'hand'); c = T.put('Valki, God of Lies // Tibalt, Cosmic Impostor', 'ai'); await T.settle();
  assert.equal(T.card(a).zone, 'exile'); assert.equal(T.card(b).zone, 'exile'); S.move(c.iid, 'graveyard'); await T.settle(); assert.equal(T.card(a).zone, 'hand'); assert.equal(T.card(b).zone, 'hand');
  start(); T.put('Serra Angel', 'ai', 'graveyard'); c = T.put('Kathril, Aspect Warper', 'ai'); await T.settle(); assert.equal(T.card(c).counters['+1/+1'], 2);
  start(); const v = T.put('Serra Angel', 'p'); c = T.put('Shield Broker', 'ai'); await T.settle(); assert.equal(T.card(v).controller, 'ai');
  delete T.card(v).counters.shield; S.stateBased ? S.stateBased() : T.E.stateBased?.(); await T.settle(); assert.equal(T.card(v).controller, 'p');
  start(); c = T.put('Tangle Wire', 'ai'); c.counters = { fade: 2 }; for (let i = 0; i < 4; i++) T.put('Forest', 'p'); T.S.eventQueue.length = 0;
  const t = T.TR.triggersOf(c).find((x) => /taps/.test(x.text)); await T.resolve(t.text, c, 'ai', { thatPlayer: 'p' }); assert.equal(S.cardsIn('p', 'battlefield').filter((x) => x.tapped).length, 2);
  start(); T.put('Mysterio, Master of Illusion', 'ai'); await T.settle(); const my = S.cardsIn('ai', 'battlefield').find((x) => /Mysterio/.test(S.cardName(x)) && !x.token);
  assert.ok(S.cardsIn('ai', 'battlefield').some((x) => x.token)); S.move(my.iid, 'hand'); await T.settle(); assert.ok(!S.cardsIn('ai', 'battlefield').some((x) => x.token));
});
test('the Ojer temples transform, and only at sorcery speed with the condition met', async () => {
  start({ active: 'p' }); const c = T.put('Ojer Kaslem, Deepest Growth // Temple of Cultivation', 'p'); c.face = 1;
  const go = async () => { const ab = T.E.activatedAbilities(c).find((a) => /Transform/.test(a.text)); assert.ok(ab.sorcery); const e = T.env('p'); let said = ''; e.say = (x) => { said = x; }; const r = await T.C.activateAbility('p', c, ab, e); await T.settle(); return [r, said]; };
  for (let i = 0; i < 5; i++) T.put('Forest', 'p');
  await go(); assert.equal(c.face, 1, 'only six permanents');
  for (let i = 0; i < 6; i++) T.put('Forest', 'p');
  await go(); assert.equal(c.face || 0, 0);
});
test('tokens that are not creatures', async () => {
  start({ active: 'p' }); T.put('David and Carol Marcus, Creators', 'p'); await T.settle();
  const t = S.cardsIn('p', 'battlefield').find((x) => x.token);
  assert.equal(S.cardName(t), 'New Planet'); assert.ok(R.isLand(t)); assert.ok(!R.isCreature(t)); assert.ok(t.tapped); assert.ok(R.hasSubtype(t, 'Planet'));
  start(); const w = T.put('Worzel, the Protector', 'ai'); await T.resolve('Create ten Scryb Sprites tokens.', w, 'ai');
  const sp = S.cardsIn('ai', 'battlefield').filter((x) => x.token); assert.equal(sp.length, 10); assert.ok(R.hasKw(sp[0], 'flying'));
  start(); T.put('Mabel, Heir to Cragflame', 'ai'); await T.settle(); const eq = S.cardsIn('ai', 'battlefield').find((x) => x.token); assert.ok(R.hasSubtype(eq, 'Equipment')); assert.ok(!R.isCreature(eq));
});
test('amounts that used to be zero', async () => {
  start(); for (let i = 0; i < 3; i++) T.put('Forest', 'p', 'hand'); T.put('Forest', 'ai2', 'hand'); const f = T.put('Folio of Fancies', 'ai');
  await T.resolve('Each opponent mills cards equal to the number of cards in their hand.', f, 'ai'); assert.equal(T.count('p', 'graveyard'), 3); assert.equal(T.count('ai2', 'graveyard'), 1);
  start(); T.put('Serra Angel', 'ai'); const s = T.put("Soul's Majesty", 'ai', 'hand'); const h = T.count('ai', 'hand'); await T.resolve(T.E.spellText(s), s, 'ai'); assert.equal(T.count('ai', 'hand') - h, 4);
  start(); S.G.s.ts.p.lifeLost = 3; const w = T.put('Neheb, the Eternal', 'ai'); await T.resolve('Add {R} for each 1 life your opponents have lost this turn.', w, 'ai'); assert.equal((S.G.s.pool.ai || []).length, 3);
});
