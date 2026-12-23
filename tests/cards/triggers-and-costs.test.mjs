// "Whenever …" abilities go off for the right thing and only for it, and "costs less / more" is worked out from the whole sentence.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

const { S, C } = T;
const clean = (l) => l.replace(/<[^>]+>/g, '');
const put = (n, p = 'ai', z) => T.card(T.put(n, p, z));
const start = (o = {}) => { T.fresh({ active: 'ai', library: 20, ...o }); };
// how many times does the card trigger while this happens?
async function times(c, go) {
  await T.withTimeout(T.settle(), 3000);
  S.eventQueue.length = 0;
  const nm = S.cardName(T.card(c.iid)), m = T.logMark();
  await go();
  await T.withTimeout(T.settle(), 3000);
  return T.logs(m).map(clean).filter((l) => l.startsWith(`${nm} triggers`)).reduce((a, l) => a + +((l.match(/triggers ×(\d+)/) || [0, 1])[1]), 0);
}
const cast = async (n, by = 'ai') => { const h = put(n, by, 'hand'); S.queueEvent({ type: 'cast', iid: h.iid, def: h.def, controller: by }); };
const attack = (ids, by = 'ai', to = 'p') => {
  S.G.s.step = 'combat';
  S.G.s.combat = { by, attackers: ids.map((x) => x.iid), blocks: {}, targets: Object.fromEntries(ids.map((x) => [x.iid, to])), stage: 'attack' };
  for (const x of ids) { x.attacking = true; S.queueEvent({ type: 'attacks', iid: x.iid, controller: by, defender: to, target: to }); }
  if (ids.length === 1) S.queueEvent({ type: 'attacksAlone', iid: ids[0].iid, controller: by, defender: to });
  S.queueEvent({ type: 'youAttack', controller: by, defender: to });
};
const res = (t, by = 'ai') => T.withTimeout(T.resolve(t, put('Mind Stone', by), by), 4000);
const price = (n, by = 'ai', z = 'hand') => { const h = put(n, by, z); return C.castOptions(by, h).map((o) => C.displayCost(by, h, o)); };

test('cast triggers read the whole description of the spell', async () => {
  for (const [name, yes, no] of [
    ['Edgewall Innkeeper', 'Bonecrusher Giant', 'Hill Giant'],
    ['Hand of the Praetors', 'Glistener Elf', 'Hill Giant'],
    ['Interplanar Beacon', 'Jace Beleren', 'Hill Giant'],
    ['Lux Artillery', 'Memnite', 'Mind Stone'],
    ['Traxos, Scourge Eternal', 'Mind Stone', 'Divination'],
    ['Double Down', 'Dire Fleet Daredevil', 'Hill Giant'],
  ]) {
    start(); let c = put(name);
    assert.equal(await times(c, () => cast(no)), 0, `${name}: ${no}`);
    start(); c = put(name);
    if (name !== 'Traxos, Scourge Eternal') assert.equal(await times(c, () => cast(yes)), 1, `${name}: ${yes}`);
  }
  start(); const ch = put('Chalice of the Void'); ch.counters = { charge: 1 };
  assert.equal(await times(ch, () => cast('Hill Giant')), 0);
  assert.equal(await times(ch, () => cast('Shock', 'p')), 1);
});
test('heroic only for a spell that targets it', async () => {
  start(); const h = put('Favored Hoplite');
  assert.equal(await times(h, () => cast('Divination')), 0);
});
test('what died, and whose: tokens, flying, lands, artifacts, enchanted creatures', async () => {
  for (const [name, x, n] of [
    ["Nadier's Nightblade", 'Hill Giant', 0], ['Titania, Protector of Argoth', 'Forest', 1], ['Marionette Master', 'Mind Stone', 1],
    ['Starfield Mystic', 'Glorious Anthem', 1], ['Soulcatcher', 'Hill Giant', 0], ['Soulcatcher', 'Serra Angel', 1],
    ['Hateful Eidolon', 'Hill Giant', 0], ['Rakish Crew', 'Hill Giant', 0], ['Grismold, the Dreadsower', 'Hill Giant', 0],
  ]) {
    start(); const c = put(name), v = put(x);
    assert.equal(await times(c, () => { S.move(v.iid, 'graveyard'); }), n, `${name}: ${x}`);
  }
});
test('attacking alone, saddled, and "with power 4 or greater"', async () => {
  start(); let c = put('Squall, SeeD Mercenary');
  assert.equal(await times(c, () => attack([put('Hill Giant'), put('Hill Giant')])), 0);
  start(); c = put('Squall, SeeD Mercenary');
  assert.equal(await times(c, () => attack([put('Hill Giant')])), 1);
  start(); c = put('Gilded Ghoda');
  assert.equal(await times(c, () => attack([c])), 0, 'not saddled');
  start(); c = put('Gilded Ghoda'); c.saddledTurn = S.G.s.turn;
  assert.equal(await times(c, () => attack([c])), 1, 'saddled');
  start(); c = put('Bitter Work');
  assert.equal(await times(c, () => attack([put('Hill Giant')])), 0);
  start(); c = put('Bitter Work');
  assert.equal(await times(c, () => attack([put('Serra Angel')])), 1);
});
test('sacrificing and discarding: either kind, and how many', async () => {
  for (const [name, x] of [['Ravenous Squirrel', 'Mind Stone'], ['Ravenous Squirrel', 'Hill Giant'], ['Lightless Evangel', 'Hill Giant']]) {
    start(); const c = put(name), v = put(x);
    assert.equal(await times(c, () => { S.sacrifice(v.iid); }), 1, name);
  }
  start(); let c = put('Archfiend of Ifnir'); put('Craw Wurm', 'p'); const h = put('Hill Giant', 'ai', 'hand');
  assert.equal(await times(c, () => { S.discard(h.iid); }), 1);
  start(); c = put('Magmakin Artillerist'); const a = put('Shock', 'ai', 'hand'), b = put('Shock', 'ai', 'hand'), life = S.G.s.players.p.life;
  assert.equal(await times(c, () => { S.discard(a.iid); S.discard(b.iid); }), 1);
  assert.equal(S.G.s.players.p.life, life - 2);
  start(); c = put('Tergrid, God of Fright'); const g = put('Hill Giant', 'p', 'hand');
  await times(c, () => { S.discard(g.iid); });
  assert.equal(T.card(g.iid).controller, 'ai');
});
test('one or more artifacts enter: that much damage', async () => {
  start(); put('Ingenious Artillerist'); await T.withTimeout(T.settle(), 2000); const life = S.G.s.players.p.life;
  await res('Create three Treasure tokens.');
  assert.ok(S.G.s.players.p.life <= life - 3);
});
test('milled cards: Grolnok exiles the card, The Wise Mothman counts them', async () => {
  start({ library: 0 }); const c = put('Grolnok, the Omnivore'); const x = put('Hill Giant', 'ai', 'library');
  await times(c, () => { S.mill('ai', 1); });
  assert.equal(T.card(x.iid).zone, 'exile'); assert.equal(T.card(c.iid).zone, 'battlefield');
  start({ library: 0 }); const w = put('The Wise Mothman'); await T.withTimeout(T.settle(), 2000); const before = S.cardsIn('ai', 'battlefield').reduce((n, q) => n + ((q.counters || {})['+1/+1'] || 0), 0);
  put('Hill Giant', 'ai', 'library'); await times(w, () => { S.mill('ai', 1); });
  assert.equal(S.cardsIn('ai', 'battlefield').reduce((n, q) => n + ((q.counters || {})['+1/+1'] || 0), 0), before + 1);
});
test('Flesh Reaver hurts you once, not for ever', async () => {
  start(); const c = put('Flesh Reaver'), life = S.G.s.players.ai.life;
  await times(c, () => { S.queueEvent({ type: 'dealsDamagePlayer', iid: c.iid, amount: 4, player: 'p' }); });
  assert.equal(S.G.s.players.ai.life, life - 4);
});
test('a spell that costs less if something happened', async () => {
  start(); assert.deepEqual(price("Grim Reaper's Sprint"), ['{4}{R}']);
  put('Hill Giant', 'p'); await res('Destroy target creature an opponent controls.');
  assert.deepEqual(price("Grim Reaper's Sprint"), ['{1}{R}']);
  start(); put('Snapcaster Mage'); assert.deepEqual(price("Wizard's Retort"), ['{U}{U}']);
  start(); for (const x of ['Hill Giant', 'Forest', 'Shock', 'Mind Stone']) put(x, 'ai', 'graveyard');
  assert.deepEqual(price('Drag to the Roots'), ['{B}{G}']);
  start(); put('Forest'); put('Island'); assert.deepEqual(price('Leyline Binding'), ['{3}{W}']);
});
test('"less if it targets a tapped creature" is a separate, aimed way to cast it', async () => {
  start(); put('Hill Giant', 'p'); assert.deepEqual(price('Luminous Rebuke'), ['{4}{W}']);
  const t = put('Craw Wurm', 'p'); t.tapped = true;
  assert.deepEqual(price('Luminous Rebuke'), ['{4}{W}', '{1}{W}']);
  const h = put('Luminous Rebuke', 'ai', 'hand'); h.aimAt = { at: 'a tapped creature' };
  await T.withTimeout(T.resolve('Destroy target creature.', h, 'ai'), 3000);
  assert.equal(T.card(t.iid).zone, 'graveyard');
});
test('permanents that change what spells cost', () => {
  start(); put('Aura of Silence'); assert.deepEqual(price('Mind Stone', 'p'), ['{4}']); assert.deepEqual(price('Mind Stone'), ['{2}']);
  start(); put('Warden of Evos Isle'); assert.deepEqual(price('Serra Angel'), ['{2}{W}{W}']); assert.deepEqual(price('Hill Giant'), ['{3}{R}']);
  start(); put('Morophon, the Boundless').chosenType = 'Giant'; assert.deepEqual(price('Hill Giant'), ['{3}']);
  start(); put('Jade Leech'); assert.deepEqual(price('Craw Wurm'), ['{4}{G}{G}{G}']);
  start(); put('Hinata, Dawn-Crowned'); assert.deepEqual(price('Hill Giant', 'p'), ['{3}{R}']);
  start(); put('Killian, Ink Duelist'); put('Hill Giant', 'p'); assert.deepEqual(price('Murder'), ['{1}{B}{B}', '{B}{B}']);
});
test('aiming a spell at Icefall Regent costs {2} more', async () => {
  for (const [lands, zone] of [[0, 'battlefield'], [2, 'graveyard']]) {
    start(); const r = put('Icefall Regent', 'p'); for (let i = 0; i < lands; i++) put('Swamp'); await T.withTimeout(T.settle(), 2000);
    await T.withTimeout(T.resolve('Destroy target creature.', put('Murder', 'ai', 'hand'), 'ai', { castFrom: 'hand' }), 4000);
    assert.equal(T.card(r.iid).zone, zone, `${lands} lands`);
  }
});
test('what abilities cost: channel lands, ninjutsu, cycling, Suppression Field', () => {
  start(); put('Isamaru, Hound of Konda');
  assert.equal(T.E.zoneAbilities(put('Boseiju, Who Endures', 'ai', 'hand'))[0].mana, '{G}');
  start(); put('Silver-Fur Master');
  assert.equal(T.E.zoneAbilities(put('Ninja of the Deep Hours', 'ai', 'hand'))[0].mana, '{U}');
  start(); put('Fluctuator');
  assert.equal(T.E.zoneAbilities(put('Striped Riverwinder', 'ai', 'hand'))[0].mana, '{U}');
  start(); put('Suppression Field', 'p');
  assert.equal(T.E.activatedAbilities(put('Morphling')).find((a) => /untap/i.test(a.text)).mana, '{2}{U}');
});
test('what a permanent enters with', async () => {
  const enters = (n, kicked = 0) => { const h = put(n, 'ai', 'hand'); h.kicked = kicked; S.toBattlefield(h.iid, 'ai'); return T.card(h.iid); };
  const plus = (c) => (c.counters || {})['+1/+1'] || 0;
  start(); assert.equal(plus(enters('Gnarlid Colony')), 0, 'not kicked');
  start(); assert.equal(plus(enters('Gnarlid Colony', 1)), 2, 'kicked');
  start(); { const t = enters('Kavu Titan', 1); assert.equal(plus(t), 3); assert.ok(T.R.hasKw(t, 'trample')); }
  start(); assert.equal(enters('Lair of the Hydra').tapped || false, false);
  start(); put('Forest'); put('Forest'); assert.equal(enters('Lair of the Hydra').tapped, true);
  start(); put('Master Biomancer'); { const g = enters('Hill Giant'); assert.equal(plus(g), 2); assert.ok(T.R.hasSubtype(g, 'Mutant')); }
  start(); put('Kalain, Reclusive Painter'); assert.equal(plus(enters('Hill Giant')), 0, 'no Treasure mana');
  start(); put('Curator Beastie'); assert.equal(plus(enters('Memnite')), 2); assert.equal(plus(enters('Hill Giant')), 0);
  start(); assert.equal(enters('Sphere of the Suns').counters.charge, 3);
});
test('who can block, and who can attack despite defender', () => {
  const blocks = (atk, b, setup) => { start(); if (setup) setup(); return T.R.canBlock(put(b, 'p'), put(atk)); };
  for (const [atk, b, want] of [
    ['Clockwork Steed', 'Memnite', false], ['Clockwork Steed', 'Hill Giant', true],
    ['Signal Pest', 'Giant Spider', true], ['Signal Pest', 'Hill Giant', false],
    ['Skyscythe Engulfer', 'Serra Angel', false], ["The Balrog, Durin's Bane", 'Hill Giant', false],
    ['Void Winnower', 'Hill Giant', false], ['Void Winnower', 'Savannah Lions', true],
    ['Changeling Outcast', 'Hill Giant', false], ['Vortex Runner', 'Hill Giant', true],
  ]) assert.equal(blocks(atk, b), want, `${b} blocks ${atk}`);
  const attacks = (n, setup) => { start(); const c = put(n); c.sick = false; if (setup) setup(c); return T.R.canAttack(c); };
  assert.equal(attacks('Colossus of Akros'), false); assert.equal(attacks('Colossus of Akros', (c) => { c.monstrous = true; }), true);
  assert.equal(attacks('Ketramose, the New Dawn'), false);
});
test('Elves, Wolves and commanders are counted as such', () => {
  start(); const c = put('Hill Giant'); for (let i = 0; i < 3; i++) put('Memnite');
  const cond = (q) => T.E.evalCond(q, { me: 'ai', src: c, did: [], unknown: [] });
  assert.equal(cond('you control three or more elves'), false);
  assert.equal(cond('you control two or more other wolves'), false);
  assert.equal(T.E.matchesFilter(c, 'commander'), false);
});
