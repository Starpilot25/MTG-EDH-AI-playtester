// Heuristic AI opponent. It plays lands, casts what it can afford (using every way the card can be
// cast: kicker, flashback, adventures, commander from the command zone…), uses abilities, attacks
// and blocks. All casting goes through cast.js, the same pipeline the player uses.
import { DB } from './data.js';
import {
  hasSubtype, isLand, isCreature, isType, oracle, hasKw, power, toughness, cardValue, manaAbility, payCost, payCostKeep,
  parseCost, canAttack, canBlock, isPermanentCard, mustAttack, totalMana, tapSick,
} from './rules.js';
import {
  G, card, cardsIn, zoneOf, move, log, nameTag, libTop, opp, cardName, checkLoss, discard as discardCard, restoreInPlace, eventQueue, entersTapped,
 toBattlefield, casualAI, withReadCache, readCache, handControl, idea, freshRead } from './state.js';
import {
  spellFilterOk, hostileAura, analyze, etbText, spellText, costOf, legalTargets, activatedAbilities, usedUp, aiHelpers, knownEffect, zoneAbilities, understood, matchesFilter,
  Cancelled, _wardCost, _wardPayableNow, activationConds, activationTiming, evalCond,
  aimedX, counterAims, counterIf, modeValue,
} from './effects.js';
import { fire, settle, unstick, T as TRG } from './triggers.js';
import { entryPayable } from './asenters.js';
import { maxHandSize } from './statics.js';
import { threat, planBlocks, planAttack, scoreAttack, fight, pumpOf, evasive, lifeWeight, engineValue, crackBack } from './aicombat.js';
import {
  manaSources, castOptions, castSpell as castThrough, effectiveCost, landOptions, playLand as playLandThrough, landsAllowed,
  activateAbility, useZoneAbility, turnFaceUp, companionToHand, applyPayment, timingOk, loyaltyUsesLeft, topAccess, gyLandsOk, landsFrom, linkedOk, reducedAbilityCost, freeFirstEquip,
  unblockedAttackers, xPays, castFree as castFreeThrough, payOtherCost, altPayable,
} from './cast.js';
import { castBan } from './bans.js';
import { seats, opponents, isAI, multiplayer, inGame, seatName, seatHooks } from './state.js';
import { nextSeat } from './state.js';

// The seat the AI is currently thinking for. In 1v1 that's always 'ai'; in a pod each AI seat runs through
// asSeat(), which also sets P, the opponent this seat is focused on (its biggest threat).
let AI = 'ai';
let P = 'p';
const FOES = () => opponents(AI); // everyone this seat plays against
export function currentSeat() {
  return AI;
}
// Run fn as `pid` (sync or async). Seats nest: a response window for one AI inside another AI's turn
// puts the outer seat back when it's done.
export function asSeat(pid, fn) {
  if (!seatHooks.focus) seatHooks.focus = (k) => asSeat(k, () => P); // registered on first use (the modules load in a cycle)
  const was = [AI, P];
  AI = pid;
  P = focusOf(pid);
  let r;
  try {
    r = fn();
  } catch (e) {
    [AI, P] = was;
    throw e;
  }
  if (r && typeof r.then === 'function') return r.finally(() => ([AI, P] = was));
  [AI, P] = was;
  return r;
}

// ------------------------------------------------------------ threat assessment (pods)
// Who is the biggest danger to this seat? Board strength, how close they are to winning, what they've done to
// us lately, and whether they're an easy kill. In 1v1 there's only one opponent.
export function threatOf(pid, foe) {
  const s = G.s;
  const pl = s.players[foe];
  let v = threatLevel(foe);
  v += cardsIn(foe, 'hand').length * 0.4;
  v += cardsIn(foe, 'battlefield').filter(isLand).length * 0.3;
  // close to winning: lots of commander damage dealt out, infect, a dominant life total
  v += Math.max(0, pl.life - 30) * 0.15;
  if (s.monarch === foe) v += 3;
  if (s.initiative === foe) v += 2;
  // grudges: damage they've dealt to us
  v += (((s.grudge || {})[pid] || {})[foe] || 0) * 0.35;
  // our commander damage on them / poison: they're closer to dying, which makes them a good target too
  const cmd = Math.max(0, ...cardsIn(pid, 'battlefield').filter((c) => c.isCommander).map((c) => pl.cmdDmg[c.iid] || 0));
  v += cmd * 0.25 + pl.poison * 0.6;
  if (pl.life <= 10) v += (11 - pl.life) * (idea(pid, 'politics') ? 0.2 : 0.6);
  // table politics: whoever is running away with the game is everyone's problem
  if (idea(pid, 'politics') && multiplayer()) v += Math.max(0, lead(pid, foe) - 1.3) * 12;
  return v;
}
// How far ahead (above 1) or behind (below 1) an opponent's board is, next to the other players' boards. Small early boards count as even.
export function lead(pid, foe) {
  const rest = seats().filter((k) => k !== foe && inGame(k)), size = (k) => threatLevel(k) + 10;
  return rest.length < 2 ? 1 : Math.min(3, size(foe) / (rest.reduce((a, k) => a + size(k), 0) / rest.length));
}
export function focusOf(pid) {
  const opps = opponents(pid);
  if (opps.length <= 1) return opps[0] || (pid === 'p' ? 'ai' : 'p');
  // decided once per turn (and again if that player has left the game), so targets don't flip mid-turn
  const s = G.s;
  const cache = (s.focus = s.focus && s.focus.turn === s.turn ? s.focus : { turn: s.turn, of: {} });
  if (cache.of[pid] && opps.includes(cache.of[pid])) return cache.of[pid];
  // scoring threats reads rules text, which can ask for "the opponent" again: use the next player meanwhile
  if (focusing.has(pid)) return nextSeat(pid);
  focusing.add(pid);
  try {
    const scored = withReadCache(() => opps.map((o) => [o, threatOf(pid, o)]));
    return (cache.of[pid] = scored.sort((a, b) => b[1] - a[1])[0][0]);
  } finally {
    focusing.delete(pid);
  }
}
const focusing = new Set();
// opponents' total board, for effects that hit everyone (wipes, mass damage)
const foesThreat = () => FOES().reduce((a, o) => a + threatLevel(o), 0);
// how much damage could come at this seat from creatures next turn. In a pod each opponent picks one
// player to attack, so count the strongest one fully and the others in part.
function incomingPower() {
  const per = FOES().map((o) => cardsIn(o, 'battlefield').filter(isCreature).reduce((n, x) => n + Math.max(0, power(x)), 0));
  if (per.length <= 1) return per[0] || 0;
  per.sort((a, b) => b - a);
  return per[0] + per.slice(1).reduce((a, b) => a + b, 0) * 0.3;
}
// ------------------------------------------------------------ mulligans
export function aiKeepHand() {
  const hand = cardsIn(AI, 'hand');
  const lands = hand.filter(isLand).length;
  const rocks = hand.filter((c) => !isLand(c) && DB[c.def].produced.length && DB[c.def].cmc <= 2).length;
  const mulls = G.s.players[AI].mulligans;
  // never keep a hand with no lands (or one land and nothing that makes mana) while a mulligan is still reasonable;
  // the bar drops as the hand shrinks
  if (mulls === 0) return lands + Math.min(rocks, 1) >= 3 && lands >= 2 && lands <= 5;
  if (mulls === 1) return lands >= 2 && lands <= 5;
  if (mulls === 2) return (lands >= 2 || (lands === 1 && rocks >= 1)) && lands <= 6;
  if (mulls === 3) return lands >= 1;
  return true;
}

export function aiBottom(count) {
  const hand = cardsIn(AI, 'hand');
  const lands = hand.filter(isLand);
  const spells = hand.filter((c) => !isLand(c)).sort((a, b) => DB[b.def].cmc - DB[a.def].cmc);
  const picks = [];
  for (let k = 0; k < count; k++) {
    if (lands.length - picks.filter(isLand).length > 4) picks.push(lands.find((l) => !picks.includes(l)));
    else picks.push(spells.find((s) => !picks.includes(s)) || lands.find((l) => !picks.includes(l)));
  }
  picks.filter(Boolean).forEach((c) => move(c.iid, 'library', { to: 'bottom' }));
}

// ------------------------------------------------------------ mana
const sources = (pid = AI, opts = {}) => manaSources(pid, opts);
const cmcOf = (cost) => {
  const c = parseCost(cost || '');
  return c.generic + c.pips.length;
};

// Pay a cost automatically (used for both the AI's own costs and "pay {N}" questions).
export async function aiPay(pid, cost, label, opts = {}) {
  const src = sources(pid, opts).filter((m) => !(opts.exclude || []).includes(m.iid));
  const hasX = /\{X\}/.test(cost);
  const most = hasX && opts.xFixed === undefined && opts.xText ? payCost(cost, src, { extraGeneric: opts.extraGeneric || 0, maxX: 20, minX: 1 }) : null;
  const fixed = opts.xFixed !== undefined ? opts.xFixed : most ? aimedX(opts.xText, most.x, pid, opts.self && card(opts.self)) ?? undefined : undefined;
  if (hasX && opts.xOnly) { // "Spend only black mana on X"
    const xs = (cost.match(/\{X\}/g) || []).length, base = cost.replace(/\{X\}/g, '');
    for (let x = fixed !== undefined ? fixed : opts.xFixed !== undefined ? opts.xFixed : 20; x >= (fixed !== undefined ? fixed : 1); x--) { for (const w of xPays(opts.xOnly, x * xs)) { const p = payCost(base + w, src, { extraGeneric: opts.extraGeneric || 0 }); if (p) return { ...p, x }; } }
    return null;
  }
  if (!hasX) return payCostKeep(cost, src, { extraGeneric: opts.extraGeneric || 0, waterbend: opts.waterbend || 0, self: opts.self }, pid);
  return payCost(cost, src, {
    extraGeneric: opts.extraGeneric || 0,
    waterbend: opts.waterbend || 0,
    maxX: hasX ? (fixed !== undefined ? fixed : 20) : 0,
    minX: hasX ? (fixed !== undefined ? fixed : 1) : 0,
  });
}

// ------------------------------------------------------------ the AI's choices
// Ward: can the AI pay it on top of what it's casting? (spare = mana left after the spell)
let curWardSpare = Infinity;
export function wardAffordable(t, spare = curWardSpare, who = AI) {
  if (!t || t.controller === who) return true;
  const w = _wardCost(t);
  if (!w) return true;
  if (w.n !== undefined) return spare >= w.n;
  if (w.life !== undefined) return G.s.players[who].life > w.life + 5;
  if (w.other) {
    // "{2}, Pay 3 life": the mana has to fit in what's left over too
    const mana = (w.other.match(/\{(\d+)\}/g) || []).reduce((a, x) => a + +x.slice(1, -1), 0);
    if (mana && !/ or /i.test(w.other) && spare < mana) return false;
    if (/poison|sacrifice (?:two|three)/i.test(w.other)) return false;
    return _wardPayableNow(who, t);
  }
  return true;
}
function bestTarget(pid, phrase, pred = () => true) {
  const owners = Array.isArray(pid) ? pid : [pid];
  const list = legalTargets(phrase, AI).filter((c) => owners.includes(c.controller) && pred(c) && wardAffordable(c));
  list.sort((a, b) => removalWorth(b) - removalWorth(a));
  return list[0] || null;
}

// What spending a removal spell on it is worth. Your commander goes back to the command zone and is recast for
// just {2} more, so killing it right after it comes down mostly trades a card for two mana. The AI saves its
// removal for the commander until it is a real problem: close to lethal commander damage, a big engine, or late
// in the game when the tax has piled up.
function removalWorth(t) {
  const pol = t && t.controller !== AI && idea(AI, 'politics') && FOES().length > 1 ? Math.max(-1.5, Math.min(3, (lead(AI, t.controller) - 1) * 2.5)) : 0; // removal goes to the player who's ahead
  return removalWorthRaw(t) + (t && casualAI() ? casualAdjust(t) : 0) + pol;
}
// Casual Commander table manners: removal goes where it matters to this seat, not wherever there's a target.
// - spread it around: a player who just lost permanents to AI removal is a worse target for a while
// - something attacking this seat (or that hit it recently) matters more; small tokens and mana dorks matter less
function casualAdjust(t) {
  let adj = 0;
  const victim = t.controller;
  const log = (G.s.removalLog || []).filter((e) => G.s.turn - e.turn <= seats().length * 2);
  adj -= log.filter((e) => e.victim === victim).length * 1.5;
  const cb = G.s.combat;
  if (cb && (cb.attackers || []).includes(t.iid)) {
    const d = (cb.targets || {})[t.iid];
    const atMe = !d ? opp(t.controller) === AI : d === AI || (card(d) && card(d).controller === AI);
    adj += atMe ? 2 : -2;
  }
  if (t.lastHitTurn && t.lastHitPlayer === AI && G.s.turn - t.lastHitTurn <= seats().length) adj += 1.5;
  if (t.token && threat(t) < 4) adj -= 2;
  // plain mana rocks (Arcane Signet, Talismans, Mind Stone): not worth a removal spell; even Sol Ring-style fast mana rarely is
  if (!isCreature(t) && !isLand(t) && !isType(t, 'Planeswalker') && isType(t, 'Artifact')) {
    const ma = manaAbility({ ...t, tapped: false, sick: false });
    const o = oracle(t);
    const engine = /(?:^|\n)(?:[A-Z][\w' ]+ — )?(?:Whenever|At the beginning)|creatures you control|you cast cost|can't|doesn't untap|Equipped creature|Enchanted creature/i.test(o);
    if (ma && !engine) adj -= ma.amount >= 2 && !ma.sac ? 2 : 4;
  }
  // a commander that just came down: let it do something first (it isn't a threat yet, and killing it on sight is a feel-bad)
  if (t.isCommander && t.controller !== AI && isCreature(t)) {
    const n = Math.max(2, seats().filter((k) => !G.s.players[k].lost).length);
    const dmg = G.s.players[AI].cmdDmg[t.iid] || 0;
    const fresh = t.enteredTurn != null && G.s.turn - t.enteredTurn < n; // since this seat's last turn
    if (fresh && dmg + Math.max(0, power(t)) * 2 < 21) adj -= 6;
  }
  if (isCreature(t) && !t.isCommander && power(t) <= 1 && !isType(t, 'Planeswalker')) adj -= 1.5;
  return adj;
}
// remember whose permanents this AI's removal hit (casual: spread it around)
function noteRemoval(t) {
  if (!t || t.controller === AI || !G.s) return;
  G.s.removalLog = [...(G.s.removalLog || []).filter((e) => G.s.turn - e.turn <= 12), { by: AI, victim: t.controller, turn: G.s.turn }];
}
function removalWorthRaw(t) {
  let w = threat(t);
  if (!t || !t.isCommander || t.controller === AI) return w;
  const dmg = G.s.players[AI].cmdDmg[t.iid] || 0;
  if (isCreature(t) && dmg + Math.max(0, power(t)) * 2 >= 21) return w + 2; // two more hits kill: deal with it now
  const tax = (G.s.players[t.owner].tax || {})[t.iid] || 0; // times it was already cast from the command zone
  // G.s.turn counts every player's turn: a game round is one turn per seat (in a pod, turn 9 is only round 3)
  const round = Math.ceil((G.s.turn || 1) / Math.max(2, seats().filter((k) => !G.s.players[k].lost).length)) + tax * 2 + (dmg >= 8 ? 3 : 0); // each recast and real damage make it "later"
  if (round <= 4) return Math.min(w * 0.35, 3); // early game: hold the removal (blocks and attack responses still use it)
  if (round <= 7) return w * 0.6 - 2;
  return w - 3; // it comes back, but by now recasting it costs them a turn
}

// How strong a player's board is. Asked for every creature the AI weighs up, so it's worked out once while nothing changes: the note
// is only good for this board and this uninterrupted run of code.
let levels = null;
function threatLevel(pid) {
  const s = G.s, v = s.bfv || 0;
  if (!levels || levels.s !== s || levels.v !== v || levels.reading !== readCache.on) { levels = { s, v, reading: readCache.on, of: {} }; queueMicrotask(() => { levels = null; }); }
  return levels.of[pid] ?? (levels.of[pid] = threatLevelNow(pid));
}
function threatLevelNow(pid) {
  return cardsIn(pid, 'battlefield').filter((c) => !isLand(c)).reduce((a, c) => a + threat(c), 0);
}

// How the AI answers the effect engine's questions. Each AI seat gets its own chooser (its own planned
// targets and spare mana); the methods run as that seat.
const chooserImpl = {
  budget: 0, // spare mana for optional costs (kicker, buyback…) while casting
  prefer: null, // a specific target the AI planned for (instant-speed tricks and removal)
  plan: null, // targets announced when the AI cast its spell (shown to you before you respond)
  async target(req) {
    const cands = req.candidates.map(card).filter(Boolean);
    // a request that says how to score its candidates knows best (Backup: a creature of its own that can attack)
    if (req.aiScore && cands.length && !req.predict) {
      if (this.plan) this.plan = this.plan.filter((w) => !(w.iid && req.candidates.includes(w.iid)));
      return { iid: cands.slice().sort((a, b) => req.aiScore(b) - req.aiScore(a))[0].iid };
    }
    if (this.plan && this.plan.length && !req.predict) {
      const k = this.plan.findIndex((w) => (w.player && (req.players || []).includes(w.player)) || (w.iid && req.candidates.includes(w.iid)));
      if (k >= 0) {
        const [w] = this.plan.splice(k, 1);
        return w.player ? { player: w.player } : { iid: w.iid };
      }
    }
    if (this.prefer) {
      const want = this.prefer;
      if (want.player && (req.players || []).includes(want.player)) return { player: want.player };
      if (want.iid && req.candidates.includes(want.iid)) return { iid: want.iid };
    }
    if (req.aiScore && cands.length) return { iid: cands.slice().sort((a, b) => req.aiScore(b) - req.aiScore(a))[0].iid };
    const byThreat = (a, b) => threat(b) - threat(a);
    // the player to hit: the focus if it's on offer, else the most threatening opponent on offer
    const offered = (req.players || []).filter((x) => FOES().includes(x));
    const face = offered.includes(P) ? P : offered.sort((x, y) => threatOf(AI, y) - threatOf(AI, x))[0] || null;
    const killable = offered.find((x) => req.amount !== undefined && req.amount >= G.s.players[x].life);
    if (req.purpose === 'blink') {
      // flicker our own permanents that get something out of it: enters-the-battlefield effects, a reset
      const val = (c) => {
        if (c.controller !== AI) return -1;
        if (c.token) return -100;
        const o = oracle(c);
        let v = 0;
        if (/When(?:ever)? (?:~|this [a-z]+|[^,.]*?) enters(?! tapped)[^.]*?,/i.test(o.split(DB[c.def].name).join('~'))) v += 6;
        if (c.tapped) v += 1;
        if (c.damage > 0) v += 1;
        if ((c.counters || {})['-1/-1']) v += 2;
        if (Object.values(G.s.cards).some((a) => a.attachedTo === c.iid && a.controller !== AI)) v += 4;
        if ((c.counters || {})['+1/+1']) v -= 2 * c.counters['+1/+1'];
        if (Object.values(G.s.cards).some((a) => a.attachedTo === c.iid && a.controller === AI)) v -= 3;
        if (isLand(c)) v -= 0.5;
        return v;
      };
      const best = cands.map((c) => [c, val(c)]).sort((a, b) => b[1] - a[1])[0];
      if (best && (best[1] > 0 || (req.forced && !req.optional))) return { iid: best[0].iid };
      return null;
    }
    if (req.harm) {
      // burn to the face when it's lethal
      if (killable) return { player: killable };
      let pool = cands.filter((c) => c.controller !== AI);
      if (req.amount !== undefined) {
        const killable = pool.filter((c) =>
          isCreature(c) ? toughness(c) - c.damage <= req.amount && !hasKw(c, 'indestructible') : isType(c, 'Planeswalker') ? (c.counters.loyalty || 0) <= req.amount : false
        );
        if (killable.length) pool = killable;
        else if (face) return { player: face };
      }
      pool.sort((a, b) => removalWorth(b) - removalWorth(a));
      // casual: an optional removal effect ("up to one target", "you may") isn't spent on something that doesn't matter
      if (casualAI() && req.optional && pool[0] && removalWorth(pool[0]) < 3 && !(req.amount !== undefined && face)) return null;
      if (pool[0] && (req.amount === undefined || threat(pool[0]) >= 2 || !face)) { if (req.amount === undefined) noteRemoval(pool[0]); return { iid: pool[0].iid }; }
      if (face) return { player: face };
      if (pool[0]) return { iid: pool[0].iid };
      if (req.forced && !req.optional && cands[0]) return { iid: cands.sort((a, b) => threat(a) - threat(b))[0].iid };
      return null;
    }
    const own = cands.filter((c) => c.controller === AI).sort(byThreat);
    if (own[0]) return { iid: own[0].iid };
    if (req.players && req.players.includes(AI)) return { player: AI };
    if (req.forced && !req.optional && cands[0]) return { iid: cands.sort((a, b) => threat(a) - threat(b))[0].iid };
    return null;
  },
  async pickCards(req) {
    const list = req.cards.map(card).filter(Boolean);
    const score = req.aiScore || (() => 0);
    list.sort((a, b) => score(b) - score(a));
    const picks = [];
    for (const c of list) {
      if (picks.length >= req.max) break;
      // land searches: prefer different lands for color coverage
      if (req.purpose === 'land' && picks.some((p) => card(p).def === c.def) && list.some((o) => o.def !== c.def && !picks.includes(o.iid))) continue;
      picks.push(c.iid);
    }
    while (picks.length < (req.min || 0) && list.length > picks.length) picks.push(list.find((c) => !picks.includes(c.iid)).iid);
    // player options (proliferate onto a player's poison/energy): take the ones worth it
    for (const pl of req.players || []) if (picks.length < req.max && (req.aiPlayerScore ? req.aiPlayerScore(pl.key) : 0) > 0) picks.push(pl.key);
    return picks;
  },
  // scry / surveil: keep what it can use soon on top, bottom (or bin) the rest
  async scry({ n = 1, surveil = false, pid = AI } = {}) {
    const ids = libTop(pid, n);
    if (!ids.length) return;
    const bf = cardsIn(pid, 'battlefield');
    const lands = bf.filter(isLand).length + cardsIn(pid, 'hand').filter(isLand).length;
    const mana = lands + bf.filter((c) => !isLand(c) && DB[c.def].produced.length).length;
    // graveyard matters: Uurg, delirium, threshold, reanimation, "cards in your graveyard"
    // (the commander counts even in the command zone: Ultimecia exiles eight cards from the graveyard to transform)
    const cmdrs = cardsIn(pid, 'command').filter((c) => c.isCommander);
    const gyText = [...bf, ...cmdrs].map((c) => oracle(c)).join('\n');
    const landsInGy = /land cards? in your graveyard/i.test(gyText);
    const gyGood = landsInGy || /cards? in your graveyard|cards? from your graveyard|delirium|threshold|from your graveyard/i.test(gyText);
    // a reanimator deck (it knows its own list): big creatures are better in the graveyard than on top
    const reanim = [...cardsIn(pid, 'hand'), ...cardsIn(pid, 'library'), ...bf].filter((c) => /creature cards? (?:from (?:your|a|all) graveyards?|in (?:your|a) graveyard)[^.]*(?:to|onto) the battlefield|return (?:target|up to one target|a) creature card from your graveyard to the battlefield|each player (?:exiles all creature cards|returns)/i.test(oracle(c))).length >= 3;
    const score = (c) => {
      const d = DB[c.def];
      const t = oracle(c);
      if (isLand(c)) return lands < 4 ? 3 : lands < 6 ? 1 : -1;
      let v = 1.5 + Math.min(d.cmc, 6) * 0.15;
      if (d.cmc > mana + 2) v -= 2;
      if (surveil && /flashback|unearth|escape|disturb|embalm|eternalize|jump-start|retrace|aftermath|mayhem|dredge/i.test(t)) v -= 1.5;
      return v;
    };
    const plan = ids.map((iid) => {
      const c = card(iid);
      let v = score(c);
      if (surveil && gyGood && isLand(c) && landsInGy && lands >= 4) v = -2;
      // graveyard decks: extra lands and creatures too big to cast soon go to the graveyard to be used from there
      if (surveil && gyGood && isLand(c) && lands >= 5) v = -1;
      if (surveil && reanim && isCreature(c) && DB[c.def].cmc >= 5 && DB[c.def].cmc > mana) v = -1;
      return { iid, v };
    });
    const keep = plan.filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
    const drop = plan.filter((x) => x.v <= 0);
    for (const x of [...keep].reverse()) move(x.iid, 'library');
    for (const x of drop) move(x.iid, surveil ? 'graveyard' : 'library', surveil ? {} : { to: 'bottom' });
    log(pid, `${pid === AI ? 'The AI' : 'You'} ${pid === AI ? (surveil ? 'surveils' : 'scries') : surveil ? 'surveil' : 'scry'} ${ids.length}: ${keep.length} on top, ${drop.length} ${surveil ? 'into the graveyard' : 'on the bottom'}${surveil && drop.length ? ` (${drop.map((x) => nameTag(card(x.iid))).join(', ')})` : ''}.`);
  },
  async choose(req) {
    return req.aiPick ? req.aiPick() : 0;
  },
  async confirm(title, question, info = {}) {
    info = info || {};
    // gifts help an opponent, so only when it pays off: Jolly Gerbils-style "whenever you give a gift" payoffs, or the spell gets better with it
    if (info.foundry) return true; // Forger's Foundry: exiled spells can be recast for free later
    if (info.gift) {
      const me = this.seat || AI;
      const payoff = cardsIn(me, 'battlefield').some((c) => /Whenever you give a gift/i.test(oracle(c)));
      return payoff;
    }
    if (info.cost) {
      const need = cmcOf(info.cost);
      if (this.budget >= need) {
        this.budget -= need;
        return true;
      }
      return false;
    }
    if (info.bargain) return cardsIn(AI, 'battlefield').some((x) => x.token);
    if (info.casualty) return cardsIn(AI, 'battlefield').some((x) => isCreature(x) && x.token);
    if (typeof info.aiPick === 'function') return !!info.aiPick();
    return true;
  },
  async chooseModes(req) {
    const score = req.aiScore || (() => 1);
    const order = req.modes.map((t, k) => ({ k, s: score(t) })).sort((a, b) => b.s - a.s);
    let want = Math.max(req.min ?? 1, 1);
    // "choose up to four / one or more / any number" with no extra cost: take every mode worth doing
    if (!req.spree && !req.escalate) want = Math.max(want, Math.min(req.max, req.min ?? 1), req.max > (req.min ?? 1) ? Math.min(req.max, order.filter((o) => o.s > 0).length) : 0);
    else
      for (const o of order.slice(1)) {
        const extra = req.spree ? (req.modes[o.k].match(/^\+((?:\{[^}]+\})+)/) || [])[1] : req.escalate;
        if (o.s > 0 && extra && this.budget >= cmcOf(extra) && want < req.max) {
          this.budget -= cmcOf(extra);
          want++;
        }
      }
    return order.slice(0, Math.min(want, req.max)).map((o) => o.k).sort((a, b) => a - b);
  },
  async chooseNumber(req) {
    if (this.nextX !== undefined && this.nextX !== null) {
      const v = Math.max(req.min ?? 0, Math.min(req.max ?? 99, this.nextX));
      this.nextX = null;
      return v;
    }
    return req.ai ?? req.min ?? 0;
  },
  // "Counter target spell unless its controller pays {N}" / ward: the AI pays when it can
  async payUnless(amount) {
    const pay = payCost(`{${amount}}`, sources(AI));
    if (!pay) return false;
    applyPayment(AI, pay);
    return true;
  },
};
const seatChooserCache = {};
export function chooserFor(seat) {
  if (!seatChooserCache[seat]) {
    const ch = { budget: 0, prefer: null, plan: null, seat };
    for (const k of Object.keys(chooserImpl)) if (typeof chooserImpl[k] === 'function') ch[k] = /^(?:target|pickCards|choose|chooseModes)$/.test(k) ? (...a) => asSeat(seat, () => withReadCache(() => chooserImpl[k].apply(ch, a))) : (...a) => asSeat(seat, () => chooserImpl[k].apply(ch, a));
    seatChooserCache[seat] = ch;
  }
  return seatChooserCache[seat];
}
export const aiChooser = chooserFor('ai');
// The chooser for every seat in this game: yours (playerCh) and one per AI.
export function seatChoosers(playerCh) {
  const out = { p: playerCh || aiChooser };
  for (const k of seats()) if (isAI(k)) out[k] = chooserFor(k);
  if (!out.ai) out.ai = aiChooser;
  return out;
}
const CH = () => chooserFor(AI);

// When someone casts a spell, the AI seats opposing them may counter it (each AI seat that's an opponent of the
// caster, in turn order). In 1v1 that's just the AI answering your spells.
function respondersTo(caster) {
  const order = seats();
  const n = order.length;
  const k = order.indexOf(caster);
  const out = [];
  for (let i = 1; i <= n; i++) {
    const x = order[(k + i) % n];
    if (x !== caster && isAI(x) && inGame(x)) out.push(x);
  }
  return out;
}
const yourOr = (pid) => (pid === 'p' ? 'your' : `${seatName(pid)}'s`);
const aiName = (pid) => (multiplayer() ? seatName(pid) : 'AI');
export async function aiMaybeCounter(spell, h) {
  const caster = spell.controller || spell.owner || 'p';
  for (const k of respondersTo(caster)) {
    if (G.s.winner) return false;
    if (await asSeat(k, () => maybeCounterOne(spell, h, caster))) return true;
  }
  return false;
}
async function maybeCounterOne(spell, h, caster) {
  const ways = withReadCache(() => counterPlan(spell, caster));
  for (const w of ways) if (await tryCounter(w, spell, caster, h)) return true;
  return false;
}
function counterPlan(spell, caster) {
  const d = DB[spell.def];
  const text = (isPermanentCard(d) ? etbText(spell) : spellText(spell)).toLowerCase();
  const a = analyze(text);
  // how much the AI cares about this spell (in a pod, less when it's someone else's problem)
  // casual: don't counter a commander on sight (it just goes back to the command zone, and it's the deck's whole point)
  let worth = d.cmc + (spell.isCommander ? (casualAI() ? -3 : 3) : 0) + (a.edict ? 3 : 0);
  if (isCreature(spell)) worth += threat({ ...spell, zone: 'battlefield', controller: caster }) / 2;
  if (idea(AI, 'politics') && FOES().length > 1) worth += Math.max(-2, Math.min(3, (lead(AI, caster) - 1) * 3)); // stop the leader first
  if (a.wipe) worth += threatLevel(AI) > threatLevel(caster) ? 10 : -4; // only fight wipes that hurt us
  if (a.removal || a.bounce) worth += cardsIn(AI, 'battlefield').some((c) => !isLand(c) && threat(c) >= 6) ? 4 : 0;
  if (a.extraTurn || a.steal) worth += 6;
  if (a.burn && a.burn.amount >= G.s.players[AI].life) worth += 50;
  if (multiplayer() && caster !== P) worth -= 2;
  // save a hard counter for something that matters if the player still has cards
  let bar = zoneOf(caster, 'hand').length >= 3 && G.s.turn > 6 ? 6 : 4;
  if (casualAI()) bar += 4; // casual: let most spells resolve
  if (worth < bar) return [];
  return counterWays(spell, caster, worth >= bar + 2);
}
// Every way this seat has to counter that spell: instants in hand (their real cost, or a free one), creatures with flash that
// counter as they enter (Mystic Snake), and abilities of permanents (Cursecatcher). `dear`: worth giving up cards for.
const COUNTER_LINE = /^(?:[•\s]*)(?:\+(?:\{[^}]+\})+ — )?(?:[a-z' ]+ — )?counter target [^.]*\bspell\b/i;
function counterWays(spell, caster, dear) {
  const out = [], src = sources(AI), can = (line, c, x) => {
    const env = { me: AI, src: c, x, text: line };
    const aims = counterAims(line, spell, env);
    return aims !== false && !(aims === null && !spellFilterOk((line.match(/counter target ([^.]*?)spell/i) || ['', ''])[1].toLowerCase(), spell)) && counterIf(line, spell, env);
  };
  // "unless its controller pays {N}" does nothing when they simply pay
  const spare = totalMana(sources(caster));
  const soft = (line, x) => { const t = line.match(/unless [^.]*?pays? \{(\d+|X)\}(.*)/i); return t && !/for each|plus/.test(t[2]) && spare >= (/x/i.test(t[1]) ? x : +t[1]) ? 1 : 0; };
  for (const c of cardsIn(AI, 'hand')) {
    const f = DB[c.def].faces[0], isInstant = /\bInstant\b/.test(f.typeLine || '');
    const text = isInstant ? spellText({ ...c, face: 0 }) : etbText({ ...c, face: 0 }), lines = text.split('\n').map((l) => l.trim());
    const line = lines.find((l) => COUNTER_LINE.test(l) || (!isInstant && /\bcounter target [^.]*\bspell\b/i.test(l)));
    if (!line || (!isInstant && !hasKw(c, 'flash'))) continue;
    // "lose the game" at the next upkeep (Pact of Negation): only when that bill can be paid
    if (/you lose the game/i.test(text) && cardsIn(AI, 'battlefield').filter(isLand).length < 5) continue;
    for (const o of castOptions(AI, c)) {
      if (o.face || !/^(?:normal|altcost|freecast)$/.test(o.mode) || !timingOk(AI, c, o) || castBan(AI, c, o, false)) continue;
      if (o.mode === 'altcost' && (!dear || !altPayable(AI, c, o.other))) continue;
      const eff = effectiveCost(AI, c, o), extra = (line.match(/^[•\s]*\+((?:\{[^}]+\})+) — /) || ['', ''])[1];
      let cost = `${o.cost || ''}${o.free ? '' : extra}`, x = 0, pay = null;
      if (/\{X\}/.test(cost)) { for (let k = 12; k > 0 && !pay; k--) if ((pay = payCost(cost.replace(/\{X\}/g, `{${k}}`), src, { extraGeneric: eff.generic }))) x = k; } else pay = payCost(cost, src, { extraGeneric: o.mode === 'normal' ? eff.generic : 0 });
      if (!pay || !can(line, c, x)) continue;
      out.push({ kind: isInstant ? 'spell' : 'flash', c, o, pay, x, line, text, bad: soft(line, x) * 10 + (o.mode === 'altcost' ? 5 : o.mode === 'freecast' ? -5 : 0) + (DB[c.def].cmc || 0) / 10 });
    }
  }
  for (const c of cardsIn(AI, 'battlefield')) {
    if (c.phasedOut || !/counter target/i.test(oracle(c))) continue;
    for (const ab of activatedAbilities(c)) {
      if (ab.kind !== 'ability' || !COUNTER_LINE.test(ab.text || '') || (ab.tap && (c.tapped || tapSick(c))) || !can(ab.text, c, 0)) continue;
      if (ab.mana && !payCost(reducedAbilityCost(AI, c, ab, ab.mana) || '', src)) continue;
      if (/discard|exile|sacrifice (?!~)/i.test(ab.costText || '') && !dear) continue;
      out.push({ kind: 'ability', c, ab, x: 0, line: ab.text, bad: soft(ab.text, 0) * 10 + (ab.sac ? threat(c) / 2 : 0) });
    }
  }
  return out.filter((w) => w.bad < 10).sort((a, b) => a.bad - b.bad); // (a tax they can simply pay isn't worth a card)
}
async function tryCounter(w, spell, caster, h) {
  const { c } = w, s = G.s;
  const env = { ...aiEnv(h), respond: undefined, aiCounter: undefined };
  const slotNow = () => [s.stack, s.pstack].find((q) => q && q.iid === spell.iid);
  const hit = () => !!(slotNow() || {}).countered || (s.counteredIids || []).includes(spell.iid);
  const mine = slotNow() ? null : caster === 'p' ? 'pstack' : 'stack';
  if (mine) s[mine] = { iid: spell.iid, by: caster, face: spell.face || 0 };
  // the same entry in both slots, so every card that reads "the spell on the stack" finds it (Remand, Mana Drain …)
  const twin = !s.stack && s.pstack && s.pstack.iid === spell.iid;
  if (twin) s.stack = s.pstack;
  try {
    if (w.kind === 'ability') {
      log(AI, `${aiName(AI)} responds with ${nameTag(c)}, targeting ${yourOr(caster)} ${nameTag(spell)}.`);
      try { await activateAbility(AI, c, w.ab, env); } catch (e) { if (!(e instanceof Cancelled)) throw e; }
      return hit();
    }
    if (w.o.mode === 'altcost' && !(await payOtherCost(AI, w.o.other, c, env))) return false;
    applyPayment(AI, w.pay);
    log(AI, `${aiName(AI)} responds with ${nameTag(c)}${w.x ? ` (X = ${w.x})` : ''}, targeting ${yourOr(caster)} ${nameTag(spell)}.`);
    const ts = s.ts[AI];
    ts.spells++;
    ts.castSpells = [...(ts.castSpells || []), { mv: (DB[c.def] && DB[c.def].cmc) || 0, tl: (DB[c.def] && DB[c.def].faces[0].typeLine) || '' }];
    ts.castIids = [...(ts.castIids || []), c.iid];
    if (!/Creature/.test(DB[c.def].faces[0].typeLine || '')) ts.noncreatureSpells = (ts.noncreatureSpells || 0) + 1;
    Object.assign(c, { xPaid: w.x, castFrom: 'hand', castMode: w.o.mode === 'normal' ? null : w.o.mode });
    fire({ type: 'cast', iid: c.iid, def: c.def, controller: AI, from: 'hand' });
    h.render();
    await h.wait(G.settings.aiSpeed);
    if (w.kind === 'flash') {
      await toBattlefieldAI(c);
      return hit();
    }
    // modal: the counter, plus as many others as the card allows (Cryptic Command: two in all)
    let modes = null;
    const mm = w.text.match(/Choose (one or both|one or more|one|two|three|four|up to (?:two|three|four))[^—]*—/i);
    if (mm && /•/.test(w.text)) {
      const list = w.text.slice(mm.index + mm[0].length).split('•').map((q) => q.trim()).filter(Boolean);
      const k0 = list.findIndex((q) => COUNTER_LINE.test(q)), want = { one: 1, 'one or both': 2, 'one or more': list.length, two: 2, three: 3, four: 4, 'up to two': 2, 'up to three': 3, 'up to four': 4 }[mm[1].toLowerCase()] || 1;
      const free = !/(?:^|\n)(?:Spree|Escalate)\b/.test(oracle(c)); // the others cost mana there
      const rest = list.map((q, k) => ({ k, v: k === k0 || !free ? -99 : modeValue(q, { ...env, me: AI, src: c, x: w.x }) })).sort((a, b) => b.v - a.v);
      const must = /^(?:two|three|four)$/i.test(mm[1]);
      modes = [k0, ...rest.filter((q) => q.v > (must ? -99 : 0)).slice(0, want - 1).map((q) => q.k)].sort((a, b) => a - b);
    }
    const zs = s.players[c.owner].zones;
    zs.hand = zs.hand.filter((i) => i !== c.iid); // on the stack while it resolves: in no zone's list, like any spell being cast
    const { resolveEffects } = await import('./effects.js');
    const did = await resolveEffects(w.text, c, { ...env, me: AI, stackTarget: spell.iid, it: { iid: spell.iid }, thatPlayer: caster, x: w.x, modes: modes || undefined, forced: true });
    if (did.length) log(AI, `${nameTag(c)} resolves: ${did.join('; ')}.`);
    if (card(c.iid) && c.zone === 'hand' && !zs.hand.includes(c.iid)) move(c.iid, 'graveyard', { fromStack: true });
    return hit();
  } finally {
    if (twin && s.stack && s.stack.iid === spell.iid) s.stack = null;
    if (mine && s[mine] && s[mine].iid === spell.iid) s[mine] = null;
  }
}
async function toBattlefieldAI(c) {
  toBattlefield(c.iid, AI);
  await settle();
}

// Someone's triggered ability is on the stack: the AI seats opposing them may Stifle it (Stifle, Tale's End,
// Spider-Sense…) when it matters enough
export async function aiMaybeCounterTrigger(src, text, h) {
  const owner = (src && src.controller) || 'p';
  for (const k of respondersTo(owner)) {
    if (await asSeat(k, () => maybeCounterTriggerOne(src, text, h, owner))) return true;
  }
  return false;
}
async function maybeCounterTriggerOne(src, text, h, owner) {
  const t = String(text || '').toLowerCase();
  const a = analyze(t);
  let worth = 1;
  const W = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
  const dm = t.match(/draws? (two|three|four|five|six|seven|\d+) cards/);
  if (dm) worth += 1.5 * (W[dm[1]] || +dm[1] || 0);
  else if (a.draw) worth += 1;
  const tm = t.match(/create (a|an|one|two|three|four|five|six|seven|x|\d+) /);
  if (a.token) worth += 1.5 * (tm ? W[tm[1]] || +tm[1] || 2 : 1) + 1;
  if (a.removal || a.bounce || a.edict) worth += cardsIn(AI, 'battlefield').some((c) => !isLand(c) && threat(c) >= 5) ? 5 : 2;
  if (a.wipe) worth += 8;
  if (a.extraTurn || a.steal) worth += 8;
  const bm = t.match(/deals? (\d+) damage/);
  if (a.burn || bm) {
    const amt = (a.burn && a.burn.amount) || (bm ? +bm[1] : 0);
    worth += amt >= G.s.players[AI].life ? 50 : Math.min(6, amt * 1.5);
  }
  if (/search your library/.test(t)) worth += 3;
  if (src && isCreature(src)) worth += threat({ ...src, zone: 'battlefield' }) / 4;
  if (multiplayer() && owner !== P) worth -= 2;
  let bar = 4;
  if (casualAI()) bar += 2;
  if (worth < bar) return false;
  const pool = sources(AI);
  for (const c of cardsIn(AI, 'hand')) {
    if (!/Counter target (?:activated or triggered|triggered) ability|Counter target [^.]*?triggered ability/i.test(oracle(c))) continue;
    const pay = payCost(costOf(c), pool);
    if (!pay) continue;
    applyPayment(AI, pay);
    log(AI, `${aiName(AI)} responds with ${nameTag(c)}, countering ${src ? `${yourOr(owner)} ${nameTag(src)}'s` : yourOr(owner)} triggered ability.`);
    move(c.iid, 'graveyard');
    G.s.ts[AI].spells++;
    G.s.ts[AI].castSpells = [...(G.s.ts[AI].castSpells || []), { mv: (DB[c.def] && DB[c.def].cmc) || 0, tl: (DB[c.def] && DB[c.def].faces[0].typeLine) || '' }];
    G.s.ts[AI].castIids = [...(G.s.ts[AI].castIids || []), c.iid];
    fire({ type: 'cast', iid: c.iid, def: c.def, controller: AI, from: 'hand' });
    h.render();
    await h.wait(G.settings.aiSpeed);
    return true;
  }
  return false;
}

aiHelpers.landScore = (c) => scoreLandForColors(c, neededColors());

// Everything cast.js needs to act for the AI.
export function aiEnv(h, extra = {}) {
  return {
    choosers: seatChoosers(h.playerChooser),
    pay: (pid, cost, label, opts) => (isAI(pid) ? aiPay(pid, cost, label, opts) : h.payFor ? h.payFor(pid, cost, label, opts) : aiPay(pid, cost, label, opts)),
    aiCounter: (spell) => aiMaybeCounter(spell, h),
    render: () => h.render(),
    wait: (ms) => h.wait(ms),
    respond: (iid) => h.respond(iid),
    say: () => false,
    ...extra,
  };
}

function neededColors() {
  const need = {};
  for (const c of cardsIn(AI, 'hand')) for (const p of parseCost(costOf(c)).pips) p.forEach((col) => (need[col] = (need[col] || 0) + 1));
  for (const c of cardsIn(AI, 'command')) for (const p of parseCost(costOf(c)).pips) p.forEach((col) => (need[col] = (need[col] || 0) + 2));
  const have = {};
  for (const s of sources(AI)) s.colors.forEach((col) => (have[col] = (have[col] || 0) + 1));
  for (const c of cardsIn(AI, 'battlefield')) {
    const m = manaAbility({ ...c, tapped: false, sick: false });
    if (m) m.colors.forEach((col) => (have[col] = (have[col] || 0) + 1));
  }
  const out = {};
  for (const k of Object.keys(need)) out[k] = need[k] / (1 + (have[k] || 0));
  return out;
}

// Is one more untapped mana worth something this turn? If not, this is the turn for the land that enters tapped.
let landWanted = true;
function oneMoreManaHelps() {
  const u = totalMana(sources(AI));
  const costs = [...cardsIn(AI, 'hand').filter((c) => !isLand(c)), ...cardsIn(AI, 'command').filter((c) => c.isCommander)].map((c) => { const k = cmcOf(costOf(c)); return k + (c.zone === 'command' ? effectiveCost(AI, c, { cost: costOf(c), mode: 'normal' }).generic : 0); }).filter((k) => k > 0);
  const best = (n) => { let r = new Set([0]); for (const k of costs) { const add = [...r].map((x) => x + k).filter((x) => x <= n); for (const x of add) r.add(x); } return Math.max(...r); };
  return best(u + 1) > best(u);
}
function scoreLandForColors(c, want) {
  const m = manaAbility({ ...c, tapped: false });
  if (!m) return idea(AI, 'fetch') && isFetch(c) ? 0.6 + Object.values(want).reduce((a, b) => a + b, 0) * 0.8 : -1;
  let s = 0;
  m.colors.forEach((col) => (s += want[col] || 0));
  const et = entersTapped({ ...c, controller: AI }, undefined, true);
  if (et === true) s -= idea(AI, 'lands') ? (landWanted ? 1.6 : -0.8) : 0.5;
  return s + m.colors.length * 0.1;
}

// ------------------------------------------------------------ choosing spells
function scoreSpell(c, pay, opt = {}) {
  const was = curWardSpare;
  curWardSpare = totalMana(sources(AI)) - ((pay && pay.payers ? pay.payers.length : 0) + (pay && pay.special ? pay.special.length : 0));
  try {
    return scoreSpellRaw(c, pay, opt);
  } finally {
    curWardSpare = was;
  }
}
function scoreSpellRaw(c, pay, opt = {}) {
  { const sim = imagined.get(`${c.iid}|${opt.mode || ''}`); if (sim && sim.turn === G.s.turn && sim.s === G.s) return sim.score; }
  const d = DB[c.def];
  const f = d.faces[opt.face || 0] || d.faces[0];
  const turn = G.s.turn;
  const perm = isPermanentCard({ faces: [f] }) && opt.mode !== 'adventure';
  const fc = { ...c, face: opt.face || 0 };
  const text = perm ? etbText(fc) : spellText(fc);
  const a = analyze(text, pay.x);
  let s = d.cmc + 1;
  if (c.zone === 'command') s += 6;
  if (perm && idea(AI, 'engine')) s += Math.min(5, engineValue(fc, oracle(fc)) * 0.6);
  const isRamp = (d.produced.length && !isLand(c)) || a.ramp;
  if (isRamp) s += turn <= 6 ? 5 + Math.max(0, 4 - d.cmc) : 0.5;
  if (perm && /Creature/.test(f.typeLine)) s += (power(fc) + toughness(fc)) / 3;
  if (a.counterspell) return -1;
  // spells that need a target the board doesn't have do nothing (reanimating an empty graveyard, removal with no target…)
  if (!perm && !targetsAvailable(text, c)) return -1;
  if (!perm) {
    const useful = a.removal || a.bounce || a.burn || a.wipe || a.massDamage || a.copy || a.venture || a.initiative || a.draw || a.token || a.ramp || a.tutor || a.drain || a.gain || a.edict || a.reanimate || a.regrowth || a.counters;
    if (!useful) {
      // pump spells, tricks, counters, unknown effects: hold them unless nothing else to do
      if (/until end of turn/i.test(text)) return idea(AI, 'finisher') ? finisherScore(text, pay) : -1;
      s -= 3;
    }
  }
  if (a.removal) {
    const tgt = bestTarget(FOES(), a.removal.phrase, (t) => !(a.removal.verb === 'destroy' && hasKw(t, 'indestructible')));
    if (!tgt) return perm ? s - 2 : -1;
    // save removal for things that matter: a real threat, or when the AI is under pressure
    const worth = removalWorth(tgt);
    if (!perm && worth < removalBar(c, f)) return -1;
    s += perm ? Math.min(worth, cardValue(tgt)) : worth;
  }
  if (a.bounce) {
    const tgt = bestTarget(FOES(), a.bounce.phrase);
    if (!tgt && !perm) return -1;
    // casual: bouncing something that doesn't matter just slows the table down
    if (casualAI() && !perm && tgt && removalWorth(tgt) < removalBar(c, f) - 1 && !(tgt.token && removalWorth(tgt) >= 3)) return -1;
    if (tgt) s += cardValue(tgt) / 2;
  }
  if (a.wipe) {
    // partial wipes (Dusk: "creatures with power 3 or greater") only count what they actually hit
    const pw = text.match(/creatures with power (\d+) or (greater|less)/i);
    // Pest Control, Ravenous Chupacabra-style sweepers by mana value: "nonland permanents with mana value 1 or less"
    const mvq = text.match(/(creatures|nonland permanents) with mana value (\d+) or (greater|less)/i);
    const hits = (c) => (mvq ? (/creature/i.test(mvq[1]) ? isCreature(c) : !isLand(c)) && (mvq[3] === 'greater' ? (DB[c.def].cmc || 0) >= +mvq[2] : (DB[c.def].cmc || 0) <= +mvq[2])
      : isCreature(c) && (!pw || (pw[2] === 'greater' ? power(c) >= +pw[1] : power(c) <= +pw[1])));
    const lost = (pid) => cardsIn(pid, 'battlefield').filter((c) => !isLand(c) && (pw || mvq ? hits(c) : true)).reduce((x, c) => x + threat(c), 0);
    const diff = pw || mvq ? FOES().reduce((x, o) => x + lost(o), 0) - lost(AI) : foesThreat() - threatLevel(AI);
    if (diff < (casualAI() ? 14 : 8) && !perm) return -1;
    s += diff;
  }
  if (a.massDamage && /creature/.test(a.massDamage.phrase)) {
    const onlyThem = /your opponents control|an opponent controls/.test(a.massDamage.phrase);
    const loss = (pid) => cardsIn(pid, 'battlefield')
      .filter((x) => isCreature(x) && x.iid !== c.iid && toughness(x) - x.damage <= a.massDamage.amount && !hasKw(x, 'indestructible'))
      .reduce((sum, x) => sum + cardValue(x), 0);
    const net = FOES().reduce((x, o) => x + loss(o), 0) - (onlyThem ? 0 : loss(AI));
    if (net < 3 && !perm) return -1;
    s += Math.max(0, net);
  }
  if (a.edict && !FOES().some((o) => cardsIn(o, 'battlefield').some(isCreature)) && !perm) return -1;
  // casual: an edict takes their worst creature — only worth a card when some opponent has few creatures and one of them is a real threat
  if (a.edict && casualAI() && !perm && !FOES().some((o) => { const cr = cardsIn(o, 'battlefield').filter(isCreature); return cr.length && cr.length <= 2 && Math.max(...cr.map(removalWorth)) >= removalBar(c, f) - 1; })) return -1;
  if (a.burn && /creature/.test(a.burn.to) && !/any target|player/.test(a.burn.to)) {
    const t = bestTarget(FOES(), 'creature', (x) => toughness(x) - x.damage <= a.burn.amount && !hasKw(x, 'indestructible'));
    if (!perm && (!t || removalWorth(t) < removalBar(c, f) - 1)) return -1;
  }
  if (a.burn && /any target/.test(a.burn.to) && !perm) {
    // burn to the face only when it finishes the game or there's nothing worth killing
    const t = bestTarget(FOES(), 'creature', (x) => toughness(x) - x.damage <= a.burn.amount && !hasKw(x, 'indestructible'));
    const lethal = FOES().some((o) => a.burn.amount >= G.s.players[o].life);
    if (!lethal && (!t || removalWorth(t) < removalBar(c, f) - 1) && (casualAI() ? a.burn.amount < 6 : a.burn.amount < 4)) return -1;
  }
  if (a.reanimate) {
    const best = cardsIn(AI, 'graveyard').filter((g) => isType(g, 'Creature')).sort((x, y) => cardValue(y) - cardValue(x))[0];
    if (!best && !perm) return -1;
    if (best) s += cardValue(best) / 2;
  }
  if (a.regrowth && !perm && !cardsIn(AI, 'graveyard').length) return -1;
  if (a.draw) s += a.draw * (cardsIn(AI, 'hand').length < 3 ? 1.5 : idea(AI, 'engine') && cardsIn(AI, 'hand').length < 6 ? 1.2 : 0.8);
  if (a.initiative) s += G.s.initiative === AI ? 1 : 4;
  if (a.venture) s += 1.5 * a.venture;
  if (hasSubtype(fc, 'Aura') && opt.mode !== 'bestow') {
    const ao = oracle(fc), hostile = hostileAura(ao);
    const buff = /enchanted creature (?:gets \+|has )/i.test(ao);
    if (hostile) {
      const what = (ao.match(/^Enchant ([^\n(]+)/m) || [])[1] || 'creature';
      const tgt = bestTarget(FOES(), what.trim().toLowerCase().replace(/ you don't control| an opponent controls/, ''));
      if (!tgt || removalWorth(tgt) < removalBar(c, f) - 1.5) return -1;
      s += Math.min(8, removalWorth(tgt) * 0.8);
    } else {
      if (buff && !cardsIn(AI, 'battlefield').some(isCreature)) return -1;
      if (!buff && /^Enchant creature/m.test(ao) && !engineValue(fc, ao)) return -1;
    }
  }
  if (hasSubtype(fc, 'Equipment') && !cardsIn(AI, 'battlefield').some(isCreature)) s -= 2;
  // alternative ways of casting
  if (opt.mode === 'overload' || opt.mode === 'awaken') s += 4;
  if (opt.mode === 'flashback' || opt.mode === 'escape' || opt.mode === 'foretold' || opt.mode === 'plotted' || opt.mode === 'impulse' || opt.mode === 'hideaway') s += 1; // card advantage
  if (opt.mode === 'impulse' && c.mayPlayUntil === G.s.turn) s += 3; // use it or lose it
  if (opt.mode === 'prototype' || opt.mode === 'impending' || opt.mode === 'warp') s -= 1;
  return s;
}

// How good a target has to be before the AI spends a removal spell on it.
function removalBar(c, f) {
  let bar = 3.5;
  if (/\bInstant\b/.test(f.typeLine) || hasKw(c, 'flash')) bar += 1.5; // instants wait for a better moment
  const myLife = G.s.players[AI].life;
  const incoming = incomingPower();
  if (myLife <= 15 || incoming * 2 >= myLife) bar -= 2; // under pressure: use it now
  if (cardsIn(AI, 'hand').length >= 6) bar -= 1; // plenty of cards: less precious
  if (casualAI()) bar += myLife <= 15 ? 1.5 : 3; // casual: only answer real threats
  return bar;
}

// Does every required target in this text have at least one legal choice?
function targetsAvailable(text, c) {
  const t = String(text || '').toLowerCase();
  if (/choose (?:one|two|one or both|one or more|any number)/.test(t)) return true;
  // Decimate: "destroy target artifact, target creature, target enchantment, and target land" needs a different permanent for each
  const dm = t.match(/destroy target ([a-z]+), target ([a-z]+), target ([a-z]+), and target ([a-z]+)\./);
  if (dm) {
    const used = new Set();
    for (const w of dm.slice(1, 5)) {
      const ok = legalTargets(w, AI, c).find((x) => !used.has(x.iid || x));
      if (!ok) return false;
      used.add(ok.iid || ok);
    }
    return true;
  }
  for (const sent of t.split(/(?<=\.)\s+|\n/)) {
    const m = sent.match(/(?:^|[^a-z])(up to (?:one|two|three|four|x|\d+) |any number of )?(?:other |another )?target ([^,.;]+)/);
    if (!m || m[1]) continue;
    const ph = m[2];
    if (/^(?:player|opponent|spell|any target|creature or player|player or planeswalker|activated|triggered|instant or sorcery spell|creature spell|noncreature spell)/.test(ph)) continue;
    // "target creature card from your graveyard", "target permanent card with mana value 3 or less from your graveyard" (Sevinne's Reclamation)
    const gm = sent.match(/target ([a-z ,/-]*?)cards?((?: with [^,.]+?)?) (?:from|in) (your|a|an opponent's|target player's|target opponent's) graveyard/);
    if (gm) {
      const who = gm[3] === 'your' ? [AI] : /opponent|player's/.test(gm[3]) ? FOES() : [AI, ...FOES()];
      const kind = gm[1].trim();
      const withPart = (gm[2] || '').trim();
      const fits = (g) => {
        const tl = DB[g.def].typeLine || '';
        let ok = true;
        if (kind && kind !== 'card') {
          if (kind === 'permanent') ok = isPermanentCard(DB[g.def]);
          else {
            const words = kind.replace(/ or | and\/or /g, '|').replace(/,/g, '').split(/\s*\|\s*|\s+/).filter((w) => w && w !== 'permanent');
            const neg = words.filter((w) => /^non/.test(w)).map((w) => w.slice(3));
            const pos = words.filter((w) => !/^non/.test(w));
            ok = (!pos.length || new RegExp(pos.join('|'), 'i').test(tl)) && !neg.some((w) => new RegExp(w, 'i').test(tl)) && (!/\bpermanent\b/.test(kind) || isPermanentCard(DB[g.def]));
          }
        }
        const mv = withPart.match(/mana value (\d+) or (less|greater)/);
        if (ok && mv) ok = mv[2] === 'less' ? (DB[g.def].cmc || 0) <= +mv[1] : (DB[g.def].cmc || 0) >= +mv[1];
        return ok;
      };
      if (!who.flatMap((w) => cardsIn(w, 'graveyard')).some(fits)) return false;
      continue;
    }
    if (/graveyard|library|hand|exile/.test(ph)) continue;
    const phrase = ph.replace(/ (?:to|from|into|onto|with(?! (?:mana value|power|toughness|flying|a counter|an? [+-]1\/[+-]1 counter|defender|reach))|gets?|gains?|deals?|and(?! toughness)|until|that|if) .*$/, '').trim();
    if (!phrase) continue;
    try {
      if (!legalTargets(phrase, AI, c).length) return false;
    } catch (e) {
      return true;
    }
  }
  return true;
}

// Modes the AI knows how to use well.
const AI_MODES = new Set(['normal', 'back', 'adventure', 'fuse', 'flashback', 'escape', 'foretold', 'plotted', 'impulse', 'hideaway', 'fromGraveyard',
  'mayhem', 'gyPermit', 'handPermit', 'disturb', 'aftermath', 'prototype', 'surge', 'spectacle', 'prowl', 'freerunning', 'overload', 'cleave', 'mtmte', 'impending', 'warp', 'awaken', 'bestow', 'harmonize', 'omen', 'coram', 'freecast', 'retrace']);

// Every way the AI could cast something right now, best option per card.
function options(filter = () => true) {
  const units = totalMana(sources(AI));
  const out = [];
  const pool = [
    ...cardsIn(AI, 'hand').filter((c) => !isLand(c) || DB[c.def].faces.length > 1),
    ...cardsIn(AI, 'command').filter((c) => c.isCommander),
    ...cardsIn(AI, 'graveyard'),
    ...cardsIn(AI, 'exile'),
    // Mystic Forge & co.: the top card of its library
    ...libTop(AI, 1).map(card).filter((c) => c && !isLand(c) && topAccess(AI).filters.length),
    // King Narfi's Betrayal & co.: the player's exiled cards the AI may cast
    ...FOES().flatMap((o) => cardsIn(o, 'exile')).filter((c) => c.mayPlay === AI || c.mayPlayFree === AI || linkedOk(AI, c)),
    ...FOES().flatMap((o) => cardsIn(o, 'graveyard')).filter((c) => c.mayCastFromGy === AI),
    // Sen Triplets: spells from your hand, cast with the AI's mana
    ...FOES().flatMap((o) => (handControl(AI, o) ? cardsIn(o, 'hand').filter((c) => !isLand(c) || DB[c.def].faces.length > 1) : [])),
  ];
  // Vision, Spectral Synthezoid: one free spell a turn — save it for the most expensive card it can be used on
  const permitCard = cardsIn(AI, 'hand').filter((c) => castOptions(AI, c).some((o) => o.mode === 'handPermit')).sort((x, y) => (DB[y.def].cmc || 0) - (DB[x.def].cmc || 0))[0];
  for (const c of pool) {
    if (c.aiSkip === G.s.turn || !entryPayable(c, AI)) continue;
    let best = null;
    for (const opt of castOptions(AI, c)) {
      const extra = opt.other && idea(AI, 'costs') ? otherCostPrice(opt.other, c) : 0;
      if ((!(AI_MODES.has(opt.mode) || opt.permit) && !(opt.mode === 'altcost' && idea(AI, 'costs'))) || (opt.other && !(extra > 0))) continue;
      if (opt.mode === 'handPermit' && c.zone === 'hand' && (!permitCard || permitCard.iid !== c.iid)) continue;
      if (opt.payLife && G.s.players[AI].life - opt.payLife < 12) continue; // Bolas's Citadel: don't pay itself into danger
      if (!timingOk(AI, c, opt)) continue;
      if (opt.mode === 'bestow' && !cardsIn(AI, 'battlefield').some(isCreature)) continue;
      // retrace (Six): only with a spare land to discard — it has made its land drop or has plenty of lands out
      if (opt.mode === 'retrace') {
        const handLands = cardsIn(AI, 'hand').filter(isLand).length;
        const out = cardsIn(AI, 'battlefield').filter(isLand).length;
        if (!handLands || !((G.s.landsPlayed || 0) >= landsAllowed(AI) || handLands > 1 || out >= 6)) continue;
      }
      const cost = opt.cost || '';
      if (!cost && !opt.free && !opt.other) continue; // uncastable (no mana cost)
      const eff = effectiveCost(AI, c, opt);
      const hasX = /\{X\}/.test(cost);
      let pay = payCost(cost, sources(AI, { convoke: hasKw(c, 'convoke'), improvise: hasKw(c, 'improvise'), delve: hasKw(c, 'delve'), self: c.iid }), { extraGeneric: eff.generic, maxX: hasX ? 20 : 0, minX: 1 });
      if (!pay) continue;
      if (hasX) { // "target creature with mana value X": only the X that fits something worth it
        const ax = aimedX(spellText({ ...c, face: opt.face || 0 }), pay.x, AI, c);
        if (ax === null) continue;
        if (ax !== undefined) { pay = payCost(cost, sources(AI, { convoke: hasKw(c, 'convoke'), improvise: hasKw(c, 'improvise'), delve: hasKw(c, 'delve'), self: c.iid }), { extraGeneric: eff.generic, maxX: ax, minX: ax }); if (!pay) continue; }
      }
      const f = DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0];
      const fc = { ...c, face: opt.face || 0 };
      const perm = isPermanentCard({ faces: [f] }) && opt.mode !== 'adventure';
      const text = perm ? etbText(fc) : spellText(fc);
      const o = { c, pay, opt, perm, text, a: analyze(text, pay.x), pump: perm ? null : pumpOf(text), u: pay.payers.length + pay.special.length };
      o.role = roleOf(o, f);
      o.score = scoreSpell(c, pay, opt);
      if (extra && o.score > 0) o.score = Math.max(-1, o.score - extra);
      o.spare = units - o.u;
      if (!filter(o)) continue;
      if (!best || o.score > best.score || (o.score === best.score && o.u < best.u)) best = o; // the same spell for less mana
    }
    if (best) out.push(best);
  }
  return out;
}

// What an instant-speed card is for, so the AI knows when to hold it.
function roleOf(o, f) {
  const instant = /\bInstant\b/.test(f.typeLine) || hasKw(o.c, 'flash');
  if (!instant) return 'sorcery';
  if (o.a.counterspell) return 'counter';
  if (o.a.fog) return 'fog';
  if (o.pump) return 'trick';
  if (o.perm && /Creature/.test(f.typeLine)) return 'flash';
  if (o.a.removal || o.a.burn || o.a.bounce) return 'removal';
  return 'value';
}

// Mana the AI keeps open on its own turn for counterspells and instant-speed removal.
function endStepNeed() {
  return reserveMana(true);
}
function reserveMana(onlyEnd = false) {
  // Ultimecia, Time Sorceress: keep the mana for "at the beginning of your end step, you may pay {4}{U}{U}{B}{B} and exile
  // eight cards from your graveyard. If you do, transform ~" (an extra turn) once the graveyard is ready
  let endStep = 0;
  if (G.s.active === AI) for (const c of cardsIn(AI, 'battlefield')) {
    const m = oracle(c).match(/At the beginning of your end step, you may pay ((?:\{[^}]+\})+) and exile (\w+) cards? from your graveyard\. If you do, transform/i);
    if (!m) continue;
    const need = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[m[2].toLowerCase()] || +m[2] || 1;
    const pc = parseCost(m[1]); const cost = pc.generic + pc.pips.length;
    if (cardsIn(AI, 'graveyard').length >= need && totalMana(sources(AI)) >= cost) endStep = Math.max(endStep, cost);
  }
  if (onlyEnd) return endStep;
  const held = options((o) => ['counter', 'removal', 'fog'].includes(o.role));
  if (!held.length) return endStep;
  let r = endStep;
  const counter = held.filter((o) => o.role === 'counter').sort((x, y) => x.u - y.u)[0];
  if (counter) r += counter.u;
  const removal = held.filter((o) => o.role === 'removal').sort((x, y) => x.u - y.u)[0];
  if (removal && G.s.turn > 4) r += removal.u;
  return r;
}

// Pick the best set of spells for the mana available (a small knapsack), and return the one to cast first.
function planMain(post) {
  let units = totalMana(sources(AI));
  let all = options().filter((o) => o.score > 0);
  // hold instants for the opponent's turn unless they're worth casting now
  let now = all.filter((o) => {
    if (o.role === 'counter' || o.role === 'fog' || o.role === 'trick') return false;
    if (o.role === 'removal') {
      curWardSpare = o.spare;
      const t = o.a.removal ? bestTarget(FOES(), o.a.removal.phrase) : o.a.bounce ? bestTarget(FOES(), o.a.bounce.phrase) : null;
      curWardSpare = Infinity;
      return (t && removalWorth(t) >= (casualAI() ? 9 : 7)) || (post && G.s.turn > 8 && o.score > (casualAI() ? 9 : 6));
    }
    if (o.role === 'flash' || o.role === 'value') return false; // cast at the end of the opponent's turn instead
    return true;
  });
  if (idea(AI, 'finisher') && !post) { const f = now.find((o) => o.score >= 500); if (f) return f; }
  if (!post) { // a Ninja waits for combat, with its mana, when an attacker is sure to get through
    const wait = now.filter((o) => ninjaPlan(o.c)), cost = wait.length ? Math.min(...wait.map((o) => ninjaPlan(o.c))) : 0;
    if (wait.length) { now = now.filter((o) => !wait.includes(o)); all = all.filter((o) => !wait.includes(o)); units = Math.max(0, units - cost); }
  }
  if (idea(AI, 'mana')) return planWithHeld(now, all, units);
  if (!now.length) return null;
  const budget = Math.max(0, units - (G.s.turn <= 3 ? 0 : reserveMana()));
  const cand = now.sort((x, y) => y.score - x.score).slice(0, 10);
  let bestSet = [];
  let bestVal = 0;
  for (let mask = 1; mask < 1 << cand.length; mask++) {
    let u = 0;
    let v = 0;
    const set = [];
    for (let k = 0; k < cand.length; k++) if (mask & (1 << k)) {
      u += cand[k].u;
      v += cand[k].score;
      set.push(cand[k]);
    }
    if (u <= budget && v > bestVal) {
      bestVal = v;
      bestSet = set;
    }
  }
  // a bomb is worth tapping out for
  const bomb = cand.filter((o) => o.score >= 12).sort((x, y) => y.score - x.score)[0];
  if (bomb && bomb.score > bestVal) return bomb;
  if (!bestSet.length) return null;
  // ramp first (it may pay for the rest), then the most expensive
  bestSet.sort((x, y) => y.u - x.u);
  const ramp = bestSet.find((o) => o.a.ramp || (o.perm && DB[o.c.def].produced.length && !isCreature({ ...o.c, zone: 'battlefield' })));
  return ramp || bestSet[0];
}

// ------------------------------------------------------------ trying a spell out
// Some spells can't be judged from a few keywords (Toxic Deluge, Living Death, Curse of the Swine, Insurrection, a sweeper when it is
// about to die). The AI plays those on the spot in its head: cast it, look at the table, put everything back.
const imagined = new Map(); // "iid|mode" → { turn, score }
const oddSpell = (o) => {
  const a = o.a;
  if (o.perm || a.counterspell || a.fog || o.pump) return false;
  if (a.wipe || a.massDamage || a.steal || a.edict) return true;
  return !(a.removal || a.burn || a.bounce || a.draw || a.ramp || a.token || a.tutor || a.drain || a.reanimate || a.regrowth || a.counters || a.teamPump || a.pump || a.gain || a.venture || a.initiative || a.extraTurn)
    && (!/until end of turn/i.test(o.text) || /(?:all|each) (?:other )?creatures? gets? -/i.test(o.text)) && !/extra turn|take control of target player|control target player/i.test(o.text);
};
const lifeValue = (l) => (l <= 0 ? -300 : 0.35 * l + 12 * Math.log(l + 1));
export function standing(pid) {
  const side = (p) => {
    let v = lifeValue(G.s.players[p].life) - (G.s.players[p].poison || 0) * 3 + Math.min(8, cardsIn(p, 'hand').length) * 2;
    for (const c of cardsIn(p, 'battlefield')) if (!c.phasedOut) v += isLand(c) && !isCreature(c) ? 1.8 : threat(c) * (c.pacifiedBy ? 0.2 : 1);
    return v;
  };
  if (!inGame(pid)) return -1000;
  const foes = opponents(pid).filter(inGame).map(side).sort((a, b) => b - a);
  if (!foes.length) return 1000;
  const hit = crackBack(pid, []), life = G.s.players[pid].life;
  return side(pid) - foes[0] - foes.slice(1).reduce((a, b) => a + b, 0) * 0.45 - (hit >= life ? 45 : hit * lifeWeight(life) * 0.4) - (opponents(pid).length - foes.length) * -60;
}
async function imagine(h, o) {
  const s = G.s, before = withReadCache(() => standing(AI));
  const snap = JSON.stringify({ s, nextId: 0 }), queued = eventQueue.slice(), rnd = Math.random;
  const hooksWere = { ...h }, trgWere = Object.getOwnPropertyDescriptors(TRG), budgetWas = CH().budget, seen = [...G.listeners], undoWas = G.undo ? G.undo.length : 0;
  const all = seatChoosers(chooserFor('p'));
  let val = null, timer;
  // Everything the app hangs on the engine (dialogs, redraws, payments) is unplugged meanwhile. In the app some of these are getters (ui.js:
  // T.choosers), so they are redefined, never assigned; and all of it happens inside the try, so whatever goes wrong is put back.
  const plug = (k, value) => Object.defineProperty(TRG, k, { configurable: true, enumerable: true, writable: true, value });
  try {
    for (const k of Object.keys(h)) if (typeof h[k] === 'function') h[k] = async () => {};
    h.render = () => {}; h.say = () => false; h.playerChooser = all.p; h.attackTargets = hooksWere.attackTargets; h.envFor = null; h.payFor = null;
    G.listeners.clear();
    const envOf = (pid) => ({ ...aiEnv(h, { me: pid }), choosers: all, respond: undefined, aiCounter: undefined });
    for (const k of Object.keys(trgWere)) if (typeof TRG[k] === 'function') plug(k, async () => {});
    plug('choosers', all); plug('render', () => {}); plug('confirm', async () => true);
    plug('castFree', (pid, iid, x = {}) => castFreeThrough(pid, iid, envOf(pid), x));
    plug('payMana', async (pid, cost, label, x = {}) => { const p = await envOf(pid).pay(pid, cost, label, x); if (!p) return false; applyPayment(pid, p); return true; });
    G.simming = true;
    CH().budget = Math.max(0, o.spare || 0);
    const env = { ...aiEnv(h, { x: o.pay.x || undefined }), choosers: all, respond: undefined, aiCounter: undefined };
    const run = (async () => { await castThrough(AI, o.c.iid, o.opt, env); await settle(); return true; })();
    const ok = await Promise.race([run.catch(() => false), new Promise((r) => { timer = setTimeout(() => r('late'), 2500); })]);
    if (ok === 'late') unstick();
    if (ok === true) val = withReadCache(() => standing(AI)) - before;
  } catch (e) { val = null; } finally {
    clearTimeout(timer);
    const bfv = (G.s.bfv || 0) + 1;
    if (G.s !== s) G.s = s;
    restoreInPlace(snap);
    G.s.bfv = bfv; // nothing worked out about the imagined board may be mistaken for the real one
    eventQueue.length = 0; eventQueue.push(...queued);
    Object.assign(h, hooksWere); for (const k of Object.keys(h)) if (!(k in hooksWere)) delete h[k];
    for (const k of Object.keys(TRG)) if (!(k in trgWere)) delete TRG[k];
    Object.defineProperties(TRG, trgWere);
    for (const fn of seen) G.listeners.add(fn);
    if (G.undo && G.undo.length > undoWas) G.undo.length = undoWas;
    CH().budget = budgetWas; Math.random = rnd;
    G.simming = false;
  }
  return val;
}
async function tryOdd(h) {
  if (!idea(AI, 'imagine') || G.simming) return;
  for (const [k, v] of imagined) if (v.turn !== G.s.turn || v.s !== G.s) imagined.delete(k);
  const list = options((o) => oddSpell(o)).filter((o) => !(imagined.get(`${o.c.iid}|${o.opt.mode || ''}`) || {}).fresh).sort((a, b) => (DB[b.c.def].cmc || 0) - (DB[a.c.def].cmc || 0)).slice(0, 3);
  for (const o of list) {
    const v = await imagine(h, o);
    const bar = casualAI() ? 3 : 1.5;
    imagined.set(`${o.c.iid}|${o.opt.mode || ''}`, { turn: G.s.turn, s: G.s, fresh: true, score: v === null || v < bar ? -1 : Math.min(30, v + 2) });
  }
  // the other big plays: how the table really looks afterwards counts as much as what the card promises
  if (!idea(AI, 'trial')) return;
  const more = options((o) => !oddSpell(o) && !['counter', 'fog', 'trick', 'flash', 'value'].includes(o.role) && (DB[o.c.def].cmc || 0) >= 3 && o.score > 0 && o.score < 500)
    .filter((o) => !(imagined.get(`${o.c.iid}|${o.opt.mode || ''}`) || {}).fresh).sort((a, b) => b.score - a.score).slice(0, 3);
  if (more.length < 2) return; // nothing to choose between
  for (const o of more) {
    const k = `${o.c.iid}|${o.opt.mode || ''}`, was = imagined.get(k), said = was && was.said !== undefined ? was.said : o.score, v = await imagine(h, o);
    if (v === null) continue;
    imagined.set(k, { turn: G.s.turn, s: G.s, fresh: true, said, score: said * 0.5 + Math.max(-10, Math.min(24, v)) * 0.5 });
  }
}

// Everything competes for the same mana: spells to cast now, and instants worth more on somebody else's turn.
// If the best use of the mana is to hold it, hold it; if a big play is worth more than a counterspell, tap out.
let heldMana = 0;
function planWithHeld(now, all, units) {
  heldMana = 0;
  const nowSet = new Set(now);
  const holdValue = (o) => {
    if (o.role === 'counter') return 4.5 + Math.min(3, FOES().length);
    if (o.role === 'removal') { const t = o.a.removal ? bestTarget(FOES(), o.a.removal.phrase) : null; return t ? Math.min(7, 2 + removalWorth(t) * 0.5) : 2.5; }
    if (o.role === 'flash' || o.role === 'value') return o.score * 0.95;
    if (o.role === 'fog') return G.s.players[AI].life < 15 ? 4 : 0.5;
    return o.role === 'trick' ? 1.5 : 0;
  };
  const end = Math.min(units, endStepNeed());
  const cards = [...now.sort((x, y) => y.score - x.score).slice(0, 9).map((o) => ({ o, v: o.score, now: true })),
    ...[...options((o) => o.role === 'counter' || o.role === 'fog'), ...all.filter((o) => !nowSet.has(o) && !['counter', 'fog', 'sorcery'].includes(o.role))]
      .map((o) => ({ o, v: holdValue(o), now: false })).filter((x) => x.v > 0).sort((x, y) => y.v - x.v).slice(0, 3)];
  let best = null;
  for (let mask = 1; mask < 1 << cards.length; mask++) {
    let u = end, v = 0, held = 0;
    for (let k = 0; k < cards.length; k++) if (mask & (1 << k)) { u += cards[k].o.u; if (u > units) break; v += cards[k].v; if (!cards[k].now) held += cards[k].o.u; }
    if (u <= units && (!best || v > best.v + 1e-9)) best = { v, mask, held };
  }
  if (!best) return null;
  heldMana = best.held + end;
  const set = cards.filter((x, k) => x.now && best.mask & (1 << k)).map((x) => x.o).sort((x, y) => y.u - x.u);
  if (!set.length) return null;
  const ramp = set.find((o) => o.a.ramp || (o.perm && DB[o.c.def].produced.length && !isCreature({ ...o.c, zone: 'battlefield' })));
  return ramp || set[0];
}

// What it costs to pay for a spell with something other than mana (0 or less: the AI would rather not).
function otherCostPrice(text, c) {
  const t = String(text).toLowerCase().replace(/\.$/, '');
  const W = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  let m;
  if ((m = t.match(/^pay (\d+) life$/))) return G.s.players[AI].life - +m[1] >= 15 ? Math.max(0.1, +m[1] * lifeWeight(G.s.players[AI].life)) : -1;
  if ((m = t.match(/^exile (\w+) (?:other )?cards? from your graveyard$/))) return cardsIn(AI, 'graveyard').filter((x) => x.iid !== c.iid).length >= (W[m[1]] || +m[1] || 99) ? 0.3 : -1;
  if (/^sacrifice a(?:nother)? creature$/.test(t)) { const f = cardsIn(AI, 'battlefield').filter((x) => isCreature(x) && x.iid !== c.iid).sort((x, y) => cardValue(x) - cardValue(y))[0]; return f && cardValue(f) < 4 ? Math.max(0.5, cardValue(f)) : -1; }
  if (/^discard a card$/.test(t)) { const h = cardsIn(AI, 'hand').filter((x) => x.iid !== c.iid); const spare = h.some(isLand) && cardsIn(AI, 'battlefield').filter(isLand).length >= 6; return h.length ? (spare ? 1 : 3) : -1; }
  return -1;
}

// Overrun, Overwhelming Stampede, Akroma's Will: what the attack looks like with the pump, against what it looks like without
function finisherScore(text, pay) {
  if (G.s.active !== AI || G.s.step === 'main2' || G.s.combat) return -1;
  const t = text.toLowerCase();
  const m = t.match(/creatures you control (?:get|gain|have) ([^.]*?)(?: until end of turn|\.)/) || (/^until end of turn/m.test(t) && t.match(/creatures you control (?:get|gain|have) ([^.]*)/));
  if (!m) return -1;
  const mine = cardsIn(AI, 'battlefield').filter(isCreature);
  if (!mine.length) return -1;
  const q = m[1].match(/\+(\d+|x)\/\+(\d+|x)/);
  const x = /number of creatures you control/.test(t) ? mine.length : /greatest power/.test(t) ? Math.max(...mine.map(power)) : pay.x || 0;
  const num = (z) => (z === 'x' ? x : +z || 0);
  const kws = ['trample', 'flying', 'double strike', 'first strike', 'menace', 'haste', 'indestructible', 'deathtouch', 'lifelink'].filter((k) => t.includes(k));
  if (!q && !kws.length) return -1;
  const foes = FOES().filter(inGame);
  const swing = () => Math.max(...foes.map((d) => { const ids = planAttack(AI, d); return ids.length ? scoreAttack(AI, ids, d).score : 0; }));
  const before = swing();
  if (before >= 1000) return -1; // already winning without it
  const was = mine.map((c) => [c, c.eot, c.eotGrants]);
  let after;
  try {
    after = freshRead(() => {
      for (const c of mine) { c.eot = { p: ((c.eot || {}).p || 0) + (q ? num(q[1]) : 0), t: ((c.eot || {}).t || 0) + (q ? num(q[2]) : 0) }; c.eotGrants = [...(c.eotGrants || []), ...kws]; }
      return swing();
    });
  } finally { for (const [c, e, g] of was) { if (e === undefined) delete c.eot; else c.eot = e; if (g === undefined) delete c.eotGrants; else c.eotGrants = g; } G.s.bfv = (G.s.bfv || 0) + 1; }
  if (after >= 1000) return 500;
  return after - before > 9 ? Math.min(12, (after - before) * 0.5) : -1;
}

// kept for tests and the end-of-turn window
function castable() {
  return options().filter((o) => o.score > 0).sort((a, b) => b.score - a.score);
}
export { castable as __test_castable, planMain as __test_plan };

async function castSpell(h, plan) {
  const s = G.s;
  const snap = JSON.stringify({ s, nextId: 0 });
  const queued = eventQueue.length;
  CH().budget = Math.max(0, plan.spare || 0);
  try {
    await castThrough(AI, plan.c.iid, plan.opt, aiEnv(h, { x: plan.pay.x || undefined }));
  } catch (e) {
    if (!(e instanceof Cancelled)) throw e;
    if (G.s === s) {
      if (eventQueue.length > queued) eventQueue.length = queued;
      restoreInPlace(snap);
    }
    if (card(plan.c.iid)) card(plan.c.iid).aiSkip = G.s.turn;
  } finally {
    CH().budget = 0;
  }
  h.render();
  await settle();
}

function playLand(h) {
  const s = G.s;
  if ((s.landsPlayed || 0) >= landsAllowed(AI)) return false;
  const lands = cardsIn(AI, 'hand').filter((c) => landOptions(AI, c).length);
  // lands from the top of the library or exile the AI may play
  for (const c of [...cardsIn(AI, 'exile'), ...FOES().flatMap((o) => cardsIn(o, 'exile')), ...(gyLandsOk(AI) ? [] : cardsIn(AI, 'graveyard'))]) if (isLand(c) && landsFrom(AI, c) && landOptions(AI, c).length) lands.push(c);
  // Courser of Kruphix & co.: a land on top of its library
  { const t = libTop(AI, 1)[0]; if (t && isLand(card(t)) && topAccess(AI).lands) lands.push(card(t)); }
  // Crucible of Worlds, Ramunap Excavator, Mole Man: lands from its graveyard (played before the ones in hand)
  const fromGy = gyLandsOk(AI) ? cardsIn(AI, 'graveyard').filter((c) => landOptions(AI, c).length) : [];
  lands.push(...fromGy);
  // Sen Triplets: your lands too
  for (const o of FOES()) if (handControl(AI, o) && s.handControl.lands) for (const c of cardsIn(o, 'hand')) if (landOptions(AI, c).length) lands.push(c);
  for (let i = lands.length - 1; i >= 0; i--) if (!entryPayable(lands[i], AI)) lands.splice(i, 1); // Lotus Vale with nothing to sacrifice
  if (!lands.length) return false;
  const want = neededColors();
  landWanted = !idea(AI, 'lands') || oneMoreManaHelps();
  const landsOnField = cardsIn(AI, 'battlefield').filter(isLand).length;
  // bounce lands: great with a land to pick back up, useless with none
  const karoo = (c) => /When [^.]+ enters, return a land you control to its owner's hand/i.test(oracle(c));
  const landScore = (c) => scoreLandForColors(c, want) + (karoo(c) ? (landsOnField ? 2 : -20) : 0) + (c.zone === 'graveyard' ? 1.5 : 0);
  lands.sort((a, b) => landScore(b) - landScore(a));
  const l = lands[0];
  if (karoo(l) && !landsOnField) return false;
  const opts = landOptions(AI, l);
  // MDFC spell // land: only play the land side when short on lands
  const landsOut = cardsIn(AI, 'battlefield').filter(isLand).length;
  const pick = opts.length > 1 ? opts[opts.length - 1] : opts[0] || { face: 0 };
  if (opts.length && !/\bLand\b/.test(DB[l.def].faces[0].typeLine) && landsOut >= 5) return false;
  playLandThrough(AI, l.iid, pick.face);
  h.render();
  return true;
}

async function planeswalkers(h) {
  // Oath of Teferi lets each one go twice; The Chain Veil gives each one another go
  for (let round = 0; round < 4; round++) {
    const before = G.s.log.length;
    await planeswalkersOnce(h);
    if (!(await chainVeil(h)) && G.s.log.length === before) break;
    if (G.s.log.length === before) break;
  }
}

// The Chain Veil: worth it once every planeswalker has used its ability and at least one has a good one left
async function chainVeil(h) {
  const pws = cardsIn(AI, 'battlefield').filter((c) => isType(c, 'Planeswalker'));
  if (!pws.length || pws.some((pw) => loyaltyUsesLeft(pw) > 0)) return false;
  for (const c of cardsIn(AI, 'battlefield')) {
    const ab = activatedAbilities(c).find((a) => a.kind === 'ability' && /activate one of its loyalty abilities once this turn/i.test(a.text));
    if (!ab || (ab.tap && c.tapped)) continue;
    if (ab.mana && !payCost(ab.mana, sources(AI).filter((m) => m.iid !== c.iid || !ab.tap))) continue;
    const r = await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
    h.render();
    return r !== false;
  }
  return false;
}

async function planeswalkersOnce(h) {
  for (const pw of cardsIn(AI, 'battlefield').filter((c) => isType(c, 'Planeswalker'))) {
    if (loyaltyUsesLeft(pw) <= 0 || pw.zone !== 'battlefield') continue;
    const loyalty = pw.counters.loyalty || 0;
    const abilities = activatedAbilities(pw).filter((ab) => ab.kind === 'loyalty');
    if (!abilities.length) continue;
    const mineCreatures = cardsIn(AI, 'battlefield').filter(isCreature).length;
    // how much damage could come at this planeswalker next turn (your creatures, minus the AI's possible blockers)
    const danger = Math.max(0, Math.max(0, ...FOES().map((o) => cardsIn(o, 'battlefield').filter((x) => isCreature(x) && !x.pacifiedBy).reduce((n, x) => n + Math.max(0, power(x)), 0)))
      - cardsIn(AI, 'battlefield').filter((x) => isCreature(x) && !x.tapped).reduce((n, x) => n + Math.max(0, power(x)), 0) / 2);
    // X abilities: work out the best X (and target) first, then score it like a fixed cost
    const planX = (ab) => {
      if (!ab.x) return null;
      const t = ab.text.toLowerCase();
      const up = ab.label.startsWith('+');
      if (up) return { x: Math.max(1, Math.min(3, loyalty)), cost: Math.max(1, Math.min(3, loyalty)) };
      const max = loyalty; // −X can use every counter, but a planeswalker left on 0 dies
      const keep = (x) => (x >= loyalty ? -4 : 0);
      let m;
      if ((m = t.match(/deals x damage to (?:target|up to one target|each of up to \w+ targets?|target tapped) ?([a-z ]*)/)) && !/each creature/.test(t)) {
        const foes = legalTargets(/planeswalker/.test(m[1]) ? 'creature or planeswalker' : 'creature', AI, pw).filter((c) => FOES().includes(c.controller) && !hasKw(c, 'indestructible') && (!/tapped/.test(t) || c.tapped));
        let best = null;
        for (const c of foes) {
          const need = isCreature(c) ? Math.max(1, toughness(c) - (c.damage || 0)) : (c.counters.loyalty || 0);
          if (need > max) continue;
          const v = threat(c) - need * 0.6 + keep(need);
          if (!best || v > best.v) best = { x: need, v, target: c.iid };
        }
        if (!best && /any target|player/.test(t) && max >= 2) return { x: max - 1, cost: -(max - 1), bonus: (max - 1) * 0.8 };
        return best ? { x: best.x, cost: -best.x, bonus: best.v, target: best.target } : { x: 0, cost: 0, bonus: -99 };
      }
      if (/deals x damage to each creature/.test(t)) {
        let best = { x: 0, v: -99 };
        for (let x = 1; x <= max; x++) {
          const loss = (pid) => cardsIn(pid, 'battlefield').filter((c) => isCreature(c) && toughness(c) - (c.damage || 0) <= x && !hasKw(c, 'indestructible')).reduce((n, c) => n + cardValue(c), 0);
          const v = FOES().reduce((n, o) => n + loss(o), 0) - loss(AI) - x * 0.5 + keep(x);
          if (v > best.v) best = { x, v };
        }
        return { x: best.x, cost: -best.x, bonus: best.v };
      }
      if ((m = t.match(/(?:mana value x|mana value equal to x)/))) {
        // tutor/reanimate by mana value: take the best card it can reach
        const kind = (t.match(/for an? ([a-z ]+?) card with mana value/) || [])[1];
        const pool = /graveyard/.test(t) ? cardsIn(AI, 'graveyard') : /search your library/.test(t) ? cardsIn(AI, 'library').filter((c) => !kind || matchesFilter(c, kind)) : [];
        const pick = pool.filter((c) => (DB[c.def].cmc || 0) < loyalty && !isLand(c)).sort((a, b) => cardValue(b) - cardValue(a))[0];
        if (!pick && /search your library/.test(t)) return { x: 0, cost: 0, bonus: -99 };
        const x = pick ? DB[pick.def].cmc || 0 : Math.max(1, loyalty - 1);
        return { x, cost: -x, bonus: pick ? cardValue(pick) : x * 0.8 };
      }
      // tokens, counters, mill, stun…: as big as possible while keeping it alive
      const x = Math.max(1, loyalty - 1);
      return { x, cost: -x, bonus: /create x|x \+1\/\+1 counters/.test(t) ? x * 1.6 : x * 0.6 };
    };
    const value = (ab) => {
      if (ab.x) {
        if (!understood(ab.text, pw)) return -99;
        const px = planX(ab);
        if (!px || px.bonus <= -50 || loyalty + px.cost < 0) return -99;
        ab.plan = px;
        let v = px.bonus + px.cost * 0.8;
        if (loyalty + px.cost === 0) v -= 4;
        if (danger >= loyalty + px.cost && loyalty + px.cost > 0) v -= 2;
        return v;
      }
      if (loyalty + ab.cost < 0) return -99;
      const a = analyze(ab.text);
      let v = 0;
      if (a.removal) {
        const t = bestTarget(FOES(), a.removal.phrase);
        v += t ? removalWorth(t) - (casualAI() ? 3 : 0) : -6;
      }
      if (a.bounce) {
        const t = bestTarget(FOES(), a.bounce.phrase);
        v += t ? threat(t) / 2 : -4;
      }
      if (a.burn) v += /creature/.test(a.burn.to) ? (bestTarget(FOES(), 'creature', (t) => toughness(t) - t.damage <= a.burn.amount) ? 4 : -3) : a.burn.amount * 0.8;
      if (a.wipe) v += foesThreat() - threatLevel(AI);
      if (a.token) v += 2.5 * (a.token.count || 1);
      if (a.draw) v += 1.8 * a.draw;
      if (a.counters) v += mineCreatures ? 2 : -2;
      if (a.teamPump) v += mineCreatures * 1.5;
      if (a.ramp || a.ritual) v += 1.5;
      if (a.gain || a.drain) v += 1;
      if (a.tutor) v += 2;
      if (/untap/i.test(ab.text)) v += 0.5;
      // Jace, the Mind Sculptor's ultimate: exiling your library wins the game
      if (/exile all cards from target (?:player|opponent)'s library/i.test(ab.text)) v += 25;
      if (/^look at the top card of target player's library/i.test(ab.text)) v += 1.5;
      if (!knownEffect(ab.text)) v -= 3;
      if (!understood(ab.text, pw)) return -99; // the engine can't do it properly: leave it alone
      v += ab.cost * 0.8; // loyalty is worth keeping
      if (loyalty + ab.cost === 0) v -= 4;
      // keep it alive: if your board can kill it after this ability, favour going up
      if (danger >= loyalty + ab.cost && loyalty + ab.cost > 0) v -= 2 + (ab.cost < 0 ? 2 : 0);
      if (ab.cost <= -6 && loyalty + ab.cost >= 0 && knownEffect(ab.text)) v += 6; // ultimate
      return v;
    };
    const pick = [...abilities].sort((x, y) => value(y) - value(x))[0];
    if (!pick || value(pick) < -50) continue;
    if (pick.x && pick.plan) {
      CH().nextX = pick.plan.x;
      if (pick.plan.target) CH().prefer = { iid: pick.plan.target };
    }
    await safely(h, () => activateAbility(AI, pw, pick, aiEnv(h)));
    CH().nextX = null;
    CH().prefer = null;
    h.render();
  }
}

// Run an action; if it gets cancelled halfway, put everything back.
async function safely(h, fn) {
  const s = G.s;
  const snap = JSON.stringify({ s, nextId: 0 });
  const queued = eventQueue.length;
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof Cancelled)) throw e;
    if (G.s === s) {
      if (eventQueue.length > queued) eventQueue.length = queued;
      restoreInPlace(snap);
    }
    return false;
  } finally {
    await settle();
  }
}

// Move unattached equipment onto the best creature when the AI can pay the equip cost.
async function equipGear(h) {
  // the best wearer is the best attacker: one that can swing now, evasive if possible
  const wear = (c) => cardValue(c) + (canAttack(c) ? 4 : 0) + (evasive(c) ? 3 : 0) + (c.isCommander ? 2 : 0) - (c.pacifiedBy ? 20 : 0);
  const creatures = () => cardsIn(AI, 'battlefield').filter((c) => isCreature(c)).sort((a, b) => (idea(AI, 'gear') ? wear(b) - wear(a) : cardValue(b) - cardValue(a)));
  if (!creatures().length) return;
  for (const eq of cardsIn(AI, 'battlefield').filter((c) => hasSubtype(c, 'Equipment') && !isCreature(c))) {
    const worn = eq.attachedTo && card(eq.attachedTo) && card(eq.attachedTo).zone === 'battlefield' ? card(eq.attachedTo) : null;
    if (worn && !idea(AI, 'gear')) continue;
    if (worn && !((worn.pacifiedBy || !isCreature(worn) || worn.controller !== AI) || (canAttack(worn) ? false : creatures().some((x) => canAttack(x) && power(x) >= 1 && G.s.step !== 'main2')))) continue;
    // the cheapest equip ability after reductions (Puresteel Paladin's granted equip {0}, Fighter Class, Auriok Steelshaper …)
    const free = freeFirstEquip(AI);
    const best = creatures().find((x) => x.iid !== eq.iid);
    const abs = activatedAbilities(eq).filter((x) => x.kind === 'equip' && (!x.filter || creatures().some((y) => matchesFilter(y, x.filter))));
    const cost = (x) => (free ? '' : reducedAbilityCost(AI, eq, x, x.mana, best));
    const mv = (x) => { const pc = parseCost(cost(x)); return pc.generic + pc.pips.length; };
    const ab = abs.sort((a, b) => mv(a) - mv(b))[0];
    if (!ab || (cost(ab) && !payCost(cost(ab), sources(AI, { ability: true, equip: true })))) continue;
    await safely(h, () => activateAbility(AI, eq, ab, aiEnv(h)));
    h.render();
  }
}

// Fetch lands, Evolving Wilds, Terramorphic Expanse: "Sacrifice ~: Search your library for a … land card, put it onto the battlefield"
const FETCH = /^search your library for [^.]*?\b(?:land|plains|island|swamp|mountain|forest)\b[^.]*? put (?:it|that card|them|those cards|one)[^.]*? onto the battlefield/i;
const isFetch = (c) => /[^\n:]*Sacrifice (?:~|this \w+)[^\n:]*: Search your library for [^.]*?\b(?:land|Plains|Island|Swamp|Mountain|Forest)\b[^.]*?onto the battlefield/i.test(oracle(c));
async function crackLands(h, spare = Infinity) {
  const s0 = G.s;
  for (const c of cardsIn(AI, 'battlefield').filter((x) => !x.tapped && (isLand(x) || spare < Infinity))) {
    if (G.s !== s0) return;
    const ab = activatedAbilities(c).find((x) => x.kind === 'ability' && x.sac && FETCH.test(x.text || ''));
    if (!ab || (ab.tap && tapSick(c))) continue;
    if (ab.payLife && G.s.players[AI].life <= +ab.payLife + 4) continue;
    if (/discard|exile|another|other/i.test(ab.costText)) continue;
    if (ab.mana && (!payCost(ab.mana, sources(AI).filter((x) => x.iid !== c.iid)) || cmcOf(ab.mana) > (spare < Infinity ? spare : 0))) continue;
    await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
    h.render();
    await h.wait(G.settings.aiSpeed);
  }
}

// What an activated ability is worth right now, after its costs. Covers what useAbilities() leaves alone:
// abilities that sacrifice their own permanent or cost life, and removal, bounce, tutors and recursion.
function abilityWorth(c, ab) {
  if (ab.kind !== 'ability' || ab.sorcery && !(G.s.active === AI && /main/.test(G.s.step))) return -1;
  if (ab.untap || ab.removeCounters || ab.removeAll || ab.removeXFrom || ab.removeOneFrom || ab.removeAmong || ab.exileFromGy || ab.forage || ab.returnToHand || ab.exileSelf || ab.payEnergy || ab.tapOther || ab.tapXUntapped || ab.putCounters || ab.exert) return -1;
  if (/discard|exile|reveal|return|remove|\{X\}/i.test(ab.costText)) return -1;
  if (ab.tap && (c.tapped || (tapSick(c)))) return -1;
  c.usedAbilities = c.usedAbilities || {};
  if (usedUp(c, ab) || c.aiAbilityTurn === `${G.s.turn}|${ab.raw}`) return -1;
  const life = G.s.players[AI].life, text = ab.text || '', a = analyze(text), t = text.toLowerCase();
  // "Activate only if …", "only during combat": not while that isn't so (or can't be told)
  if (/activate (?:this ability )?only /i.test(ab.raw || '')) {
    if (activationTiming(ab.raw, AI)) return -1;
    for (const q of activationConds(ab.raw)) if (evalCond(q.replace(/\bthis (?:creature|land|artifact|enchantment|permanent)\b/gi, '~'), { me: AI, src: c, did: [], unknown: [] }) !== true) return -1;
  }
  let v = 0;
  if (/\btarget\b/i.test(text) && !targetsAvailable(text, c)) return -1;
  if (FETCH.test(text)) v += 7;
  else if (/search your library/.test(t) && /into your hand/.test(t)) v += /land/.test(t) ? 3.5 : 6;
  if (a.draw && zoneOf(AI, 'library').length > 8) v += a.draw * (cardsIn(AI, 'hand').length >= 7 ? 0.5 : 3);
  if (a.removal) { const x = bestTarget(FOES(), a.removal.phrase, (k) => !(a.removal.verb === 'destroy' && hasKw(k, 'indestructible'))); const w = x ? removalWorth(x) : 0; v += w > (casualAI() ? 5 : 3) ? w : 0; }
  else if (a.burn) {
    const n1 = a.burn.amount || 0, x = /creature|any target/.test(a.burn.to || '') ? bestTarget(FOES(), 'creature', (k) => toughness(k) - (k.damage || 0) <= n1 && !hasKw(k, 'indestructible')) : null;
    const face = /any target|player|opponent/.test(a.burn.to || '');
    if (face && FOES().some((o) => n1 >= G.s.players[o].life)) v += 100;
    else v += Math.max(x ? removalWorth(x) : 0, face ? n1 * 0.4 : 0);
  } else if (a.bounce) { const x = bestTarget(FOES(), a.bounce.phrase); v += x && removalWorth(x) > 5 ? removalWorth(x) / 2 : 0; }
  if (a.token) { const q = t.match(/creates? [^.]*?(\d+)\/(\d+)/); v += q ? (+q[1] + +q[2]) * 0.8 : 2; }
  const gm = t.match(/return target ([a-z ]*?)cards? [^.]*?from your graveyard to (your hand|the battlefield)/);
  if (gm) { const g = cardsIn(AI, 'graveyard').filter((x) => !gm[1].trim() || matchesFilter(x, gm[1].trim())).sort((x, y) => cardValue(y) - cardValue(x))[0]; v += g ? cardValue(g) * (/battlefield/.test(gm[2]) ? 0.9 : 0.6) : 0; }
  if (a.drain) v += 1.5;
  if (!(v > 0)) return -1;
  // costs
  if (ab.mana) v -= cmcOf(ab.mana) * 0.35;
  if (ab.payLife) { if (life - (+ab.payLife || 99) < 10) return -1; v -= +ab.payLife * lifeWeight(life); }
  if (ab.sac) {
    const lands = cardsIn(AI, 'battlefield').filter(isLand).length;
    if (isLand(c)) v -= FETCH.test(text) ? 0 : lands >= 8 ? 3 : 9;
    else if (DB[c.def].produced.length) v -= lands >= 7 ? 1.5 : 8;
    else v -= Math.max(0.5, isCreature(c) ? threat(c) * 0.8 : engineValue(c, oracle(c)) + 0.5);
  }
  if (ab.sacOther) {
    const what = ab.sacOther[2].replace(/s$/, ''), k = { a: 1, an: 1, another: 1, two: 2, three: 3 }[ab.sacOther[1].toLowerCase()] || 9;
    const fodder = cardsIn(AI, 'battlefield').filter((x) => x.iid !== c.iid && matchesFilter(x, what)).sort((x, y) => cardValue(x) - cardValue(y)).slice(0, k);
    if (fodder.length < k) return -1;
    v -= fodder.reduce((p, x) => p + (isLand(x) ? 6 : threat(x) + 0.5), 0);
  }
  return v;
}
async function bestAbilities(h) {
  const s0 = G.s;
  for (let guard = 0; guard < 6 && G.s === s0 && !s0.winner; guard++) {
    let best = null;
    const units = totalMana(sources(AI));
    for (const c of cardsIn(AI, 'battlefield')) for (const ab of activatedAbilities(c)) {
      const v = withReadCache(() => abilityWorth(c, ab));
      if (!(v > 1.2) || (best && v <= best.v)) continue;
      const own = ab.tap || ab.sac ? sources(AI).filter((x) => x.iid !== c.iid) : sources(AI);
      if (ab.mana && (!payCost(ab.mana, own) || units - cmcOf(ab.mana) < heldMana)) continue;
      best = { c, ab, v };
    }
    if (!best) return;
    best.c.aiAbilityTurn = `${G.s.turn}|${best.ab.raw}`;
    await safely(h, () => activateAbility(AI, best.c, best.ab, aiEnv(h)));
    if (G.s === s0 && card(best.c.iid)) best.c.aiAbilityTurn = card(best.c.iid).aiAbilityTurn = `${G.s.turn}|${best.ab.raw}`; // a cancelled one isn't tried again
    h.render();
    await h.wait(G.settings.aiSpeed);
  }
}
// "{R}: ~ gets +1/+0 until end of turn": pour the leftover mana into an attacker that gets through (or wins its fight)
async function firebreathe(h) {
  const s0 = G.s;
  if (!s0.combat) return;
  for (const i of [...s0.combat.attackers]) {
    const c = card(i);
    if (!c || c.controller !== AI || c.zone !== 'battlefield') continue;
    const ab = activatedAbilities(c).find((x) => x.kind === 'ability' && !x.tap && !x.sac && !x.sacOther && !x.payLife && /^(?:\{[^}]+\})+$/.test(x.costText || '') && /^~ gets \+\d+\/[+-]\d+ until end of turn\.?$/i.test(x.text || ''));
    if (!ab) continue;
    const bl = (s0.combat.blocks[i] || []).map(card).filter(Boolean);
    const q = ab.text.match(/\+(\d+)\/([+-]\d+)/);
    for (let guard = 0; guard < 12 && G.s === s0 && card(i) && card(i).zone === 'battlefield'; guard++) {
      if (!payCost(ab.mana, sources(AI)) || (+q[2] < 0 && toughness(c) + +q[2] <= 0)) break;
      const was = fight(c, bl), next = fight(c, bl, { [c.iid]: { p: +q[1], t: +q[2] } });
      if (!(next.through > was.through || next.dead.length > was.dead.length || (was.aDies && !next.aDies) || (bl.length && !was.dead.length && !guard))) break;
      const p0 = power(c);
      await safely(h, () => activateAbility(AI, card(i), ab, aiEnv(h)));
      if (G.s !== s0 || !card(i) || power(card(i)) <= p0) break;
      h.render();
    }
  }
}

// Class levels, level up, face-down creatures, companions.
async function upgrades(h) {
  for (const c of cardsIn(AI, 'battlefield')) {
    if (c.faceDown && !c.manifestedNonCreature) {
      const m = oracle({ ...c, faceDown: false }).match(/(?:^|\n)(?:Morph|Megamorph|Disguise) ((?:\{[^}]+\})+)/);
      if (m && payCost(m[1], sources(AI))) await safely(h, () => turnFaceUp(AI, c, aiEnv(h)));
      continue;
    }
    for (const ab of activatedAbilities(c)) {
      // Gwen Stacy → Ghost-Spider: transform first thing in the main phase when the other side is clearly better
      // (so a hasty back face can attack this turn)
      if (ab.kind === 'ability' && /^Transform ~\./i.test(ab.text || '') && !c.face && DB[c.def].faces.length > 1 && !ab.sac && !/Discard|Pay \d+ life|Sacrifice|Exile/i.test(ab.costText)) {
        if (ab.tap && (c.tapped || (tapSick(c)))) continue;
        if (!(G.s.active === AI && /main/.test(G.s.step) && !G.s.stack)) continue;
        if (cardValue({ ...c, face: 1 }) < cardValue(c) + 2) continue;
        if (ab.mana && !payCost(ab.mana, sources(AI).filter((m) => m.iid !== c.iid || !ab.tap))) continue;
        await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
        h.render();
        break;
      }
      if (ab.kind !== 'classlevel' && ab.kind !== 'levelup') continue;
      if (!payCost(ab.mana, sources(AI))) continue;
      await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
      h.render();
      break;
    }
  }
  for (const c of cardsIn(AI, 'command').filter((x) => x.isCompanion)) {
    if (payCost('{3}', sources(AI)) && totalMana(sources(AI)) >= 3 + 2) await safely(h, () => companionToHand(AI, c, aiEnv(h)));
  }
}

// Spend leftover mana on simple activated abilities (draw, transform, tokens, counters).
async function useAbilities(h) {
  const s0 = G.s;
  // Oft-Nabbed Goat: an opponent's permanent whose ability only its opponents may activate (draw a card, take the Goat)
  if (G.s.active === AI && /main/.test(G.s.step) && !G.s.stack) {
    for (const c of FOES().flatMap((o) => cardsIn(o, 'battlefield'))) {
      if (G.s !== s0) return;
      for (const ab of activatedAbilities(c)) {
        if (!/Only your opponents may activate this ability/i.test(ab.raw || ab.text || '')) continue;
        if (ab.mana && !payCost(ab.mana, sources(AI))) continue;
        c.aiNabTurn = c.aiNabTurn || {};
        if (c.aiNabTurn[AI] === G.s.turn) continue;
        c.aiNabTurn[AI] = G.s.turn;
        await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
        h.render();
        await h.wait(G.settings.aiSpeed);
        break;
      }
    }
  }
  for (const c of cardsIn(AI, 'battlefield')) {
    if (G.s !== s0) return;
    // Currency Converter & co.: cash in cards exiled with it before using its other {T} ability
    const exiledWithIt = Object.values(G.s.cards).some((x) => x.zone === 'exile' && x.exiledWith === c.iid);
    const abs = activatedAbilities(c).filter((ab) => !/exiled with ~/i.test(ab.text || '') || exiledWithIt);
    abs.sort((a, b) => (/exiled with ~/i.test(b.text || '') ? 1 : 0) - (/exiled with ~/i.test(a.text || '') ? 1 : 0));
    // Loot, the Pathfinder: a damage ability that finishes an opponent goes before anything else that taps the same creature
    { const lethalBurn = (ab) => { const an = analyze(ab.text || ''); return an.burn && /any target|player|opponent/.test(an.burn.to || '') && FOES().some((o) => (an.burn.amount || 0) >= G.s.players[o].life); }; abs.sort((a, b) => (lethalBurn(b) ? 1 : 0) - (lethalBurn(a) ? 1 : 0)); }
    for (const ab of abs) {
      // no legal target, no activation (Villainous Hideout with no Villain): the ability would just waste the mana
      if (ab.kind === 'ability' && /\btarget\b/i.test(ab.text || '') && !targetsAvailable(ab.text, c)) continue;
      // Prepared: cast a copy of its spell when it does something useful
      if (ab.kind === 'prepared') {
        const f1 = DB[c.def].faces[1];
        const a = analyze(f1 ? f1.oracle || '' : '');
        if (G.s.active === AI && /main/.test(G.s.step) && !G.s.stack && (a.draw || a.token || a.burn || a.counters || a.drain || a.removal) && payCost(ab.mana || '{0}', sources(AI))) {
          await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
          h.render();
          await h.wait(G.settings.aiSpeed);
        }
        continue;
      }
      // Rooms: unlock a locked door when the mana's there (a sorcery-speed special action)
      if (ab.kind === 'unlock') {
        if (G.s.active === AI && /main/.test(G.s.step) && !G.s.stack && payCost(ab.mana || '{0}', sources(AI))) {
          await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
          h.render();
          await h.wait(G.settings.aiSpeed);
        }
        continue;
      }
      // Koh, the Face Stealer: pick up a stolen card's abilities once there's one worth having
      if (ab.kind === 'ability' && /Choose a creature card exiled with ~/i.test(ab.text || '') && G.s.active === AI && /main/.test(G.s.step) && !G.s.stack && G.s.players[AI].life > 10) {
        const best = Object.values(G.s.cards).filter((x) => x.zone === 'exile' && x.exiledWith === c.iid && /(?:^|\n)(?:When|Whenever|At)\b|\{[^}]+\}[^\n:]*:/.test((DB[x.def].faces[0] || {}).oracle || ''))[0];
        if (best && !c.kohChosen) {
          await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
          h.render();
        }
        continue;
      }
      if (ab.kind !== 'ability' || ab.sac || /Discard|Pay \d+ life|Exile|Sacrifice/i.test(ab.costText)) continue;
      const a = analyze(ab.text);
      const prolif = a.proliferate && (cardsIn(AI, 'battlefield').some((x) => Object.entries(x.counters || {}).some(([k, v]) => v > 0 && k !== '-1/-1' && k !== 'stun')) ||
        FOES().some((o) => cardsIn(o, 'battlefield').some((x) => (x.counters || {})['-1/-1'] > 0) || G.s.players[o].poison > 0));
      if (!(a.draw || a.transform || a.token || a.selfCounters || a.counters || a.investigate || a.drain || a.burn || prolif)) continue;
      if (a.transform && c.face) continue; // already transformed
      // one-shot damage (exhaust, "activate only once"): save it for something that matters or lethal
      if (a.burn && (ab.exhaust || ab.once) && !(a.draw || a.token)) {
        const amt = a.burn.amount || 0;
        const t = bestTarget(FOES(), 'creature', (x) => toughness(x) - x.damage <= amt && !hasKw(x, 'indestructible'));
        const lethal = /any target|player|opponent/.test(a.burn.to || '') && FOES().some((o) => amt >= G.s.players[o].life);
        if (!lethal && (!t || removalWorth(t) < 4 + (casualAI() ? 2 : 0))) continue;
      }
      c.usedAbilities = c.usedAbilities || {};
      if (c.usedAbilities[ab.raw] === G.s.turn || usedUp(c, ab)) continue;
      if (ab.tap && (c.tapped || (tapSick(c)))) continue;
      if (ab.untap || ab.removeCounters) continue;
      if (ab.mana && !payCost(ab.mana.replace(/\{X\}/g, ''), sources(AI).filter((m) => m.iid !== c.iid || !ab.tap))) continue;
      await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
      h.render();
      await h.wait(G.settings.aiSpeed);
    }
  }
}

// Emry, Lurker of the Loch: "{T}: Choose target artifact card in your graveyard. You may cast that card this turn." —
// used before spells are planned, and only when there's a card in the graveyard the rest of the mana can pay for
async function gyCastPermits(h) {
  if (G.s.active !== AI || !/main/.test(G.s.step) || G.s.stack) return;
  for (const c of cardsIn(AI, 'battlefield')) {
    for (const ab of activatedAbilities(c)) {
      const em = (ab.text || '').match(/^Choose target ([a-z ]+?) card in your graveyard\. You may cast that card this turn\.?$/i);
      if (!em || ab.kind !== 'ability') continue;
      if (ab.tap && (c.tapped || (tapSick(c)))) continue;
      const src = sources(AI).filter((m) => m.iid !== c.iid || !ab.tap);
      const ok = cardsIn(AI, 'graveyard').some((g) => matchesFilter({ ...g, zone: 'hand' }, em[1].toLowerCase()) && !isLand(g) && g.mayCastFromGyTurn !== G.s.turn
        && payCost(((ab.mana || '') + (DB[g.def].faces[0].manaCost || DB[g.def].manaCost || '')).replace(/\{X\}/g, ''), src));
      if (!ok) continue;
      await safely(h, () => activateAbility(AI, c, ab, aiEnv(h)));
      h.render();
      await h.wait(G.settings.aiSpeed);
    }
  }
}

// ------------------------------------------------------------ ninjutsu and sneak
const HITS = /(?:deals?|dealt) combat damage to (?:a player|an opponent|one or more players)/i;
const manaUnits = (cost) => (String(cost || '').match(/\{[^}]+\}/g) || []).reduce((n, x) => n + (/^\{\d+\}$/.test(x) ? +x.slice(1, -1) : 1), 0);
// before combat: how much mana to keep for this card's ninjutsu or sneak, or 0 to just cast it
function ninjaPlan(c) {
  if (!['hand', 'command'].includes(c.zone)) return 0;
  const ab = zoneAbilities(c).find((x) => x.kind === 'ninjutsu'), cost = ab ? ab.mana : (oracle(c).match(/(?:^|\n)Sneak ((?:\{[^}]+\})+)/) || [])[1];
  if (!cost || !isCreature({ ...c, zone: 'battlefield', controller: AI }) || !payCost(cost, sources(AI))) return 0;
  const safe = cardsIn(AI, 'battlefield').some((a) => a.iid !== c.iid && canAttack(a) && power(a) > 0 && (a.token || (DB[a.def].cmc || 0) <= 3) && !HITS.test(oracle(a)) && FOES().some((o) => !G.s.players[o].lost && !cardsIn(o, 'battlefield').some((b) => isCreature(b) && !b.tapped && canBlock(b, a))));
  return safe ? manaUnits(cost) : 0;
}
// after blocks: swap an unblocked attacker for something better
async function ninjaStrike(h) {
  const s = G.s, tried = new Set();
  for (let guard = 0; guard < 4 && G.s === s && s.combat && !s.winner; guard++) {
    const pool = unblockedAttackers(AI).map(card);
    if (!pool.length) return;
    const cb = s.combat, hit = (x) => Math.max(0, power(x)) * (hasKw(x, 'double strike') ? 2 : 1);
    const aim = (x) => (cb.targets || {})[x.iid] || P;
    let best = null;
    for (const c of [...cardsIn(AI, 'hand'), ...cardsIn(AI, 'command'), ...cardsIn(AI, 'graveyard')]) {
      if (tried.has(c.iid) || c.aiSkip === s.turn || !isCreature({ ...c, zone: 'battlefield', controller: AI })) continue;
      const ab = zoneAbilities(c).find((x) => x.kind === 'ninjutsu' && payCost(x.mana, sources(AI)));
      const opt = !ab && castOptions(AI, c).find((o) => o.mode === 'sneak' && timingOk(AI, c, o) && payCost(o.cost || '', sources(AI, { self: c.iid }), { extraGeneric: effectiveCost(AI, c, o).generic }));
      if (!ab && !opt) continue;
      const me = { ...c, zone: 'battlefield', controller: AI }, gets = threat(me) + (HITS.test(oracle(c)) ? 5 : 0);
      for (const x of pool) {
        const t = aim(x), foe = s.players[t], total = pool.filter((y) => aim(y) === t).reduce((n, y) => n + hit(y), 0);
        if (foe && total >= foe.life && total - hit(x) + hit(me) < foe.life) continue; // it was about to win
        // a card goes back to hand (time lost, but its "enters" ability works again); a token is gone
        const costs = x.token ? threat(x) : (DB[x.def].cmc || 0) * 0.7 + 0.5 - (/\benters\b/i.test(oracle(x)) ? 1.5 : 0) + (HITS.test(oracle(x)) ? 4 : 0) + (x.isCommander ? 3 : 0) + (cardsIn(AI, 'battlefield').some((a) => a.attachedTo === x.iid) ? 4 : 0);
        const gain = gets - costs + (hit(me) - hit(x)) * 0.5;
        if (gain > 1.5 && (!best || gain > best.gain)) best = { c, ab, opt, x, gain };
      }
    }
    if (!best) return;
    const { c, ab, opt, x } = best;
    tried.add(c.iid);
    await safely(h, () => (ab ? useZoneAbility(AI, c.iid, { ...ab, aiPick: x.iid }, aiEnv(h)) : castThrough(AI, c.iid, { ...opt, aiPick: x.iid }, aiEnv(h))));
    if (G.s !== s) return;
    h.render();
    await h.wait(G.settings.aiSpeed);
  }
}

// Cycling, unearth, plot, foretell, encore… when there's nothing better to do with the mana.
async function zoneActions(h, post) {
  const s = G.s;
  for (const c of [...cardsIn(AI, 'graveyard'), ...cardsIn(AI, 'hand'), ...libTop(AI, 1).map(card).filter(Boolean)]) {
    if (G.s !== s) return;
    for (const ab of zoneAbilities(c)) {
      if (ab.kind === 'dredge' || ab.kind === 'ninjutsu' || ab.kind === 'forecast' || ab.kind === 'reinforce' || ab.kind === 'transmute') continue;
      if (ab.other) continue;
      if (ab.mana && !payCost(ab.mana, sources(AI))) continue;
      if (ab.kind === 'cycling') {
        const lands = cardsIn(AI, 'battlefield').filter(isLand).length;
        const deadCard = isLand(c) ? lands >= 7 : DB[c.def].cmc > lands + 3;
        if (!post || !deadCard) continue;
      }
      if ((ab.kind === 'unearth' || ab.kind === 'encore') && !(isCreature({ ...c, zone: 'battlefield' }) && power({ ...c, zone: 'battlefield' }) >= 3)) continue;
      if ((ab.kind === 'embalm' || ab.kind === 'eternalize' || ab.kind === 'scavenge') && !post) continue;
      if ((ab.kind === 'foretell' || ab.kind === 'plot' || ab.kind === 'suspend') && !post) continue;
      if (ab.kind === 'channel' && !knownEffect(ab.text)) continue;
      if (ab.kind === 'channel' && !post) continue;
      // Renew, "{2}{B}: Return this card from your graveyard to your hand": in the second main phase, when it does something
      if (ab.kind === 'gyAbility' && (!post || !knownEffect(ab.ab.text) || (/\btarget creature/i.test(ab.ab.text) && !cardsIn(AI, 'battlefield').some(isCreature)))) continue;
      await safely(h, () => useZoneAbility(AI, c.iid, ab, aiEnv(h)));
      h.render();
      break;
    }
  }
}

export async function aiMainPhase(h, post = false) {
  const s0 = G.s;
  const wait = () => h.wait(G.settings.aiSpeed);
  if (playLand(h)) await wait();
  if (idea(AI, 'fetch')) await crackLands(h);
  await upgrades(h);
  // with The Chain Veil out, use the planeswalkers (and the Veil) before mana goes to spells
  if (!post && cardsIn(AI, 'battlefield').some((c) => isType(c, 'Planeswalker')) && cardsIn(AI, 'battlefield').some((c) => /activate one of its loyalty abilities once this turn/i.test(oracle(c)))) await planeswalkers(h);
  if (G.s === s0) await gyCastPermits(h);
  for (let guard = 0; guard < 20 && G.s === s0 && !G.s.winner; guard++) {
    for (const v of imagined.values()) v.fresh = false; // the board moved on: look again
    try { await tryOdd(h); } catch (e) { console.error('AI look-ahead', e); } // thinking ahead must never cost the AI its turn
    if (G.s !== s0) return;
    const plan = withReadCache(() => planMain(post));
    if (!plan) break;
    await castSpell(h, plan);
    if (G.s !== s0) return;
    if (playLand(h)) await wait(); // a land drop unlocked by an extra-land effect
    await wait();
  }
  if (G.s !== s0) return;
  await planeswalkers(h);
  if (G.s === s0) await equipGear(h);
  if (G.s === s0) await zoneActions(h, post);
  if (G.s === s0 && post && idea(AI, 'abilities')) await bestAbilities(h);
  if (G.s === s0 && post) await useAbilities(h);
}

// ------------------------------------------------------------ instant speed
/**
 * The AI gets a chance to act at instant speed:
 *  'attackers'  you declared attackers (removal on a big attacker, a flash blocker, a fog)
 *  'blocks'     it has blocked your attackers (pump a blocker to win the fight)
 *  'ownBlocked' you blocked its attackers (pump an attacker, or remove a blocker)
 *  'endStep'    the end of your turn (flash creatures, card draw, removal, abilities)
 */
export async function aiInstantWindow(h, kind) {
  const s0 = G.s;
  if (!s0 || s0.winner || s0.phase !== 'play') return;
  for (let guard = 0; guard < 4 && G.s === s0 && !s0.winner; guard++) {
    const play = withReadCache(() => chooseInstant(kind)); // nothing changes while it thinks: rate each permanent once
    if (!play) break;
    CH().prefer = play.target || null;
    try {
      await castSpell(h, play.o);
    } finally {
      CH().prefer = null;
    }
    if (G.s !== s0) return;
    h.render();
    await h.wait(Math.min(600, G.settings.aiSpeed));
  }
  if (kind === 'ownBlocked' && G.s === s0) await ninjaStrike(h);
  if (kind === 'ownBlocked' && G.s === s0 && idea(AI, 'firebreath')) await firebreathe(h);
  if (kind === 'endStep') heldMana = 0;
  if (kind === 'endStep' && G.s === s0 && idea(AI, 'abilities')) await bestAbilities(h);
  if (kind === 'endStep' && G.s === s0) await useAbilities(h);
}

function chooseInstant(kind) {
  const s = G.s;
  const cb = s.combat;
  const opts = options((o) => o.role !== 'sorcery' && o.role !== 'counter');
  if (!opts.length) return null;
  const myLife = s.players[AI].life;
  const theirLife = s.players[P].life;
  // the life of whoever an attacker of ours is going at (in 1v1, the opponent)
  const lifeAt = (aid) => {
    const t = (cb && cb.targets && cb.targets[aid]) || P;
    const who = s.players[t] ? t : card(t) ? card(t).controller : P;
    return (s.players[who] || s.players[P]).life;
  };
  const removalTargets = (o) => {
    const phrase = o.a.removal ? o.a.removal.phrase : o.a.bounce ? o.a.bounce.phrase : o.a.burn && /creature|any target/.test(o.a.burn.to) ? 'creature' : null;
    if (!phrase) return [];
    let list = legalTargets(phrase, AI).filter((c) => FOES().includes(c.controller) && wardAffordable(c, o.spare));
    if (o.a.burn && !o.a.removal) list = list.filter((c) => isCreature(c) && toughness(c) - (c.damage || 0) <= o.a.burn.amount && !hasKw(c, 'indestructible'));
    if (o.a.removal && o.a.removal.verb === 'destroy') list = list.filter((c) => !hasKw(c, 'indestructible'));
    return list;
  };
  let best = null;
  const consider = (o, gain, target) => {
    if (gain > 0 && (!best || gain > best.gain)) best = { o, gain, target };
  };
  if (kind === 'attackers' && cb) {
    const atk = cb.attackers.map(card).filter(Boolean);
    const blocks = planBlocks(AI, cb.attackers);
    const through = atk.reduce((n, a) => n + ((cb.targets || {})[a.iid] && cb.targets[a.iid] !== AI ? 0 : fight(a, (blocks[a.iid] || []).map(card)).through), 0);
    const dying = through >= myLife;
    for (const o of opts) {
      if (o.role === 'fog' && (dying || through >= myLife * 0.4)) consider(o, dying ? 100 : through * lifeWeight(myLife), null);
      if (o.role === 'removal') {
        for (const t of removalTargets(o).filter((c) => cb.attackers.includes(c.iid))) {
          // casual: don't spend removal on a creature that's attacking somebody else
          const d = (cb.targets || {})[t.iid];
          if (casualAI() && d && d !== AI && !(card(d) && card(d).controller === AI)) continue;
          const r = fight(t, (blocks[t.iid] || []).map(card));
          const gain = removalWorth(t) + r.through * lifeWeight(myLife) + (dying && r.through ? 50 : 0) - (casualAI() ? 7 : 4);
          consider(o, gain, { iid: t.iid });
        }
      }
      if (o.role === 'flash') {
        // a surprise blocker that eats an attacker or saves a lot of damage
        const proto = { ...o.c, zone: 'battlefield', controller: AI, tapped: false, sick: true, damage: 0 };
        for (const a of atk) {
          if (!canBlock(proto, a)) continue;
          const r = fight(a, [proto]);
          const gain = (r.aDies ? threat(a) : 0) + (r.dead.length ? -threat(proto) * 0.5 : 2) + (dying ? 20 : 0);
          consider(o, gain, null);
        }
      }
    }
  }
  if ((kind === 'blocks' || kind === 'ownBlocked') && cb) {
    const mine = kind === 'blocks' ? 'blockers' : 'attackers';
    for (const aid of cb.attackers) {
      const a = card(aid);
      if (!a) continue;
      const bl = (cb.blocks[aid] || []).map(card).filter(Boolean);
      if (!bl.length && kind === 'blocks') continue;
      // in a pod: only fights this seat is part of (its own blockers, or its own attackers)
      if (kind === 'blocks' && !bl.some((b) => b.controller === AI)) continue;
      if (kind === 'ownBlocked' && a.controller !== AI) continue;
      const base = fight(a, bl);
      for (const o of opts) {
        if (o.role === 'trick' && o.pump) {
          const mineList = mine === 'blockers' ? bl.filter((b) => b.controller === AI) : [a];
          for (const m of mineList) {
            const r = fight(a, bl, { [m.iid]: o.pump });
            let gain = 0;
            if (mine === 'blockers') {
              if (base.dead.includes(m.iid) && !r.dead.includes(m.iid)) gain += threat(m) + 1;
              if (!base.aDies && r.aDies) gain += threat(a) + 1;
            } else {
              if (base.aDies && !r.aDies) gain += threat(a) + 1;
              for (const d of r.dead) if (!base.dead.includes(d)) gain += threat(card(d));
              const extra = r.through - base.through;
              if (extra > 0) {
                const total = cb.attackers.reduce((n, i) => n + (card(i) ? fight(card(i), (cb.blocks[i] || []).map(card).filter(Boolean)).through : 0), 0);
                const tl = lifeAt(aid);
                gain += extra * lifeWeight(tl) + (total < tl && total + extra >= tl ? 100 : 0);
              }
            }
            consider(o, gain - 1.5, { iid: m.iid });
          }
        }
        if (o.role === 'removal' && kind === 'ownBlocked' && bl.length) {
          // kill a blocker so the attacker survives or gets through
          for (const t of removalTargets(o).filter((c) => bl.some((b) => b.iid === c.iid))) {
            const rest = bl.filter((b) => b.iid !== t.iid);
            const r = fight(a, rest);
            const gain = threat(t) + (base.aDies && !r.aDies ? threat(a) : 0) + (r.through - base.through) * lifeWeight(lifeAt(aid)) - 3;
            consider(o, gain, { iid: t.iid });
          }
        }
      }
    }
  }
  if (kind === 'endStep') {
    for (const o of opts) {
      if (o.role === 'fog' || o.role === 'trick') continue;
      if (o.role === 'removal') {
        const t = removalTargets(o).sort((x, y) => removalWorth(y) - removalWorth(x))[0];
        if (t && removalWorth(t) >= 4) consider(o, removalWorth(t), { iid: t.iid });
        else if (o.a.burn && /any target|player/.test(o.a.burn.to) && FOES().some((f) => o.a.burn.amount >= s.players[f].life)) consider(o, 100, { player: FOES().find((f) => o.a.burn.amount >= s.players[f].life) });
        continue;
      }
      if (o.score > 0) consider(o, o.score, null);
    }
  }
  return best ? { o: best.o, target: best.target } : null;
}

// Crew vehicles / saddle mounts that would make good attackers.
export async function aiPrepareCombat(h) {
  for (const v of cardsIn(AI, 'battlefield')) {
    for (const ab of activatedAbilities(v)) {
      if (ab.kind !== 'crew' && ab.kind !== 'saddle') continue;
      if (ab.kind === 'crew' && (isCreature(v) || v.crewedTurn === G.s.turn)) continue;
      // a vehicle that just came in can't attack, so don't tap creatures to crew it
      if (ab.kind === 'crew' && v.sick && !hasKw(v, 'haste')) continue;
      if (ab.kind === 'saddle' && v.saddledTurn === G.s.turn) continue;
      const helpers = cardsIn(AI, 'battlefield').filter((x) => isCreature(x) && !x.tapped && x.iid !== v.iid && (x.sick || power(x) < (ab.n || 0) || !canAttack(x)));
      const total = helpers.reduce((a, x) => a + Math.max(0, power(x)), 0);
      if (total < (ab.n || 0)) continue;
      await safely(h, () => activateAbility(AI, v, ab, aiEnv(h)));
      h.render();
    }
  }
}

// ------------------------------------------------------------ combat
function potentialBlockers(pid) {
  return cardsIn(pid, 'battlefield').filter((c) => isCreature(c) && !c.tapped && !c.pacifiedBy);
}

export function aiChooseAttackers() {
  return withReadCache(() => aiChooseAttackersRaw());
}
// In a pod: plan an attack against each opponent and go after the one where it's worth the most
// (a lethal swing first, then the best trade, leaning toward the biggest threat).
let plannedDefender = null;
// Poking a player who is far behind while somebody else runs away with the game helps nobody but the leader:
// the attackers stay home as blockers instead, unless it's a real hit (a quarter of that player's life).
export function picksOn(pid, d, dmg) {
  if (!idea(pid, 'politics') || opponents(pid).length < 2) return false;
  return lead(pid, d) < 0.65 && (dmg || 0) < G.s.players[d].life * 0.25 && opponents(pid).some((o) => o !== d && lead(pid, o) > 1.5);
}
function aiChooseAttackersRaw() {
  plannedDefender = null;
  if (!multiplayer()) return planAttack(AI);
  let best = null;
  for (const d of FOES()) {
    const ids = planAttack(AI, d);
    if (!ids.length) continue;
    const sc = scoreAttack(AI, ids, d);
    if (!sc.lethal && picksOn(AI, d, sc.dmg)) continue;
    let v = (sc.lethal ? 2000 : sc.score) + threatOf(AI, d) * 0.5;
    if (!sc.lethal && idea(AI, 'politics') && FOES().length > 1) {
      // a point of damage isn't worth more just because that player is nearly dead: that's how the weakest player gets picked on
      const l = G.s.players[d].life, even = FOES().reduce((a, o) => a + G.s.players[o].life, 0) / FOES().length;
      v += (sc.dmg || 0) * ((lifeWeight(Math.max(1, even)) - lifeWeight(Math.max(1, l - (sc.dmg || 0)))) * 0.7 + (lead(AI, d) - 1) * 0.8);
    }
    if (!best || v > best.v) best = { ids, d, v };
  }
  plannedDefender = best ? best.d : null;
  return best ? best.ids : [];
}

// Which player/planeswalker/battle each attacker goes after.
export function aiAttackTargets(attackers) {
  return withReadCache(() => aiAttackTargetsRaw(attackers));
}
function aiAttackTargetsRaw(attackers) {
  const targets = {};
  const D = plannedDefender && inGame(plannedDefender) ? plannedDefender : P; // the player this attack is aimed at
  const jaceSafe = G.s.noAttackJace && G.s.noAttackJace.turn === G.s.turn && G.s.noAttackJace.owner === D;
  const pws = cardsIn(D, 'battlefield').filter((c) => isType(c, 'Planeswalker') && !(jaceSafe && hasSubtype(c, 'Jace'))).sort((a, b) => (b.counters.loyalty || 0) - (a.counters.loyalty || 0));
  const battles = cardsIn(AI, 'battlefield').concat(cardsIn(D, 'battlefield')).filter((c) => isType(c, 'Battle') && c.controller === D);
  const totalPower = attackers.reduce((a, i) => a + Math.max(0, power(card(i))), 0);
  const lethal = totalPower >= G.s.players[D].life;
  const left = [...attackers].sort((a, b) => power(card(a)) - power(card(b)));
  if (!lethal) {
    for (const pw of pws) {
      let need = pw.counters.loyalty || 0;
      const sent = [];
      for (const i of left) {
        if (need <= 0) break;
        if (card(i).isCommander) continue;
        sent.push(i);
        need -= power(card(i));
      }
      if (need <= 0 && sent.length < left.length) for (const i of sent) {
        targets[i] = pw.iid;
        left.splice(left.indexOf(i), 1);
      }
    }
    for (const b of battles) {
      const i = left.find((x) => power(card(x)) >= (b.counters.defense || 0) && !card(x).isCommander);
      if (i && left.length > 1) {
        targets[i] = b.iid;
        left.splice(left.indexOf(i), 1);
      }
    }
  }
  for (const i of left) targets[i] = D;
  // Encore tokens, Legion Warboss & co.: a creature that must attack a specific player this turn goes there
  for (const i of attackers) { const c = card(i); const t = c && c.mustAttackPlayer; if (t && inGame(t) && (c.mustAttackTurn === G.s.turn || (c.mustAttackUntil || 0) > G.s.turn)) targets[i] = t; }
  return targets;
}

export function aiChooseBlocks(attackerIds) {
  return withReadCache(() => aiChooseBlocksRaw(attackerIds));
}
function aiChooseBlocksRaw(attackerIds) {
  return planBlocks(AI, attackerIds);
}

// End of turn: discard down to seven.
export function aiCleanup() {
  const hand = cardsIn(AI, 'hand');
  const max = maxHandSize(AI);
  if (hand.length <= max) return;
  const lands = cardsIn(AI, 'battlefield').filter(isLand).length;
  hand.sort((a, b) => {
    const va = isLand(a) ? (lands >= 7 ? 0 : 10) : 10 - Math.abs(DB[a.def].cmc - lands);
    const vb = isLand(b) ? (lands >= 7 ? 0 : 10) : 10 - Math.abs(DB[b.def].cmc - lands);
    return va - vb;
  });
  const toss = hand.slice(0, hand.length - max);
  toss.forEach((c) => discardCard(c.iid));
  log(AI, `${aiName(AI)} discards ${toss.map(nameTag).join(', ')} to hand size.`);
}

export { sources as manaSources, opp, checkLoss };
