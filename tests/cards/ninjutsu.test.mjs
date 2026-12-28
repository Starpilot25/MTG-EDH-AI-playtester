// Ninjutsu, commander ninjutsu and sneak: from the hand, the command zone and the graveyard, for you and for the AI
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const { S, G, C, E, AI } = T;
T.loadPool();
// pid attacks with these, the named ones are blocked, and it's the declare blockers step
function attack(pid, names, { blocked = [], pod = 1, target } = {}) {
  T.fresh({ active: pid, pod, library: 10 });
  const s = G.s, foe = target || (pid === 'p' ? 'ai' : 'p'), at = names.map((n) => T.put(n, pid));
  s.step = 'combat'; s.combat = { by: pid, attackers: at.map((c) => c.iid), blocks: {}, targets: Object.fromEntries(at.map((c) => [c.iid, foe])), stage: 'damage' };
  at.forEach((c) => { c.attacking = true; c.tapped = true; });
  blocked.forEach((k) => { s.combat.blocks[at[k].iid] = [T.put('Wall of Stone', foe).iid]; });
  s.combat.blocksDone = true;
  return at;
}
const lands = (pid, n = 5) => { for (let i = 0; i < n; i++) { T.put('Island', pid); T.put('Swamp', pid); T.put('Plains', pid); T.put('Mountain', pid); } };
const boss = (n, pid) => Object.assign(T.put(n, pid, 'command'), { isCommander: true });
const nin = (c) => E.zoneAbilities(c).find((x) => x.kind === 'ninjutsu');
const use = (pid, c) => C.useZoneAbility(pid, c.iid, nin(c), T.env(pid));

for (const pid of ['p', 'ai']) test(`commander ninjutsu brings Yuriko in from the command zone (${pid})`, async () => {
  const [a, b] = attack(pid, ['Ornithopter', 'Hill Giant'], { blocked: [1] }); lands(pid);
  const y = boss("Yuriko, the Tiger's Shadow", pid);
  assert.equal(nin(y).mana, '{U}{B}');
  assert.deepEqual(C.unblockedAttackers(pid), [a.iid], 'only the unblocked one');
  assert.equal(await use(pid, y), true); await T.settle();
  const c = T.card(y);
  assert.equal(c.zone, 'battlefield'); assert.ok(c.tapped && c.attacking); assert.equal(T.card(a).zone, 'hand'); assert.equal(T.card(b).zone, 'battlefield');
  assert.ok(G.s.combat.attackers.includes(y.iid)); assert.equal(G.s.combat.targets[y.iid], pid === 'p' ? 'ai' : 'p');
  assert.equal(S.commanderTax(pid, y.iid), 0, 'it was never cast, so no commander tax');
  assert.equal(T.names(pid).filter((n) => /Island|Swamp|Plains|Mountain/.test(n)).length, 20); assert.equal(S.cardsIn(pid, 'battlefield').filter((x) => T.R.isLand(x) && x.tapped).length, 2);
});
test('she comes back for {U}{B} however high her tax is; from your hand works too', async () => {
  attack('p', ['Ornithopter']); lands('p'); const y = boss("Yuriko, the Tiger's Shadow", 'p');
  G.s.players.p.cmdCasts = { [y.iid]: 3 }; y.castCount = 3; assert.equal(nin(y).mana, '{U}{B}');
  attack('p', ['Ornithopter']); lands('p'); const h = Object.assign(T.put("Yuriko, the Tiger's Shadow", 'p', 'hand'), { isCommander: true }); await use('p', h); assert.equal(T.card(h).zone, 'battlefield');
  // plain ninjutsu doesn't work from the command zone
  const i = boss('Higure, the Still Wind', 'p'); assert.equal(nin(i), undefined);
});
test('ninjutsu waits for blocks, and needs an unblocked attacker', async () => {
  attack('p', ['Ornithopter']); lands('p'); const n = T.put('Ninja of the Deep Hours', 'p', 'hand'); G.s.combat.blocksDone = false;
  assert.ok(!(await use('p', n))); assert.equal(T.card(n).zone, 'hand', 'before blocks');
  attack('p', ['Ornithopter'], { blocked: [0] }); lands('p'); const m = T.put('Ninja of the Deep Hours', 'p', 'hand');
  assert.ok(!(await use('p', m))); assert.equal(T.card(m).zone, 'hand', 'everything is blocked');
});
test('in a pod the Ninja attacks the same player', async () => {
  attack('p', ['Ornithopter'], { pod: 3, target: 'ai2' }); lands('p'); const y = boss("Yuriko, the Tiger's Shadow", 'p'); await use('p', y); assert.equal(G.s.combat.targets[y.iid], 'ai2');
  attack('p', ['Ornithopter'], { pod: 3, target: 'ai2' }); lands('p'); G.s.combat.targets = {}; const z = boss("Yuriko, the Tiger's Shadow", 'p'); await use('p', z); assert.ok(G.s.combat.targets[z.iid], 'always attacks somebody');
});
test('Satoru Umezawa gives ninjutsu to every creature card in your hand', async () => {
  attack('p', ['Ornithopter']); lands('p'); T.put('Satoru Umezawa', 'p'); const w = T.put('Craw Wurm', 'p', 'hand');
  assert.equal(nin(w).mana, '{2}{U}{B}'); assert.equal(nin(T.put('Murder', 'p', 'hand')), undefined); assert.equal(nin(T.put('Craw Wurm', 'ai', 'hand')), undefined);
  await use('p', w); await T.settle(); assert.ok(T.card(w).attacking); assert.equal(T.count('p', 'hand'), 3, 'Ornithopter, Murder and the card Satoru found');
});
for (const pid of ['p', 'ai']) test(`sneak: cast for its sneak cost by returning an unblocked attacker (${pid})`, async () => {
  const [a] = attack(pid, ['Ornithopter']); lands(pid); const c = T.put('Oroku Saki, Shredder Rising', pid, 'hand');
  const o = C.castOptions(pid, c).find((x) => x.mode === 'sneak'); assert.ok(o); assert.ok(C.timingOk(pid, c, o), 'castable in the declare blockers step');
  assert.equal(await C.castSpell(pid, c.iid, o, T.env(pid)), true); await T.settle();
  const x = T.card(c); assert.equal(x.zone, 'battlefield'); assert.ok(x.tapped && x.attacking); assert.equal(T.card(a).zone, 'hand'); assert.ok(G.s.combat.attackers.includes(c.iid));
  assert.equal(S.cardsIn(pid, 'battlefield').filter((y) => T.R.isLand(y) && y.tapped).length, 2);
});
test('sneak is only there with an unblocked attacker, after blocks', () => {
  const has = (c) => C.castOptions('p', c).some((o) => o.mode === 'sneak');
  attack('p', ['Ornithopter'], { blocked: [0] }); assert.ok(!has(T.put('Oroku Saki, Shredder Rising', 'p', 'hand')));
  attack('p', ['Ornithopter']); const c = T.put('Oroku Saki, Shredder Rising', 'p', 'hand'); assert.ok(has(c)); G.s.combat.blocksDone = false; assert.ok(!has(c)); G.s.combat = null; assert.ok(!has(c));
});
test('sneak on a sorcery, and "if its sneak cost was paid"', async () => {
  const [a] = attack('p', ['Ornithopter']); lands('p'); const c = T.put('Leonardo, Leader in Blue', 'p', 'hand');
  await C.castSpell('p', c.iid, C.castOptions('p', c).find((x) => x.mode === 'sneak'), T.env('p')); await T.settle();
  assert.equal(T.card(a).zone, 'hand'); assert.equal(T.R.power(T.card(c)), T.R.basePT(T.card(c)).p + 2);
  const [b] = attack('p', ['Ornithopter']); lands('p'); const k = T.put("Karai's Technique", 'p', 'hand'), o = C.castOptions('p', k).find((x) => x.mode === 'sneak');
  T.put('Hill Giant', 'ai'); assert.ok(C.timingOk('p', k, o)); await C.castSpell('p', k.iid, o, T.env('p')); await T.settle(); assert.equal(T.card(b).zone, 'hand'); assert.equal(T.card(k).zone, 'graveyard');
});
test('the AI swaps in Yuriko, but never gives up a win for it', async () => {
  const strike = async (names, life, who = "Yuriko, the Tiger's Shadow") => {
    const at = attack('ai', names); lands('ai'); G.s.players.p.life = life; const y = boss(who, 'ai');
    await AI.asSeat('ai', () => AI.aiInstantWindow(T.GM.hooks, 'ownBlocked')); return [T.card(y).zone, ...at.map((c) => T.card(c).zone)];
  };
  assert.deepEqual(await strike(['Ornithopter'], 40), ['battlefield', 'hand']);
  assert.deepEqual(await strike(['Craw Wurm'], 6), ['command', 'battlefield'], 'the Wurm wins the game');
});
test('a whole AI turn: it holds Yuriko back, attacks, and brings her in', async () => {
  T.fresh({ active: 'ai', library: 20 }); T.put('Changeling Outcast', 'ai'); T.put('Island', 'ai'); T.put('Swamp', 'ai'); T.put('Swamp', 'ai'); const y = boss("Yuriko, the Tiger's Shadow", 'ai');
  T.GM.hooks.askBlocks = async () => {}; const mk = T.logMark(); await T.withTimeout(T.GM.runAiTurn('ai'), 20000);
  assert.equal(T.card(y).zone, 'battlefield', T.logs(mk).join(' / ')); assert.ok(T.logs(mk).some((l) => /comes from the command zone/.test(l)), T.logs(mk).join(' / '));
  assert.ok(T.life('p') < 40);
});
test('every ninjutsu and sneak card works, for you and the AI', async () => {
  const bad = []; let seen = 0;
  for (const c of T.pool) {
    const text = c.oracle_text || (c.card_faces || []).map((f) => f.oracle_text || '').join('\n'), kw = (text.match(/^(Commander ninjutsu|Ninjutsu|Sneak) \{/m) || [])[1]; if (!kw) continue;
    seen++;
    for (const pid of ['p', 'ai']) {
      const [a] = attack(pid, ['Ornithopter']); lands(pid); for (let i = 0; i < 4; i++) T.put('Forest', pid); T.put('Hill Giant', pid === 'p' ? 'ai' : 'p'); T.put('Grizzly Bears', pid, 'graveyard');
      const x = T.put(c.name, pid, 'hand');
      if (kw === 'Sneak') { const o = C.castOptions(pid, x).find((q) => q.mode === 'sneak'); if (o) await T.withTimeout(C.castSpell(pid, x.iid, o, T.env(pid))).catch((e) => bad.push(`${c.name}: ${e.message}`)); } else await use(pid, x);
      await T.settle(); const y = T.card(x), creature = /Creature|Planeswalker/.test((c.type_line || '').split('//')[0]);
      if ((T.card(a).zone !== 'hand' && !/discard/i.test(text)) || (creature && !(y.zone === 'battlefield' && y.tapped && y.attacking))) bad.push(`${c.name} (${pid}): ${y.zone}, attacker in ${T.card(a).zone}`);
    }
  }
  assert.deepEqual(bad, []); assert.ok(seen > 60, String(seen));
});
test('Kaito, Bane of Nightmares is a 3/4 hexproof Ninja on your turn only, while he has loyalty', () => {
  for (const [active, on] of [['p', true], ['ai', false]]) { T.fresh({ active }); const k = T.put('Kaito, Bane of Nightmares', 'p'); assert.deepEqual([T.R.isCreature(k), T.R.hasKw(k, 'hexproof'), T.R.hasSubtype(k, 'Ninja')], [on, on, on]); if (on) assert.deepEqual([T.R.power(k), T.R.toughness(k)], [3, 4]); assert.ok(T.R.isType(k, 'Planeswalker')); }
});
for (const pid of ['p', 'ai']) test(`Ninja Teen at level 3: creature cards in your graveyard have sneak (${pid})`, async () => {
  const sneak = (c) => C.castOptions(pid, c).find((o) => o.mode === 'sneak');
  const [a] = attack(pid, ['Ornithopter']); lands(pid); const n = T.put('Ninja Teen', pid), w = T.put('Craw Wurm', pid, 'graveyard'), m = T.put('Murder', pid, 'graveyard');
  assert.equal(sneak(w), undefined, 'level 1');
  n.classLevel = 3; n.level = 3; G.s.bfv++;
  const o = sneak(w); assert.ok(o, 'level 3'); assert.equal(o.cost, '{3}{B}'); assert.equal(sneak(m), undefined, 'creature cards only');
  assert.equal(await C.castSpell(pid, w.iid, o, T.env(pid)), true); await T.settle();
  assert.ok(T.card(w).zone === 'battlefield' && T.card(w).tapped && T.card(w).attacking); assert.equal(T.card(a).zone, 'hand');
});
