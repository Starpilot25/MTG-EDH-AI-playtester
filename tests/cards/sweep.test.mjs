// Cards fixed in the bug sweeps (1.3.336–1.3.347).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Vraska, the Silencer: dead creature returns as a tapped Treasure', async () => {
  T.fresh({ active: 'p', library: 5 });
  for (let i = 0; i < 3; i++) T.put('Swamp', 'p');
  T.put('Vraska, the Silencer', 'p');
  const a = T.put('Serra Angel', 'ai');
  await T.settle();
  await T.resolve('Destroy target creature an opponent controls.', T.put('Island', 'p'));
  const x = T.card(a);
  assert.equal(x.zone, 'battlefield');
  assert.equal(x.controller, 'p');
  assert.equal(x.tapped, true);
  assert.equal(T.R.isCreature(x), false);
  x.tapped = false;
  assert.equal(T.R.manaAbility(x).amount, 1);
});

test('Nazgûl Battle-Mace: sacrificed card comes over unless they pay 3 life', async () => {
  for (const [life, keeps] of [[40, true], [9, false]]) {
    T.fresh({ active: 'p', library: 5 });
    T.G.s.players.ai.life = life;
    const m = T.put('Nazgûl Battle-Mace', 'p');
    T.E.attachTo(m, T.put('Grizzly Bears', 'p'));
    const a = T.put('Serra Angel', 'ai');
    await T.settle();
    await T.resolve('Each opponent sacrifices a creature.', T.put('Island', 'p'));
    assert.equal(T.card(a).zone === 'battlefield', !keeps, `life ${life}`);
  }
});

test('The Irencrag: becomes Everflame and equips for +3/+3', async () => {
  T.fresh({ active: 'p', library: 5 });
  for (let i = 0; i < 5; i++) T.put('Mountain', 'p');
  const ir = T.put('The Irencrag', 'p');
  await T.settle();
  const k = T.put('Krenko, Mob Boss', 'p', 'hand');
  await T.castFree('p', k);
  assert.match(T.S.cardName(ir), /Everflame/);
  const eq = T.E.activatedAbilities(ir).find((a) => a.kind === 'equip');
  await T.C.activateAbility('p', ir, eq, T.env('p'));
  await T.settle();
  assert.equal(T.R.power(T.card(k)), 6);
});

test('The Ancient One: discard mills target player by mana value', async () => {
  T.fresh({ active: 'p', library: 20 });
  T.put('Serra Angel', 'p', 'hand');
  const r = await T.resolve('Draw a card, then discard a card. When you discard a card this way, target player mills cards equal to its mana value.', T.put('Island', 'p'));
  assert.deepEqual(r.byHand, []);
  assert.ok(T.count('ai', 'library') < 20 || T.count('p', 'library') < 19);
});

test('Mirror March: makes hasty copies exiled at end of turn', async () => {
  let made = 0;
  for (let i = 0; i < 12 && !made; i++) {
    T.fresh({ active: 'p', library: 5 });
    T.put('Mirror March', 'p');
    await T.settle();
    await T.castFree('p', T.put('Serra Angel', 'p', 'hand'));
    const toks = T.S.cardsIn('p', 'battlefield').filter((c) => c.token);
    for (const t of toks) assert.equal(t.endOfTurn, 'exile');
    made = toks.length;
  }
  assert.ok(made > 0, 'at least one flip won in 12 tries');
});

test('Elder Brain: exiles hand, they redraw, you may play them', async () => {
  T.fresh({ active: 'ai', library: 8 });
  for (const h of ['Island', 'Lightning Bolt', 'Grizzly Bears']) T.put(h, 'p', 'hand');
  await T.resolve("Exile all cards from that player's hand, then they draw that many cards. You may play lands and cast spells from among the exiled cards for as long as they remain exiled. If you cast a spell this way, you may spend mana as though it were mana of any color to cast it.", T.put('Elder Brain', 'ai'), 'ai', { thatPlayer: 'p' });
  assert.equal(T.count('p', 'exile'), 3);
  assert.equal(T.count('p', 'hand'), 3);
});

test('Kellan, the Kid: free permanent, else a land', async () => {
  T.fresh({ active: 'p', library: 5 });
  T.put('Kellan, the Kid', 'p');
  T.put('Forest', 'p', 'hand');
  T.put('Grizzly Bears', 'p', 'hand');
  const sp = T.put('Serra Angel', 'p', 'graveyard');
  await T.resolve("You may cast a permanent spell with equal or lesser mana value from your hand without paying its mana cost. If you don't, you may put a land card from your hand onto the battlefield.", T.put('Island', 'p'), 'p', { it: { iid: sp.iid } });
  assert.ok(T.names('p').includes('Grizzly Bears'));
});

test('Faramir: waits for the chosen opponent\'s end step', async () => {
  T.fresh({ pod: 2, active: 'p', step: 'end', library: 5 });
  T.put('Faramir, Prince of Ithilien', 'p');
  await T.settle();
  T.S.queueEvent({ type: 'endStep', active: 'p' });
  await T.settle();
  assert.equal(T.S.cardsIn('p', 'battlefield').filter((c) => c.token).length, 0, 'no tokens right away');
  assert.ok(T.G.s.delayed.some((d) => d.kind === 'faramir'));
});

test('Lathiel: counters equal to life gained this turn', async () => {
  T.fresh({ active: 'p' });
  T.G.s.ts.p.lifeGained = 5;
  const b = T.put('Grizzly Bears', 'p');
  await T.resolve('If you gained life this turn, distribute up to that many +1/+1 counters among any number of other target creatures.', T.put('Lathiel, the Bounteous Dawn', 'p'));
  assert.equal((T.card(b).counters || {})['+1/+1'], 5);
});

test('Jaws-style token pile: blight 1 hits exactly one token', async () => {
  T.fresh({ active: 'p', library: 5 });
  const src = T.put('Grizzly Bears', 'p');
  await T.resolve('Create three 1/1 red Goblin creature tokens.', src);
  await T.resolve('Blight 1.', src);
  const toks = T.S.cardsIn('p', 'battlefield').filter((c) => c.token);
  assert.equal(toks.filter((c) => (c.counters || {})['-1/-1']).length + (3 - toks.length), 1);
});

test('Anzrag-style "must be blocked if able": the AI blocks it even when it would rather not', async () => {
  T.fresh({ active: 'p', library: 5 });
  const a = T.put('Grizzly Bears', 'p');
  a.mustBeBlockedTurn = T.G.s.turn;
  T.put('Serra Angel', 'ai');
  T.G.s.combat = { attackers: [a.iid], targets: { [a.iid]: 'ai' }, blocks: {} };
  const { planBlocks } = await import('../../public/js/aicombat.js');
  const blocks = planBlocks('ai', [a.iid]);
  assert.equal((blocks[a.iid] || []).length, 1);
});
test('Collective Voyage: everyone fetches X basics', async () => {
  T.fresh({ pod: 1, active: 'ai' });
  for (const p of ['ai', 'p']) { for (let i = 0; i < 4; i++) T.put('Forest', p); for (let i = 0; i < 6; i++) T.put('Island', p, 'library'); }
  const src = T.put('Collective Voyage', 'ai', 'hand');
  const r = await T.resolve(T.E.spellText(src), src, 'ai');
  assert.deepEqual(r.byHand, []);
  assert.ok(T.S.cardsIn('p', 'battlefield').filter((c) => T.S.cardName(c) === 'Island').length >= 1);
});
test('Party Thrasher: exile two, may play one', async () => {
  T.fresh({ active: 'ai' });
  for (const n of ['Forest', 'Lightning Bolt']) T.put(n, 'ai', 'library');
  const r = await T.resolve('Exile the top two cards of your library, then choose one of them. You may play that card this turn.', T.put('Party Thrasher', 'ai'));
  assert.equal(T.count('ai', 'exile'), 2);
  assert.equal(T.S.cardsIn('ai', 'exile').filter((c) => c.mayPlay === 'ai').length, 1);
});
test('Chain of Vapor: the chain continues while players sacrifice lands', async () => {
  T.fresh({ pod: 1, active: 'p', library: 5 });
  for (const p of ['ai', 'p']) { for (let i = 0; i < 7; i++) T.put('Forest', p); T.put('Serra Angel', p); }
  const c = T.put('Chain of Vapor', 'p', 'hand');
  const r = await T.resolve(T.E.spellText(c), c, 'p');
  assert.deepEqual(r.byHand, []);
  assert.ok(r.did.some((x) => /copies it|copy it/.test(x)));
});
