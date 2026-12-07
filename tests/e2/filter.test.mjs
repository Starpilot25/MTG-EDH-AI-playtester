// The new interpreter's object filters (public/js/e2/filter.js), on a standard board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import { parseFilter, parseObjects, matches } from '../../public/js/e2/filter.js';

const R = { typeLine: T.R.typeLine, isCreature: T.R.isCreature, isType: T.R.isType, hasSubtype: T.R.hasSubtype, colorsOf: T.R.colorsOf, power: T.R.power, toughness: T.R.toughness, hasKw: T.R.hasKw };
function board() {
  T.fresh({ pod: 1, active: 'ai' });
  for (const p of ['ai', 'p']) for (const n of ['Grizzly Bears', 'Serra Angel', 'Sol Ring', 'Ornithopter', 'Forest', 'Command Tower', 'Krenko, Mob Boss', 'Gray Merchant of Asphodel', 'Wall of Omens', 'Assault Formation']) T.put(n, p);
}
const pick = (phrase, me = 'ai') => {
  const f = parseFilter(phrase);
  assert.ok(f, 'parses: ' + phrase);
  const ctx = { me, src: null, R, S: T.S, DB: T.D.DB };
  return [...new Set(T.S.seats().flatMap((p) => T.S.cardsIn(p, 'battlefield')).filter((c) => matches(f, c, ctx)).map((c) => T.S.cardName(c)))].sort();
};

test('nonartifact, nonblack creature (commas between adjectives mean all of them)', () => {
  board();
  assert.deepEqual(pick('nonartifact, nonblack creature'), ['Grizzly Bears', 'Krenko, Mob Boss', 'Serra Angel', 'Wall of Omens']);
});
test('nonland, nontoken permanent you don\'t control with mana value 4 or less', () => {
  board();
  const r = pick("nonland, nontoken permanent you don't control with mana value 4 or less");
  assert.ok(!r.includes('Forest') && !r.includes('Command Tower') && r.includes('Sol Ring') && !r.includes('Serra Angel'));
});
test('permanent that\'s one or more colors excludes colorless and lands', () => {
  board();
  const r = pick("permanent that's one or more colors");
  assert.ok(!r.includes('Sol Ring') && !r.includes('Ornithopter') && !r.includes('Forest') && r.includes('Grizzly Bears'));
});
test('basic land excludes Command Tower', () => {
  board();
  assert.deepEqual(pick('basic land'), ['Forest']);
});
test('creature with power or toughness 1 or less', () => {
  board();
  assert.deepEqual(pick('creature with power or toughness 1 or less'), ['Ornithopter', 'Wall of Omens']);
});
test('non-outlaw creature: no outlaws on board means every creature', () => {
  board();
  assert.ok(pick('non-outlaw creature').length >= 5);
});
test('creature with a -1/-1 counter on it', () => {
  board();
  T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Grizzly Bears').counters = { '-1/-1': 1 };
  assert.deepEqual(pick('creature with a -1/-1 counter on it'), ['Grizzly Bears']);
});
test("each nonland permanent that's not historic", () => {
  board();
  const o = parseObjects("each nonland permanent that's not historic");
  const ctx = { me: 'ai', src: null, R, S: T.S, DB: T.D.DB };
  const r = new Set(T.S.seats().flatMap((p) => T.S.cardsIn(p, 'battlefield')).filter((c) => matches(o.filter, c, ctx)).map((c) => T.S.cardName(c)));
  assert.ok(r.has('Grizzly Bears') && !r.has('Sol Ring') && !r.has('Krenko, Mob Boss') && !r.has('Forest'));
});
test('controller: an opponent controls / you control', () => {
  board();
  const f = parseFilter('creature an opponent controls');
  const ctx = { me: 'ai', src: null, R, S: T.S, DB: T.D.DB };
  assert.ok(T.S.seats().flatMap((p) => T.S.cardsIn(p, 'battlefield')).filter((c) => matches(f, c, ctx)).every((c) => c.controller === 'p'));
});
test('unknown words are refused, not guessed', () => {
  assert.equal(parseFilter('creature that was dealt damage by a Goblin'), null);
  assert.equal(parseFilter('creature that dealt damage to a player this turn'), null);
  assert.equal(parseObjects('all creatures that aren\'t of the chosen type'), null);
});
test('the engine uses it: Ugin-style target excludes colorless permanents', async () => {
  board();
  const offered = T.E.legalTargets("permanent that's one or more colors", 'ai', null).map((c) => T.S.cardName(c));
  assert.ok(!offered.includes('Sol Ring') && offered.includes('Grizzly Bears'));
});

test('bare plurals mean all of them: "elves you control"', () => {
  board();
  T.put('Llanowar Elves', 'ai');
  const o = parseObjects('elves you control');
  assert.equal(o.quant, 'all');
  const ctx = { me: 'ai', src: null, R, S: T.S, DB: T.D.DB };
  assert.deepEqual(T.S.seats().flatMap((p) => T.S.cardsIn(p, 'battlefield')).filter((c) => matches(o.filter, c, ctx)).map((c) => T.S.cardName(c)), ['Llanowar Elves']);
});
test('"that isn\'t a X, Y, or Z" excludes every type listed', () => {
  board();
  T.S.createToken(T.S.genericTokenDef(1, 1, 'Squirrel', 'G'), 'ai', 1);
  const o = parseObjects("each creature that isn't an insect, rat, spider, or squirrel");
  const ctx = { me: 'ai', src: null, R, S: T.S, DB: T.D.DB };
  const hit = T.S.seats().flatMap((p) => T.S.cardsIn(p, 'battlefield')).filter((c) => matches(o.filter, c, ctx)).map((c) => T.S.cardName(c));
  assert.ok(!hit.includes('Squirrel') && hit.includes('Grizzly Bears'));
});
test('counters: with a counter / without a +1/+1 counter', () => {
  board();
  const b = T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Grizzly Bears');
  b.counters = { '+1/+1': 1 };
  assert.deepEqual(pick('creature with a counter on it'), ['Grizzly Bears']);
  assert.equal(pick('creature without a +1/+1 counter on it').filter((n) => n === 'Grizzly Bears').length, 1, 'only the Bears without a counter');
});
test('commander: only commanders', () => {
  board();
  T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Krenko, Mob Boss').isCommander = true;
  assert.deepEqual(pick('commander'), ['Krenko, Mob Boss']);
});

test('"that\'s a token or a Rabbit": two separate groups, not colours', () => {
  const f = parseFilter('token or rabbit');
  assert.equal(f.any.length, 2);
});
test('entered / attacked this turn, even mana value, trample or haste', () => {
  board();
  for (const c of T.S.seats().flatMap((p) => T.S.cardsIn(p, 'battlefield'))) c.enteredTurn = T.G.s.turn - 1;
  const k = T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Krenko, Mob Boss');
  k.enteredTurn = T.G.s.turn;
  assert.deepEqual(pick('creature that entered this turn'), ['Krenko, Mob Boss']);
  k.attackedTurn = T.G.s.turn;
  assert.deepEqual(pick('creature that attacked this turn'), ['Krenko, Mob Boss']);
  assert.ok(pick('permanent with an even mana value').includes('Grizzly Bears') && !pick('permanent with an even mana value').includes('Sol Ring'));
  assert.ok(parseFilter('creature with trample or haste'));
});
test('zombies → Zombie, modified, suspected parse', () => {
  assert.ok(parseObjects('all zombies'));
  assert.ok(parseObjects('all modified creatures you control'));
  assert.ok(parseObjects('all suspected creatures'));
});

test('every keyword ability works in "with/without <keyword>" filters, including lists', () => {
  const q = (t) => JSON.stringify((parseFilter(t) || {}).quals);
  assert.equal(q('creatures you control with flash or haste'), JSON.stringify([{ q: 'kwAny', kws: ['flash', 'haste'] }]));
  assert.equal(q('creatures with flying, reach, or vigilance'), JSON.stringify([{ q: 'kwAny', kws: ['flying', 'reach', 'vigilance'] }]));
  for (const k of ['ward', 'toxic', 'cycling', 'prowess', 'changeling', 'persist', 'protection', 'swampwalk', 'myriad', 'mentor']) assert.ok(parseFilter('creatures with ' + k), k);
  assert.equal(q('creatures without flying'), JSON.stringify([{ q: 'nokw', kw: 'flying' }]));
});

test('comparisons against a game number are worked out when matching', async () => {
  T.fresh({ active: 'ai' });
  const s = T.put('Forest', 'ai'); T.put('Forest', 'ai');
  T.put('Grizzly Bears', 'p'); T.put('Serra Angel', 'p');
  await T.resolve('Destroy each creature with power less than or equal to the number of lands you control.', s);
  assert.deepEqual(T.names('p'), ['Serra Angel']);
});
