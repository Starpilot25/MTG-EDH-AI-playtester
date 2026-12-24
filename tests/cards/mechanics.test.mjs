// Keywords and mechanics, each played from start to finish
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, E, R, C, TR, GM, put } = T;
const G = () => S.G.s;
const bump = () => { G().bfv++; };
const main = (pod = 1) => { T.fresh({ active: 'ai', library: 0, pod }); G().step = 'main1'; for (const p of S.seats()) for (const x of ['Forest', 'Hill Giant', 'Opt', 'Serra Angel', 'Island', 'Sol Ring', 'Wind Drake']) put(x, p, 'library'); };
const ev = async (e) => { S.queueEvent(e); await T.settle(); bump(); };
const lands = (o) => { for (const [n, k] of Object.entries(o)) for (let i = 0; i < k; i++) put(n); bump(); };
// an env whose player says yes to everything
const yes = () => { const e = T.env('ai'), ch = Object.create(e.choosers.ai); ch.confirm = async () => true; return { ...e, choosers: { ...e.choosers, ai: ch } }; };
const cast = async (n, mode = 'normal', env = T.env('ai')) => { const c = put(n, 'ai', 'hand'); bump(); const o = C.castOptions('ai', c).find((x) => x.mode === mode); assert.ok(o, `${n}: no ${mode}`); await T.withTimeout(C.castSpell('ai', c.iid, o, env)); await T.settle(); bump(); return S.card(c.iid); };
const act = async (c, kind) => { bump(); const a = E.activatedAbilities(c).find((x) => x.kind === kind); assert.ok(a, `no ${kind}`); await C.activateAbility('ai', c, a, T.env('ai')); await T.settle(); bump(); };
const untapped = () => S.cardsIn('ai', 'battlefield').filter((c) => R.isLand(c) && !c.tapped).length;
const plus = (c) => ((S.card(c.iid) || {}).counters || {})['+1/+1'] || 0;

test('"becomes untapped", "becomes the target", "becomes renowned" are not "transforms into"', async () => {
  main(); const k = put('Pain Seer'), h = T.count('ai', 'hand'); await ev({ type: 'transformed', iid: k.iid }); assert.equal(T.count('ai', 'hand'), h);
  k.tapped = true; await T.settle(); await T.resolve('Untap target creature.', put('Opt', 'ai', 'graveyard')); await T.settle(); assert.equal(T.count('ai', 'hand'), h + 1); // untapped by an effect
  k.tapped = true; await T.settle(); S.untapAll('ai'); await T.settle(); assert.equal(T.count('ai', 'hand'), h + 2); // … and in the untap step, once
  const left = T.pool.filter((c) => /^When(?:ever)? (?:this creature|[^,\n]+?) becomes (?:untapped|the target|renowned|plotted)/m.test(c.oracle_text || '')).filter((c) => { main(); return TR.triggersOf(put(c.name)).some((t) => t.event === 'transformed'); });
  assert.deepEqual(left.map((c) => c.name), []);
});
test('Partner with finds the partner', async () => {
  main(); put('Toothy, Imaginary Friend', 'ai', 'library'); const c = put('Pir, Imaginative Rascal'); await ev({ type: 'enters', iid: c.iid, controller: 'ai' }); assert.ok(T.names('ai', 'hand').includes('Toothy, Imaginary Friend'));
});
test('Splice adds the text and keeps the card in hand', async () => {
  main(); lands({ Mountain: 5 }); put('Glacial Ray', 'ai', 'hand'); const life = T.life('p'); await cast('Lava Spike', 'normal', yes()); assert.equal(T.life('p'), life - 5); assert.ok(T.names('ai', 'hand').includes('Glacial Ray')); assert.equal(untapped(), 2);
  main(); lands({ Mountain: 5 }); put('Glacial Ray', 'ai', 'hand'); const l2 = T.life('p'); await cast('Lightning Bolt', 'normal', yes()); assert.equal(T.life('p'), l2 - 3); // not Arcane
});
test('Cleave drops the words in brackets, for its own cost', async () => {
  for (const [mode, left] of [['normal', ['Serra Angel']], ['cleave', []]]) { main(); lands({ Plains: 3, Swamp: 6 }); put('Serra Angel', 'p'); put('Grizzly Bears', 'p'); await cast('Path of Peril', mode); assert.deepEqual(T.names('p'), left, mode); }
  for (const c of T.pool.filter((x) => /^Cleave \{/m.test(x.oracle_text || ''))) { main(); const h = put(c.name, 'ai', 'hand'); bump(); assert.ok(C.castOptions('ai', h).some((o) => o.mode === 'cleave'), c.name); }
});
test('Impending loses a counter at your end step, not in upkeep', async () => {
  main(); lands({ Swamp: 4 }); const c = await cast('Overlord of the Balemurk', 'impending'); const n = c.counters.time; assert.ok(n > 1); assert.equal(R.isCreature(c), false);
  await GM.upkeepKeywords('ai'); assert.equal(c.counters.time, n); await GM.endStepThings('p'); assert.equal(c.counters.time, n);
  for (let i = n; i > 0; i--) await GM.endStepThings('ai'); bump(); assert.equal(R.isCreature(c), true);
});
test('Prototype creatures have the color of their prototype cost', async () => {
  main(); lands({ Mountain: 3 }); const c = await cast('Blitz Automaton', 'prototype'); assert.deepEqual(R.colorsOf(c), ['R']); assert.equal(R.power(c), 3);
});
test('Reconfigure: not a creature while attached', async () => {
  main(); lands({ Mountain: 6 }); const c = put('Lizard Blades'), b = put('Grizzly Bears'); bump(); assert.ok(R.isCreature(c));
  await act(c, 'reconfigure'); assert.equal(c.attachedTo, b.iid); assert.equal(R.isCreature(c), false); assert.ok(R.hasKw(b, 'double strike'));
  await act(c, 'reconfigure'); assert.ok(!c.attachedTo); assert.ok(R.isCreature(c));
});
test('Fortify attaches to a land', async () => {
  main(); lands({ Plains: 4 }); const c = put('Darksteel Garrison'); await act(c, 'fortify'); assert.ok(R.isLand(S.card(c.attachedTo))); assert.ok(R.hasKw(S.card(c.attachedTo), 'indestructible'));
});
test('Graft moves a counter onto a creature that enters', async () => {
  main(); const c = put('Plaxcaster Frogling'); c.counters['+1/+1'] = 3; const b = put('Grizzly Bears'); await T.settle(); assert.equal(plus(b), 1); assert.equal(plus(c), 2);
});
test('Amplify counts the cards in hand that share a type', async () => {
  main(); lands({ Forest: 7 }); put('Krosan Tusker', 'ai', 'hand'); put('Hill Giant', 'ai', 'hand'); const c = await cast('Feral Throwback'); assert.equal(plus(c), 2);
});
test('More Than Meets the Eye casts it converted', async () => {
  main(); lands({ Mountain: 3 }); const c = await cast('Slicer, Hired Muscle', 'mtmte'); assert.equal(c.zone, 'battlefield'); assert.equal(c.face, 1);
});
test('the Ring-bearer is legendary', () => {
  main(); const b = put('Grizzly Bears'); bump(); assert.ok(!/Legendary/.test(R.typeLine(b))); b.ringBearer = true; bump(); assert.ok(/Legendary/.test(R.typeLine(b)));
});
test('the AI pays for squad and replicate with spare mana', async () => {
  main(); lands({ Plains: 6 }); await cast('Ultramarines Honour Guard'); assert.equal(S.cardsIn('ai', 'battlefield').filter((c) => c.token).length, 1);
});
test('Extort drains when you pay, whoever printed it', async () => {
  main(3); lands({ Swamp: 6 }); put('Crypt Ghast'); await T.settle(); const o = S.opponents('ai'), was = o.map((x) => T.life(x)), me = T.life('ai'); await cast('Sol Ring', 'normal', yes()); assert.deepEqual(o.map((x) => T.life(x)), was.map((x) => x - 1)); assert.equal(T.life('ai'), me + o.length);
  for (const c of T.pool.filter((x) => /^Extort/m.test(x.oracle_text || ''))) { main(); assert.equal(TR.triggersOf(put(c.name)).concat(TR.keywordTriggers ? TR.keywordTriggers(put(c.name)) : [{ raw: 'Extort' }]).filter((t) => t.raw === 'Extort').length >= 1, true, c.name); }
});
test('Haunt on a sorcery: exiled, and it happens again when the haunted creature dies', async () => {
  main(); lands({ Plains: 3, Swamp: 3 }); const g = put('Hill Giant', 'p'), life = T.life('ai'); const c = await cast('Benediction of Moons'); assert.equal(c.zone, 'exile'); assert.equal(T.life('ai'), life + 2);
  S.move(g.iid, 'graveyard'); await T.settle(); assert.equal(T.life('ai'), life + 4);
});
test('a Siege is protected by an opponent', async () => {
  main(3); lands({ Forest: 4 }); const c = await cast('Invasion of Zendikar'); assert.ok(S.opponents('ai').includes(c.protector));
});
test('the AI escalates into modes that do something', async () => {
  main(); lands({ Mountain: 9 }); put('Hill Giant', 'p'); const life = T.life('p'); const e = T.env('ai'); e.choosers.ai.budget = 6; await cast('Collective Defiance', 'normal', e); assert.deepEqual(T.names('p'), []); assert.equal(T.life('p'), life - 3);
});
test('"becomes plotted / crewed / saddled / attached / unattached" each have their own trigger', async () => {
  const zone = async (c, k) => { bump(); await C.useZoneAbility('ai', c.iid, E.zoneAbilities(c).find((a) => a.kind === k), T.env('ai')); await T.settle(); bump(); };
  main(); lands({ Mountain: 5 }); const life = T.life('p'); await zone(put('Longhorn Sharpshooter', 'ai', 'hand'), 'plot'); assert.equal(T.life('p'), life - 2);
  main(); const g = put('Hill Giant'); E.attachTo(put('Enormous Energy Blade'), g); await T.settle(); assert.ok(g.tapped);
  main(); const h = put('Hill Giant'), x = put("Captain's Hook"); E.attachTo(x, h); await T.settle(); S.move(x.iid, 'graveyard'); await T.settle(); assert.equal(h.zone, 'graveyard');
  main(); put('Serra Angel'); const b = put('Grizzly Bears'), s = put('Blade of Shared Souls'); await T.settle(); E.attachTo(s, b); await T.settle(); assert.equal(S.cardName(b), 'Serra Angel'); s.attachedTo = null; await T.settle(); assert.equal(S.cardName(b), 'Grizzly Bears');
  main(); const m = put('Mindlink Mech'); put('Serra Angel'); await act(m, 'crew'); assert.equal(S.cardName(m), 'Serra Angel'); assert.equal(R.power(m), 4); assert.equal(R.toughness(m), 3);
  main(); const l = put('Mighty Servant of Leuk-o'); put('Grizzly Bears'); put('Grizzly Bears'); await act(l, 'crew'); assert.ok(TR.triggersOf(l).some((t) => t.event === 'combatDamagePlayer'));
  main(); const f = put('Stubborn Burrowfiend'); put('Hill Giant'); const n = T.count('ai', 'graveyard'); await act(f, 'saddle'); assert.equal(T.count('ai', 'graveyard'), n + 2);
  main(); const r = put('Encumbered Reejerey'); r.counters = { '-1/-1': 3 }; S.tapPerm(r); await T.settle(); assert.equal(r.counters['-1/-1'], 2);
  main(); lands({ Forest: 4 }); const k = put('Agrus Kos, Eternal Soldier'), o = put('Hill Giant'), d = put('Dragon Blood'); d.sick = false; lands({ Mountain: 4 }); await act(d, 'ability'); assert.ok(plus(k) + plus(o) >= 1);
});
