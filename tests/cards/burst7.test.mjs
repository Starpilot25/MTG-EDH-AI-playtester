// Coverage burst 7
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Rooms: effects that lock or unlock doors', async () => {
  T.fresh({ active: 'ai', library: 5 });
  const room = T.put('Walk-In Closet // Forgotten Cellar', 'ai');
  room.unlocked = [true, false];
  const kb = T.put('Ghostly Keybearer', 'ai');
  const L = T.logMark();
  await T.resolve('Unlock a locked door of up to one target Room you control.', kb, 'ai');
  assert.deepEqual(room.unlocked, [true, true]);
  void L;
  const keys = T.put('Keys to the House', 'ai');
  await T.resolve('Lock or unlock a door of target Room you control.', keys, 'ai');
  assert.equal(room.unlocked.filter(Boolean).length, 1, 'both were unlocked, so it locks one');
});

test('Zameck Guildmage, Phyrexian Negator, Chandra Fire Artisan, Enigma Sphinx', async () => {
  T.fresh({ active: 'ai', library: 5 });
  await T.resolve('This turn, each creature you control enters with an additional +1/+1 counter on it.', T.put('Zameck Guildmage', 'ai'), 'ai');
  const b = T.put('Grizzly Bears', 'ai', 'hand');
  await T.castFree('ai', b);
  assert.equal(b.counters['+1/+1'], 1);
  const n = T.put('Phyrexian Negator', 'ai');
  const before = T.S.cardsIn('ai', 'battlefield').length;
  T.E.damagePermanent({ ...T.env('p'), did: [] }, T.put('Shock', 'p', 'graveyard'), n, 2);
  await T.settle();
  assert.equal(T.S.cardsIn('ai', 'battlefield').length, before - 2);
  const ch = T.put('Chandra, Fire Artisan', 'ai');
  const life = T.life('p');
  T.S.addCounters(ch, 'loyalty', -2);
  await T.settle();
  assert.equal(T.life('p'), life - 2);
  const es = T.put('Enigma Sphinx', 'ai', 'graveyard');
  await T.resolve('Put it into your library third from the top.', es, 'ai');
  const lib = T.S.zoneOf ? T.S.zoneOf('ai', 'library') : T.G.s.players.ai.zones.library;
  assert.equal(lib[lib.length - 3], es.iid);
});
