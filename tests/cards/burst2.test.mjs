// Coverage burst 2
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const dmg = (src, c, n) => T.E.damagePermanent({ ...T.env(src.controller || 'p'), did: [] }, src, c, n);

test('creatures that prevent damage to themselves', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const shock = T.put('Shock', 'p', 'graveyard');
  const hy = T.put('Protean Hydra', 'ai');
  hy.counters = { '+1/+1': 4 };
  dmg(shock, hy, 2);
  await T.settle();
  assert.equal(hy.counters['+1/+1'], 2);
  assert.equal(hy.damage, 0);
  assert.ok(T.G.s.delayed.some((d) => d.kind === 'counters' && d.iid === hy.iid && d.n === 4), 'two counters back per counter removed, at end step');
  const sk = T.put("Sekki, Seasons' Guide", 'ai');
  sk.counters = { '+1/+1': 8 };
  dmg(shock, sk, 3);
  await T.settle();
  assert.equal(sk.counters['+1/+1'], 5);
  assert.equal(T.names('ai').filter((n) => /Spirit/.test(n)).length, 3);
  const v = T.put('Phyrexian Vindicator', 'ai');
  const life = T.life('p');
  dmg(shock, v, 3);
  await T.settle();
  assert.equal(v.damage, 0);
  assert.equal(T.life('p'), life - 3, 'reflected to a target (the AI picks you)');
  const k = T.put('Khârn the Betrayer', 'ai');
  dmg(shock, k, 2);
  await T.settle();
  assert.equal(k.controller, 'p');
});

test('Protean Hydra in combat: blocked damage removes counters instead', async () => {
  T.fresh({ active: 'p', library: 5 });
  const hy = T.put('Protean Hydra', 'ai');
  hy.counters = { '+1/+1': 5 };
  const atk = T.put('Hill Giant', 'p');
  T.R.combatDamage(T.G.s.cards, [atk.iid], { [atk.iid]: [hy.iid] }, 'ai', (i) => T.card(i).controller);
  await T.settle();
  assert.equal(hy.zone, 'battlefield');
  assert.equal(hy.damage || 0, 0);
  assert.equal(hy.counters['+1/+1'], 2);
});

test('Hooded Blightfang: deathtouch creature damaging a planeswalker destroys it', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const pw = T.put('Chandra, Torch of Defiance', 'p');
  const bf = T.put('Hooded Blightfang', 'ai');
  dmg(bf, pw, 1);
  await T.settle();
  assert.equal(pw.zone, 'graveyard');
});

test('"tap X and …": the second half applies to the same creature', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const b = T.put('Grizzly Bears', 'p');
  const src = T.put('Sol Ring', 'ai');
  await T.resolve('Tap target creature an opponent controls and put a stun counter on it.', src, 'ai');
  assert.ok(b.tapped);
  assert.equal(b.counters.stun, 1);
  const b2 = T.put('Hill Giant', 'p');
  await T.resolve('Untap target creature an opponent controls and gain control of it until end of turn.', src, 'ai');
  assert.ok([b, b2].some((c) => c.controller === 'ai'));
});

test('Sharae: tapping an opponent creature draws once a turn', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Grizzly Bears', 'p');
  const h = T.names('ai', 'hand').length;
  await T.castFree('ai', T.put('Sharae of Numbing Depths', 'ai', 'hand'));
  await T.settle();
  assert.equal(T.names('ai', 'hand').length, h + 1);
});

test('Sword of the Meek returns attached when a 1/1 enters', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const sw = T.put('Sword of the Meek', 'ai', 'graveyard');
  const el = T.put('Llanowar Elves', 'ai', 'hand');
  await T.castFree('ai', el);
  await T.settle();
  assert.equal(sw.zone, 'battlefield');
  assert.equal(sw.attachedTo, el.iid);
});

test('Barrow-Blade: the blocker loses all abilities', async () => {
  T.fresh({ active: 'p', library: 5 });
  const a = T.put('Grizzly Bears', 'p');
  T.E.attachTo(T.put('Barrow-Blade', 'p'), a);
  const bl = T.put('Vampire Nighthawk', 'ai');
  T.S.queueEvent({ type: 'blocked', iid: a.iid, blockers: [bl.iid], defender: 'ai' });
  await T.settle();
  assert.ok(!T.R.hasKw(bl, 'deathtouch') && !T.R.hasKw(bl, 'flying'));
});

test('d20 tables with a single-number row (Cone of Cold 20)', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Grizzly Bears', 'p');
  const c = T.put('Cone of Cold', 'ai', 'hand');
  for (let i = 0; i < 5; i++) {
    T.G.s.oppCreaturesEnterTapped = [];
    const r = await T.resolve(T.E.spellText(c), c, 'ai');
    const roll = +(r.did[0].match(/rolls (\d+)/) || [])[1];
    assert.equal(!!(T.G.s.oppCreaturesEnterTapped || []).length, roll === 20);
  }
  T.G.s.oppCreaturesEnterTapped = [{ pid: 'ai', until: T.G.s.turn + 1 }];
  const g = T.put('Hill Giant', 'p', 'hand');
  T.S.toBattlefield(g.iid, 'p');
  assert.ok(g.tapped);
});

test('Winding Canyons: creature spells at instant speed this turn', async () => {
  T.fresh({ active: 'p', library: 5 });
  const wc = T.put('Winding Canyons', 'ai');
  const bears = T.put('Grizzly Bears', 'ai', 'hand');
  assert.ok(!T.C.timingOk('ai', bears, { mode: 'normal' }));
  await T.resolve('You may cast creature spells this turn as though they had flash.', wc, 'ai');
  assert.ok(T.C.timingOk('ai', bears, { mode: 'normal' }));
  assert.ok(!T.C.timingOk('ai', T.put('Wrath of God', 'ai', 'hand'), { mode: 'normal' }));
});

test("Sigarda's Splendor draws when life hasn't dropped", async () => {
  T.fresh({ active: 'ai', library: 5 });
  const s = T.put("Sigarda's Splendor", 'ai');
  s.notedLife = 40;
  const h = T.names('ai', 'hand').length;
  await T.resolve("Draw a card if your life total is greater than or equal to the last noted life total for Sigarda's Splendor. Then note your life total.", s, 'ai');
  assert.equal(T.names('ai', 'hand').length, h + 1);
  T.S.changeLife('ai', -3);
  await T.resolve("Draw a card if your life total is greater than or equal to the last noted life total for Sigarda's Splendor. Then note your life total.", s, 'ai');
  assert.equal(T.names('ai', 'hand').length, h + 1);
  assert.equal(s.notedLife, 37);
});

test("Anzrag's Rampage counts the artifacts that died this turn", async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const n of ['Island', 'Hill Giant', 'Island']) T.put(n, 'ai', 'library');
  T.put('Sol Ring', 'p'); T.put('Ornithopter', 'p');
  const r = T.put("Anzrag's Rampage", 'ai', 'hand');
  await T.resolve(T.E.spellText(r), r, 'ai');
  assert.equal(T.S.cardsIn('ai', 'exile').length + T.S.cardsIn('ai', 'battlefield').filter((c) => T.S.cardName(c) === 'Hill Giant').length, 2);
});

test('Ochre Jelly splits at end step with half its counters', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const j = T.put('Ochre Jelly', 'ai');
  await T.resolve("If it had two or more +1/+1 counters on it, create a token that's a copy of it at the beginning of the next end step. The token enters with half that many +1/+1 counters on it, rounded down.", j, 'ai', { deadCounters: { '+1/+1': 5 } });
  const d = T.G.s.delayed.find((x) => x.kind === 'tokenCopyDef');
  assert.deepEqual(d.counters, { '+1/+1': 2 });
});

test("Dredger's Insight takes an artifact, creature or land among the milled cards", async () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const n of ['Opt', 'Opt', 'Grizzly Bears', 'Opt']) T.put(n, 'ai', 'library');
  const d = T.put("Dredger's Insight", 'ai', 'hand');
  await T.resolve('Mill four cards. You may put an artifact, creature, or land card from among the milled cards into your hand.', d, 'ai');
  assert.ok(T.names('ai', 'hand').includes('Grizzly Bears'));
});
