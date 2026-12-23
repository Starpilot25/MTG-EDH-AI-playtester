// The overnight burst, third stage.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, R } = T;
const card = (c) => T.card(c);
const text = (c) => T.D.DB[card(c).def].faces[0].oracle;

test('Test of Faith turns prevented damage into counters', async () => {
  T.fresh({ active: 'p' });
  const b = T.put('Grizzly Bears', 'p', 'battlefield'), src = T.put('Shock', 'ai', 'hand');
  await T.resolve('Prevent the next 3 damage that would be dealt to target creature this turn. For each 1 damage prevented this way, put a +1/+1 counter on that creature.', b, 'p', { forcePick: b.iid });
  await T.resolve('~ deals 2 damage to target creature.', src, 'ai', { forcePick: b.iid });
  assert.equal(card(b).zone, 'battlefield');
  assert.equal((card(b).counters || {})['+1/+1'], 2);
  assert.equal(card(b).damage || 0, 0);
});

test("Harm's Way sends the damage on", async () => {
  T.fresh({ active: 'p' });
  const src = T.put('Shock', 'ai', 'hand'), me = T.put("Harm's Way", 'p', 'hand');
  await T.resolve('The next 2 damage that a source of your choice would deal to you and/or permanents you control this turn is dealt to any target instead.', me, 'p', { forcePickPlayer: 'ai' });
  const [a, b] = [T.life('p'), T.life('ai')];
  await T.resolve('~ deals 3 damage to target player.', src, 'ai', { forcePickPlayer: 'p' });
  await T.settle();
  assert.equal(T.life('p'), a - 1);
  assert.equal(T.life('ai'), b - 2);
});

test('Cyclopean Tomb makes a Swamp', async () => {
  T.fresh({ active: 'p' });
  const l = T.put('Forest', 'ai', 'battlefield'), t = T.put('Cyclopean Tomb', 'p', 'battlefield');
  await T.resolve('Put a mire counter on target non-Swamp land. That land is a Swamp for as long as it has a mire counter on it.', t, 'p', { forcePick: l.iid });
  assert.match(R.typeLine(card(l)), /Swamp/);
  assert.equal(card(l).counters.mire, 1);
});

test('Psychic Transfer only swaps close totals', async () => {
  T.fresh({ active: 'p' });
  const c = T.put('Psychic Transfer', 'p', 'hand');
  S.G.s.players.p.life = 10; S.G.s.players.ai.life = 14;
  await T.resolve(text(c), c, 'p', { forcePickPlayer: 'ai' });
  assert.deepEqual([T.life('p'), T.life('ai')], [14, 10]);
  S.G.s.players.ai.life = 30;
  await T.resolve(text(c), c, 'p', { forcePickPlayer: 'ai' });
  assert.equal(T.life('p'), 14);
});

test('Hidden Predators wakes up as a 4/4', async () => {
  T.fresh({ active: 'ai' });
  const h = T.put('Hidden Predators', 'p', 'battlefield');
  assert.equal(R.isCreature(card(h)), false);
  await T.resolve('It becomes a 4/4 Beast creature.', h, 'p');
  assert.equal(R.isCreature(card(h)), true);
  assert.equal(R.power(card(h)), 4);
});

test('Backdraft halves the damage a sorcery did', async () => {
  T.fresh({ active: 'ai' });
  const a = T.put('Lava Axe', 'ai', 'hand'), b = T.put('Backdraft', 'p', 'hand');
  await T.resolve('~ deals 5 damage to target player.', a, 'ai', { forcePickPlayer: 'p' });
  await T.settle();
  const l = T.life('ai');
  await T.resolve(text(b), b, 'p');
  assert.equal(T.life('ai'), l - 2);
});

test('Auriok Siege Sled: the chosen creature cannot block it', async () => {
  T.fresh({ active: 'p' });
  const s = T.put('Auriok Siege Sled', 'p', 'battlefield'), m = T.put('Ornithopter', 'ai', 'battlefield');
  assert.equal(R.canBlock(card(m), card(s)), true);
  await T.resolve("Target artifact creature can't block ~ this turn.", s, 'p', { forcePick: m.iid });
  assert.equal(R.canBlock(card(m), card(s)), false);
});

test('Bone Mask stops one hit and exiles that many cards', async () => {
  T.fresh({ active: 'p', library: 20 });
  const m = T.put('Bone Mask', 'p', 'battlefield'), src = T.put('Lava Axe', 'ai', 'hand');
  await T.resolve('The next time a source of your choice would deal damage to you this turn, prevent that damage. Exile cards from the top of your library equal to the damage prevented this way.', m, 'p');
  const l = T.life('p');
  await T.resolve('~ deals 5 damage to target player.', src, 'ai', { forcePickPlayer: 'p' });
  assert.equal(T.life('p'), l);
  assert.equal(S.cardsIn('p', 'exile').length, 5);
});

test('City in a Bottle: no casting Arabian Nights cards', async () => {
  T.fresh({ active: 'p' });
  const k = T.put('Kird Ape', 'p', 'hand');
  assert.ok(T.C.castOptions('p', card(k)).length > 0);
  T.put('City in a Bottle', 'ai', 'battlefield');
  assert.equal(T.C.castOptions('p', card(k)).length, 0);
});

test('Shapeshifter is always 7 power and toughness together', async () => {
  T.fresh({ active: 'p' });
  const c = T.put('Shapeshifter', 'ai', 'battlefield');
  await T.resolve('You may choose a number between 0 and 7.', c, 'ai');
  assert.equal(R.power(card(c)) + R.toughness(card(c)), 7);
});

test('Dichotomancy takes copies of tapped permanents', async () => {
  T.fresh({ active: 'p' });
  const b = T.put('Grizzly Bears', 'ai', 'battlefield'); card(b).tapped = true;
  const l = T.put('Grizzly Bears', 'ai', 'library');
  const c = T.put('Dichotomancy', 'p', 'hand');
  await T.resolve(text(c).split('\n')[0], c, 'p', { forcePickPlayer: 'ai' });
  assert.equal(card(l).zone, 'battlefield');
  assert.equal(card(l).controller, 'p');
});

test('Attractions: opening puts one onto the battlefield, a matching roll visits it', async () => {
  T.fresh({ active: 'p', library: 20 });
  const g = T.put('The Most Dangerous Gamer', 'p', 'battlefield');
  await T.resolve('Open an Attraction.', g, 'p');
  await T.settle();
  const a = S.cardsIn('p', 'battlefield').find((c) => /Attraction/.test(R.typeLine(c)));
  assert.ok(a && a.lights.includes(6) && !a.lights.includes(1));
  assert.ok((card(g).counters['+1/+1'] || 0) >= 1);
  S.destroy(a.iid);
  assert.equal(card(a), undefined); // the junkyard
});

test('stickers: power and toughness stick, and come off in the hand', async () => {
  T.fresh({ active: 'p' });
  const b = T.put('Grizzly Bears', 'ai', 'battlefield');
  S.G.s.players.ai.counters.ticket = 9;
  const f = T.put('Finishing Move', 'ai', 'hand');
  await T.resolve('You may put a power and toughness sticker on a nonland permanent you own.', f, 'ai');
  assert.equal(card(b).stickers.length, 1);
  const st = card(b).stickers[0];
  assert.equal(R.power(card(b)), st.p);
  S.move(b.iid, 'hand');
  assert.equal(card(b).stickers, undefined);
  assert.equal(R.power(card(b)), 2);
});

test('Orzhov Pontiff haunts a creature and picks a mode again when it dies', async () => {
  T.fresh({ active: 'p' });
  const h = T.put('Orzhov Pontiff', 'ai', 'battlefield'), b = T.put('Grizzly Bears', 'p', 'battlefield');
  await T.settle();
  S.destroy(h.iid); await T.settle();
  assert.equal(card(h).zone, 'exile');
  assert.equal(S.G.s.haunts.length, 1);
  void b;
});

test('Cecil transforms at half life', async () => {
  T.fresh({ active: 'p' });
  const c = T.put('Cecil, Dark Knight // Cecil, Redeemed Paladin', 'ai', 'battlefield');
  S.G.s.players.ai.life = 22;
  await T.resolve('You lose 3 life. Then if your life total is less than or equal to half your starting life total, untap ~ and transform it.', c, 'ai');
  assert.equal(card(c).face, 1);
});

const castEnv = () => ({ choosers: T.TR.T.choosers, pay: async () => ({ x: 3 }), applyPayment() {}, respond: async () => {}, say() {}, render() {}, wait: async () => {}, aiCounter: async () => null, me: 'ai' });
const castIt = async (name, mode, zone = 'hand') => {
  const c = T.put(name, 'ai', zone);
  const o = T.C.castOptions('ai', card(c)).find((x) => x.mode === mode);
  assert.ok(o, `${name}: no ${mode} option`);
  const n = T.logs().length;
  await T.withTimeout(T.C.castSpell('ai', c.iid, o, castEnv()));
  const l = T.logs().slice(n).join('\n').replace(/<[^>]+>/g, '');
  assert.doesNotMatch(l, /by hand/i, name);
  return l;
};
const board = () => { T.fresh({ active: 'ai', library: 20 }); S.G.s.step = 'main1'; };

test('costs are really paid: two blue cards for Commandeer, mana and life for Deep Analysis', async () => {
  board();
  T.put('Divination', 'ai', 'hand'); T.put('Counterspell', 'ai', 'hand');
  await castIt('Commandeer', 'altcost');
  assert.equal(S.cardsIn('ai', 'exile').length, 2);
  const l = T.life('ai');
  await castIt('Deep Analysis', 'flashback', 'graveyard');
  assert.equal(T.life('ai'), l - 3);
});

test('the sacrificed creature counts: Life\'s Legacy, Soulblast', async () => {
  board();
  T.put('Shivan Dragon', 'ai', 'battlefield');
  const n0 = S.cardsIn('ai', 'hand').length;
  await castIt("Life's Legacy", 'normal');
  assert.equal(S.cardsIn('ai', 'hand').length, n0 + 5);
  T.put('Craw Wurm', 'ai', 'battlefield');
  const l = T.life('p');
  await castIt('Soulblast', 'normal');
  assert.equal(T.life('p'), l - 6);
});

test('the Shoals use the exiled card\'s mana value as X', async () => {
  board();
  T.put('Craw Wurm', 'ai', 'hand');
  const l = T.life('ai');
  await castIt('Nourishing Shoal', 'altcost');
  assert.equal(T.life('ai'), l + 6);
});

test('Champions behold a creature, exile it, and give it back', async () => {
  board();
  const e = T.put('Elvish Mystic', 'ai', 'battlefield');
  await castIt('Champions of the Perfect', 'normal');
  assert.equal(card(e).zone, 'exile');
  const ch = S.cardsIn('ai', 'battlefield').find((c) => T.D.DB[c.def].name === 'Champions of the Perfect');
  S.destroy(ch.iid);
  await T.settle();
  assert.equal(card(e).zone, 'hand');
});

test('a real cast of each of these leaves nothing to do by hand', async () => {
  for (const name of ['Blightning', 'Inquisition of Kozilek', 'Tidehollow Sculler', 'Brain Maggot', 'Savage Punch', 'Wildfire', 'Cataclysm', 'Mind Funeral', 'Mind Grind', 'Fading Hope', 'Molten Primordial', 'Mass Mutiny',
    'Transgress the Mind', 'Agonizing Remorse', 'Timely Reinforcements', 'Searing Blaze', 'Warp World', 'Second Sunrise', 'Diminishing Returns', 'Persecute', 'Harsh Justice', 'Strength of Will', 'Infuse with Vitality', 'Tail Swipe', 'Driven // Despair']) {
    board();
    T.put('Serra Angel', 'p', 'battlefield'); T.put('Forest', 'p', 'battlefield'); T.put('Grizzly Bears', 'ai', 'battlefield');
    for (const x of ['Shock', 'Hill Giant', 'Forest']) { T.put(x, 'p', 'hand'); T.put(x, 'ai', 'hand'); }
    S.eventQueue.length = 0;
    if (name === 'Harsh Justice') { const a = S.cardsIn('p', 'battlefield').find((c) => T.D.DB[c.def].name === 'Serra Angel'); S.G.s.active = 'p'; S.G.s.step = 'combat'; S.G.s.combat = { by: 'p', attackers: [a.iid], blocks: {}, targets: { [a.iid]: 'ai' }, stage: 'window' }; } // only while you're being attacked
    await castIt(name, 'normal');
  }
});

test('Inquisition only takes cheap cards', async () => {
  board();
  const big = T.put('Shivan Dragon', 'p', 'hand'), small = T.put('Shock', 'p', 'hand');
  await castIt('Inquisition of Kozilek', 'normal');
  assert.equal(card(big).zone, 'hand');
  assert.equal(card(small).zone, 'graveyard');
});

test("Fading Hope scries only for a cheap creature; Hallowed Moonlight stops tokens", async () => {
  board();
  T.put('Shivan Dragon', 'p', 'battlefield'); S.eventQueue.length = 0;
  assert.doesNotMatch(await castIt('Fading Hope', 'normal'), /scries/);
  await castIt('Hallowed Moonlight', 'normal');
  const [t] = S.createToken(S.genericTokenDef(2, 2, 'Bear', ['G']), 'ai', 1);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(S.card(t), undefined);
});
