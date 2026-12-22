// Triggers limited to a turn: "during an opponent's turn" / "during your turn"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const tag = (n) => n.split(',')[0];
async function count(name, active, act) {
  T.fresh({ active });
  for (let i = 0; i < 8; i++) for (const p of ['p', 'ai']) T.put('Forest', p, 'library');
  const c = T.put(name, 'p');
  await T.settle(10);
  T.logMark();
  await act(c);
  await T.settle(10);
  return T.logs().filter((l) => l.startsWith(`${tag(name)}`) && / triggers/.test(l)).length;
}
const opt = async () => T.castFree('p', T.put('Opt', 'p', 'hand'));

for (const n of ['Voracious Tome-Skimmer', 'Brineborn Cutthroat', 'Wavebreak Hippocamp', 'Alela, Cunning Conqueror', 'Faerie Tauntings']) {
  test(`${n}: only on an opponent's turn`, async () => {
    assert.equal(await count(n, 'p', opt), 0);
    assert.equal(await count(n, 'ai', opt), 1);
  });
}

test('The Watcher in the Water: drawing on your own turn makes no Tentacle', async () => {
  const drew = () => T.S.draw('p', 1);
  assert.equal(await count('The Watcher in the Water', 'p', drew), 0);
  assert.equal(await count('The Watcher in the Water', 'ai', drew), 1);
});

test('Geralf: not your first spell, and only on your turn', async () => {
  const zombies = async (active, k) => { await count('Geralf, the Fleshwright', active, async () => { for (let i = 0; i < k; i++) await opt(); }); return T.S.cardsIn('p', 'battlefield').filter((c) => c.token).length; };
  assert.equal(await zombies('p', 1), 0);
  assert.equal(await zombies('p', 2), 1);
  assert.equal(await zombies('ai', 2), 0);
});

test('"during your turn" on deaths, life and lands', async () => {
  const die = () => T.S.sacrifice(T.put('Grizzly Bears', 'p').iid);
  assert.equal(await count('Vogar, Necropolis Tyrant', 'p', die), 1);
  assert.equal(await count('Vogar, Necropolis Tyrant', 'ai', die), 0);
  const gain = () => T.S.changeLife('p', 3), lose = () => T.S.changeLife('p', -3);
  for (const f of [gain, lose]) {
    assert.equal(await count('Wax-Wane Witness', 'p', f), 1);
    assert.equal(await count('Wax-Wane Witness', 'ai', f), 0);
  }
  // once each turn, whichever comes first
  assert.equal(await count('Moonstone Harbinger', 'p', async () => { gain(); await T.settle(10); lose(); }), 1);
  const land = () => T.S.toBattlefield(T.put('Island', 'ai', 'hand').iid, 'ai');
  assert.equal(await count('Foe-liage', 'p', land), 1);
  assert.equal(await count('Foe-liage', 'ai', land), 0);
});

test('Starfleet Security and Voice of Resurgence dying', async () => {
  const die = (c) => T.S.sacrifice(c.iid);
  assert.equal(await count('Starfleet Security', 'p', die), 1);
  assert.equal(await count('Starfleet Security', 'ai', die), 0);
  assert.equal(await count('Voice of Resurgence', 'ai', die), 1); // the death half has no turn limit
});
