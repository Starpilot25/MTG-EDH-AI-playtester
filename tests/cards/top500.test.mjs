// The most played cards and commanders, played and compared with their text.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import { activatedAbilities } from '../../public/js/effects.js';
const { S, C, R } = T;
T.loadPool();
const G = () => S.G.s, b = () => { G().bfv = (G().bfv || 0) + 1; };
const put = (n, p = 'ai', z = 'battlefield') => { const c = T.card(T.put(n, p, z)); b(); return c; };
const LAND = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const main = (mana = '', a = 'ai') => { T.fresh({ active: a, library: 0 }); G().step = 'main1'; for (const m of mana.matchAll(/(\d)([WUBRG])/g)) for (let i = 0; i < +m[1]; i++) put(LAND[m[2]], a); };
const lib = (...names) => { for (const n of names.reverse()) put(n, 'ai', 'library'); };
const cast = async (n, p = 'ai', z = 'hand') => { const c = put(n, p, z); await C.castSpell(p, c.iid, C.castOptions(p, c)[0], T.env(p)); await T.settle(); b(); return T.card(c.iid); };
const act = async (c, re = /./) => { b(); await C.activateAbility(c.controller, c, activatedAbilities(c).find((a) => a.kind === 'ability' && re.test(a.raw || a.text)), T.env(c.controller)); await T.settle(); b(); };
const names = (p = 'ai', z = 'battlefield') => T.names(p, z).filter((n) => !/^(?:Plains|Island|Swamp|Mountain|Forest)$/.test(n));

test('"Sacrifice a creature" can be the card itself; "another" can\'t', async () => {
  main(); const seer = put('Viscera Seer'); await act(seer); assert.equal(seer.zone, 'graveyard');
  main(); const s2 = put('Viscera Seer'), bear = put('Elvish Mystic'); await act(s2); assert.equal(s2.zone, 'battlefield', 'the AI gives up the other one first'); assert.equal(bear.zone, 'graveyard');
  main('2G'); const sg = put('Scavenger Grounds'); put('Opt', 'p', 'graveyard'); await act(sg, /Desert/); assert.notEqual(sg.zone, 'battlefield'); assert.equal(T.count('p', 'graveyard'), 0); assert.ok(!sg.tapped);
  main(); const y = put('Yahenni, Undying Partisan'); await assert.rejects(act(y)); assert.equal(y.zone, 'battlefield');
});
test('Animate Dead and Dance of the Dead: when the Aura leaves, the creature goes too', async () => {
  for (const n of ['Animate Dead', 'Dance of the Dead', 'Necromancy']) { main('4B'); put('Craw Wurm', 'p', 'graveyard'); const a = await cast(n); assert.deepEqual(names().sort(), [n, 'Craw Wurm'].sort(), n); S.move(a.iid, 'hand'); await T.settle(); assert.ok(!names().includes('Craw Wurm'), n); assert.ok(names('p', 'graveyard').includes('Craw Wurm'), n); }
});
test('Hullbreaker Horror: with no spell to bounce, it bounces a permanent', async () => { main('4G'); put('Hullbreaker Horror'); put('Serra Angel', 'p'); await cast('Grizzly Bears'); assert.deepEqual(names('p'), []); assert.deepEqual(names('p', 'hand'), ['Serra Angel']); });
test('"When this is put into a graveyard from anywhere"', async () => {
  for (const how of ['dies', 'discard']) {
    main(); const k = put('Kozilek, Butcher of Truth', 'ai', how === 'dies' ? 'battlefield' : 'hand'); put('Opt', 'ai', 'graveyard'); if (how === 'dies') S.sacrifice(k.iid); else S.discard(k.iid); await T.settle();
    assert.equal(T.count('ai', 'graveyard'), 0, how); assert.equal(k.zone, 'library', how);
    main(); const v = put('Serra Avatar', 'ai', how === 'dies' ? 'battlefield' : 'hand'); if (how === 'dies') S.sacrifice(v.iid); else S.discard(v.iid); await T.settle(); assert.equal(v.zone, 'library', how);
  }
});
test('looking at the top cards: onto the battlefield, and only the cards it names', async () => {
  main('4G'); lib('Craterhoof Behemoth', 'Grizzly Bears', 'Island', 'Elvish Mystic', 'Hill Giant', 'Opt'); await cast('Collected Company'); assert.deepEqual(names().sort(), ['Elvish Mystic', 'Grizzly Bears']); assert.deepEqual(names('ai', 'hand'), []);
  main('6G'); lib('Craterhoof Behemoth', 'Hill Giant', 'Island', 'Opt', 'Opt', 'Opt'); const l = put('Loot, Exuberant Explorer'); l.sick = false; await act(l, /top six/); assert.deepEqual(names().sort(), ['Hill Giant', 'Loot, Exuberant Explorer'], 'six lands: mana value 6 or less');
  const top = async (src, text, x = 0) => { const c = put(src); const r = await T.resolve(text, c, 'ai', { x }); assert.deepEqual(r.byHand, []); return names().filter((n) => n !== src).sort(); };
  main(); lib('Serra Angel', 'Grizzly Bears', 'Sol Ring', 'Elvish Mystic', 'Craterhoof Behemoth', 'Forest', 'Opt'); assert.deepEqual(await top('Ao, the Dawn Sky', 'Look at the top seven cards of your library. Put any number of nonland permanent cards with total mana value 4 or less from among them onto the battlefield. Put the rest on the bottom of your library in a random order.'), ['Grizzly Bears', 'Sol Ring', 'Elvish Mystic'].sort());
  main(); lib('Craterhoof Behemoth', 'Hill Giant', 'Sol Ring', 'Opt', 'Forest'); assert.deepEqual(await top('Mayael the Anima', 'Look at the top five cards of your library. You may put a creature card with power 5 or greater from among them onto the battlefield. Put the rest on the bottom of your library in any order.'), ['Craterhoof Behemoth']);
  main(); lib('Craterhoof Behemoth', 'Sol Ring', 'Hill Giant', 'Pacifism', 'Forest', 'Opt', 'Opt'); await top('Elspeth Resplendent', 'Look at the top seven cards of your library. You may put a permanent card with mana value 3 or less from among them onto the battlefield with a shield counter on it. Put the rest on the bottom of your library in a random order.'); const sh = S.cardsIn('ai', 'battlefield').find((c) => (c.counters || {}).shield); assert.ok(sh && S.cardName(sh) !== 'Hill Giant');
  main(); lib('Craterhoof Behemoth', 'Burst Lightning', 'Opt', 'Forest', 'Opt'); await T.resolve('Look at the top five cards of your library. You may reveal a card with a kicker ability from among them and put it into your hand. Put the rest on the bottom of your library in a random order.', put('Elvish Mystic')); assert.deepEqual(names('ai', 'hand'), ['Burst Lightning']);
});
test('"Whenever one or more …" happens once for everything that went together', async () => {
  const go = async (n, card, how) => { main(); lib('Opt', 'Opt', 'Opt', 'Opt'); const c = put(n), xs = [1, 2, 3].map(() => put(card, 'ai', how === 'mill' ? 'library' : 'battlefield')); for (const x of xs) if (how === 'mill') S.move(x.iid, 'graveyard'); else S.sacrifice(x.iid); await T.settle(); b(); return c; };
  await go('The Gitrog Monster', 'Forest', 'mill'); assert.equal(T.count('ai', 'hand'), 1); await go('The Gitrog Monster', 'Forest', 'sac'); assert.equal(T.count('ai', 'hand'), 1);
  assert.equal((await go('Chainsaw', 'Grizzly Bears', 'sac')).counters.rev, 1); assert.equal((await go('Voracious Brood', 'Grizzly Bears', 'mill')).counters['+1/+1'], 3);
  await go('The Skullspore Nexus', 'Grizzly Bears', 'sac'); const f = S.cardsIn('ai', 'battlefield').filter((c) => c.token); assert.equal(f.length, 1); assert.equal(R.power(f[0]), 6);
  main(); put('Planar Void'); const o = put('Opt', 'p', 'hand'); S.discard(o.iid); await T.settle(); assert.equal(o.zone, 'exile');
});
test('popular commanders that did the wrong thing', async () => {
  // Massacre Girl doesn't shrink herself
  main(); const mg = put('Massacre Girl'); S.queueEvent({ type: 'enters', iid: mg.iid, def: mg.def, controller: 'ai' }); const bears = put('Grizzly Bears'); put('Craw Wurm', 'p'); await T.settle(); S.sacrifice(bears.iid); await T.settle(); b(); assert.equal(R.toughness(mg), 4);
  // Nissa: the reveal happens on the second landfall only
  main(); put('Nissa, Resurgent Animist'); lib('Opt', 'Elvish Mystic', 'Hill Giant'); const land = async () => { const f = put('Forest', 'ai', 'hand'); S.toBattlefield(f.iid, 'ai'); await T.settle(); };
  await land(); assert.equal(T.count('ai', 'hand'), 0); await land(); assert.deepEqual(names('ai', 'hand'), ['Elvish Mystic']); await land(); assert.equal(T.count('ai', 'hand'), 1);
  // Y'shtola Rhul: one more end step
  main(); put("Y'shtola Rhul"); put('Grizzly Bears'); G().step = 'end'; S.queueEvent({ type: 'endStep', active: 'ai' }); await T.settle(); assert.ok(G().extraEnd);
  // Koma's Coil by its own name
  main(); put('Koma, Cosmos Serpent'); S.queueEvent({ type: 'upkeep', active: 'ai' }); await T.settle(); assert.ok(names().includes("Koma's Coil"));
  // abilities that work from the graveyard aren't offered in play
  main(); assert.equal(activatedAbilities(put('Reassembling Skeleton')).length, 0); assert.ok(activatedAbilities(put('Reassembling Skeleton', 'ai', 'graveyard')).length);
});
test('more commanders: Emiel, Zack Fair, Mari, Kogla and Yidaro, Yenna, Wilhelt', async () => {
  main('4G'); put('Emiel the Blessed'); await T.settle(); const m = await cast('Elvish Mystic'); assert.equal(m.counters['+1/+1'], 1, 'not a Unicorn');
  main('4G'); put('Emiel the Blessed'); await T.settle(); const u = put('Lonesome Unicorn // Rider in Need'); await T.settle(); assert.equal(u.counters['+1/+1'], 2);
  main('2W'); const z = put('Zack Fair'); S.addCounters(z, '+1/+1', 2); const z0 = z.counters['+1/+1'], g = put('Grizzly Bears'), eq = put('Swiftfoot Boots'); eq.attachedTo = z.iid; await act(z); assert.equal(g.counters['+1/+1'], z0); assert.equal(eq.attachedTo, g.iid);
  const hit = 'you may remove a hit counter from a card that player owns in exile. If you do, draw a card and create two Treasure tokens.';
  main(); lib('Opt'); const mari = put('Mari, the Killing Quill'); assert.deepEqual((await T.resolve(hit, mari, 'ai', { thatPlayer: 'p' })).byHand, []); assert.equal(T.count('ai', 'hand'), 0); put('Hill Giant', 'p', 'exile').counters = { hit: 1 }; await T.resolve(hit, mari, 'ai', { thatPlayer: 'p' }); assert.equal(T.count('ai', 'hand'), 1);
  main(); const k = put('Kogla and Yidaro'); await T.resolve('choose one —\n• It gains trample and haste until end of turn.\n• It fights target creature you don\'t control.', k, 'ai', { modes: [0] }); b(); assert.ok(R.hasKw(k, 'haste'));
  main('4G'); const y = put('Yenna, Redtooth Regent'); await act(y); assert.deepEqual(names(), ['Yenna, Redtooth Regent'], 'not an enchantment');
  main(); lib('Opt'); put('Wilhelt, the Rotcleaver'); S.queueEvent({ type: 'endStep', active: 'ai' }); await T.settle(); assert.ok(names().includes('Wilhelt, the Rotcleaver'), 'the AI keeps its commander');
});
test('Avacyn comes back, and a transformed card uses its other side when it dies', async () => {
  main(); const av = put('Avacyn, Angel of Horror'); S.sacrifice(put('Grizzly Bears').iid); await T.settle(); S.move(av.iid, 'graveyard'); await T.settle();
  G().step = 'end'; S.queueEvent({ type: 'endStep', active: 'ai' }); await T.GM.endStepThings('ai'); await T.settle(); b(); assert.ok(names().includes('Avacyn, Angel of Horror')); assert.ok(names().includes('Grizzly Bears'));
  main('4G'); const th = put('Blightreaper Thallid'), toks = () => S.cardsIn('ai', 'battlefield').filter((c) => c.token).length;
  await act(th); assert.equal(toks(), 1); S.move(th.iid, 'graveyard'); await T.settle(); assert.equal(toks(), 2);
});
test('an "if" at the end of a sentence is checked first', async () => {
  const text = 'destroy all other creatures if its power is exactly 20.';
  main(); const a = put('Amalia Benavides Aguirre'), g = put('Hill Giant', 'p');
  await T.resolve(text, a, 'ai', { it: { iid: a.iid } }); assert.equal(g.zone, 'battlefield');
  S.addCounters(a, '+1/+1', 18); b(); await T.resolve(text, a, 'ai', { it: { iid: a.iid } }); assert.equal(g.zone, 'graveyard');
  main('5G'); const bear = put('Grizzly Bears'); await cast('Burrog Barrage'); b(); assert.equal(R.power(bear), 2); await cast('Burrog Barrage'); b(); assert.equal(R.power(bear), 3);
});
test('Hope of Ghirapur, Satoru, Pippin and Talon Gates', async () => {
  main(); let h = put('Hope of Ghirapur'); await act(h); assert.ok(T.logs().some((l) => /no player was dealt combat damage by it/.test(l)));
  main(); h = put('Hope of Ghirapur'); h.hitPids = { turn: G().turn, pids: ['p'] }; await act(h); assert.ok(T.logs().some((l) => /can't cast noncreature spells/.test(l)));
  main('4G'); lib('Opt', 'Opt', 'Opt'); put('Satoru, the Infiltrator'); await T.settle(); const n = T.count('ai', 'hand'); await cast('Grizzly Bears'); assert.equal(T.count('ai', 'hand'), n, 'a creature you paid for draws nothing');
  main(); const w = put('Wind Drake'), s = put('Serra Angel', 'p'), l = put('Talon Gates of Madara', 'ai', 'hand'); S.toBattlefield(l.iid, 'ai'); await T.settle(); assert.ok(!w.phasedOut && s.phasedOut);
});
test('every kind of clone enters as a copy', async () => {
  const go = async (n) => { main('9U9B'); for (const l of ['Mountain', 'Forest', 'Plains']) for (let i = 0; i < 5; i++) put(l); const theirs = put('Shivan Dragon', 'p'); theirs.enteredTurn = G().turn; const dead = put('Hill Giant', 'p'); S.move(dead.iid, 'graveyard'); put('Baneslayer Angel', 'p', 'exile').counters = { takeover: 1 }; b(); const c = await cast(n); return { c, theirs, name: S.cardName(c) }; };
  let r = await go('Mockingbird'); assert.equal(r.name, 'Shivan Dragon'); assert.match(R.typeLine(r.c), /Bird/);
  r = await go('Malleable Impostor'); assert.equal(r.name, 'Shivan Dragon'); assert.match(R.typeLine(r.c), /Faerie/);
  r = await go("Sakashima's Protege"); assert.equal(r.name, 'Shivan Dragon');
  r = await go('Mocking Doppelganger'); assert.equal(r.name, 'Shivan Dragon'); assert.ok(S.isGoaded(r.theirs) && !S.isGoaded(r.c));
  r = await go('Imposter Mech'); assert.equal(r.name, 'Shivan Dragon'); assert.ok(!R.isCreature(r.c)); r.c.crewedTurn = G().turn; b(); assert.ok(R.isCreature(r.c));
  assert.equal((await go('Activated Sleeper')).name, 'Hill Giant'); assert.equal((await go('The Master, Formed Anew')).name, 'Baneslayer Angel');
  main('2U'); put('Shivan Dragon', 'p'); put('Grizzly Bears', 'p'); assert.equal(S.cardName(await cast('Mockingbird')), 'Grizzly Bears', 'only what the mana allows');
  main('4U'); put('Krenko, Mob Boss'); await cast('Sakashima of a Thousand Faces'); assert.equal(names().filter((n) => n === 'Krenko, Mob Boss').length, 2, 'no legend rule');
});
test('Valley Floodcaller untaps the creatures it pumped', async () => {
  main('4U'); lib('Opt', 'Opt'); const v = put('Valley Floodcaller'), g = put('Grizzly Bears'); v.tapped = g.tapped = true; await cast('Opt'); assert.ok(!v.tapped && g.tapped);
});
test('"One or more other creatures" leaves the card itself out; Narset\'s Reversal', async () => {
  main('4W'); lib('Opt', 'Opt', 'Opt'); await cast('Enduring Innocence'); assert.equal(T.count('ai', 'hand'), 0); await cast('Savannah Lions'); assert.equal(T.count('ai', 'hand'), 1);
  main('', 'p'); lib('Opt', 'Opt', 'Opt'); const o = put('Divination', 'p', 'hand'), nr = put("Narset's Reversal", 'ai', 'hand'); G().stack = { iid: o.iid, by: 'p' };
  await T.resolve("Copy target instant or sorcery spell, then return it to its owner's hand. You may choose new targets for the copy.", nr, 'ai', { stackTarget: o.iid }); assert.equal(T.count('ai', 'hand'), 3); assert.ok(G().stack.bounced);
});
test('"Whenever one or more other Cats / another Elf or Berserker / creature or artifact you control dies"', async () => {
  const die = async (n, x) => { main(); lib('Opt', 'Opt'); const a = put(n), y = put(x); S.move(y.iid, 'graveyard'); await T.settle(); b(); return a; };
  assert.equal(S.cardName(await die('Ajani, Nacatl Pariah', 'Grizzly Bears')), 'Ajani, Nacatl Pariah', 'a Bear is not a Cat');
  assert.equal(S.cardName(await die('Ajani, Nacatl Pariah', 'Savannah Lions')), 'Ajani, Nacatl Avenger');
  await die('Skemfar Avenger', 'Elvish Mystic'); assert.equal(T.count('ai', 'hand'), 1); await die('Skemfar Avenger', 'Grizzly Bears'); assert.equal(T.count('ai', 'hand'), 0);
  assert.equal((await die('Judge Magister Gabranth', 'Sol Ring')).counters['+1/+1'], 1); assert.ok(!(await die('Judge Magister Gabranth', 'Pacifism')).counters['+1/+1']);
});
test('Double Major and Dominaria\'s Judgment', async () => {
  const say = async (n, o = {}) => { const c = put(n, 'ai', 'hand'); return (await T.resolve(T.E.spellText(c), c, 'ai', o)).byHand; };
  main(); const k = put('Krenko, Mob Boss', 'ai', 'hand'); G().stack = { iid: k.iid, by: 'ai' }; assert.deepEqual(await say('Double Major', { stackTarget: k.iid }), []); S.move(k.iid, 'battlefield'); await T.settle(); assert.equal(names().filter((n) => n === 'Krenko, Mob Boss').length, 2);
  main('1W1U'); const g = put('Grizzly Bears'); assert.deepEqual(await say("Dominaria's Judgment"), []); assert.deepEqual(g.eotGrants, ['protection from white', 'protection from blue']);
});
test('The Ur-Dragon and The Ur-Sphinx make other spells cheaper, never themselves', () => {
  for (const [boss, other] of [['The Ur-Dragon', 'Shivan Dragon'], ['The Ur-Sphinx', 'Consecrated Sphinx']]) for (const zone of ['command', 'battlefield']) {
    T.fresh({ active: 'p' }); const u = Object.assign(T.put(boss, 'p', zone), { isCommander: true }), d = T.put(other, 'p', 'hand'), bear = T.put('Grizzly Bears', 'p', 'hand');
    assert.equal(T.ST.costDelta('p', u, zone), 0, `${boss} itself, ${zone}`); assert.equal(T.ST.costDelta('p', d, 'hand'), -1, `${other}, ${zone}`); assert.equal(T.ST.costDelta('p', bear, 'hand'), 0);
  }
});
test('Breaching Dragonstorm: cast what you find, or put that card (never the enchantment) into your hand', async () => {
  const play = async (take, ...top) => {
    T.fresh({ active: 'p' }); for (const n of ['Swamp', ...top.reverse()]) T.put(n, 'p', 'library'); T.put('Hill Giant', 'ai');
    const ch = T.TR.T.choosers.p, was = ch.pickCards; ch.pickCards = async (r) => (r.purpose === 'castFree' && !take ? [] : r.cards.slice(0, 1));
    try { await T.castFree('p', T.put('Breaching Dragonstorm', 'p', 'hand')); } finally { ch.pickCards = was; }
    return ['battlefield', 'hand', 'exile'].map((z) => T.names('p', z).join('+')).join(' | ');
  };
  assert.equal(await play(true, 'Forest', 'Mountain', 'Grizzly Bears'), 'Breaching Dragonstorm+Grizzly Bears |  | Forest+Mountain');
  assert.equal(await play(false, 'Forest', 'Grizzly Bears'), 'Breaching Dragonstorm | Grizzly Bears | Forest', 'you may keep it');
  assert.equal(await play(true, 'Forest', 'Draco'), 'Breaching Dragonstorm | Draco | Forest', 'mana value 16 is too much');
  assert.equal(await play(true, 'Counterspell'), 'Breaching Dragonstorm | Counterspell | ', 'nothing to counter');
  assert.equal(await play(true), 'Breaching Dragonstorm |  | Swamp', 'only lands');
  assert.equal(await play(true, 'Shivan Dragon'), 'Shivan Dragon | Breaching Dragonstorm | ', 'a Dragon sends it back to hand');
});
test('an "if" at the very end belongs to its own sentence only', async () => {
  T.fresh({ active: 'p' }); const f = T.put('Fasting', 'p'), go = () => T.resolve('put a hunger counter on ~. then destroy ~ if it has five or more hunger counters on it', f);
  await go(); assert.equal(T.card(f).counters.hunger, 1); for (let i = 0; i < 3; i++) await go(); assert.equal(T.card(f).zone, 'battlefield'); await go(); assert.deepEqual(T.names('p', 'graveyard'), ['Fasting']);
  T.fresh({ active: 'p', library: 5 }); const r = T.put('Rayne, Academy Chancellor', 'p'), draw = () => T.resolve('draw a card. you may draw an additional card if ~ is enchanted', r);
  await draw(); assert.equal(T.count('p', 'hand'), 1);
  const a = T.put('Pacifism', 'p'); a.attachedTo = r.iid; T.G.s.bfv++; await draw(); assert.equal(T.count('p', 'hand'), 3);
});
