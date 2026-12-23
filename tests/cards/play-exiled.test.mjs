// "You may play lands and cast spells from among cards exiled with ~", plot from the library, and other permissions given by permanents.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, E, R } = T;
T.loadPool();
const G = () => S.G.s;
const main = (active = 'ai') => { T.fresh({ active, library: 0 }); G().step = 'main1'; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const lands = (n = 3) => { for (const l of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) for (let i = 0; i < n; i++) put(l); };
const cast = async (c) => { const o = C.castOptions('ai', c)[0]; assert.ok(o, `no way to cast ${S.cardName(c)}`); await T.withTimeout(C.castSpell('ai', c.iid, o, T.env('ai'))); await T.settle(); return o; };

test('Valgavoth, Terror Eater: play what it exiled, paying life', async () => {
  main(); put('Valgavoth, Terror Eater'); const g = put('Hill Giant', 'p'), f = put('Forest', 'p'), mine = put('Grizzly Bears', 'ai', 'exile');
  S.destroy(g.iid); S.destroy(f.iid); await T.settle();
  assert.equal(T.card(g).zone, 'exile'); assert.ok(C.landsFrom('ai', T.card(f))); assert.equal(C.castOptions('ai', mine).length, 0); assert.ok(!C.landsFrom('p', T.card(f)));
  const l = T.life('ai'); await cast(T.card(g)); assert.equal(T.life('ai'), l - 4); assert.equal(T.card(g).controller, 'ai');
  G().active = 'p'; const h = put('Serra Angel', 'p'); S.destroy(h.iid); await T.settle(); assert.equal(C.castOptions('ai', T.card(h)).length, 0);
});
test('Nightveil Specter and Kheru Mind-Eater through their own triggers; nothing once they leave', async () => {
  main(); lands(); const n = put('Nightveil Specter'); const g = put('Grizzly Bears', 'p', 'library');
  await T.resolve('that player exiles the top card of their library.', n, 'ai', { thatPlayer: 'p', triggered: true });
  assert.equal(T.card(g).zone, 'exile'); assert.ok(C.castOptions('ai', T.card(g)).length);
  S.destroy(n.iid); await T.settle(); assert.equal(C.castOptions('ai', T.card(g)).length, 0);
  main(); lands(); const k = put('Kheru Mind-Eater'); const b = put('Grizzly Bears', 'p', 'hand');
  await T.resolve('that player exiles a card from their hand face down.', k, 'ai', { thatPlayer: 'p', triggered: true });
  assert.ok(C.castOptions('ai', T.card(b)).length);
});
test('Theater of Horrors needs an opponent to have lost life; Rogue Class needs level 3', async () => {
  main(); lands(); const t = put('Theater of Horrors'); const g = put('Grizzly Bears', 'ai', 'library');
  await T.resolve('exile the top card of your library.', t); assert.equal(C.castOptions('ai', T.card(g)).length, 0);
  S.changeLife('p', -1); assert.ok(C.castOptions('ai', T.card(g)).length); await cast(T.card(g)); assert.equal(T.card(g).zone, 'battlefield');
  main(); lands(); const r = put('Rogue Class'); const b = put('Grizzly Bears', 'p', 'exile'); b.exiledWith = r.iid; assert.equal(C.castOptions('ai', b).length, 0);
  r.level = 3; r.classLevel = 3; G().bfv++; assert.ok(C.castOptions('ai', b).length);
});
test('Share the Spoils: one card a turn, then another is exiled', async () => {
  main(); lands(); const s = put('Share the Spoils'); await T.settle(); const a = put('Grizzly Bears', 'p', 'exile'), b = put('Hill Giant', 'p', 'exile'); a.exiledWith = b.exiledWith = s.iid;
  const nx = put('Sol Ring', 'ai', 'library');
  await cast(a); assert.equal(T.card(nx).zone, 'exile'); assert.equal(T.card(nx).exiledWith, s.iid); assert.equal(C.castOptions('ai', b).length, 0);
});
test('Eye of Duskmantle: cards surveilled this turn', () => {
  main(); put('Eye of Duskmantle'); const d = put('Divination', 'ai', 'graveyard'), o = put('Opt', 'ai', 'graveyard'); G().ts.ai.surveilledCards = [d.iid];
  assert.equal(C.castOptions('ai', d)[0].payLife, 3); assert.equal(C.castOptions('ai', o).length, 0);
});
test('Fblthp plots from the top of the library', async () => {
  main(); lands(); put('Fblthp, Lost on the Range'); const d = put('Divination', 'ai', 'library');
  const [ab] = E.zoneAbilities(d); assert.equal(ab.kind, 'plot'); await T.withTimeout(C.useZoneAbility('ai', d.iid, ab, T.env('ai')));
  assert.equal(T.card(d).zone, 'exile'); assert.ok(T.card(d).plotted);
});
test('Sliver Gravemother, Sliver Hivelord, Abaddon, Esika, Katilda, Rishkar', () => {
  main(); put('Sliver Gravemother'); const m = put('Muscle Sliver', 'ai', 'graveyard'); assert.ok(E.zoneAbilities(m).some((a) => a.kind === 'encore' && a.mana === '{2}'));
  main(); put('Sliver Hivelord'); assert.ok(R.hasKw(put('Muscle Sliver'), 'indestructible'));
  main(); put('Abaddon the Despoiler'); const h = put('Hill Giant', 'ai', 'hand'); assert.ok(!R.hasKw(h, 'cascade')); S.changeLife('p', -4); G().bfv++; assert.ok(R.hasKw(h, 'cascade')); assert.ok(!R.hasKw(put('Serra Angel', 'ai', 'hand'), 'cascade'));
  main(); put('Esika, God of the Tree // The Prismatic Bridge'); assert.ok(R.manaAbility(put('Isamaru, Hound of Konda'))); assert.ok(!R.manaAbility(put('Grizzly Bears')));
  main(); put('Katilda, Dawnhart Prime'); assert.deepEqual(R.manaAbility(put('Elite Vanguard')).colors, ['W']); assert.ok(!R.manaAbility(put('Grizzly Bears')));
  main(); put('Rishkar, Peema Renegade'); const b = put('Grizzly Bears'); assert.ok(!R.manaAbility(b)); b.counters['+1/+1'] = 1; G().bfv++; assert.deepEqual(R.manaAbility(b).colors, ['G']);
});
