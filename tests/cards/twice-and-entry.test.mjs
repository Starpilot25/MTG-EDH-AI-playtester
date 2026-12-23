// "triggers an additional time", and "If ~ would enter, sacrifice … instead".
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, C, E } = T;
T.loadPool();
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai', library: 20 }); G().step = 'main1'; };
const put = (n, p = 'ai', z) => { const c = T.card(T.put(n, p, z)); c.sick = false; G().bfv = (G().bfv || 0) + 1; return c; };
const enter = async (n, p = 'ai') => { const c = put(n, p, 'hand'); S.toBattlefield(c.iid, p); await T.settle(); return T.card(c.iid); };
const drawn = async (fn) => { const a = T.count('ai', 'hand'); await fn(); await T.settle(); return T.count('ai', 'hand') - a; };

test('by source: Roaming Throne, Harmonic Prodigy, Delney, Katara, Twinflame Travelers', async () => {
  main(); const t = put('Roaming Throne'); await T.settle(); T.card(t).chosenType = 'Elf';
  assert.equal(await drawn(() => enter('Elvish Visionary')), 2); assert.equal(await drawn(() => enter('Wall of Omens')), 1);
  main(); put('Harmonic Prodigy'); assert.equal(await drawn(() => enter('Elvish Visionary')), 2); // an Elf Shaman
  main(); put('Delney, Streetwise Lookout'); assert.equal(await drawn(() => enter('Elvish Visionary')), 2); assert.equal(await drawn(() => enter('Mulldrifter')), 4);
  main(); put('Delney, Streetwise Lookout'); assert.equal(await drawn(() => enter('Cloudblazer')), 4);
  main(); put('Twinflame Travelers'); assert.equal(await drawn(() => enter('Mulldrifter')), 4);
  main(); put('Panharmonicon', 'p'); assert.equal(await drawn(() => enter('Spirited Companion')), 1);
});
test('by cause: Panharmonicon, Ancient Greenwarden, Teysa Karlov, Naban, Virtue of Knowledge', async () => {
  main(); put('Panharmonicon'); assert.equal(await drawn(() => enter('Elvish Visionary')), 2);
  main(); put('Ancient Greenwarden'); put('Tireless Tracker'); await enter('Forest'); assert.equal(T.names('ai').filter((n) => n === 'Clue').length, 2);
  main(); put('Teysa Karlov'); const l = T.life('p'); put('Blood Artist'); const b = put('Grizzly Bears'); S.destroy(b.iid); await T.settle(); assert.equal(T.life('p'), l - 2);
  main(); put('Naban, Dean of Iteration'); assert.equal(await drawn(() => enter('Elvish Visionary')), 1);
  main(); put('Panharmonicon'); const p = put('Panharmonicon'); void p; assert.equal(await drawn(() => enter('Elvish Visionary')), 3);
});
test('Mox Diamond and Lotus Vale have to be paid for', async () => {
  main(); put('Forest', 'ai', 'hand'); let m = put('Mox Diamond', 'ai', 'hand'); await T.castFree('ai', m); assert.equal(T.card(m).zone, 'battlefield'); assert.equal(T.count('ai', 'hand'), 0);
  main(); m = put('Mox Diamond', 'ai', 'hand'); await T.castFree('ai', m); assert.equal(T.card(m).zone, 'graveyard');
  main(); put('Tireless Tracker'); const v = await enter('Lotus Vale'); assert.equal(v.zone, 'graveyard'); assert.ok(!T.names('ai').includes('Clue'));
  put('Forest'); put('Forest'); const w = await enter('Lotus Vale'); assert.equal(w.zone, 'battlefield'); assert.equal(T.names('ai').filter((n) => n === 'Forest').length, 0); assert.ok(T.names('ai').includes('Clue'));
  main(); put('Swamp'); assert.equal((await enter('Lake of the Dead')).zone, 'battlefield'); assert.equal((await enter('Kjeldoran Outpost')).zone, 'graveyard');
});
test('costs: Goblin Anarchomancer, Ancient Cellarspawn, Defense Grid, Damping Sphere, Doran, Pollywog Symbiote, Seal of the Guildpact', () => {
  const lands = () => { for (const l of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) for (let i = 0; i < 3; i++) put(l); };
  const less = (board, spell, set) => { main(); lands(); const b = put(board); if (set) set(b); const c = put(spell, 'ai', 'hand'); return C.effectiveCost('ai', c, { mode: 'normal', cost: c.def && '{9}' }).generic; };
  assert.equal(less('Goblin Anarchomancer', 'Hill Giant'), -1); assert.equal(less('Goblin Anarchomancer', 'Divination'), 0);
  assert.equal(less('Ancient Cellarspawn', 'Shivan Dragon'), 0); assert.equal(less('Doran, Besieged by Time', 'Wall of Omens'), -1); assert.equal(less('Doran, Besieged by Time', 'Hill Giant'), 0);
  assert.equal(less('Defense Grid', 'Opt'), 0); assert.equal(less('Defense Grid', 'Opt', () => { G().active = 'p'; }), 3);
  assert.equal(less('Damping Sphere', 'Opt', () => { G().ts.ai.spells = 2; }), 2); assert.equal(less('Seal of the Guildpact', 'Lightning Helix', (b) => { b.chosenColors = ['R', 'W']; }), -2);
  assert.equal(less('Hum of the Radix', 'Mind Stone', () => { put('Sol Ring'); put('Ornithopter'); }), 2);
});
test('as though it had haste: Thousand-Year Elixir, Instill Energy, Frenzied Saddlebrute', () => {
  main(); const e = put('Llanowar Elves'); e.sick = true; assert.ok(!T.R.manaAbility(e)); put('Thousand-Year Elixir'); assert.ok(T.R.manaAbility(e)); assert.ok(!T.R.canAttack(e));
  const i = put('Instill Energy'); i.attachedTo = e.iid; G().bfv++; assert.ok(T.R.canAttack(e));
  main(); const b = put('Grizzly Bears'), o = put('Hill Giant', 'p'); b.sick = o.sick = true; put('Frenzied Saddlebrute'); assert.ok(T.R.canAttack(b)); assert.ok(!T.R.canAttack(o));
});
test('Terror of the Peaks costs 3 life to target', async () => {
  main(); for (let i = 0; i < 3; i++) put('Swamp'); const t = put('Terror of the Peaks', 'p'), m = put('Murder', 'ai', 'hand'), l = T.life('ai');
  await T.withTimeout(C.castSpell('ai', m.iid, C.castOptions('ai', m)[0], T.env('ai'))); await T.settle(); assert.equal(T.card(t).zone, 'graveyard'); assert.equal(T.life('ai'), l - 3);
});
test('the first spell each turn, and spells sharing a type: Conduit of Ruin, Serah Farron, Melek, Semblance Anvil', () => {
  const gen = (c) => C.effectiveCost('ai', c, { mode: 'normal', cost: '{9}' }).generic;
  main(); put('Conduit of Ruin'); const a = put('Hill Giant', 'ai', 'hand'), d = put('Divination', 'ai', 'hand'); assert.equal(gen(a), -2); assert.equal(gen(d), 0);
  G().ts.ai.castIids = [d.iid]; G().bfv++; assert.equal(gen(a), -2); const b = put('Grizzly Bears', 'ai', 'graveyard'); G().ts.ai.castIids.push(b.iid); G().bfv++; assert.equal(gen(a), 0);
  main(); put('Melek, Reforged Researcher'); assert.equal(gen(put('Divination', 'ai', 'hand')), -3);
  main(); const s = put('Semblance Anvil'), e = put('Grizzly Bears', 'ai', 'exile'); e.exiledWith = s.iid; G().bfv++; assert.equal(gen(put('Hill Giant', 'ai', 'hand')), -2); assert.equal(gen(put('Divination', 'ai', 'hand')), 0);
});
test('Thrumming Stone ripples', async () => {
  main(); for (let i = 0; i < 4; i++) put('Swamp'); put('Thrumming Stone'); for (const n of ['Relentless Rats', 'Island', 'Relentless Rats', 'Island']) put(n, 'ai', 'library');
  const r = put('Relentless Rats', 'ai', 'hand'); await T.withTimeout(C.castSpell('ai', r.iid, C.castOptions('ai', r)[0], T.env('ai'))); await T.settle();
  assert.equal(T.names('ai').filter((n) => n === 'Relentless Rats').length, 3);
});
test('Opposition Agent takes what an opponent searches for', async () => {
  main(); put('Opposition Agent'); const s = put('Llanowar Elves', 'p'), f = put('Mountain', 'p', 'library');
  await T.resolve('Search your library for a Mountain card, put it onto the battlefield tapped, then shuffle.', s, 'p');
  assert.equal(T.card(f).zone, 'exile'); assert.ok(C.landsFrom('ai', T.card(f))); assert.ok(!C.landsFrom('p', T.card(f))); assert.ok(!G().agentSearch);
});
test('Leyline of Sanctity stops "target opponent" in a two-player game', async () => {
  main(); put('Leyline of Sanctity', 'p'); const l = T.life('p'), h = put('Opt', 'p', 'hand'); await T.resolve('Target opponent loses 3 life and discards a card.', put('Grizzly Bears'));
  assert.equal(T.life('p'), l); assert.equal(T.card(h).zone, 'hand');
});
test('sizes and types: Nighthawk Scavenger, Allosaurus Rider, Maha, Arixmethes, Kodama, Halvar, Shalai, Razorkin Needlehead, Ulamog', () => {
  const { R } = T;
  main(); put('Shock', 'p', 'graveyard'); put('Forest', 'p', 'graveyard'); assert.equal(R.power(put('Nighthawk Scavenger')), 3); put('Forest'); put('Forest'); assert.equal(R.power(put('Allosaurus Rider')), 3);
  put('Maha, Its Feathers Night', 'p'); const b = put('Colossal Dreadmaw'); assert.equal(R.toughness(b), 1); assert.equal(R.power(b), 6); assert.equal(R.toughness(put('Hill Giant', 'p')), 3); b.counters['+1/+1'] = 2; assert.equal(R.toughness(b), 3);
  main(); const a = put('Arixmethes, Slumbering Isle'); assert.ok(R.isLand(a)); assert.ok(!R.isCreature(a)); a.counters.slumber = 0; G().bfv++; assert.ok(R.isCreature(a)); assert.ok(!R.isLand(a));
  main(); put('Kodama of the West Tree'); const g = put('Grizzly Bears'); assert.ok(!R.hasKw(g, 'trample')); g.counters['+1/+1'] = 1; G().bfv++; assert.ok(R.hasKw(g, 'trample'));
  main(); put('Halvar, God of Battle // Sword of the Realms'); const h = put('Grizzly Bears'); assert.ok(!R.hasKw(h, 'double strike')); T.E.attachTo(put('Bonesplitter'), h); G().bfv++; assert.ok(R.hasKw(h, 'double strike'));
  main(); const sh = put('Shalai, Voice of Plenty'); assert.ok(R.hasKw(put('Grizzly Bears'), 'hexproof')); assert.ok(!R.hasKw(sh, 'hexproof'));
  const r = put('Razorkin Needlehead'); assert.ok(R.hasKw(r, 'first strike')); G().active = 'p'; G().bfv++; assert.ok(!R.hasKw(r, 'first strike'));
  const u = put('Ulamog, the Defiler'); u.counters['+1/+1'] = 4; G().bfv++; assert.equal(R.kwNum(u, 'annihilator'), 4);
});
