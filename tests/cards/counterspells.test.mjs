// Counterspells: which spells they can aim at, what their "if" and "unless" mean, and the AI playing them by the same rules as you.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import { aiMaybeCounter } from '../../public/js/ai.js';
import { spellText } from '../../public/js/effects.js';
const { S, C } = T;
T.loadPool();
const G = () => S.G.s, b = () => { G().bfv = (G().bfv || 0) + 1; };
const put = (n, p = 'ai', z = 'battlefield') => { const c = T.card(T.put(n, p, z)); b(); return c; };
const LAND = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const lands = (s, p = 'ai') => { for (const m of s.matchAll(/(\d)([WUBRG])/g)) for (let i = 0; i < +m[1]; i++) put(LAND[m[2]], p); };
const main = (a, pod = 1) => { T.fresh({ active: a, library: 0, pod }); G().step = 'main1'; for (const p of S.seats()) for (let i = 0; i < 6; i++) for (const n of ['Forest', 'Hill Giant', 'Opt', 'Sol Ring']) put(n, p, 'library'); };
const names = (p = 'ai', z = 'battlefield') => T.names(p, z).filter((n) => !/^(?:Plains|Island|Swamp|Mountain|Forest)$/.test(n));

// you cast `counter` while the AI's `spell` is on the stack
async function yours(counter, spell, setup = () => {}, label = /./) {
  main('ai'); lands('5W5U5B5R5G', 'p'); setup();
  const tg = put(spell, 'ai', 'hand'); G().stack = { iid: tg.iid, by: 'ai' };
  const c = put(counter, 'p', 'hand');
  const r = await C.castSpell('p', c.iid, C.castOptions('p', c).find((o) => label.test(o.label)), T.env('p')); await T.settle();
  return r === false ? 'no target' : !!(G().stack && G().stack.countered);
}
test('a counterspell only counters the spells it names', async () => {
  for (const [n, yes, no] of [['Mental Misstep', 'Opt', 'Grizzly Bears'], ['Spell Snare', 'Grizzly Bears', 'Opt'], ['Disdainful Stroke', 'Craterhoof Behemoth', 'Opt'], ['Strix Serenade', 'Sol Ring', 'Opt'],
    ['Stern Scolding', 'Grizzly Bears', 'Craterhoof Behemoth'], ['Flashfreeze', 'Lightning Bolt', 'Opt'], ['Ceremonious Rejection', 'Sol Ring', 'Opt'], ['Precise Redaction', 'Raise Dead', 'Opt'], ['Guttural Response', 'Opt', 'Lightning Bolt'],
    ['Revolutionary Rebuff', 'Opt', 'Sol Ring'], ['Horribly Awry', 'Grizzly Bears', 'Craterhoof Behemoth'], ['Nullify', 'Pacifism', 'Opt'], ['Thoughtbind', 'Opt', 'Craterhoof Behemoth'], ['Frazzle', 'Lightning Bolt', 'Opt'],
    ['Confound', 'Raise Dead', 'Sol Ring'], ['Outwit', 'Lightning Bolt', 'Grizzly Bears']]) {
    assert.equal(await yours(n, yes), true, `${n} counters ${yes}`);
    assert.equal(await yours(n, no), 'no target', `${n} can't be cast at ${no}`);
  }
  assert.equal(await yours('Wash Away', 'Opt'), 'no target'); assert.equal(await yours('Wash Away', 'Opt', () => {}, /Cleave/), true);
  assert.equal(await yours('Second Guess', 'Opt', () => { G().ts.ai.spells = 1; }), 'no target'); assert.equal(await yours('Second Guess', 'Opt', () => { G().ts.ai.spells = 2; }), true);
});
test('modal ones judge the mode, and an "if" is checked as it resolves', async () => {
  const modal = async (n, sp) => { main('ai'); lands('5U5R5B', 'p'); const tg = put(sp, 'ai', 'hand'); G().stack = { iid: tg.iid, by: 'ai' }; const c = put(n, 'p', 'hand'); await T.resolve(spellText(c), c, 'p', { stackTarget: tg.iid, modes: [0], x: 3 }); return !!G().stack.countered; };
  assert.equal(await modal('Red Elemental Blast', 'Opt'), true); assert.equal(await modal('Red Elemental Blast', 'Sol Ring'), false);
  assert.equal(await modal('Pyroblast', 'Opt'), true); assert.equal(await modal('Pyroblast', 'Lightning Bolt'), false);
  assert.equal(await modal('Drown in the Loch', 'Opt'), false);
  assert.equal(await yours('Prohibit', 'Opt'), true); assert.equal(await yours('Prohibit', 'Craterhoof Behemoth'), false);
  assert.equal(await yours('Unified Will', 'Opt'), false); assert.equal(await yours('Unified Will', 'Opt', () => put('Grizzly Bears', 'p')), true);
  assert.equal(await yours('Corrupted Resolve', 'Opt'), false);
});
test('"unless its controller pays": the real amount', async () => {
  assert.equal(await yours('Rethink', 'Opt'), true); assert.equal(await yours('Rethink', 'Opt', () => lands('1U')), false);
  const three = () => { for (let i = 0; i < 3; i++) put('Opt', 'p', 'hand'); };
  assert.equal(await yours('Oppressive Will', 'Opt', () => { three(); lands('2U'); }), true); assert.equal(await yours('Oppressive Will', 'Opt', () => { three(); lands('3U'); }), false);
  assert.equal(await yours('Circular Logic', 'Opt'), false, 'nothing in the graveyard: {0} is always paid'); assert.equal(await yours('Circular Logic', 'Opt', () => put('Opt', 'p', 'graveyard')), true);
  assert.equal(await yours('Rune Snag', 'Opt', () => { put('Rune Snag', 'p', 'graveyard'); lands('3U'); }), true); assert.equal(await yours('Rune Snag', 'Opt', () => { put('Rune Snag', 'p', 'graveyard'); lands('4U'); }), false);
  assert.equal(await yours('Perplex', 'Opt'), false); assert.equal(await yours('Grip of Amnesia', 'Opt', () => put('Opt', 'ai', 'graveyard')), false); assert.equal(T.count('ai', 'graveyard'), 0);
});

// the AI answers a spell of yours
async function theirs(counter, spell, setup = () => {}, zone = 'hand') {
  main('p'); lands('6U3G3R3W'); lands('9G9B9U9W', 'p'); for (const l of S.cardsIn('p', 'battlefield')) l.tapped = false; setup();
  const c = put(counter, 'ai', zone); c.sick = false; const sp = put(spell, 'p', 'hand');
  const h = { render() {}, wait: async () => {}, playerChooser: T.env('p').choosers.p };
  await C.castSpell('p', sp.iid, C.castOptions('p', sp)[0], { ...T.env('p'), aiCounter: (x) => { for (const l of S.cardsIn('p', 'battlefield')) l.tapped = true; b(); return aiMaybeCounter(x, h); } }); await T.settle();
  return { spell: sp.zone, counter: c.zone };
}
test('the AI plays its counterspells by the card', async () => {
  const big = 'Craterhoof Behemoth', hoof = async (n, ...a) => theirs(n, big, ...a);
  assert.deepEqual(await hoof('Counterspell'), { spell: 'graveyard', counter: 'graveyard' });
  assert.equal((await hoof('Remand')).spell, 'hand'); assert.equal((await hoof('Memory Lapse')).spell, 'library'); assert.equal((await theirs('Force of Negation', 'Rise of the Dark Realms')).spell, 'exile');
  // one mode, or two when the card says two
  await hoof('Archmage\'s Charm'); assert.equal(T.count('ai', 'hand'), 0, 'no free cards on top of the counter');
  await hoof('Cryptic Command', () => put('Hill Giant', 'p')); assert.equal(T.count('ai', 'hand') + (names('p').includes('Hill Giant') ? 0 : 1), 1, 'the counter and one more');
  // wrong kinds of spells
  for (const n of ['Stern Scolding', 'Mental Misstep', 'Pyroblast', 'Fierce Guardianship']) assert.deepEqual(await hoof(n), { spell: 'battlefield', counter: 'hand' }, n);
  // creatures: from play, or by entering
  assert.equal((await hoof('Mystic Snake')).counter, 'battlefield');
  assert.deepEqual(await theirs('Cursecatcher', 'Rise of the Dark Realms'), { spell: 'graveyard', counter: 'hand' }); assert.ok(!T.logs().some((l) => /Cursecatcher/.test(l)), 'not from the hand');
  await theirs('Cursecatcher', 'Rise of the Dark Realms', () => {}, 'battlefield'); assert.ok(T.logs().some((l) => /Cursecatcher.*counters/.test(l)), 'from play'); assert.ok(!names().includes('Cursecatcher'));
});
test('the AI can use the free ones, and knows what they cost', async () => {
  const noMana = () => { for (const l of S.cardsIn('ai', 'battlefield')) l.tapped = true; b(); };
  const r = await theirs('Fierce Guardianship', 'Rise of the Dark Realms', () => { noMana(); put('Isamaru, Hound of Konda').isCommander = true; }); assert.equal(r.counter, 'graveyard');
  const f = await theirs('Force of Will', 'Craterhoof Behemoth', () => { noMana(); put('Opt', 'ai', 'hand'); }); assert.equal(f.spell, 'graveyard'); assert.equal(T.life('ai'), 39); assert.equal(T.count('ai', 'exile'), 1);
  // Pact of Negation with too few lands for the bill would lose the game
  const p = await theirs('Pact of Negation', 'Craterhoof Behemoth', () => { for (const l of S.cardsIn('ai', 'battlefield').slice(2)) S.move(l.iid, 'graveyard'); b(); }); assert.equal(p.counter, 'hand');
  // Grand Abolisher: no counterspells in your turn
  assert.equal((await theirs('Counterspell', 'Craterhoof Behemoth', () => put('Grand Abolisher', 'p'))).counter, 'hand');
});
