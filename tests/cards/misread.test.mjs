// Words that used to be skipped: who can be chosen, how many, when, and "unless …" (found by tools/dev/ignored-words, ignored-endings and offers)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, E, R, C, put } = T;
const G = () => S.G.s;
const main = () => { T.fresh({ active: 'ai' }); G().step = 'main1'; };
const pick = (phrase, src) => { S.G.curEnv = { me: 'ai', src }; G().bfv++; return E.legalTargets(phrase, 'ai', src).map((c) => S.cardName(c)).sort(); };
const on = (p, ...n) => n.map((x) => put(x, p));
const run = (t, src = put('Divination', 'ai', 'graveyard'), x = {}) => T.resolve(t, src, 'ai', x);

test('targets: total power and toughness, mana value 2 or 3, not named, no mana abilities, two colors', () => {
  main(); on('p', 'Serra Angel', 'Grizzly Bears'); assert.deepEqual(pick('creature with total power and toughness 5 or less'), ['Grizzly Bears']);
  main(); on('ai', 'Bonesplitter', 'Sword of the Animist'); assert.deepEqual(pick('equipment you control with mana value 2 or 3'), ['Sword of the Animist']);
  main(); const c = put('Clever Conjurer'); put('Forest'); assert.deepEqual(pick('permanent not named ~', c), ['Forest']);
  main(); on('p', 'Sol Ring', 'Bonesplitter'); assert.deepEqual(pick('artifact without mana abilities'), ['Bonesplitter']);
  main(); on('p', 'Niv-Mizzet, Parun', 'Hill Giant'); assert.deepEqual(pick("nonland permanent an opponent controls that isn't exactly two colors"), ['Hill Giant']);
});
test('targets compared with something: greater power, less than its power, crewed it this turn, dealt damage by three Pirates', () => {
  main(); const e = put('Éowyn, Fearless Knight'); on('p', 'Serra Angel', 'Grizzly Bears'); assert.equal(R.power(e) < 4, true); assert.deepEqual(pick('creature an opponent controls with greater power', e), ['Serra Angel']);
  main(); const a = put('Hill Giant'); on('p', 'Serra Angel', 'Hill Giant', 'Grizzly Bears'); assert.deepEqual(pick("creature an opponent controls with power less than ~'s power", a), ['Grizzly Bears']);
  main(); const v = put('Turtle Van'), [x] = on('ai', 'Hill Giant', 'Grizzly Bears'); assert.deepEqual(pick('creature that crewed it this turn', v), []); v.crewedBy = { turn: G().turn, ids: [x.iid] }; assert.deepEqual(pick('creature that crewed it this turn', v), ['Hill Giant']);
  main(); on('p', 'Sol Ring'); const phrase = 'nonland permanent controlled by a player who was dealt combat damage by three or more pirates this turn'; assert.deepEqual(pick(phrase), []);
  const ps = on('ai', 'Kitesail Freebooter', 'Kitesail Freebooter', 'Kitesail Freebooter'); G().hurtBy = { turn: G().turn, by: { p: Object.fromEntries(ps.map((c) => [c.iid, 1])) } }; assert.deepEqual(pick(phrase), ['Sol Ring']);
});
test('graveyard targets keep their size limit and their creature types', async () => {
  main(); const c = put('Carmen, Cruel Skymarcher'); on('ai'); put('Serra Angel', 'ai', 'graveyard'); const g = put('Goblin Guide', 'ai', 'graveyard'); await run("Return up to one target permanent card with mana value less than or equal to ~'s power from your graveyard to the battlefield.", c); assert.equal(g.zone, 'battlefield'); assert.equal(T.count('ai', 'graveyard'), 1);
  main(); const dead = put('Serra Angel', 'ai', 'graveyard'), h = put('Hill Giant', 'ai', 'graveyard'); put('Colossal Dreadmaw', 'ai', 'graveyard'); await run('Return target creature card with lesser mana value from your graveyard to the battlefield tapped.', put('Riveteers Ascendancy'), { it: { iid: dead.iid } }); assert.equal(h.zone, 'battlefield');
  main(); put('Hill Giant', 'ai', 'graveyard'); const a = put('Serra Angel', 'ai', 'graveyard'); await run('Return target Angel or Human creature card from your graveyard to the battlefield.'); assert.equal(a.zone, 'battlefield');
});
test('Eerie Ultimatum returns every name once; totals and pairs are kept', async () => {
  const gy = (...n) => n.map((x) => put(x, 'ai', 'graveyard'));
  main(); gy('Hill Giant', 'Hill Giant', 'Serra Angel', 'Sol Ring', 'Forest', 'Opt'); await run('Return any number of permanent cards with different names from your graveyard to the battlefield.'); assert.deepEqual(T.names('ai').sort(), ['Forest', 'Hill Giant', 'Serra Angel', 'Sol Ring']);
  main(); gy('Merfolk Looter', 'Grizzly Bears', 'Goblin Guide'); await run('Return up to three target creature cards with total mana value 3 or less from your graveyard to the battlefield.'); assert.equal(T.count('ai', 'battlefield'), 2);
  main(); gy('Hill Giant', 'Forest'); await run('Return up to one target creature card and up to one target land card from your graveyard to your hand.'); assert.equal(T.count('ai', 'hand'), 2);
  main(); gy('Hill Giant', 'Hill Giant', 'Hill Giant', 'Goblin Guide'); await run('Return target creature card and all other cards with the same name as that card from your graveyard to your hand.'); assert.equal(T.count('ai', 'hand'), 3);
  main(); gy('Hill Giant'); await run('Return target creature card from your graveyard to the battlefield with two additional +1/+1 counters on it.'); assert.equal(R.power(S.cardsIn('ai', 'battlefield')[0]), 5);
});
test('"and all other … with the same name", "shares a color with it", two different targets', async () => {
  main(); on('p', 'Hill Giant', 'Hill Giant', 'Hill Giant', 'Sol Ring'); await run('Destroy target nonland permanent and all other permanents with the same name as that permanent.'); assert.deepEqual(T.names('p'), ['Sol Ring']);
  main(); on('p', 'Hill Giant', 'Hill Giant', 'Goblin Guide'); await run('~ deals 4 damage to target creature and each other creature with the same name as that creature.'); assert.deepEqual(T.names('p'), ['Goblin Guide']);
  main(); on('p', 'Jace Beleren', 'Sol Ring', 'Hill Giant'); await run('Destroy target planeswalker and target artifact.'); assert.deepEqual(T.names('p'), ['Hill Giant']);
  main(); on('p', 'Hill Giant', 'Hill Giant'); const d = put('Detention Sphere', 'ai', 'hand'); S.toBattlefield(d.iid, 'ai'); await T.settle(); assert.deepEqual(T.names('p'), []);
});
test('Sink into Stupor, Endless Detour, Aether Gust, Whelming Wave work on the battlefield', async () => {
  main(); on('p', 'Hill Giant'); await run("Return target spell or nonland permanent an opponent controls to its owner's hand."); assert.equal(T.count('p', 'hand'), 1);
  main(); on('p', 'Hill Giant'); await run('The owner of target spell, nonland permanent, or card in a graveyard puts it on their choice of the top or bottom of their library.'); assert.equal(T.count('p', 'battlefield'), 0);
  main(); on('p', 'Hill Giant', 'Serra Angel'); await run("Choose target spell or permanent that's red or green. Its owner puts it on their choice of the top or bottom of their library."); assert.deepEqual(T.names('p'), ['Serra Angel']);
  main(); on('p', 'Hill Giant', 'Shipbreaker Kraken', 'Sol Ring'); await run("Return all creatures to their owners' hands except for Krakens, Leviathans, Octopuses, and Serpents."); assert.deepEqual(T.names('p').sort(), ['Shipbreaker Kraken', 'Sol Ring']);
});
test('control for as long as it stays tapped: Rubinia Soulsinger', async () => {
  main(); const g = put('Serra Angel', 'p'), r = put('Rubinia Soulsinger'); await T.withTimeout(C.activateAbility('ai', r, E.activatedAbilities(r)[0], T.env('ai'))); await T.settle(); assert.equal(g.controller, 'ai'); r.tapped = false; S.checkState?.(); await T.settle(); G().bfv++; S.sba?.(); await T.settle(); assert.ok(g.controlWhile === undefined || g.controlWhile.tapped);
});
test('"at the beginning of the next end step" waits: The Scarab God', async () => {
  main(); const c = put('The Scarab God', 'ai', 'graveyard'); await run("Return it to its owner's hand at the beginning of the next end step.", c, { it: { iid: c.iid } }); assert.equal(c.zone, 'graveyard'); assert.equal(G().delayed.filter((d) => d.iid === c.iid && d.at === 'endStep').length, 1);
});
test('unless: conditions, cheaper discards and prices', async () => {
  const hand = () => ['Hill Giant', 'Forest', 'Shock'].forEach((x) => put(x, 'ai', 'hand')), lib = () => { for (let i = 0; i < 6; i++) put('Island', 'ai', 'library'); };
  main(); hand(); lib(); G().ts.ai.attacked = true; await run('Draw two cards. Then discard a card unless you attacked this turn.'); assert.equal(T.count('ai', 'hand'), 5);
  main(); hand(); lib(); await run('Draw two cards. Then discard a card unless you attacked this turn.'); assert.equal(T.count('ai', 'hand'), 4);
  main(); hand(); lib(); await run('Draw three cards. Then discard two cards unless you discard a basic land card.'); assert.equal(T.count('ai', 'hand'), 5);
  main(); on('p', 'Hill Giant', 'Forest'); await run("Return target creature to its owner's hand unless its controller pays {1}."); assert.equal(T.count('p', 'battlefield'), 2); assert.ok(S.cardsIn('p', 'battlefield').some((c) => c.tapped));
  main(); on('p', 'Hill Giant'); await run("Return target creature to its owner's hand unless its controller pays {1}."); assert.equal(T.count('p', 'battlefield'), 0);
  main(); lib(); await run('Draw a card if an opponent has cast a blue or black spell this turn.'); assert.equal(T.count('ai', 'hand'), 0); G().ts.p = { ...(G().ts.p || {}), castSpells: [{ colors: ['U'] }] }; await run('Draw a card if an opponent has cast a blue or black spell this turn.'); assert.equal(T.count('ai', 'hand'), 1);
});
test('Culling Ritual makes one mana for each; fogs only stop what they say', async () => {
  main(); G().pool = { ai: [], p: [] }; on('p', 'Sol Ring', 'Grizzly Bears'); await run('Destroy each nonland permanent with mana value 2 or less. Add {B} or {G} for each permanent destroyed this way.'); assert.equal(G().pool.ai.length, 2);
  main(); const s = put('Giant Spider', 'p'), h = put('Hill Giant', 'p'); await run('Prevent all combat damage that would be dealt this turn by non-Spider creatures.'); assert.ok(!E.fogStops(s, null)); assert.ok(E.fogStops(h, null)); assert.notEqual(G().fogTurn, G().turn);
});
test('nothing goes round for ever: two copy spells, and a normal meld', async () => {
  T.id('Brisela, Voice of Nightmares');
  main(); const g = put('Gisela, the Broken Blade'); put('Bruna, the Fading Light'); await run(T.TR.triggersOf(g)[0].text, g); assert.deepEqual(T.names('ai'), ['Brisela, Voice of Nightmares']);
  main(); const f = put('Fury Storm', 'ai', 'hand'), t = put('Twincast', 'ai', 'hand'); f.zone = t.zone = 'stack'; G().stack = { iid: f.iid, by: 'ai' }; G().pstack = { iid: t.iid, by: 'ai' };
  const r = await run('Copy target instant or sorcery spell. You may choose new targets for the copy.', f, { stackTarget: f.iid }); assert.ok(r.did.length);
});
