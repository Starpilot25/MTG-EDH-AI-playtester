// Villainous choices: every opponent faces it, the right player pays, "target opponent" targets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const EGGMAN = 'Draw a card. Then each opponent faces a villainous choice — That player discards a card, or you may put a Construct, Robot, or Vehicle card from your hand onto the battlefield.';
const chose = (r) => r.did.filter((x) => /chooses?:/.test(x));

test('Dr. Eggman: each opponent faces the choice', async () => {
  T.fresh({ pod: 2, active: 'ai', library: 5 });
  for (const p of ['p', 'ai2']) for (const h of ['Island', 'Forest', 'Swamp']) T.put(h, p, 'hand');
  T.put("Smuggler's Copter", 'ai', 'hand');
  const r = await T.resolve(EGGMAN, T.put('Dr. Eggman', 'ai'));
  assert.equal(chose(r).length, 2, r.did.join('; '));
  assert.deepEqual(r.byHand, []);
});

test('Dr. Eggman: a discard comes from the player who chose it', async () => {
  T.fresh({ pod: 2, active: 'ai', library: 5 });
  for (const p of ['p', 'ai2']) for (const h of ['Island', 'Forest', 'Swamp']) T.put(h, p, 'hand');
  T.put("Smuggler's Copter", 'ai', 'hand');
  T.forceChoose('p', (q) => (/villainous/.test(q.prompt) ? 0 : undefined));
  T.forceChoose('ai2', (q) => (/villainous/.test(q.prompt) ? 0 : undefined));
  await T.resolve(EGGMAN, T.put('Dr. Eggman', 'ai'));
  assert.equal(T.count('p', 'hand'), 2);
  assert.equal(T.count('ai2', 'hand'), 2);
});

test('Dr. Eggman: the put option puts a Vehicle onto the battlefield', async () => {
  T.fresh({ pod: 1, active: 'ai', library: 5 });
  T.put('Island', 'p', 'hand');
  T.put("Smuggler's Copter", 'ai', 'hand');
  T.forceChoose('p', (q) => (/villainous/.test(q.prompt) ? 1 : undefined));
  await T.resolve(EGGMAN, T.put('Dr. Eggman', 'ai'));
  assert.ok(T.names('ai').includes("Smuggler's Copter"));
});

test('Dr. Eggman: AI opponent discards a land rather than give a free put', async () => {
  T.fresh({ pod: 1, active: 'ai', library: 5 });
  for (const h of ['Island', 'Forest', 'Swamp']) T.put(h, 'p', 'hand');
  T.put("Smuggler's Copter", 'ai', 'hand');
  T.put('Solemn Simulacrum', 'ai', 'hand');
  const r = await T.resolve(EGGMAN, T.put('Dr. Eggman', 'ai'));
  assert.match(chose(r)[0], /discards a card/);
});

test('Dr. Eggman: AI opponent with two strong cards lets the put happen', async () => {
  T.fresh({ pod: 1, active: 'ai', library: 5 });
  for (const h of ['Serra Angel', 'Craterhoof Behemoth']) T.put(h, 'p', 'hand');
  T.put("Smuggler's Copter", 'ai', 'hand');
  T.put('Solemn Simulacrum', 'ai', 'hand');
  const r = await T.resolve(EGGMAN, T.put('Dr. Eggman', 'ai'));
  assert.match(chose(r)[0], /you may put/);
});

test("Great Intelligence's Plan: targets one opponent only", async () => {
  T.fresh({ pod: 2, active: 'ai', library: 5 });
  for (const p of ['p', 'ai2']) for (const h of ['Island', 'Forest', 'Swamp', 'Plains']) T.put(h, p, 'hand');
  const r = await T.resolve("Draw three cards. Then target opponent faces a villainous choice — They discard three cards, or you may cast a spell from your hand without paying its mana cost.", T.put("Great Intelligence's Plan", 'ai', 'hand'));
  assert.equal(chose(r).length, 1, r.did.join('; '));
  const lost = 8 - T.count('p', 'hand') - T.count('ai2', 'hand');
  assert.ok(lost === 3 || lost === 0, 'one opponent discarded three, or the free cast was taken');
});

test("Great Intelligence's Plan: free cast option casts a spell", async () => {
  T.fresh({ pod: 1, active: 'ai', library: 5 });
  T.put('Island', 'p', 'hand');
  T.put('Wurmcoil Engine', 'ai', 'hand');
  T.forceChoose('p', (q) => (/villainous/.test(q.prompt) ? 1 : undefined));
  await T.resolve("Draw three cards. Then target opponent faces a villainous choice — They discard three cards, or you may cast a spell from your hand without paying its mana cost.", T.put("Great Intelligence's Plan", 'ai', 'hand'));
  assert.ok(T.names('ai').includes('Wurmcoil Engine'));
});

test('Davros: only opponents who lost 3+ life face it', async () => {
  T.fresh({ pod: 2, active: 'ai', library: 5 });
  for (const p of ['p', 'ai2']) T.put('Island', p, 'hand');
  T.G.s.ts.p.lifeLost = 4;
  T.forceChoose('p', (q) => (/villainous/.test(q.prompt) ? 1 : undefined));
  T.forceChoose('ai2', (q) => (/villainous/.test(q.prompt) ? 1 : undefined));
  await T.resolve('Each opponent who lost 3 or more life this turn faces a villainous choice — You draw a card, or that player discards a card.', T.put('Davros, Dalek Creator', 'ai'));
  assert.equal(T.count('p', 'hand'), 0);
  assert.equal(T.count('ai2', 'hand'), 1);
});

test('The Master: the chosen opponent (most life) faces the choice', async () => {
  T.fresh({ pod: 2, active: 'ai', library: 5 });
  T.G.s.players.p.life = 30;
  T.G.s.players.ai2.life = 35;
  const r = await T.resolve("Choose an opponent with the most life among your opponents. That player faces a villainous choice — They lose 4 life, or you lose 4 life.", T.put("The Master, Gallifrey's End", 'ai'));
  const c = chose(r)[0] || '';
  assert.match(c, /AI 2/, r.did.join('; '));
  assert.equal(T.life('p'), 30);
});

test('Sycorax Commander: discard hand, draw that many minus one', async () => {
  T.fresh({ pod: 1, active: 'ai', library: 8 });
  for (const h of ['Island', 'Forest', 'Swamp', 'Plains']) T.put(h, 'p', 'hand');
  await T.resolve('That player discards all the cards in their hand, then draws that many cards minus one.', T.put('Grizzly Bears', 'ai'), 'ai', { thatPlayer: 'p' });
  assert.equal(T.count('p', 'hand'), 3);
});

test('Ensnared by the Mara: damage option deals the exiled mana value', async () => {
  T.fresh({ pod: 1, active: 'ai' });
  for (const n of ['Serra Angel', 'Lightning Bolt', 'Grizzly Bears', 'Island']) T.put(n, 'p', 'library');
  T.forceChoose('p', (q) => (/villainous/.test(q.prompt) ? 1 : undefined));
  await T.resolve("Each opponent faces a villainous choice — They exile cards from the top of their library until they exile a nonland card, then you may cast that card without paying its mana cost, or that player exiles the top four cards of their library and Ensnared by the Mara deals damage equal to the total mana value of those exiled cards to that player.", T.put('Ensnared by the Mara', 'ai', 'hand'));
  assert.equal(T.life('p'), 40 - 8);
});

test('Missy: opponent creatures that die return face down under her controller', async () => {
  T.fresh({ pod: 1, active: 'ai', library: 5 });
  T.put('Missy', 'ai');
  T.put('Grizzly Bears', 'p');
  T.put('Ornithopter', 'p');
  await T.settle();
  await T.resolve("Destroy all creatures you don't control.", T.put('Island', 'ai'));
  const fd = T.S.cardsIn('ai', 'battlefield').filter((c) => c.faceDown);
  assert.equal(fd.length, 1, 'Bears comes back; Ornithopter (artifact) does not');
  assert.equal(T.R.power(fd[0]), 2);
});
