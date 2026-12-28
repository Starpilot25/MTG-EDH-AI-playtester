// The AI's combat brain: how dangerous each permanent is, a combat simulator (first strike,
// double strike, deathtouch, trample, indestructible, infect), a blocking planner that works for
// either player (the AI uses it to block, and to predict how you'll block its attacks), and an
// attack planner that weighs damage, trades, lethal and the counter-attack.
import { DB } from './data.js';
import {
  isCreature, isType, isLand, oracle, hasKw, power, toughness, canBlock, canAttack, mustAttack, manaAbility, kwNum, cardValue,
  mustBeBlockedNow,
} from './rules.js';
import { G, card, cardsIn, opp, casualAI, readCache, cacheTwin, idea, fixedCopy } from './state.js';
import { opponents, isAI, multiplayer } from './state.js';
import { minBlockers, maxBlockers, drawnTo, blockCapacity, lures } from './blockrules.js';

// ------------------------------------------------------------ how dangerous is it?
export function threat(c) {
  if (!c) return 0;
  // memoised while the AI plans (nothing changes in between)
  const twin = readCache.on ? cacheTwin(c) : null;
  if (twin && !c.damage === !twin.damage) {
    let m = readCache.threat;
    if (!m) m = readCache.threat = new WeakMap();
    const hit = m.get(twin);
    if (hit !== undefined) return hit;
    const v = threatRaw(c);
    m.set(twin, v);
    return v;
  }
  return threatRaw(c);
}
function threatRaw(c) {
  const o = oracle(c);
  let t = 0;
  if (isCreature(c)) {
    const p = Math.max(0, power(c));
    t += p * 1.4 + Math.max(0, toughness(c)) * 0.4;
    if (evasive(c)) t += p * 0.6 + 1;
    if (hasKw(c, 'trample')) t += p * 0.2;
    if (hasKw(c, 'double strike')) t += p;
    else if (hasKw(c, 'first strike')) t += 0.8;
    if (hasKw(c, 'lifelink')) t += p * 0.3;
    if (hasKw(c, 'deathtouch')) t += 2;
    if (hasKw(c, 'infect')) t += p * 1.8;
    if (kwNum(c, 'Toxic')) t += kwNum(c, 'Toxic') * 1.2;
    if (hasKw(c, 'indestructible')) t += 2;
    if (hasKw(c, 'hexproof') || hasKw(c, 'shroud')) t += 1;
    if (hasKw(c, 'vigilance')) t += 0.5;
    if (kwNum(c, 'Annihilator')) t += kwNum(c, 'Annihilator') * 3;
  }
  if (isType(c, 'Planeswalker')) t += 4 + ((c.counters || {}).loyalty || 0) * 0.8;
  if (isType(c, 'Battle')) t += 1;
  if (c.isCommander) {
    t += 4;
    // the most commander damage it has dealt to any opponent
    const dmg = G.s ? Math.max(0, ...opponents(c.controller || c.owner).map((foe) => (G.s.players[foe] ? G.s.players[foe].cmdDmg[c.iid] || 0 : 0))) : 0;
    if (isCreature(c) && dmg + power(c) >= 21) t += 8;
    else if (dmg >= 10) t += 3;
  }
  // engines: triggered abilities, anthems, activated abilities, mana
  t += (o.match(/(?:^|\n)(?:[A-Z][\w' ]+ — )?(?:Whenever|At the beginning)/g) || []).length * 1.5;
  if (/creatures you control get \+|other [a-z ]*creatures you control get \+|creatures you control have/i.test(o)) t += 3;
  if (/(?:^|\n)[^:\n]*: (?!Add\b)/.test(o) && !isType(c, 'Planeswalker')) t += 1;
  if (/(?:spells|abilities) your opponents cast cost|can't cast|can't attack you|doesn't untap/i.test(o)) t += 2;
  t += engineValue(c, o);
  {
    const ma = manaAbility({ ...c, tapped: false, sick: false });
    if (ma) t += isLand(c) ? 0 : 1 + (ma.amount >= 2 && !ma.sac ? 2 : 0); // fast mana (Sol Ring, Grim Monolith)
  }
  if (isLand(c) && !isCreature(c)) t = Math.min(t, 1) + 0.3;
  t += ((DB[c.def] && DB[c.def].cmc) || 0) * 0.3;
  if (c.token && !isCreature(c)) t *= 0.5;
  return t;
}

// What a permanent's rules text does for its controller over time, beyond its body: card-draw engines, token and
// Treasure makers, doublers, drain, cost reducers, Equipment and Auras, win conditions. Read off the oracle text.
export function engineValue(c, o) {
  const repeat = /(?:^|\n)(?:[A-Z][\w' ]+ — )?(?:Whenever|At the beginning)[^\n]*|(?:^|\n)[^\n:]*\{T\}[^\n:]*:[^\n]*/g;
  const lines = (o.match(repeat) || []).join('\n').replace(/(?:an opponent|a player|that player|each player|target player|the player) draws? (?:a|an|their|\w+) (?:\w+ )?cards?/gi, '');
  const ongoing = o.split('\n').filter((l) => !/^When (?!ever)/.test(l)).join('\n'); // not one-shot "When ~ enters" text
  let v = 0;
  // card advantage engines: Rhystic Study, Phyrexian Arena, Esper Sentinel, Necropotence, Mystic Remora
  if (/\bdraws? (?:a|an additional|one|two|three|\w+) cards?|draw cards? equal|put (?:it|that card|those cards) into your hand/i.test(lines) || /^Skip your draw step/im.test(o)) v += 4;
  // token / Treasure makers (Smothering Tithe, Young Pyromancer, Monastery Mentor)
  if (/\bcreates? (?:a|an|one|two|three|x|\w+) [^.\n]*?tokens?/i.test(lines)) v += 2.5;
  // drain on a trigger (Blood Artist, Guttersnipe)
  if (/\b(?:each opponent|target opponent|that player|target player) loses \w+ life|deals \w+ damage to each opponent/i.test(lines)) v += 2;
  // doublers and amplifiers (Doubling Season, Anointed Procession, Panharmonicon)
  if (/twice that many|that many plus one|triggers an additional time|double the (?:number|amount|damage)|deals double|that much damage plus/i.test(o)) v += 5;
  // cost reducers
  if (/(?:spells|abilities)[^.]* you cast cost \{\d\} less|costs? \{\d\} less to cast|cost \{\d\} less to activate/i.test(o) && !/your opponents cast/i.test(o)) v += 2.5;
  // extra turns, extra combats, alternate wins
  if (/extra turn|additional combat phase/i.test(ongoing)) v += 5;
  if (/you win the game|(?:that player|each opponent|target player) loses the game/i.test(ongoing)) v += 6;
  // Equipment and Auras that pump: what they add to whatever wears them
  const eq = o.match(/(?:Equipped|Enchanted) creature gets \+(\d+)\/\+(\d+)/i);
  if (eq) v += (+eq[1] * 1.2 + +eq[2] * 0.4) * (c.attachedTo ? 0.5 : 1); // when attached, the creature's own threat already counts the bonus
  if (/(?:Equipped|Enchanted) creature has [^.]*(?:protection|hexproof|indestructible|double strike|flying|trample)/i.test(o)) v += 1.5;
  return v;
}

export function evasive(c) {
  const o = oracle(c);
  return hasKw(c, 'flying') || hasKw(c, 'shadow') || hasKw(c, 'horsemanship') || hasKw(c, 'fear') || hasKw(c, 'intimidate') ||
    /can't be blocked(?!\s+by creatures with power| as long as)/i.test(o) || hasKw(c, 'menace') ||
    // landwalk: unblockable while the defender has that land
    Object.entries({ islandwalk: 'Island', swampwalk: 'Swamp', forestwalk: 'Forest', mountainwalk: 'Mountain', plainswalk: 'Plains' }).some(([kw, land]) =>
      hasKw(c, kw) && G.s && opponents(c.controller).flatMap((o) => G.s.players[o].zones.battlefield).some((i) => G.s.cards[i] && new RegExp(land).test(DB[G.s.cards[i].def].typeLine || '')));
}

// ------------------------------------------------------------ combat simulator
/**
 * Simulate one attacker against its blockers.
 * mods: {iid: {p, t, indestructible, firstStrike, deathtouch}} temporary changes (pump spells)
 * Returns {aDies, dead:[blocker iids], through: damage to the player, lifelink}
 */
// what a creature brings to a fight, worked out once per plan
const bring = (x) => {
  if (!readCache.on) return { p: power(x), t: toughness(x), kw: {} };
  const m = readCache.fighters || (readCache.fighters = new WeakMap());
  let v = m.get(x);
  if (!v) m.set(x, (v = { p: power(x), t: toughness(x), kw: {} }));
  return v;
};
export function fight(a, blockers, mods = {}) {
  const md = (x) => mods[x.iid] || {}, who = new Map();
  const of = (x) => { let v = who.get(x); if (!v) who.set(x, (v = bring(x))); return v; };
  const P = (x) => Math.max(0, of(x).p + (md(x).p || 0));
  const Tg = (x) => of(x).t + (md(x).t || 0);
  const kw = (x, k) => (of(x).kw[k] ?? (of(x).kw[k] = hasKw(x, k))) || (k === 'indestructible' && md(x).indestructible) || (k === 'first strike' && md(x).firstStrike) || (k === 'deathtouch' && md(x).deathtouch);
  const fs = (x) => kw(x, 'first strike') || kw(x, 'double strike');
  const ds = (x) => kw(x, 'double strike');
  const state = new Map();
  for (const x of [a, ...blockers]) state.set(x.iid, { dmg: x.damage || 0, dt: false, minus: 0 });
  const dead = (x) => {
    const st = state.get(x.iid);
    if (Tg(x) - st.minus <= 0) return true;
    if (kw(x, 'indestructible')) return false;
    return st.dmg >= Tg(x) - st.minus || st.dt;
  };
  const hit = (src, tgt, n) => {
    if (n <= 0) return;
    const st = state.get(tgt.iid);
    if (kw(src, 'infect') || kw(src, 'wither')) st.minus += n;
    else st.dmg += n;
    if (kw(src, 'deathtouch')) st.dt = true;
  };
  let through = 0;
  let lifelink = 0;
  const anyFirst = [a, ...blockers].some(fs);
  for (const step of anyFirst ? ['first', 'regular'] : ['regular']) {
    const deals = (x) => (step === 'first' ? fs(x) : !fs(x) || ds(x));
    const pending = [];
    if (!dead(a) && deals(a)) {
      let left = P(a);
      const alive = blockers.filter((b) => !dead(b));
      if (!blockers.length) through += left;
      else {
        alive.forEach((b, k) => {
          if (left <= 0) return;
          const st = state.get(b.iid);
          const lethal = kw(a, 'deathtouch') ? 1 : Math.max(0, Tg(b) - st.minus - st.dmg);
          const give = k === alive.length - 1 && !kw(a, 'trample') ? left : Math.min(left, lethal);
          pending.push([a, b, give]);
          left -= give;
        });
        if (left > 0 && (kw(a, 'trample') || !alive.length)) {
          if (kw(a, 'trample')) through += left;
        }
      }
      if (kw(a, 'lifelink')) lifelink += P(a);
    }
    for (const b of blockers) if (!dead(b) && deals(b)) pending.push([b, a, P(b)]);
    for (const [src, tgt, n] of pending) hit(src, tgt, n);
  }
  return { aDies: dead(a), dead: blockers.filter(dead).map((b) => b.iid), through, lifelink };
}

// ------------------------------------------------------------ blocking
// How much a point of damage matters to a player at this life total.
export function lifeWeight(life) {
  return 0.35 + 12 / Math.max(1, life);
}

/**
 * Choose blocks for `defender` against `attackerIds`.
 * opts.untapAll: pretend the defender's creatures are untapped (for predicting next turn)
 * Returns {blockerIid: ...} as {attackerIid: [blockerIids]}
 */
export function planBlocks(defender, attackerIds, opts = {}) {
  const s = G.s;
  const pl = s.players[defender];
  // judge attackers as attacking ("attacking creatures you control have deathtouch", Ohran Frostfang & co.)
  const atk = attackerIds.map((i) => (typeof i === 'string' ? card(i) : i)).filter(Boolean).map((a) => (a.attacking ? a : fixedCopy(a, 'attacking', { attacking: true })));
  const targets = (s.combat && s.combat.targets) || opts.targets || {};
  const atMe = (a) => !targets[a.iid] || targets[a.iid] === defender;
  let pool = cardsIn(defender, 'battlefield').filter((c) => isCreature(c) && !c.pacifiedBy);
  if (opts.untapAll) pool = pool.map((c) => fixedCopy(c, 'untapped', { tapped: false }));
  pool = pool.filter((c) => !c.tapped);
  if (opts.exclude) pool = pool.filter((c) => !opts.exclude.includes(c.iid));
  const ok = (b, a) => canBlock(b, a) || (opts.untapAll && canBlock({ ...b, tapped: false }, a));
  const blocks = {};
  const used = new Set();
  const w = lifeWeight(pl.life);
  const incoming = atk.filter(atMe).reduce((n, a) => n + Math.max(0, power(a)), 0);
  const pressure = incoming >= pl.life * 0.5 ? 1.6 : 1;
  // provoked creatures must block their provoker
  for (const b of pool) {
    const a = b.provokedBy && atk.find((x) => x.iid === b.provokedBy);
    if (a && ok(b, a)) {
      blocks[a.iid] = [...(blocks[a.iid] || []), b.iid];
      used.add(b.iid);
    }
  }
  // Lure and friends: everything that can block that attacker does
  const told = pool.some((b) => b.mustBlockTurn === s.turn);
  for (const a of atk) if (told || /able to block/.test(oracle(a)) || lures(a)) for (const b of pool) {
    if (!drawnTo(b, a) || !ok(b, a) || (blocks[a.iid] || []).includes(b.iid) || Object.values(blocks).filter((v) => v.includes(b.iid)).length >= blockCapacity(b)) continue;
    blocks[a.iid] = [...(blocks[a.iid] || []), b.iid];
    used.add(b.iid);
  }
  // Berserker's Frenzy: creatures that must block this turn (and, if the caster chose, which attacker)
  for (const b of pool) {
    if (used.has(b.iid) || b.mustBlockTurn !== s.turn) continue;
    const a = (b.forcedBlockOn && atk.find((x) => x.iid === b.forcedBlockOn && ok(b, x))) || atk.find((x) => ok(b, x));
    if (!a) continue;
    blocks[a.iid] = [...(blocks[a.iid] || []), b.iid];
    used.add(b.iid);
  }
  // Anzrag / Neyith: an attacker that "must be blocked if able" gets the cheapest blocker that can
  for (const a of atk) {
    if (!(a.mustBeBlockedTurn === s.turn || mustBeBlockedNow(a)) || (blocks[a.iid] || []).length) continue;
    const b = pool.filter((x) => !used.has(x.iid) && ok(x, a)).sort((x, y) => cardValue(x) - cardValue(y))[0];
    if (!b) continue;
    blocks[a.iid] = [b.iid];
    used.add(b.iid);
  }
  const order = [...atk].sort((x, y) => threat(y) - threat(x));
  const dmgCost = (a, through) => {
    if (!atMe(a)) return through * 0.3; // hitting a planeswalker/battle
    if (hasKw(a, 'infect')) return through * w * 3;
    let v = through * w * pressure;
    if (a.isCommander && (pl.cmdDmg[a.iid] || 0) + through >= 21) v += 100;
    return v;
  };
  for (const a of order) {
    if (blocks[a.iid]) continue;
    const cands = pool.filter((b) => !used.has(b.iid) && ok(b, a)).sort((x, y) => threat(x) - threat(y));
    if (!cands.length) continue;
    const need = minBlockers(a), needTwo = need > 1, one = maxBlockers(a) === 1;
    const options = [], open = dmgCost(a, fight(a, []).through);
    const evalOpt = (bl) => {
      const r = fight(a, bl);
      let v = open - dmgCost(a, r.through);
      if (r.aDies) v += threat(a) + 1;
      for (const d of r.dead) v -= threat(pool.find((b) => b.iid === d)) + 0.5;
      return { bl, v, chump: !r.aDies && r.dead.length === bl.length };
    };
    if (!needTwo) for (const b of cands.slice(0, 8)) options.push(evalOpt([b]));
    const top = cands.slice(0, 5);
    if (need > 2) { if (cands.length >= need) options.push(evalOpt(cands.slice(0, need))); }
    else if (!one) for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) options.push(evalOpt([top[i], top[j]]));
    options.sort((x, y) => y.v - x.v);
    const best = options[0];
    if (best && best.v > 0.5 && !best.chump) {
      blocks[a.iid] = best.bl.map((b) => b.iid);
      best.bl.forEach((b) => used.add(b.iid));
    }
  }
  // still dying? chump-block the biggest hits
  // damage that gets through, kept per attacker so a chump block only re-checks that attacker (hundreds of tokens: no n² fights)
  const thr = new Map();
  const thrOf = (a) => fight(a, (blocks[a.iid] || []).map((i) => pool.find((b) => b.iid === i) || card(i))).through;
  let thrTotal = null;
  const through = () => {
    if (thrTotal === null) { thrTotal = 0; for (const a of order) if (atMe(a)) { const t = thrOf(a); thr.set(a.iid, t); thrTotal += t; } }
    return thrTotal;
  };
  const rethrough = (a) => { if (thrTotal === null || !atMe(a)) return; const t = thrOf(a); thrTotal += t - (thr.get(a.iid) || 0); thr.set(a.iid, t); };
  const poisonIn = () => order.filter((a) => atMe(a) && hasKw(a, 'infect') && !(blocks[a.iid] || []).length).reduce((n, a) => n + Math.max(0, power(a)), 0) +
    order.filter((a) => atMe(a) && kwNum(a, 'Toxic') && !(blocks[a.iid] || []).length).reduce((n, a) => n + kwNum(a, 'Toxic'), 0);
  const cmdLethal = (a) => a.isCommander && atMe(a) && !(blocks[a.iid] || []).length && (pl.cmdDmg[a.iid] || 0) + power(a) >= 21;
  for (const a of order) {
    if (opts.noChump) break;
    const dying = through() >= pl.life || pl.poison + poisonIn() >= 10 || cmdLethal(a);
    if (!dying) break;
    if ((blocks[a.iid] || []).length || !atMe(a)) continue;
    const need = minBlockers(a);
    const cands = pool.filter((b) => !used.has(b.iid) && ok(b, a)).sort((x, y) => threat(x) - threat(y));
    const take = cands.slice(0, need);
    if (take.length < need) continue;
    blocks[a.iid] = take.map((b) => b.iid);
    take.forEach((b) => used.add(b.iid));
    rethrough(a);
  }
  return blocks;
}

// ------------------------------------------------------------ attacking
// what a hit is worth beyond its damage: "whenever ~ deals combat damage to a player", "whenever ~ attacks", the Swords it wears, lifelink
const TRIG = new Map();
const trigsIn = (t) => { let v = TRIG.get(t); if (!v) TRIG.set(t, (v = { hit: /deals combat damage to (?:a player|an opponent|one of your opponents)|combat damage to a player/i.test(t), swing: /Whenever (?:~|this creature|[A-Z][^.\n]*?|equipped creature|enchanted creature) attacks/.test(t) })); return v; };
function hitWorth(a, r, me) {
  let v = 0;
  const texts = [oracle(a), ...Object.values(G.s.cards).filter((x) => x.zone === 'battlefield' && x.attachedTo === a.iid).map((x) => oracle(x))];
  for (const t of texts) { const q = trigsIn(t); if (q.hit && r.through) v += 2.5; if (q.swing) v += 1.2; }
  if (r.through && hasKw(a, 'lifelink')) v += r.through * lifeWeight(me.life) * 0.7;
  return v;
}
// Score an attack: damage and trades now, minus what the counter-attack costs.
export function scoreAttack(attacker, ids, def = opp(attacker)) {
  const s = G.s;
  const dpl = s.players[def];
  const me = s.players[attacker];
  const atk = ids.map(card).filter(Boolean).map((a) => (a.attacking ? a : fixedCopy(a, 'attacking', { attacking: true })));
  if (!atk.length) return { score: -crackBack(attacker, []) * lifeWeight(me.life) * 0.3, lethal: false };
  const blocks = planBlocks(def, ids, { targets: Object.fromEntries(ids.map((i) => [i, def])) });
  let score = 0;
  let dmg = 0;
  let poison = 0;
  let cmdHit = false;
  for (const a of atk) {
    const bl = (blocks[a.iid] || []).map(card).filter(Boolean);
    const r = fight(a, bl);
    dmg += hasKw(a, 'infect') ? 0 : r.through;
    if (hasKw(a, 'infect')) poison += r.through;
    if (r.through && kwNum(a, 'Toxic')) poison += kwNum(a, 'Toxic');
    if (a.isCommander && r.through && (dpl.cmdDmg[a.iid] || 0) + r.through >= 21) cmdHit = true;
    if (r.aDies) score -= (threat(a) + 1);
    for (const d of r.dead) score += threat(card(d)) + 0.5;
    if (r.through && a.isCommander) score += r.through * 0.3;
    if (idea(attacker, 'hits')) score += hitWorth(a, r, me);
  }
  const lethal = dmg >= dpl.life || dpl.poison + poison >= 10 || cmdHit;
  if (lethal) return { score: 1000 + dmg, lethal: true, blocks };
  score += dmg * lifeWeight(dpl.life - dmg) + poison * 1.2;
  const back = crackBack(attacker, atk.filter((a) => !hasKw(a, 'vigilance')).map((a) => a.iid));
  if (back >= me.life) score -= 500;
  else score -= back * lifeWeight(me.life) * 0.35;
  return { score, lethal: false, blocks, dmg };
}

// How much damage the opponent could swing back with next turn if `tappedIds` stay tapped. In a pod each
// opponent picks someone to attack, so the strongest swing counts fully and the rest in part.
export function crackBack(pid, tappedIds) {
  if (multiplayer()) {
    const per = opponents(pid).map((o) => crackBackFrom(pid, o, tappedIds)).sort((a, b) => b - a);
    return (per[0] || 0) + per.slice(1).reduce((a, b) => a + b, 0) * 0.35;
  }
  return crackBackFrom(pid, opp(pid), tappedIds);
}
function crackBackFrom(pid, foe, tappedIds) {
  const theirs = cardsIn(foe, 'battlefield').filter((c) => isCreature(c) && !c.pacifiedBy && !hasKw(c, 'defender')).map((c) => fixedCopy(c, 'attacking', { attacking: true }));
  if (!theirs.length) return 0;
  const home = cardsIn(pid, 'battlefield').filter((c) => isCreature(c) && !tappedIds.includes(c.iid) && !c.pacifiedBy);
  const blocks = planBlocks(pid, theirs.map((c) => fixedCopy(c, 'swinging', { tapped: false, sick: false })), { exclude: tappedIds, noChump: true, untapAll: true });
  let dmg = 0;
  for (const a of theirs) {
    const bl = (blocks[a.iid] || []).map((i) => home.find((h) => h.iid === i)).filter(Boolean);
    dmg += fight(a, bl).through;
  }
  return dmg;
}

// Choose attackers: start from everything that can attack, drop the worst until no drop helps;
// also build up from nothing, and keep the better plan.
export function planAttack(pid, def = opp(pid)) {
  const mine = cardsIn(pid, 'battlefield').filter((c) => canAttack(c) && !c.pacifiedBy && Math.max(0, power(c)) + kwNum(c, 'Annihilator') > 0 || (canAttack(c) && mustAttack(c)));
  const forced = mine.filter(mustAttack).map((c) => c.iid);
  const all = mine.map((c) => c.iid);
  if (!all.length) return [];
  const score = (ids) => scoreAttack(pid, ids, def).score;
  // identical creatures (a pile of tokens) are interchangeable: only try one of each kind per step
  const hosts = new Set(Object.values(G.s.cards).filter((a) => a.attachedTo && a.zone === 'battlefield').map((a) => a.attachedTo));
  const kindOf = (i) => {
    const c = card(i);
    return [c.def, power(c), toughness(c), c.isCommander ? i : '', JSON.stringify(c.counters || {}), (c.grants || []).join(','), (c.eotGrants || []).join(','), c.attachedTo || '',
      hosts.has(i) ? i : ''].join('|');
  };
  const kinds = {};
  for (const i of all) kinds[i] = kindOf(i);
  // moves take 1, half or all of one kind at a time, so a pile of 40 tokens doesn't mean 40 steps
  const sizes = (n) => [...new Set([1, Math.ceil(n / 2), n])].filter((k) => k >= 1 && k <= n);
  const groupIn = (ids, skip) => {
    const g = {};
    for (const i of ids) {
      if (skip && skip(i)) continue;
      (g[kinds[i]] = g[kinds[i]] || []).push(i);
    }
    return Object.values(g);
  };
  // top-down
  let down = [...all];
  const allIn = scoreAttack(pid, down, def);
  let best = allIn.score;
  // everything swinging is lethal (a board of a few hundred Scute Swarms): no need to search for a better plan
  const lethalNow = allIn.lethal;
  for (let guard = 0; !lethalNow && guard < all.length; guard++) {
    let move = null;
    for (const grp of groupIn(down, (x) => forced.includes(x))) {
      for (const k of sizes(grp.length)) {
        const drop = new Set(grp.slice(0, k));
        const cand = down.filter((x) => !drop.has(x));
        const v = score(cand);
        if (v > best + 0.01) {
          best = v;
          move = cand;
        }
      }
    }
    if (!move) break;
    down = move;
  }
  // bottom-up
  let up = [...forced];
  let bestUp = lethalNow ? -Infinity : score(up);
  for (let guard = 0; !lethalNow && guard < all.length; guard++) {
    let move = null;
    for (const grp of groupIn(all, (x) => up.includes(x))) {
      for (const k of sizes(grp.length)) {
        const cand = [...up, ...grp.slice(0, k)];
        const v = score(cand);
        if (v > bestUp + 0.01) {
          bestUp = v;
          move = cand;
        }
      }
    }
    if (!move) break;
    up = move;
  }
  let chosen = bestUp > best ? up : down;
  // Casual AI: no all-in swings. Unless the attack is lethal, keep enough creatures home to block
  // (the best blockers stay back), the way a friendly pod plays.
  // (with nothing much coming back, there is nobody to stay home for)
  const calm = idea(pid, 'attack') && chosen.length && crackBack(pid, chosen.filter((i) => !hasKw(card(i), 'vigilance'))) <= G.s.players[pid].life * 0.15;
  if (casualAI() && isAI(pid) && chosen.length && !calm && !scoreAttack(pid, chosen, def).lethal) {
    // the biggest board among the opponents decides how many stay home (in 1v1, the opponent's)
    const foes = opponents(pid).map((o) => cardsIn(o, 'battlefield').filter((c) => isCreature(c) && !hasKw(c, 'defender'))).sort((a, b) => b.length - a.length)[0] || [];
    const keep = Math.min(Math.ceil(foes.length / 2), Math.max(0, mine.length - 1));
    const home = mine.filter((c) => !chosen.includes(c.iid) && !hasKw(c, 'vigilance')).length;
    let need = keep - home;
    if (need > 0) {
      const byBlock = chosen.map(card).filter((c) => !forced.includes(c.iid) && !hasKw(c, 'vigilance')).sort((a, b) => toughness(b) + power(b) / 2 - (toughness(a) + power(a) / 2));
      for (const c of byBlock) {
        if (need <= 0) break;
        chosen = chosen.filter((i) => i !== c.iid);
        need--;
      }
    }
  }
  // temporary creatures (dash, blitz, unearth, decayed) attack anyway — they're leaving
  for (const c of mine) if ((c.endOfTurn || hasKw(c, 'decayed')) && !chosen.includes(c.iid)) chosen.push(c.iid);
  return chosen;
}

// How a pump spell changes a fight: "+3/+3", "gains indestructible", "first strike", "deathtouch".
export function pumpOf(text) {
  const t = String(text || '').toLowerCase();
  if (!/target creature/.test(t) || !/until end of turn/.test(t)) return null;
  const m = t.match(/target creature(?: you control)? gets \+(\d+)\/\+(\d+)/);
  const out = { p: m ? +m[1] : 0, t: m ? +m[2] : 0 };
  if (/gains? [^.]*indestructible/.test(t)) out.indestructible = true;
  if (/gains? [^.]*(first strike|double strike)/.test(t)) out.firstStrike = true;
  if (/gains? [^.]*deathtouch/.test(t)) out.deathtouch = true;
  if (!out.p && !out.t && !out.indestructible && !out.firstStrike && !out.deathtouch) return null;
  return out;
}
