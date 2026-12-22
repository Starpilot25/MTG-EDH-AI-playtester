import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { R, C, E } = T;
const pt = (c) => `${R.power(T.card(c))}/${R.toughness(T.card(c))}`;
const graves = () => { for (const p of ['ai', 'p']) for (const x of ['Forest', 'Hill Giant', 'Shock', 'Sol Ring']) T.put(x, p, 'graveyard'); };
const start = () => T.fresh({ active: 'ai', library: 10 });

test('creatures whose size is counted from graveyards and hands', () => {
  start(); graves();
  assert.equal(pt(T.put('Terravore', 'ai')), '2/2');
  assert.equal(pt(T.put('Souls of the Lost', 'ai')), '3/4');
  assert.equal(pt(T.put('Consuming Aberration', 'ai')), '4/4');
  assert.equal(pt(T.put('Tarmogoyf', 'ai')), '4/5');
  T.put('Forest', 'ai');
  assert.equal(pt(T.put("Multani, Yavimaya's Avatar", 'ai')), '2/2');
});
test('costs that count: Emrakul, Search Party Captain, Hinata', () => {
  start(); graves();
  const adj = (n) => C.effectiveCost('ai', T.card(T.put(n, 'ai', 'hand')), { cost: '{9}' }).generic;
  assert.equal(adj('Emrakul, the Promised End'), -4);
  T.G.s.ts.ai.attackedWith = 2;
  assert.equal(adj('Search Party Captain'), -2);
  T.put('Hinata, Dawn-Crowned', 'ai');
  assert.equal(adj('Shock'), -1);
});
test('Auras and Equipment that count the creature they are on', () => {
  for (const [name, want] of [['Blessing of the Nephilim', '3/3'], ["Luxior, Giada's Gift", '4/4'], ['Alpha Status', '4/4']]) {
    start(); T.put('Goblin Guide', 'ai');
    const g = T.put('Goblin Guide', 'ai');
    if (/Luxior/.test(name)) T.card(g).counters = { '+1/+1': 1 };
    const a = T.put(name, 'ai');
    E.attachTo(T.card(a), T.card(g));
    assert.equal(pt(g), want, name);
  }
});
test('Hold the Gates gives toughness and vigilance', () => {
  start(); T.put('Hold the Gates', 'ai'); T.put('Azorius Guildgate', 'ai');
  const b = T.put('Grizzly Bears', 'ai');
  assert.equal(pt(b), '2/3');
  assert.ok(R.hasKw(T.card(b), 'vigilance'));
});
test('"you may pay {3}. If you do" still pays and does it', async () => {
  start();
  for (let i = 0; i < 4; i++) T.put('Forest', 'ai');
  const c = T.put('Inheritance', 'ai'), n = T.count('ai', 'hand');
  await T.resolve('you may pay {3}. If you do, draw a card.', c, 'ai');
  assert.equal(T.count('ai', 'hand'), n + 1);
});
