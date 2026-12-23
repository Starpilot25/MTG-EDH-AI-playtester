// Casting and playing from the graveyard, and keyword costs that aren't mana ("Evoke—Exile a white card from your hand").
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, E, R } = T;
T.loadPool();
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai', library: 12 }); G().step = 'main1'; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const lands = (n = 4) => { for (const l of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) for (let i = 0; i < n; i++) put(l); };
const opt = (c, mode) => C.castOptions('ai', c).find((o) => !mode || o.mode === mode);
const cast = async (c, mode) => { const o = opt(c, mode); assert.ok(o, `no way to cast ${S.cardName(c)}${mode ? ` (${mode})` : ''}`); await T.withTimeout(C.castSpell('ai', c.iid, o, T.env('ai'))); await T.settle(); return T.card(c.iid); };
const gy = (...n) => n.map((x) => put(x, 'ai', 'graveyard'));

test('Muldrotha: one of each permanent type and a land each turn', async () => {
  main(); lands(); put('Muldrotha, the Gravetide'); const [a, b, r, f, h, d] = gy('Grizzly Bears', 'Hill Giant', 'Sol Ring', 'Forest', 'Island', 'Divination');
  assert.ok(!opt(d)); await cast(a); assert.equal(T.card(a).zone, 'battlefield'); assert.ok(!opt(b)); await cast(r); assert.equal(T.card(r).zone, 'battlefield');
  assert.ok(C.landsFrom('ai', f)); C.playLand('ai', f.iid); await T.settle(); assert.ok(!C.landsFrom('ai', h));
  G().active = 'p'; G().turn++; assert.ok(!opt(b)); G().active = 'ai'; G().turn++; assert.ok(opt(b));
});
test('once each turn: Lurrus, Karador, Kess, Serra Paragon, Kotis, Edgar, Leonardo, Haakon', async () => {
  main(); lands(); put('Lurrus of the Dream-Den'); let [a, b, c] = gy('Grizzly Bears', 'Hill Giant', 'Elvish Mystic'); assert.ok(!opt(b)); await cast(a); assert.ok(!opt(c));
  main(); lands(); put('Kess, Dissident Mage'); [a, b] = gy('Divination', 'Grizzly Bears'); assert.ok(!opt(b)); await cast(a); assert.equal(T.card(a).zone, 'exile');
  main(); lands(); put('Serra Paragon'); [a, b] = gy('Forest', 'Grizzly Bears'); assert.ok(C.landsFrom('ai', a)); await cast(b); assert.ok(!C.landsFrom('ai', a)); const l = T.life('ai'); S.destroy(b.iid); await T.settle(); assert.equal(T.card(b).zone, 'exile'); assert.equal(T.life('ai'), l + 2);
  main(); lands(); put('Kotis, Sibsig Champion'); [a] = gy('Grizzly Bears'); assert.ok(!opt(a)); gy('Opt', 'Shock', 'Forest'); await cast(a); assert.equal(T.count('ai', 'graveyard'), 0);
  main(); lands(); put('Edgar, Master Machinist'); [a] = gy('Mind Stone'); assert.ok((await cast(a)).tapped);
  main(); lands(); put('Leonardo, Sewer Samurai'); [a, b] = gy('Ornithopter', 'Hill Giant'); assert.ok(!opt(b)); assert.equal((await cast(a)).counters.finality, 1);
  main(); lands(); const hk = put('Haakon, Stromgald Scourge', 'ai', 'hand'); assert.ok(!opt(hk)); put('Haakon, Stromgald Scourge'); [a, b] = gy('White Knight', 'Grizzly Bears'); assert.ok(opt(a)); assert.ok(!opt(b));
});
test('Hades plays anything on your turn; Abandoned Sarcophagus only cycling cards; Noctis pays life; Hazezon plays Deserts', async () => {
  main(); lands(); put('Emet-Selch, Unsundered // Hades, Sorcerer of Eld').face = 1; G().bfv++; let [a, f] = gy('Divination', 'Forest'); assert.ok(opt(a)); assert.ok(C.landsFrom('ai', f)); G().active = 'p'; assert.ok(!opt(a));
  main(); lands(); put('Abandoned Sarcophagus'); [a, f] = gy('Street Wraith', 'Divination'); assert.ok(opt(a)); assert.ok(!opt(f));
  main(); lands(); put('Noctis, Prince of Lucis'); [a] = gy('Mind Stone'); const l = T.life('ai'); assert.equal((await cast(a)).counters.finality, 1); assert.equal(T.life('ai'), l - 3);
  main(); put('Hazezon, Shaper of Sand'); [a, f] = gy('Desert', 'Forest'); assert.ok(C.landsFrom('ai', a)); assert.ok(!C.landsFrom('ai', f));
});
test('a card\'s own "you may cast this card from your graveyard": conditions and costs', async () => {
  main(); lands(); let [a] = gy('Gravecrawler'); assert.ok(!opt(a)); put('Gravedigger'); assert.ok(opt(a));
  main(); lands(); [a] = gy('Oathsworn Vampire'); assert.ok(!opt(a)); S.changeLife('ai', 2); assert.ok(opt(a)); assert.ok(opt(a));
  main(); lands(); [a] = gy('Undead Sprinter'); assert.ok(!opt(a)); const b = put('Hill Giant'); S.destroy(b.iid); await T.settle(); assert.equal((await cast(a)).counters['+1/+1'], 1);
  main(); lands(); [a] = gy('Demonic Embrace'); assert.ok(!opt(a)); put('Opt', 'ai', 'hand'); put('Grizzly Bears'); const l = T.life('ai'); await cast(a); assert.equal(T.life('ai'), l - 3); assert.equal(T.count('ai', 'hand'), 0);
  main(); lands(); [a] = gy('Scourge of Nel Toth'); put('Grizzly Bears'); assert.ok(!opt(a)); put('Hill Giant'); await cast(a); assert.ok(!T.names('ai').includes('Hill Giant'));
  main(); lands(); [a] = gy('Demilich', 'Opt', 'Shock', 'Divination'); assert.ok(!opt(a)); gy('Murder'); await cast(a); assert.equal(T.count('ai', 'graveyard'), 0);
  main(); lands(); [a] = gy('Helbrute'); assert.ok(!opt(a)); gy('Grizzly Bears'); await cast(a); assert.equal(T.card(a).zone, 'battlefield');
  main(); lands(); [a] = gy('Tenacious Underdog'); await cast(a, 'blitz'); assert.ok(R.hasKw(T.card(a), 'haste'));
});
test('Solitude and friends evoke for a card from your hand', async () => {
  main(); const s = put('Solitude', 'ai', 'hand'); assert.ok(!opt(s, 'evoke')); put('Divination', 'ai', 'hand'); assert.ok(!opt(s, 'evoke')); const w = put('Serra Angel', 'ai', 'hand'); const g = put('Hill Giant', 'p');
  await cast(s, 'evoke'); assert.equal(T.card(w).zone, 'exile'); assert.equal(T.card(g).zone, 'exile'); assert.equal(T.card(s).zone, 'graveyard');
});
test('kicker, buyback, morph, eternalize and madness with costs that aren\'t mana', async () => {
  main(); lands(); let c = put('Vicious Offering', 'ai', 'hand'); const g = put('Colossal Dreadmaw', 'p'); await T.resolve('Create a 1/1 white Soldier creature token.', g, 'ai'); await cast(c); assert.ok(!S.cardsIn('ai', 'battlefield').some((x) => x.token)); assert.equal(R.toughness(T.card(g)), 1);
  main(); lands(8); c = put('Constant Mists', 'ai', 'hand'); await cast(c); assert.equal(T.card(c).zone, 'hand');
  main(); lands(); c = put('Zombie Cutthroat', 'ai', 'hand'); await cast(c, 'faceDown'); assert.ok(T.card(c).faceDown); const l = T.life('ai'); assert.ok(await C.turnFaceUp('ai', T.card(c), T.env('ai'))); assert.equal(T.life('ai'), l - 5); assert.ok(!T.card(c).faceDown);
  main(); lands(); c = put('Sunscourge Champion', 'ai', 'graveyard'); put('Opt', 'ai', 'hand'); const ab = E.zoneAbilities(c).find((a) => a.kind === 'eternalize'); await C.useZoneAbility('ai', c.iid, ab, T.env('ai')); await T.settle(); assert.equal(T.count('ai', 'hand'), 0); assert.ok(S.cardsIn('ai', 'battlefield').some((x) => x.token && R.power(x) === 4));
});
