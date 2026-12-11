// Coverage burst 6
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Sword of Kaldra exiles a creature the equipped creature damages', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const a = T.put('Grizzly Bears', 'ai');
  T.E.attachTo(T.put('Sword of Kaldra', 'ai'), a);
  const v = T.put('Hill Giant', 'p');
  T.E.damagePermanent({ ...T.env('ai'), did: [] }, a, v, 1);
  await T.settle();
  assert.equal(v.zone, 'exile');
});

test('Karplusan Minotaur pings when you win a flip', async () => {
  T.fresh({ active: 'ai', library: 5 });
  T.put('Karplusan Minotaur', 'ai');
  const life = T.life('p');
  T.S.queueEvent({ type: 'coinFlipWon', pid: 'ai' });
  await T.settle();
  assert.equal(T.life('p'), life - 1);
});

test('Archfiend of Spite: the damaging player loses life or sacrifices', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const af = T.put('Archfiend of Spite', 'ai');
  const shock = T.put('Grizzly Bears', 'p');
  const life = T.life('p');
  T.E.damagePermanent({ ...T.env('p'), did: [] }, shock, af, 2);
  await T.settle();
  assert.equal(T.life('p'), life - 2);
});

test('Extinction Event exiles the chosen parity', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const s = T.put('Serra Angel', 'p'); const b = T.put('Grizzly Bears', 'ai');
  const e = T.put('Extinction Event', 'ai', 'hand');
  await T.resolve(T.E.spellText(e), e, 'ai');
  assert.equal(s.zone, 'exile');
  assert.equal(b.zone, 'battlefield');
});

test('Hammerheim removes landwalk; Tarnation Vista counts monocolored colors', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const z = T.put('Bog Wraith', 'p');
  await T.resolve('Target creature loses all landwalk abilities until end of turn.', T.put('Hammerheim', 'ai'), 'ai');
  assert.ok(!T.R.hasKw(z, 'swampwalk'));
  T.put('Grizzly Bears', 'ai'); T.put('Serra Angel', 'ai'); T.put('Sol Ring', 'ai');
  await T.resolve('For each color among monocolored permanents you control, add one mana of that color.', T.put('Tarnation Vista', 'ai'), 'ai');
  assert.deepEqual([...T.G.s.pool.ai].sort(), ['G', 'W']);
});

test('By Invitation Only: each player sacrifices the chosen number', async () => {
  T.fresh({ active: 'ai', library: 5 });
  for (let i = 0; i < 3; i++) T.put('Grizzly Bears', 'p');
  const bio = T.put('By Invitation Only', 'ai', 'hand');
  await T.resolve(T.E.spellText(bio), bio, 'ai');
  assert.equal(T.names('p').length, 0, 'the AI has no creatures, so it picks 3');
});

test("Shadow of the Grave returns this turn's discards; Calamity's Wake stops noncreature spells", async () => {
  T.fresh({ active: 'ai', library: 5 });
  const o = T.put('Opt', 'ai', 'hand');
  T.S.discard('ai', o.iid);
  await T.resolve('Return to your hand all cards in your graveyard that you cycled or discarded this turn.', T.put('Shadow of the Grave', 'ai', 'hand'), 'ai');
  assert.equal(o.zone, 'hand');
  await T.resolve("Players can't cast noncreature spells this turn.", T.put("Calamity's Wake", 'ai', 'hand'), 'ai');
  assert.ok(!T.C.timingOk('ai', o, { mode: 'normal' }));
});

test('Market Gnome draws when exiled to craft', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const g = T.put('Market Gnome', 'ai');
  const h = T.names('ai', 'hand').length;
  T.G.s.craftExileNow = true;
  T.S.move(g.iid, 'exile');
  T.G.s.craftExileNow = false;
  await T.settle();
  assert.equal(T.names('ai', 'hand').length, h + 1);
});
