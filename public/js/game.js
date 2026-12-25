// Turn structure, combat flow, and the AI turn driver.
// Handles the turn-based keywords too: phasing, day/night, echo, cumulative upkeep, vanishing,
// fading, suspend, rebound, impending, the monarch, extra turns and extra combats, and the
// "at the beginning of the next end step" clean-ups (dash, blitz, unearth, warp, mobilize…).
import { DB } from './data.js';
import {
  oracle, hasSubtype, isCreature, hasKw, power, toughness, combatDamage, canBlock, isLand, isType, kwCost, kwNum, canAttack, mustAttack, face, parseCost, typeLine,
} from './rules.js';
import {
  G, card, cardsIn, allOnField, zoneOf, move, draw, log, nameTag, aiSlaved, untapAll, cleanupDamage, stateBased, shuffle, opp, checkLoss,
  freshTurnStats, changeLife, setDayNight, setLife, sacrifice, addCounters, toBattlefield, cardName, queueEvent, noteHurt, discard as discardCard,
  tappedHook, inkshieldFlush, destroy, createToken, genericTokenDef, loseGame, nextStamp,
} from './state.js';
import { maxHandSize } from './statics.js';
import { fire, settle, T } from './triggers.js';
import { stripName, resolveEffects as resolveText } from './effects.js';
import {
  lead, aiMainPhase, aiChooseAttackers, aiChooseBlocks, aiCleanup, aiKeepHand, aiBottom, aiAttackTargets, aiPrepareCombat, aiPay, aiEnv,
  aiInstantWindow, asSeat,
} from './ai.js';
import { emptyPools, castFree, applyPayment, payOtherCost } from './cast.js';
import { combatDmgOf, cardValue, mustBeBlockedNow, hitBy } from './rules.js';
import { tooMany, capAttackers, illegalAttackers, legalizeBlocks, attackUnless, mustBlockEach, extraBlockTargets, drawnTo, blockCapacity, plansFor } from './blockrules.js';
import { seats, opponents, isAI, isPlayer, multiplayer, nextSeat, inGame, seatName, idea } from './state.js';
import { isGoaded, goadersOf, expireGoads, goadOk, leftOf, rightOf } from './state.js';
import { extraTurnSkipped, loyaltyAfter } from './replace.js';
import { rules, untapCaps, staysTapped, transformBan, stepSkipped } from './bans.js';
import { hostLock } from './worn.js';
import { attackTaxOf, attackBan, combatCosts, costSum } from './combatcost.js';

export { attackTaxOf };

// UI hooks, filled in by ui.js
export const hooks = {
  render: () => {},
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  respond: async () => 'resolve',
  askBlocks: async () => {},
  attackTargets: async (attackers) => Object.fromEntries(attackers.map((i) => [i, opp('p')])),
  turnStarted: () => {},
  envFor: null, // (pid) => cast.js env
};

export const run = { aiBusy: false };

const envFor = (pid) => (hooks.envFor ? hooks.envFor(pid) : aiEnv(hooks));
const who = (pid) => seatName(pid);
const aiName = (pid) => (multiplayer() ? seatName(pid) : 'AI');

// ------------------------------------------------------------ mulligans
export function mulligan(pid) {
  const pl = G.s.players[pid];
  for (const iid of [...zoneOf(pid, 'hand')]) move(iid, 'library');
  shuffle(pid);
  draw(pid, 7, true);
  pl.mulligans++;
}

export function bottomCount(pid) {
  const m = G.s.players[pid].mulligans;
  if (pid === 'p' && G.settings.unlimitedMulligans) return 0;
  return Math.max(0, m - (G.settings.freeMulligan ? 1 : 0));
}

export function aiMulligans() {
  for (const k of seats().filter(isAI)) asSeat(k, () => {
    while (!aiKeepHand() && G.s.players[k].mulligans < 4) mulligan(k);
    const b = bottomCount(k);
    if (b) aiBottom(b);
    const m = G.s.players[k].mulligans;
    log(k, m ? `${aiName(k)} mulligans ${m === 1 ? 'once' : m + ' times'} and keeps ${7 - b}.` : `${aiName(k)} keeps its opening seven.`);
  });
}

// Cards that do something from the opening hand: the Leylines and Gemstone Caverns start on the battlefield, the Chancellors (and Providence,
// Sphinx of Foresight, Devourer of Destiny) are revealed now and do their thing at the first upkeep or main phase
export async function openingHands() {
  const s = G.s, all = seats(), at = all.indexOf(s.first), order = [...all.slice(at), ...all.slice(0, at)];
  for (const pid of order) for (const c of cardsIn(pid, 'hand')) {
    const o = stripName((DB[c.def].faces[0] || {}).oracle || '', c);
    let m = o.match(/(?:^|\n)If (?:~|this card) is in your opening hand( and you're not the starting player)?, you may begin the game with (?:~|it|him|her|them) on the battlefield(?: with an? (\w+) counter on it\. If you do, (exile a card from your hand))?/i);
    const ask = (q) => (isAI(pid) ? !/your life total becomes/i.test(o) || s.players[pid].life < 26 : T.choosers[pid].confirm(cardName(c), q));
    if (m) {
      if ((m[1] && pid === s.first) || !(await ask(`Begin the game with ${cardName(c)} on the battlefield?`))) continue;
      if (G.s !== s) return;
      toBattlefield(c.iid, pid);
      c.sick = false;
      if (m[2]) addCounters(c, m[2], 1);
      log(pid, `${pid === 'p' ? 'You begin' : `${aiName(pid)} begins`} the game with ${nameTag(c)} on the battlefield.`);
      if (m[3]) { const did = await resolveText('Exile a card from your hand.', c, { me: pid, choosers: T.choosers }); log(pid, `${nameTag(c)}: ${did.join('; ')}.`); }
      continue;
    }
    m = o.match(/(?:^|\n)You may reveal (?:~|this card) from your opening hand\. If you do, ([^\n]+)/i);
    if (!m || !(await ask(`Reveal ${cardName(c)} from your opening hand?`))) continue;
    if (G.s !== s) return;
    log(pid, `${pid === 'p' ? 'You reveal' : `${aiName(pid)} reveals`} ${nameTag(c)} from the opening hand.`);
    const t = m[1].trim(), up = t.match(/^at the beginning of (the|your) first (upkeep|main phase of the game|main phase), (.+)$/i) || (t.match(/^(.+?) at the beginning of (your|the) first upkeep\.?$/i) || []).reduce((r, x, i, a) => (i === 1 ? [a[0], a[2], 'upkeep', a[1]] : r), null);
    if (up) (s.openers = s.openers || []).push({ pid, iid: c.iid, mine: /your/i.test(up[1]), at: /upkeep/i.test(up[2]) ? 'upkeep' : 'mainPhase', text: up[3] });
    else if (/^when each opponent casts their first spell of the game, counter that spell unless that player pays \{1\}/i.test(t)) s.players[pid].emblems = [...(s.players[pid].emblems || []), 'Whenever an opponent casts their first spell of the game, counter that spell unless that player pays {1}.']; // Chancellor of the Annex
  }
  await settle();
}
export async function startPlay() {
  G.s.phase = 'play';
  G.s.turn = 0;
  { const s = G.s; await openingHands(); if (G.s !== s) return; }
  await beginTurn(G.s.first);
}

function setStep(step) {
  G.s.step = step;
  emptyPools();
  // Vivien's Stampede: "At the beginning of the next main phase this turn, draw a card for each player who was dealt combat damage this turn."
  if (step === 'main2' && G.s.delayed) for (const d of G.s.delayed.filter((x) => x.at === 'main2' && x.turn === G.s.turn)) {
    G.s.delayed.splice(G.s.delayed.indexOf(d), 1);
    const k = seats().filter((p) => ((G.s.ts[p] || {}).combatDmgFromTypes || []).length).length;
    if (k) { draw(d.pid, k, true); log(d.pid, `Vivien's Stampede: ${d.pid === 'p' ? 'you draw' : 'draws'} ${k}.`); }
  }
}

// Pay a mana cost for an upkeep keyword. AI pays when it can; you get asked.
async function payOrNot(pid, cost, question) {
  if (isAI(pid)) {
    const p = await aiPay(pid, cost, question, {});
    if (!p) return false;
    applyPayment(pid, p);
    return true;
  }
  const yes = await T.confirm('Upkeep', question);
  if (!yes) return false;
  return T.payMana ? T.payMana(pid, cost, question) : true;
}

// ------------------------------------------------------------ turns
export async function beginTurn(pid) {
  const s = G.s;
  if (s.winner && !s.continueAfterWin) return hooks.render();
  const prevActive = s.active;
  // Arboria: did that player cast a spell or put a nontoken permanent onto the battlefield this turn?
  if (prevActive) s.idleTurn = { ...(s.idleTurn || {}), [prevActive]: !((s.ts[prevActive] || {}).spells > 0) && !cardsIn(prevActive, 'battlefield').some((c) => !c.token && c.enteredTurn === s.turn) };
  const prevSpells = prevActive ? s.ts[prevActive].spells : -1;
  s.lastTurnSpells = { total: seats().reduce((a, k) => a + ((s.ts[k] || {}).spells || 0), 0), max: Math.max(...seats().map((k) => (s.ts[k] || {}).spells || 0)) };
  s.turn++;
  if (s.sanctuary) delete s.sanctuary[pid];
  // nothing is on the stack between turns: clear any slot an interrupted spell or ability left behind
  s.stack = null;
  s.pstack = null;
  if (pid === 'p') { run.aiWin = 0; run.aiBusy = false; }
  s.turns = s.turns || Object.fromEntries(seats().map((k) => [k, 0]));
  s.turns[pid] = (s.turns[pid] || 0) + 1;
  s.active = pid;
  s.prevTurnOf = { ...(s.prevTurnOf || {}), [pid]: (s.lastTurnOf || {})[pid] }; // Goblin Rock Sled: "if it attacked during your last turn"
  s.lastTurnOf = { ...(s.lastTurnOf || {}), [pid]: s.turn }; // O-Kagachi: "during their last turn"
  s.landPlayed = false;
  s.landsPlayed = 0;
  s.extraLandThisTurn = 0;
  s.combat = null;
  s.lastTs = s.ts; // "if you lost life last turn"
  s.ts = freshTurnStats();
  s.handAtStart = Object.fromEntries(seats().map((k) => [k, cardsIn(k, 'hand').length])); // Mindstorm Crown
  log('turn', `${pid === 'p' ? 'Your turn' : `${aiName(pid)}'s turn`} ${s.turns[pid]} (round ${Math.ceil(s.turn / (multiplayer() ? seats().length : 2))})${s.extraTurnNow ? ' (extra turn)' : ''}`);
  // grudges fade: what an opponent did to this player a round ago matters less now
  if (s.grudge && s.grudge[pid]) for (const k of Object.keys(s.grudge[pid])) s.grudge[pid][k] *= 0.6;
  s.inExtraTurn = !!s.extraTurnNow;
  // Mindslaver / Emrakul: the controller of this turn
  s.slaved = null;
  if (s.slaveNext && s.slaveNext.of === pid) {
    const sl = s.slaveNext;
    s.slaveNext = null;
    if (isAI(sl.of) && sl.by === 'p') {
      if (sl.combatOnly) s.slaveCombat = { by: 'p', of: sl.of, turn: s.turn }; else s.slaved = { by: 'p', of: sl.of, turn: s.turn };
      log('sys', sl.combatOnly ? 'You control the AI during its combat this turn: you choose its attacks.' : 'You control the AI during this turn: you make all of its choices and see its hand.');
    } else log('sys', "The AI would control your turn — this playtester doesn't support that, so play your turn as the AI would.");
    if (sl.extraAfter) s.extraTurns[pid] = (s.extraTurns[pid] || 0) + 1;
  }
  s.extraTurnNow = false;
  s.monarchAtStart = s.monarch; // Knights of the Black Rose: "if you were the monarch as the turn began"
  setStep('untap');
  phasing(pid);
  // day / night
  dayNight(prevSpells);
  // Savor the Moment: "Skip the untap step of that turn."
  const skipU = s.inExtraTurn && (s.skipUntapExtra || []).includes(pid), noUntap = stepSkipped(pid, 'untap');
  if (skipU) {
    s.skipUntapExtra.splice(s.skipUntapExtra.indexOf(pid), 1);
    for (const c of cardsIn(pid, 'battlefield')) c.sick = false;
    log(pid, `${pid === 'p' ? 'Your' : seatName(pid) + "'s"} untap step is skipped this turn.`);
  } else if (noUntap) {
    for (const c of cardsIn(pid, 'battlefield')) c.sick = false;
    log(pid, `${pid === 'p' ? 'Your' : seatName(pid) + "'s"} untap step is skipped (${noUntap}).`);
  } else if (isAI(pid) || G.settings.autoUntap) {
    await pickUntaps(pid);
    if (G.s !== s) return;
    untapAll(pid);
  }
  else for (const c of cardsIn(pid, 'battlefield')) c.sick = false;
  // the "Your turn" banner as the turn begins (not only once you reach the main phase)
  hooks.render();
  hooks.turnStarted(pid);
  // "Stop at every step": your turn waits in the untap step until you press Next step
  if (pid === 'p' && G.settings.everyStep) return hooks.render();
  await beginUpkeep(pid);
}
// the rest of the beginning phase, one step at a time (the player's Next step button walks through these)
async function beginUpkeep(pid) {
  const s = G.s;
  const noUpkeep = stepSkipped(pid, 'upkeep');
  if (noUpkeep) { log(pid, `${pid === 'p' ? 'Your' : seatName(pid) + "'s"} upkeep step is skipped (${noUpkeep}).`); return beginDraw(pid); }
  setStep('upkeep');
  hooks.render();
  fire({ type: 'upkeep', active: pid });
  await settle();
  if (G.s !== s) return;
  await upkeepKeywords(pid);
  if (G.s !== s) return;
  await settle();
  if (G.s !== s) return;
  // The Ninth Doctor: "you get an additional upkeep step after this step"
  for (let guard = 0; guard < 5 && s.extraUpkeep && s.extraUpkeep.pid === pid && s.extraUpkeep.turn === s.turn; guard++) {
    s.extraUpkeep = null;
    log('sys', 'An additional upkeep step begins.');
    fire({ type: 'upkeep', active: pid, extra: true });
    await settle();
    if (G.s !== s) return;
  }
  if (pid === 'p' && G.settings.everyStep) return hooks.render();
  await beginDraw(pid);
}
// Fatespinner: the step or phase this player chose to skip this turn
const skips = (pid, part) => { const x = (G.s.skipPart || {})[pid]; return !!x && x.turn === G.s.turn && x.part === part; };
async function beginDraw(pid) {
  const s = G.s;
  const noDraw = stepSkipped(pid, 'draw');
  if (noDraw) { log(pid, `${pid === 'p' ? 'Your' : seatName(pid) + "'s"} draw step is skipped (${noDraw}).`); return beginMain1(pid); }
  // Fasting: "If you would begin your draw step, you may skip that step instead. If you do, you gain 2 life."
  const fast = cardsIn(pid, 'battlefield').find((c) => !c.phasedOut && /If you would begin your draw step, you may skip that step instead\. If you do, you gain (\d+) life/i.test(oracle(c)));
  if (fast && (isAI(pid) ? s.players[pid].life <= 8 && cardsIn(pid, 'hand').length > 2 : await T.confirm(cardName(fast), 'Skip your draw step and gain 2 life?'))) {
    if (G.s !== s) return;
    changeLife(pid, 2);
    log(pid, `${nameTag(fast)}: ${pid === 'p' ? 'you skip your' : 'skips the'} draw step and gain${pid === 'p' ? '' : 's'} 2 life.`);
    return beginMain1(pid);
  }
  setStep('draw');
  // the player who goes first skips their first draw only in a two-player game (multiplayer Commander: everyone draws)
  const skipDraw = (s.turn === 1 && !multiplayer()) || skips(pid, 'draw') || ((s.skipDrawNext || {})[pid] > 0 && (s.skipDrawNext[pid]--, true));
  if (!skipDraw && (isAI(pid) || G.settings.autoDraw)) draw(pid, 1);
  fire({ type: 'drawStep', active: pid });
  await settle();
  if (G.s !== s) return;
  if (pid === 'p' && G.settings.everyStep) return hooks.render();
  await beginMain1(pid);
}
async function beginMain1(pid) {
  const s = G.s;
  setStep('main1');
  hooks.render();
  if (cardsIn(pid, 'battlefield').some((c) => hasSubtype(c, 'Attraction') && !c.phasedOut) && s.visitRolled !== s.turn) { s.visitRolled = s.turn; (await import('./effects.js')).rollToVisit(pid); await settle(); if (G.s !== s) return; } // Unfinity
  // Paradigm: "you may cast a copy of it from exile without paying its mana cost at the beginning of each of your first main phases"
  if (!s.paradigmTurn || s.paradigmTurn[pid] !== s.turn) {
    s.paradigmTurn = { ...(s.paradigmTurn || {}), [pid]: s.turn };
    for (const x of ((s.paradigm || {})[pid] || []).slice()) {
      const src = card(x.iid) || { iid: x.iid, def: x.def, controller: pid, owner: pid, zone: 'exile', counters: {} };
      const nm = DB[x.def].name;
      const yes = isAI(pid) ? true : await T.choosers[pid].confirm(nm, `Paradigm: cast a copy of ${nm} for free?`);
      if (!yes) continue;
      const { resolveEffects } = await import('./effects.js');
      const text = (DB[x.def].faces[0].oracle || '').split('\n').filter((l) => !/^Paradigm\b/.test(l)).join('\n');
      const did = await resolveEffects(text, { ...src, controller: pid, copyCard: true }, { me: pid, choosers: T.choosers });
      log(pid, `Paradigm copy of ${nameTag({ def: x.def })} resolves${did.length ? ': ' + did.join('; ') : ''}.`);
      await settle();
      if (G.s !== s) return;
    }
  }
  // Plasm Capture: "At the beginning of your next first main phase, add X mana in any combination of colors"
  for (const d of (s.delayed || []).filter((x) => x.at === 'mainPhase' && x.pid === pid && x.after < s.turn)) {
    s.delayed.splice(s.delayed.indexOf(d), 1);
    if (d.kind === 'addAny') {
      s.pool = s.pool || Object.fromEntries(seats().map((k) => [k, []]));
      s.pool[pid].push(...Array.from({ length: d.n }, () => 'ANY'));
      log(pid, `${d.why}: ${pid === 'p' ? 'you add' : 'adds'} ${d.n} mana of any colors.`);
    }
    // Mana Drain: "add an amount of {C} equal to that spell's mana value"
    if (d.kind === 'addC') {
      s.pool = s.pool || Object.fromEntries(seats().map((k) => [k, []]));
      s.pool[pid].push(...Array.from({ length: d.n }, () => 'C'));
      log(pid, `${d.why}: ${pid === 'p' ? 'you add' : 'adds'} {C}×${d.n}.`);
    }
  }
  fire({ type: 'mainPhase', active: pid });
  await settle();
  if (G.s !== s) return;
  if (isAI(pid)) await runAiTurn(pid);
}

// cumulative upkeep that isn't mana or plain life: "Sacrifice a creature", "Draw a card", "An opponent gains 1 life"…
async function payCumulative(pid, c, unit, age) {
  const u = unit.replace(/\.$/, '').toLowerCase();
  const bf = cardsIn(pid, 'battlefield').filter((x) => !x.phasedOut);
  const theirs = opponents(pid).flatMap((o) => cardsIn(o, 'battlefield'));
  let ok = true, good = age <= 3, text = `${unit.replace(/\.$/, '')}.`, once = false;
  let m;
  if ((m = u.match(/^sacrifice an? (creature|land)$/))) { const pool = bf.filter((x) => (m[1] === 'land' ? isLand(x) : isCreature(x))); ok = pool.length >= age; good = pool.filter((x) => x.iid !== c.iid && (x.token || cardValue(x) < 3)).length >= age && m[1] !== 'land'; }
  else if (/^discard a card$/.test(u)) { ok = cardsIn(pid, 'hand').length >= age; good = age <= 2; }
  else if (/^draw a card$/.test(u)) { ok = cardsIn(pid, 'library').length >= age; good = cardsIn(pid, 'library').length > 25; }
  else if (/^exile the top card of your library$/.test(u)) { ok = cardsIn(pid, 'library').length >= age; good = false; }
  else if (/^pay \{b\} and 1 life$/.test(u)) { ok = s_life(pid) > age; if (ok) ok = await payOrNot(pid, '{B}'.repeat(age), `Cumulative upkeep: pay ${'{B}'.repeat(age)} and ${age} life for ${cardName(c)}?`); if (!ok) return false; changeLife(pid, -age); return true; }
  else if (/on the bottom of their owner's library$/.test(u)) { ok = seats().some((p) => cardsIn(p, 'graveyard').length >= 2 * age); good = ok; }
  else if (/^gain control of a land you don't control$/.test(u)) { ok = theirs.filter(isLand).length >= age; good = true; }
  else if (/^put a \+1\/\+1 counter on a creature an opponent controls$/.test(u)) { ok = theirs.some(isCreature); }
  else if (/^put a -1\/-1 counter on this creature$/.test(u)) { good = toughness(c) > age; }
  else if (/^add /.test(u)) good = true;
  else if (/^have an opponent create /.test(u)) text = text.replace(/^Have an opponent create/i, 'Target opponent creates');
  if (!ok) return false;
  const yes = isAI(pid) ? good : await T.confirm('Cumulative upkeep', `${cardName(c)}: ${unit.replace(/\.$/, '')}${age > 1 ? ` (${age} times)` : ''}? (No sacrifices it.)`);
  if (!yes) return false;
  void once;
  const did = [];
  for (let k = 0; k < age && card(c.iid); k++) did.push(...(await (await import('./effects.js')).resolveEffects(text, c, { me: pid, choosers: T.choosers, forced: true })));
  log(pid, `${nameTag(c)} (cumulative upkeep): ${did.join('; ') || 'paid'}.`);
  return true;
}
const s_turn = () => G.s.turn;
const s_life = (pid) => G.s.players[pid].life;

// Phasing: permanents with phasing phase out; phased-out ones phase back in (with what's attached).
export function phasing(pid) {
  for (const c of allOnField(pid)) {
    if (c.phasedOut) {
      if (c.phasedWith || c.phasedUntil) continue;
      if (c.noPhaseBefore && s_turn() < c.noPhaseBefore) continue; // Teferi, Timeless Voyager
      delete c.noPhaseBefore;
      if (c.phaseLocked && card(c.phaseLocked) && card(c.phaseLocked).zone === 'battlefield' && !card(c.phaseLocked).phasedOut && (!c.phaseLockTapped || card(c.phaseLocked).tapped)) continue; // "can't phase in for as long as …"
      delete c.phaseLocked;
      delete c.phasedOut;
      queueEvent({ type: 'phasedIn', iid: c.iid, controller: c.controller });
      for (const a of seats().flatMap(allOnField)) if (a.phasedWith === c.iid) {
        delete a.phasedOut;
        delete a.phasedWith;
      }
      log(pid, `${nameTag(c)} phases in.`);
    } else if (hasKw(c, 'phasing') || (isLand(c) && seats().flatMap(allOnField).some((x) => !x.phasedOut && x.chosenType && hasSubtype(c, x.chosenType) && /Each land of the chosen type has phasing/.test((DB[x.def].faces[0] || {}).oracle || '')))) { // (Shimmer)
      c.phasedOut = true; queueEvent({ type: 'phasedOut', iid: c.iid, controller: c.controller });
      for (const a of seats().flatMap(allOnField)) if (a.attachedTo === c.iid) {
        a.phasedOut = true;
        a.phasedWith = c.iid;
      }
      log(pid, `${nameTag(c)} phases out.`);
    }
  }
}

function dayNight(prevSpells) {
  const s = G.s;
  const any = seats().flatMap(allOnField).some((c) => /\b(?:Daybound|Nightbound)\b/.test(DB[c.def].faces.map((f) => f.oracle).join('\n')));
  if (!s.dayNight && any) {
    setDayNight('day');
    log('sys', 'It becomes day.');
  } else if (s.dayNight && prevSpells >= 0 && s.turn > 1) {
    if (s.dayNight === 'day' && prevSpells === 0) {
      setDayNight('night');
      log('sys', 'No spells were cast last turn — it becomes night.');
    } else if (s.dayNight === 'night' && prevSpells >= 2) {
      setDayNight('day');
      log('sys', 'Two or more spells were cast last turn — it becomes day.');
    }
  }
  if (!s.dayNight) return;
  for (const c of seats().flatMap(allOnField)) {
    const d = DB[c.def];
    if (d.faces.length < 2 || !/\bDaybound\b/.test(d.faces[0].oracle || '')) continue;
    const want = s.dayNight === 'night' ? 1 : 0;
    if ((c.face || 0) !== want && !transformBan(c)) { // (Immerwolf: Werewolves stay as they are)
      c.face = want;
      queueEvent({ type: 'transformed', iid: c.iid, controller: c.controller });
    }
  }
}

async function upkeepKeywords(pid) {
  const s = G.s;
  for (const c of [...cardsIn(pid, 'battlefield')]) {
    if (!card(c.iid) || c.zone !== 'battlefield') continue;
    const o = oracle(c);
    // echo
    const echo = kwCost(c, 'Echo');
    if (echo && !c.echoPaid) {
      // Thick-Skinned Goblin: "You may pay {0} rather than pay the echo cost for permanents you control."
      const cost = allOnField(pid).some((x) => !x.phasedOut && /You may pay \{0\} rather than pay the echo cost/.test(oracle(x))) ? '{0}' : echo.mana || DB[c.def].manaCost;
      if (await payOrNot(pid, cost, `Pay echo ${cost} for ${cardName(c)}? (Otherwise sacrifice it.)`)) {
        c.echoPaid = true;
        fire({ type: 'echoPaid', iid: c.iid, controller: pid });
        log(pid, `${who(pid)} pay${isAI(pid) ? 's' : ''} echo for ${nameTag(c)}.`);
      } else {
        log(pid, `${nameTag(c)} is sacrificed (echo not paid).`);
        sacrifice(c.iid);
        continue;
      }
    }
    // cumulative upkeep
    const cu = o.match(/(?:^|\n)Cumulative upkeep[—\s]+((?:\{[^}]+\})+|[^\n(]+)/i);
    if (cu) {
      addCounters(c, 'age', 1, { silent: true });
      const age = c.counters.age;
      const unit = cu[1].trim();
      let paid = false;
      if (/^\{/.test(unit)) {
        const total = unit.repeat(age);
        const tooMuch = isAI(pid) && parseCost(total).generic + parseCost(total).pips.length > 4;
        paid = !tooMuch && (await payOrNot(pid, total, `Cumulative upkeep: pay ${total} for ${cardName(c)}? (Otherwise sacrifice it.)`));
      } else if (/pay (\d+) life/i.test(unit)) {
        const k = +unit.match(/pay (\d+) life/i)[1] * age;
        const yes = isAI(pid) ? s.players[pid].life > k + 10 : await T.confirm('Cumulative upkeep', `Pay ${k} life for ${cardName(c)}? (Otherwise sacrifice it.)`);
        if (yes) {
          changeLife(pid, -k);
          paid = true;
        }
      } else {
        paid = await payCumulative(pid, c, unit, age);
      }
      if (paid) fire({ type: 'cumPaid', iid: c.iid, controller: pid, x: age, amount: age });
      if (!paid) {
        log(pid, `${nameTag(c)} is sacrificed (cumulative upkeep not paid).`);
        if (/doesn't pay this enchantment's cumulative upkeep, that player exiles all cards from their library/i.test(o)) { for (const x of cardsIn(pid, 'library').map((y) => y.iid)) move(x, 'exile'); log(pid, `${nameTag(c)}: every card in ${pid === 'p' ? 'your' : `${seatName(pid)}'s`} library is exiled.`); }
        sacrifice(c.iid);
        continue;
      }
    }
    // vanishing
    if (/(?:^|\n)Vanishing\b/.test(o) && (c.counters.time || 0) > 0) {
      c.counters.time--;
      queueEvent({ type: 'timeRemoved', iid: c.iid, controller: pid, n: 1 });
      if (!c.counters.time) {
        log(pid, `${nameTag(c)} loses its last time counter and is sacrificed (vanishing).`);
        sacrifice(c.iid);
        continue;
      }
    }
    // fading
    if (/(?:^|\n)Fading\b/.test(o)) {
      if ((c.counters.fade || 0) > 0) c.counters.fade--;
      else {
        log(pid, `${nameTag(c)} is sacrificed (fading).`);
        sacrifice(c.iid);
        continue;
      }
    }
  }
  // suspend: remove a time counter; cast it for free when the last is removed
  for (const c of [...cardsIn(pid, 'exile')]) {
    if (!c.suspended || !(c.counters.time > 0)) continue;
    c.counters.time--;
    queueEvent({ type: 'timeRemoved', iid: c.iid, controller: pid, n: 1, exiled: true });
    if (c.counters.time) {
      log(pid, `${nameTag(c)}: ${c.counters.time} time counter${c.counters.time > 1 ? 's' : ''} left.`);
      continue;
    }
    log(pid, `The last time counter is removed from ${nameTag(c)} — cast it without paying its mana cost.`);
    const iid = c.iid;
    await castFree(pid, iid, envFor(pid), {});
    if (card(iid) && card(iid).zone === 'battlefield' && isCreature(card(iid))) card(iid).grants = [...(card(iid).grants || []), 'haste'];
    if (G.s !== s) return;
  }
  // Arcane Denial & co.: draws at the beginning of the next turn's upkeep
  for (const d of s.delayed.filter((x) => x.at === 'nextUpkeep' && x.after < s.turn)) {
    if (d.kind === 'pactPay' && d.pid !== pid) continue; // "your next upkeep"
    s.delayed.splice(s.delayed.indexOf(d), 1);
    // Pact of Negation & co.: pay or lose the game
    if (d.kind === 'pactPay') {
      let paid = false;
      try { paid = !!(T.payMana && (await T.payMana(d.pid, d.cost, d.why))); } catch (e) { paid = false; }
      if (paid) log(d.pid, `${d.pid === 'p' ? 'You pay' : seatName(d.pid) + ' pays'} ${d.cost} for ${d.why}.`);
      else { log(d.pid, `${d.pid === 'p' ? "You don't pay" : seatName(d.pid) + " doesn't pay"} for ${d.why} and ${d.pid === 'p' ? 'lose' : 'loses'} the game.`); loseGame(d.pid, `didn't pay for ${d.why}`); }
      if (G.s !== s) return;
      continue;
    }
    // The Eagles Are Coming! (tokens) / Aang, at the Crossroads (transform)
    if (d.kind === 'tokens' || d.kind === 'transform') {
      const src = card(d.iid) || null;
      if (d.kind === 'transform' && (!src || src.zone !== 'battlefield')) continue;
      const { resolveEffects } = await import('./effects.js');
      const did = await resolveEffects(d.kind === 'tokens' ? `Create ${d.tokens}.` : 'Transform ~.', src || { iid: null, controller: d.pid, def: null }, { me: d.pid, choosers: T.choosers, forced: true });
      log(d.pid, `${d.why}: ${did.join('; ')}.`);
      await settle();
      if (G.s !== s) return;
      continue;
    }
    let k = d.n;
    if (d.upTo && d.pid === 'p') k = (await T.confirm('Draw', `Draw ${d.n} card${d.n === 1 ? '' : 's'} (${d.why})?`)) ? d.n : 0;
    if (k) {
      draw(d.pid, k);
      log(d.pid, `${d.pid === 'p' ? 'You draw' : 'The AI draws'} ${k} card${k === 1 ? '' : 's'} (${d.why}).`);
    }
  }
  // delayed upkeep effects: rebound
  for (const d of s.delayed.filter((x) => x.at === 'upkeep' && (x.turnOf === pid || (x.kind === 'laterVerb' && !x.turnOf)) && x.after < s.turn)) {
    s.delayed.splice(s.delayed.indexOf(d), 1);
    if (d.kind === 'laterVerb') {
      const c = card(d.iid);
      if (c && c.zone === 'battlefield') { log(c.controller, `${nameTag(c)} is ${{ exile: 'exiled', sacrifice: 'sacrificed', destroy: 'destroyed', return: "returned to its owner's hand" }[d.verb]}.`); if (d.verb === 'exile') move(c.iid, 'exile'); else if (d.verb === 'return') move(c.iid, 'hand'); else if (d.verb === 'destroy') destroy(c.iid); else sacrifice(c.iid); }
      await settle();
      if (G.s !== s) return;
      continue;
    }
    // Nahiri's Resolve: return the exiled cards
    if (d.kind === 'returnExiled') {
      const back = (d.ids || []).filter((i) => card(i) && card(i).zone === 'exile');
      for (const i of back) toBattlefield(i, card(i).owner);
      if (back.length) log(pid, `${back.map((i) => nameTag(card(i))).join(', ')} return${back.length === 1 ? 's' : ''} to the battlefield.`);
      await settle();
      if (G.s !== s) return;
      continue;
    }
    // Power Pack: "At the beginning of your next upkeep, you may cast that card without paying its mana cost."
    if (d.kind === 'castFreeExiled') {
      const r = card(d.iid);
      if (r && r.zone === 'exile') {
        const yes = isAI(pid) ? true : await T.confirm(cardName(r), `Cast ${cardName(r)} without paying its mana cost?`);
        if (yes) { s.exileOnResolve = { ...(s.exileOnResolve || {}), [d.iid]: true }; await castFree(pid, d.iid, envFor(pid), {}); }
        if (G.s !== s) return;
      }
      continue;
    }
    // Vanish into Memory: return it, then discard cards equal to its toughness
    if (d.kind === 'returnFromExile') {
      const r = card(d.iid);
      if (r && (r.zone === 'exile' || (d.fromGy && r.zone === 'graveyard'))) {
        toBattlefield(d.iid, d.pid || r.owner);
        log(pid, `${nameTag(r)} returns to the battlefield.`);
        const k = d.discardAfter ? Math.min(d.discardAfter, toughness(card(d.iid)) || d.discardAfter) : 0;
        if (k) {
          const { resolveEffects } = await import('./effects.js');
          const did = await resolveEffects(`Discard ${k} cards.`, r, { me: d.discarder || pid, choosers: T.choosers, forced: true });
          if (did.length) log(d.discarder || pid, did.join('; ') + '.');
        }
        await settle();
        if (G.s !== s) return;
      }
      continue;
    }
    const c = card(d.iid);
    if (!c || c.zone !== 'exile') continue;
    const yes = isAI(pid) ? true : await T.confirm('Rebound', `Cast ${cardName(c)} from exile without paying its mana cost?`);
    if (yes) await castFree(pid, d.iid, envFor(pid), {});
    if (card(d.iid) && card(d.iid).zone === 'exile') move(d.iid, 'graveyard');
    if (G.s !== s) return;
  }
  stateBased();
  hooks.render();
}

// "At the beginning of the next end step" clean-ups, the monarch's draw, delayed returns.
// Y'shtola Rhul: "there is an additional end step after this step"
async function extraEndSteps(pid) {
  const s = G.s;
  for (let guard = 0; guard < 5 && s.extraEnd && s.extraEnd.pid === pid && s.extraEnd.turn === s.turn && s.endTurnNow !== s.turn; guard++) {
    s.extraEnd = null;
    s.endStepNo = (s.endStepNo || 1) + 1;
    log('sys', 'An additional end step begins.');
    fire({ type: 'endStep', active: pid, extra: true });
    await settle();
    if (G.s !== s) return;
  }
}
async function endStepThings(pid) {
  const s = G.s;
  s.endStepNo = s.endStepTurn === s.turn ? s.endStepNo || 1 : 1;
  s.endStepTurn = s.turn;
  if (s.monarch === pid) {
    draw(pid, 1, true);
    log(pid, `The monarch (${who(pid)}) draws a card.`);
  }
  // impending: a time counter comes off at the beginning of its controller's end step
  for (const c of allOnField(pid)) if (c.impending && (c.counters.time || 0) > 0) {
    c.counters.time--;
    if (!c.counters.time) { delete c.counters.time; delete c.impending; s.bfv = (s.bfv || 0) + 1; log(pid, `${nameTag(c)} is no longer impending — it's a creature now.`); }
  }
  for (const c of seats().flatMap(allOnField)) {
    if (!c.endOfTurn || c.zone !== 'battlefield') continue;
    if (c.endOfTurnWho && c.endOfTurnWho !== pid) continue; // Esper Terra's copies: "at the beginning of your next end step"
    const what = c.endOfTurn;
    delete c.endOfTurn;
    delete c.endOfTurnWho;
    // Tilonalli's Summoner: "… unless you have the city's blessing"
    if (c.eotUnlessBlessing && s.players[c.controller] && s.players[c.controller].cityBlessing) continue;
    if (what === 'hand') {
      log(c.controller, `${nameTag(c)} returns to its owner's hand (dash).`);
      move(c.iid, 'hand');
    } else if (what === 'sacrifice') {
      // Zurgo, Thunder's Decree: "During your end step, Warrior tokens you control have 'This token can't be sacrificed.'"
      if (c.token && c.controller === s.active && hasSubtype(c, 'Warrior') && allOnField(c.controller).some((x) => /During your end step, Warrior tokens you control have "This token can't be sacrificed\."/i.test(oracle(x)))) {
        log(c.controller, `${nameTag(c)} can't be sacrificed (Zurgo) and stays.`);
        continue;
      }
      log(c.controller, `${nameTag(c)} is sacrificed at end of turn.`);
      sacrifice(c.iid); // blitz's "when it dies, draw a card" comes from the dies trigger
    } else if (what === 'exile') {
      log(c.controller, `${nameTag(c)} is exiled at end of turn.`);
      move(c.iid, 'exile');
    } else if (what === 'warp') {
      log(c.controller, `${nameTag(c)} is exiled (warp) — it can be cast from exile later.`);
      move(c.iid, 'exile');
      if (card(c.iid)) card(c.iid).warped = true;
    }
  }
  for (const d of s.delayed.filter((x) => x.at === 'endStep' && (!x.turnOf || (x.turnOf === s.active && s.turn > (x.after ?? -1))) && (!x.whoseEnd || x.whoseEnd === s.active) && (!x.afterTurn || s.turn > x.afterTurn))) {
    s.delayNow = true; // The Master, Multiplied
    s.delayed.splice(s.delayed.indexOf(d), 1);
    // Final Fortune: "At the beginning of that turn's end step, you lose the game."
    if (d.kind === 'loseGame') { log(d.pid, `${nameTag(card(d.src) || { def: null })} — ${d.pid === 'p' ? 'you lose' : seatName(d.pid) + ' loses'} the game.`); loseGame(d.pid, d.why); continue; }
    // Faramir, Prince of Ithilien: "you draw a card if they didn't attack you that turn. If they did, create three 1/1 … tokens."
    if (d.kind === 'returnIds') { // Apple of Eden: the cards that weren't played go back
      const back = (d.ids || []).filter((i) => card(i) && card(i).zone === 'exile');
      for (const i of back) { card(i).faceDown = false; if (d.to === 'bottom') move(i, 'library', { to: 'bottom' }); else if (d.to === 'battlefield') toBattlefield(i, card(i).owner); else move(i, d.to || 'hand'); }
      if (back.length) log(d.pid, `${back.length} exiled card${back.length === 1 ? '' : 's'} return${back.length === 1 ? 's' : ''} to ${{ bottom: 'the bottom of the library', battlefield: 'the battlefield' }[d.to] || (back.length === 1 ? "its owner's hand" : "their owner's hand")}.`);
      continue;
    }
    if (d.kind === 'destroyIfIdle') { const c = card(d.iid); if (c && c.zone === 'battlefield' && c.attackedTurn !== s.turn) { log(d.pid, `${nameTag(c)} didn't attack and is destroyed.`); destroy(d.iid); } continue; }
    if (d.kind === 'laterText' && d.zone && (!card(d.iid) || card(d.iid).zone !== d.zone)) continue; // it has moved on since
    if (d.kind === 'laterText') { const { resolveEffects } = await import('./effects.js'); const src = card(d.iid) || { iid: null, controller: d.pid, def: null }; const did = await resolveEffects(d.text, src, { me: d.pid, choosers: T.choosers, forced: true }); log(d.pid, `${src.def ? nameTag(src) + ': ' : ''}${did.join('; ')}.`); continue; }
    if (d.kind === 'unattach') { const e = card(d.iid); if (e && e.zone === 'battlefield' && e.attachedTo) { delete e.attachedTo; log(d.pid, `${nameTag(e)} is unattached.`); } continue; }
    if (d.kind === 'flickerAuras') { // Flickerform: the creature, then its Auras attached to it
      const c = card(d.iid);
      if (!c || c.zone !== 'exile') continue;
      toBattlefield(d.iid, c.owner);
      const { attachTo } = await import('./effects.js');
      for (const a of d.auras || []) if (card(a) && card(a).zone === 'exile' && card(d.iid).zone === 'battlefield') { toBattlefield(a, card(a).owner); attachTo(card(a), card(d.iid)); }
      log(d.pid, `${nameTag(c)} returns to the battlefield${(d.auras || []).length ? ' with its Auras' : ''}.`);
      continue;
    }
    if (d.kind === 'faramir') {
      if (!inGame(d.pid) || s.players[d.pid].lost) continue;
      const hit = ((s.ts[d.who] || {}).attackedPlayers || []).includes(d.pid);
      if (!hit) { draw(d.pid, 1); log(d.pid, `${nameTag(card(d.src) || { def: null })}: ${seatName(d.who)} didn't attack — ${d.pid === 'p' ? 'you draw' : seatName(d.pid) + ' draws'} a card.`); }
      else { createToken(d.token, d.pid, 3); log(d.pid, `${nameTag(card(d.src) || { def: null })}: ${seatName(d.who)} attacked — ${d.pid === 'p' ? 'you create' : seatName(d.pid) + ' creates'} three tokens.`); }
      continue;
    }
    // Synthetic Destiny: reveal until that many creature cards, put them onto the battlefield
    if (d.kind === 'revealCreatures') {
      const { revealCreaturesOnto } = await import('./effects.js');
      revealCreaturesOnto(d.pid, d.n);
      continue;
    }
    // Glimpse the Impossible: what's still exiled goes to the graveyard, and a token for each
    // Mnemonic Betrayal: unused exiled cards go back to their owners' graveyards
    if (d.kind === 'exiledBackToGy') {
      const left = (d.ids || []).filter((i) => card(i) && card(i).zone === 'exile');
      for (const i of left) { const c = card(i); c.mayPlay = null; move(i, 'graveyard'); }
      if (left.length) log(d.pid, `${d.why}: ${left.length} card${left.length === 1 ? '' : 's'} return${left.length === 1 ? 's' : ''} to ${left.length === 1 ? 'its owner' : 'their owners'}' graveyard${left.length === 1 ? '' : 's'}.`);
      continue;
    }
    // Memory Jar: "each player discards their hand and returns to their hand each card they exiled this way"
    // Esoteric Duplicator: a token copy of the sacrificed artifact
    if (d.kind === 'tokenCopyDef') { if (DB[d.def]) { const made = createToken(d.def, d.pid, 1); for (const [k, v] of Object.entries(d.counters || {})) for (const i of made) if (card(i)) addCounters(card(i), k, v, { silent: true }); /* Ochre Jelly: enters with counters */ log(d.pid, `${d.why}: ${seatName(d.pid)} creates a copy of ${DB[d.def].name}.`); } continue; }
    // Golden Argosy: crew members come back tapped
    if (d.kind === 'returnTapped') {
      const x = card(d.iid);
      if (x && x.zone === 'exile') { toBattlefield(d.iid, x.owner, { tapped: true }); log(x.owner, `${nameTag(x)} returns to the battlefield tapped.`); }
      continue;
    }
    if (d.kind === 'memoryJar') {
      for (const [pid, ids] of Object.entries(d.byPlayer || {})) {
        if (!s.players[pid]) continue;
        for (const i of s.players[pid].zones.hand.slice()) discardCard(i);
        for (const i of ids) { const x = card(i); if (x && x.zone === 'exile') { x.faceDown = false; delete x.hiddenExile; move(i, 'hand'); } }
      }
      log(d.pid, `${d.why}: each player discards their hand and gets back the cards they exiled.`);
      continue;
    }
    if (d.kind === 'leftoverExileToGy') {
      const left = (d.ids || []).filter((i) => card(i) && card(i).zone === 'exile');
      for (const i of left) move(i, 'graveyard');
      const src = card(d.src);
      if (left.length && src) {
        const { resolveEffects } = await import('./effects.js');
        const { T } = await import('./triggers.js');
        const did = await resolveEffects(`Create ${left.length} ${d.tokens.replace(/^(?:a|an|one) /, '').replace(/ token$/, ' tokens')}.`, src, { me: d.pid, choosers: T.choosers, forced: true });
        log(d.pid, `${nameTag(src)}: ${left.length} unplayed card${left.length === 1 ? '' : 's'} go${left.length === 1 ? 'es' : ''} to the graveyard; ${did.join('; ')}.`);
      }
      continue;
    }
    // Dragonhawk: "~ deals 2 damage to each opponent for each of those cards that are still exiled"
    if (d.kind === 'exiledDamage') {
      const k = (d.ids || []).filter((i) => card(i) && card(i).zone === 'exile').length;
      const src = card(d.src);
      if (k && src) {
        const { resolveEffects } = await import('./effects.js');
        const { T } = await import('./triggers.js');
        const did = await resolveEffects(`~ deals ${k * d.per} damage to each opponent.`, src, { me: d.pid, choosers: T.choosers, forced: true });
        log(d.pid, `${nameTag(src)}: ${did.join('; ') || `${k} card${k === 1 ? '' : 's'} still exiled`}.`);
      }
      continue;
    }
    // Teferi, Hero of Dominaria: "untap up to two lands"
    if (d.kind === 'untapLands') {
      const lands = cardsIn(d.pid, 'battlefield').filter((x) => isLand(x) && x.tapped);
      let pick = lands.slice(0, d.n || 2).map((x) => x.iid);
      if (d.pid === 'p' && lands.length > (d.n || 2) && T.choosers && T.choosers.p) pick = await T.choosers.p.pickCards({ prompt: `Untap up to ${d.n || 2} lands`, cards: lands.map((x) => x.iid), min: 0, max: d.n || 2, src: card(d.iid) || null, purpose: 'untap' });
      pick.forEach((i) => card(i) && (card(i).tapped = false));
      if (pick.length) log(d.pid, `${pick.length} land${pick.length === 1 ? '' : 's'} untap.`);
      continue;
    }
    const c = card(d.iid);
    if (!c) continue;
    // Satya: "sacrifice that token unless you pay an amount of {E} equal to its mana value"
    if (d.kind === 'sacUnlessEnergy') {
      if (c.zone !== 'battlefield') continue;
      const need = DB[c.def].cmc || 0;
      const pl = G.s.players[d.pid];
      const have = (pl.counters && pl.counters.energy) || 0;
      let pay = have >= need;
      if (pay && need > 0 && !isAI(d.pid)) pay = await T.confirm(cardName(c), `Pay ${need} energy to keep ${cardName(c)}? (you have ${have})`);
      if (pay) {
        pl.counters.energy = have - need;
        log(d.pid, `${d.pid === 'p' ? 'You pay' : 'The AI pays'} ${need} energy to keep ${nameTag(c)}.`);
      } else {
        sacrifice(d.iid);
        log(d.pid, `${nameTag(c)} is sacrificed.`);
      }
      continue;
    }
    // Hellkite Courser: return the commander to the command zone
    if (d.kind === 'toCommand') {
      if (c.zone === 'battlefield') {
        move(d.iid, 'command');
        log(c.owner, `${nameTag(c)} returns to the command zone.`);
      }
      continue;
    }
    // Foe-Razer Regent: counters at the beginning of the next end step
    if (d.kind === 'landBites') { // Swooping Pteranodon: "target land deals 3 damage to that creature"
      if (c && c.zone === 'battlefield' && isCreature(c)) {
        const { resolveEffects } = await import('./effects.js');
        const did = await resolveEffects(`~ deals ${d.n} damage to target creature.`, { def: c.def, controller: d.pid, zone: 'none' }, { ...hooks.envFor(d.pid), me: d.pid, forcePick: c.iid });
        log(d.pid, `End step: ${did.join('; ')}.`);
      }
      continue;
    }
    if (d.kind === 'counters') {
      if (c && c.zone === 'battlefield') { addCounters(c, d.counter || '+1/+1', d.n || 1); log(c.controller, `${nameTag(c)} gets ${d.n || 1} ${d.counter || '+1/+1'} counter${(d.n || 1) === 1 ? '' : 's'}.`); }
      continue;
    }
    // Shirei: "return that card to the battlefield at the beginning of the next end step if Shirei is still on the battlefield"
    if (d.kind === 'returnIfSrc') {
      if (c && c.zone === 'graveyard' && card(d.src) && card(d.src).zone === 'battlefield') { toBattlefield(d.iid, d.pid); log(d.pid, `${nameTag(c)} returns to the battlefield.`); }
      continue;
    }
    // Gift of Immortality: return attached to the creature it enchanted
    if (d.kind === 'returnAttached' && c.zone === 'graveyard') {
      const host = d.host && card(d.host);
      if (!host || host.zone !== 'battlefield') continue;
      toBattlefield(d.iid, d.pid || c.owner);
      if (card(d.iid)) {
        const { attachTo } = await import('./effects.js');
        attachTo(card(d.iid), host);
      }
      log(c.owner, `${nameTag(c)} returns attached to ${nameTag(host)}.`);
      continue;
    }
    // Ghoulish Impetus, Next of Kin, Lynde: an Aura comes back at the next end step
    if (d.kind === 'returnAura' && c.zone === 'graveyard') {
      const { attachAura } = await import('./effects.js');
      const { T } = await import('./triggers.js');
      if (d.player) { toBattlefield(d.iid, d.pid); card(d.iid).enchantedPlayer = d.player; log(d.pid, `${nameTag(c)} returns attached to ${d.player === 'p' ? 'you' : seatName(d.player)}.`); }
      else if (d.host && card(d.host) && card(d.host).zone === 'battlefield') { toBattlefield(d.iid, d.pid); card(d.iid).attachedTo = d.host; log(d.pid, `${nameTag(c)} returns attached to ${nameTag(card(d.host))}.`); }
      else { await attachAura(c, d.pid, T.choosers[d.pid], {}); }
      continue;
    }
    // Necropotence: the face-down exiled card goes to its owner's hand
    // Tiana, Ship's Caretaker
    if (d.kind === 'toHandFromGy') {
      if (c.zone === 'graveyard') { move(d.iid, 'hand'); log(c.owner, `${nameTag(c)} returns to its owner's hand.`); }
      continue;
    }
    if (d.kind === 'toHandFromExile') {
      if (c.zone === 'exile') { c.faceDown = false; delete c.hiddenExile; move(d.iid, 'hand'); log(d.pid, `${d.pid === 'p' ? 'You put' : seatName(d.pid) + ' puts'} ${d.why ? nameTag(c) : 'a card exiled with Necropotence'} into ${d.pid === 'p' ? 'your' : 'its'} hand.`); }
      continue;
    }
    // U.S.S. Farragut: "At the beginning of the next end step, put it on the bottom of your library. When you do, draw a card."
    if (d.kind === 'bottomDraw') {
      if (c.zone === 'battlefield') {
        move(d.iid, 'library', { to: 'bottom' });
        draw(d.pid, 1, true);
        log(d.pid, `${nameTag(c)} goes to the bottom of ${d.pid === 'p' ? 'your' : 'its'} library; ${d.pid === 'p' ? 'you draw' : 'draws'} a card.`);
      }
      continue;
    }
    if (d.kind === 'returnFromExile' && (c.zone === 'exile' || c.zone === 'graveyard')) {
      toBattlefield(d.iid, d.pid || c.owner);
      // Phelia: "If it entered under your control, put a +1/+1 counter on Phelia."
      if (d.pheliaSrc && card(d.iid) && card(d.iid).controller === d.pheliaCtl && card(d.pheliaSrc) && card(d.pheliaSrc).zone === 'battlefield') addCounters(card(d.pheliaSrc), '+1/+1', 1);
      if (d.tapped && card(d.iid)) card(d.iid).tapped = true;
      // Grave Betrayal: "That creature is a black Zombie in addition to its other colors and types."
      if (d.becomes && card(d.iid) && card(d.iid).zone === 'battlefield') { const r = card(d.iid); r.layerFx = [...(r.layerFx || []), { ts: nextStamp(), until: true, types: { subAdd: d.becomes.sub }, ...(d.becomes.color ? { colors: { add: [d.becomes.color] } } : {}) }]; }
      if (d.counter && card(d.iid)) {
        const r = card(d.iid);
        if (isType(r, 'Planeswalker') && !isCreature(r)) r.counters.loyalty = (r.counters.loyalty || 0) + 1;
        else r.counters[d.counter] = (r.counters[d.counter] || 0) + 1;
      }
      log(c.owner, `${nameTag(c)} returns to the battlefield.`);
    } else if (d.kind === 'laterVerb') {
      if (c.zone !== 'battlefield' || (d.unlessAttacked && c.attackedTurn === d.unlessAttacked)) continue;
      log(c.controller, `${nameTag(c)} is ${{ exile: 'exiled', sacrifice: 'sacrificed', destroy: 'destroyed', return: "returned to its owner's hand" }[d.verb]}.`);
      if (d.verb === 'exile') move(d.iid, 'exile'); else if (d.verb === 'return') move(d.iid, 'hand'); else if (d.verb === 'destroy') destroy(d.iid); else sacrifice(d.iid);
    } else if (d.kind === 'sacrifice' && c.zone === 'battlefield') sacrifice(d.iid);
    else if (d.kind === 'exile' && c.zone === 'battlefield') { log(c.controller, `${nameTag(c)} is exiled.`); move(d.iid, 'exile'); } // Sauron, the Necromancer
    else if (d.kind === 'destroyIfAttacked' && c.zone === 'battlefield' && c.attackedTurn === d.turn) destroy(d.iid); // Berserk
    else if (d.kind === 'revival' && c.zone === 'graveyard') { toBattlefield(d.iid, c.owner); const r = card(d.iid); if (r && d.n > 0) r.counters.revival = d.n; log(c.owner, `${nameTag(c)} returns to the battlefield with ${d.n} revival counter${d.n === 1 ? '' : 's'}.`); } // Nine-Lives Familiar
    else if (d.kind === 'toHandEnd' && c.zone === 'battlefield') { move(d.iid, 'hand'); log(c.owner, `${nameTag(c)} returns to its owner's hand.`); } // Ilharg
  }
  stateBased();
  await settle();
}

// Winter Orb, Static Orb, Smoke: "Players can't untap more than one land during their untap steps" — the player picks which
async function pickUntaps(pid) {
  const s = G.s, caps = untapCaps(pid);
  // Storage Matrix: "each player chooses artifact, creature, or land during their untap step. That player can untap only permanents of the chosen type this step."
  for (const { x } of rules(/^each player chooses artifact, creature, or land during their untap step/i)) {
    const kinds = ['Artifact', 'Creature', 'Land'], mine = cardsIn(pid, 'battlefield').filter((c) => c.tapped && !c.phasedOut);
    if (!mine.length) break;
    const score = (k) => mine.filter((c) => isType(c, k)).length;
    const best = [2, 1, 0].reduce((a, b) => (score(kinds[b]) > score(kinds[a]) ? b : a));
    const k = !isAI(pid) && T.choosers && T.choosers[pid] ? await T.choosers[pid].choose({ prompt: `${cardName(x)}: which permanents untap?`, options: kinds.map((label) => ({ label: `${label}s (${score(label)} tapped)` })) }) : best;
    if (G.s !== s) return;
    const kind = kinds[k] || kinds[best];
    caps.push({ x, n: 0, what: `non-${kind.toLowerCase()} permanents`, fits: (c) => !isType(c, kind) });
    break;
  }
  if (!caps.length) return;
  const keep = new Set();
  for (const cap of caps) {
    const pool = cardsIn(pid, 'battlefield').filter((c) => c.tapped && !c.phasedOut && !(c.counters || {}).stun && !keep.has(c.iid) && !staysTapped(c) && cap.fits(c));
    if (pool.length <= cap.n) continue;
    const best = [...pool].sort((a, b) => cardValue(b) + (isLand(b) ? 3 : 0) - cardValue(a) - (isLand(a) ? 3 : 0)).slice(0, cap.n).map((c) => c.iid);
    let ids = best;
    if (cap.n && !isAI(pid) && T.choosers && T.choosers[pid]) ids = (await T.choosers[pid].pickCards({ prompt: `${cardName(cap.x)}: untap up to ${cap.n} of these ${cap.what}`, cards: pool.map((c) => c.iid), min: 0, max: cap.n, purpose: 'untap', src: cap.x })) || best;
    if (G.s !== s) return;
    for (const c of pool) if (!ids.includes(c.iid)) keep.add(c.iid);
  }
  if (keep.size) { s.keepTapped = { turn: s.turn, ids: [...keep] }; log(pid, `${keep.size} permanent${keep.size === 1 ? ' stays' : 's stay'} tapped (${[...new Set(caps.map((c) => cardName(c.x)))].join(', ')}).`); }
}
function cleanupStep() {
  const s = G.s;
  for (const d of s.delayed.filter((x) => x.at === 'cleanup' && !(x.waitTurnOf && !(s.active === x.waitTurnOf && s.turn > x.after)))) {
    s.delayed.splice(s.delayed.indexOf(d), 1);
    const c = card(d.iid);
    if (c && c.zone === 'battlefield' && d.kind === 'returnControl' && c.controller !== d.pid) {
      move(d.iid, 'battlefield', { controller: d.pid, x: null, y: null });
      if (d.unattach) delete c.attachedTo;
      log(d.pid, `${nameTag(c)} returns to its controller.`);
    }
  }
  // Necromancy, Ward of Lights: cast when a sorcery couldn't have been
  for (const p of seats()) for (const c of cardsIn(p, 'battlefield').filter((x) => x.offTimeTurn === s.turn)) { delete c.offTimeTurn; log(p, `${nameTag(c)} is sacrificed (it was cast at instant speed).`); sacrifice(c.iid); }
  expireGoads();
  cleanupDamage();
  emptyPools(true);
}

// Who takes the next turn (extra turns first).
function nextTurnOf(pid) {
  const s = G.s;
  if (s.extraTurns[pid] > 0) {
    s.extraTurns[pid]--;
    { const no = extraTurnSkipped(pid); if (no) { log(pid, `${cardName(no)}: ${pid === 'p' ? 'your extra turn is' : `${seatName(pid)}'s extra turn is`} skipped.`); return nextTurnOf(pid); } } // Stranglehold, Trouble in Pairs
    s.extraTurnNow = true;
    return pid;
  }
  let nx = nextSeat(pid); // the player to the left (in 1v1, the opponent)
  // Ral Zarek, Guest Lecturer: "skips their next X turns"
  for (let i = 0; i < 40 && (s.skipTurns || {})[nx] > 0; i++) { s.skipTurns[nx]--; log(nx, `${seatName(nx)} ${nx === 'p' ? 'skip your' : 'skips their'} turn.`); nx = nextSeat(nx); }
  return nx;
}

// Let the AI seats act at instant speed during someone else's turn, in turn order after the active player.
// `only` limits it to some seats (in combat: the defending players).
async function aiWindow(kind, only = null) {
  const s = G.s;
  const was = run.aiBusy;
  run.aiBusy = true;
  run.aiWin = (run.aiWin || 0) + 1; // windows can overlap: the last one to close must not restore a stale "busy"
  hooks.render();
  try {
    for (const k of aiSeatsAfter(s.active)) {
      if (G.s !== s || s.winner) break;
      if (only && !only.includes(k)) continue;
      await asSeat(k, () => aiInstantWindow(hooks, kind));
    }
  } finally {
    run.aiWin = Math.max(0, (run.aiWin || 1) - 1);
    run.aiBusy = run.aiWin > 0 || (was && G.s === s && s.active !== 'p');
    hooks.render();
  }
}
// the AI seats still in the game, in turn order starting after `pid` (not including pid)
function aiSeatsAfter(pid) {
  const order = seats();
  const n = order.length;
  const k = Math.max(0, order.indexOf(pid));
  const out = [];
  for (let i = 1; i <= n; i++) {
    const x = order[(k + i) % n];
    if (x !== pid && isAI(x) && inGame(x)) out.push(x);
  }
  return out;
}
// The player an attack target belongs to: a player is itself; a planeswalker its controller; a battle its protector.
function playerOfTarget(t, attackerPid) {
  if (isPlayer(t)) return t;
  const c = t && card(t);
  if (!c) return opp(attackerPid);
  return isType(c, 'Battle') ? c.protector || opp(c.controller) : c.controller;
}
// Goad (pods): a goaded creature attacking the player who goaded it (or that player's planeswalker/battle) is
// moved to another opponent when there is one. Returns the log lines for what changed.
function fixGoadTargets(cb, attackerPid) {
  if (!multiplayer()) return [];
  const lines = [];
  cb.targets = cb.targets || {};
  for (const iid of cb.attackers) {
    const c = card(iid);
    if (!c || !isGoaded(c)) continue;
    const t = cb.targets[iid] || opp(attackerPid);
    const who = playerOfTarget(t, attackerPid);
    if (goadOk(c, who)) continue;
    const g = goadersOf(c);
    const allowed = opponents(attackerPid).filter((o) => !g.includes(o));
    // join the others if they're going after an allowed player; otherwise this player's focus, if allowed
    const counts = {};
    for (const a of cb.attackers) {
      const p = playerOfTarget(cb.targets[a] || opp(attackerPid), attackerPid);
      if (allowed.includes(p)) counts[p] = (counts[p] || 0) + 1;
    }
    const busiest = Object.entries(counts).sort((x, y) => y[1] - x[1])[0];
    const to = busiest ? busiest[0] : allowed.includes(opp(attackerPid)) ? opp(attackerPid) : allowed[0];
    cb.targets[iid] = to;
    lines.push(`${nameTag(c)} is goaded by ${g.map(seatName).join(' and ')}, so it attacks ${seatName(to)} instead`);
  }
  return lines;
}
// which players are being attacked (by at least one creature), in turn order
function defendersOf(cb, attackerPid) {
  const set = new Set(cb.attackers.map((i) => playerOfTarget((cb.targets || {})[i] || opp(attackerPid), attackerPid)));
  return seats().filter((k) => set.has(k));
}

export async function playerNextStep() {
  const s = G.s;
  if (s.active !== 'p' || run.aiBusy) return;
  // a game saved or undone mid-way through beginning-of-combat triggers: go on to declaring attackers
  if (s.combat && s.combat.stage === 'begin' && !run.beginning) s.combat.stage = 'declare';
  if (s.combat && s.combat.stage === 'window' && !run.inWindow) s.combat.stage = 'damage'; // reloaded mid-window
  if (s.combat && (s.combat.stage === 'triggers' || s.combat.stage === 'busy' || s.combat.stage === 'begin' || s.combat.stage === 'window')) return;
  // the beginning phase, step by step ("Stop at every step")
  if (s.step === 'untap') return beginUpkeep('p');
  if (s.step === 'upkeep') return beginDraw('p');
  if (s.step === 'draw') return beginMain1('p');
  if (s.step === 'main1') {
    setStep('combat');
    // beginning of combat: its triggers resolve before attackers are declared
    s.combat = { by: 'p', attackers: [], blocks: {}, targets: {}, stage: 'begin' };
    bumpCombatNo('p');
    nextCombat();
    fire({ type: 'beginCombat', active: 'p' });
    hooks.render();
    run.beginning = true;
    try {
      await settle();
    } finally {
      run.beginning = false;
    }
    if (G.s !== s || s.winner || !s.combat || s.combat.stage !== 'begin') return hooks.render();
    s.combat.stage = 'declare';
    // goaded creatures and "attacks each combat if able" go in automatically
    for (const c of cardsIn('p', 'battlefield')) if (mustAttack(c) && canAttack(c) && !s.combat.attackers.includes(c.iid)) s.combat.attackers.push(c.iid);
    // a creature told to attack a specific player (Encore tokens) is aimed at that player
    for (const c of cardsIn('p', 'battlefield')) if (s.combat.attackers.includes(c.iid) && c.mustAttackPlayer && inGame(c.mustAttackPlayer) && c.mustAttackTurn === s.turn) s.combat.targets = { ...(s.combat.targets || {}), [c.iid]: c.mustAttackPlayer };
    hooks.render();
  } else if (s.step === 'combat') {
    if (s.combat && s.combat.stage === 'declare' && s.combat.attackers.length) return confirmAttacks();
    if (s.combat && s.combat.stage === 'damage') return resolvePlayerCombat();
    await endCombat('p');
    if (G.s !== s) return;
    afterCombat();
  } else if (s.step === 'main2' && s.extraCombats > 0) {
    // an additional combat granted during the second main phase (World at War, Relentless Assault cast late)
    s.extraCombats--;
    untapForExtraCombat('p');
    log('sys', 'An additional combat phase begins.');
    setStep('main1');
    return playerNextStep();
  } else if (s.step === 'main2') {
    await extraBeginningPhases('p');
    if (G.s !== s) return;
    setStep('end');
    hooks.render();
    fire({ type: 'endStep', active: 'p' });
    await settle();
    if (G.s !== s) return;
    await endStepThings('p');
    if (G.s !== s) return;
    await extraEndSteps('p');
    if (G.s !== s) return;
    await aiWindow('endStep');
    if (G.s !== s) return;
  } else if (s.step === 'end') {
    return playerEndTurn();
  } else setStep('main1');
  hooks.render();
}

// Sphinx of the Second Sun: extra beginning phases after the second main phase — untap, upkeep, draw.
export async function extraBeginningPhases(pid) {
  const s = G.s;
  while (s.extraBeginning && s.extraBeginning.pid === pid && s.extraBeginning.turn === s.turn && s.extraBeginning.n > 0) {
    s.extraBeginning.n--;
    log('sys', 'An additional beginning phase begins: untap, upkeep, draw.');
    setStep('untap');
    untapAll(pid);
    setStep('upkeep');
    hooks.render();
    fire({ type: 'upkeep', active: pid });
    await settle();
    if (G.s !== s) return;
    await upkeepKeywords(pid);
    if (G.s !== s) return;
    await settle();
    if (G.s !== s) return;
    setStep('draw');
    draw(pid, 1);
    fire({ type: 'drawStep', active: pid });
    await settle();
    if (G.s !== s) return;
    hooks.render();
  }
}

// World at War: "At the beginning of that combat, untap all creatures that attacked this turn."
function untapForExtraCombat(pid) {
  // Moraug: "At the beginning of that combat, untap all creatures you control."
  const ua = G.s.untapAllForExtraCombat;
  if (ua && ua.turn === G.s.turn && ua.pid === pid) {
    G.s.untapAllForExtraCombat = null;
    for (const x of cardsIn(pid, 'battlefield')) if (isCreature(x)) x.tapped = false;
    log(pid, 'Creatures untap for the additional combat.');
  }
  // Full Throttle: "At the beginning of each combat this turn, untap all creatures that attacked this turn."
  const ue = G.s.untapEachCombat;
  if (ue && ue.turn === G.s.turn && ue.pid === pid) for (const x of cardsIn(pid, 'battlefield')) if (x.attackedTurn === G.s.turn) x.tapped = false;
  const u = G.s.untapForExtraCombat;
  if (!u || u.turn !== G.s.turn || u.pid !== pid) return;
  G.s.untapForExtraCombat = null;
  const list = Object.values(G.s.cards).filter((c) => c.zone === 'battlefield' && c.tapped && c.attackedTurn === G.s.turn && c.controller === pid);
  list.forEach((c) => (c.tapped = false));
  if (list.length) log(pid, `${list.length} creature${list.length === 1 ? '' : 's'} that attacked this turn untap.`);
}
// Mirri, Weatherlight Duelist: "each opponent can't block with more than one creature this combat"
function maxBlockersRule(cb) {
  const mb = G.s.maxBlockers;
  if (!mb || mb.turn !== G.s.turn || !cb || !cb.blocks) return;
  const used = {};
  for (const a of Object.keys(cb.blocks)) {
    const keep = [];
    for (const b of cb.blocks[a] || []) {
      const bc = card(b);
      if (!bc) continue;
      const ctl = bc.controller;
      if (ctl === mb.by) { keep.push(b); continue; }
      if ((used[ctl] || 0) >= mb.n) { bc.blocking = false; log(ctl, `${nameTag(bc)} can't block (Mirri: one blocker per opponent).`); continue; }
      used[ctl] = (used[ctl] || 0) + 1;
      keep.push(b);
    }
    if (keep.length) cb.blocks[a] = keep; else delete cb.blocks[a];
  }
}
// After a combat: another combat if one was granted, otherwise the second main phase.
function afterCombat() {
  const s = G.s;
  s.combat = null;
  if (s.extraCombats > 0) {
    s.extraCombats--;
    untapForExtraCombat(s.active);
    log('sys', 'An additional combat phase begins.');
    setStep('main1');
    if (s.active === 'p') return playerNextStep();
    return;
  }
  setStep('main2');
  fire({ type: 'main2', active: s.active });
  settle();
}

export async function playerEndTurn() {
  const s = G.s;
  if (s.active !== 'p' || run.aiBusy) return;
  // passing from the beginning phase still goes through upkeep and the draw
  if (['untap', 'upkeep', 'draw'].includes(s.step)) {
    const every = G.settings.everyStep;
    G.settings.everyStep = false;
    try {
      if (s.step === 'untap') await beginUpkeep('p');
      else if (s.step === 'upkeep') await beginDraw('p');
      else await beginMain1('p');
    } finally {
      G.settings.everyStep = every;
    }
    if (G.s !== s || s.active !== 'p') return;
  }
  // passing from the first main phase still goes through combat: "at the beginning of combat" and "end of combat" triggers happen,
  // and you just don't declare attackers (creatures that must attack stop it there so you can send them in)
  if (s.step === 'main1' && !s.combat) {
    const every = G.settings.everyStep;
    G.settings.everyStep = false;
    try {
      await playerNextStep();
    } finally {
      G.settings.everyStep = every;
    }
    if (G.s !== s || s.active !== 'p' || s.winner) return;
    if (s.combat && s.combat.stage === 'declare' && s.combat.attackers.length) return hooks.render(); // goaded / must attack: declare first
  }
  if (s.combat && s.combat.stage !== 'declare') return;
  if (s.combat && s.step === 'combat') {
    s.combat.attackers = [];
    await endCombat('p');
    if (G.s !== s) return;
    s.combat = null;
    setStep('main2');
    fire({ type: 'main2', active: 'p' });
    await settle();
    if (G.s !== s) return;
  }
  s.combat = null;
  if (s.step !== 'end') {
    // passing the turn still goes through the second main phase ("at the beginning of your postcombat main phase")
    if (s.step !== 'main2') {
      setStep('main2');
      fire({ type: 'main2', active: 'p' });
      await settle();
      if (G.s !== s) return;
    }
    await extraBeginningPhases('p');
    if (G.s !== s) return;
    setStep('end');
    fire({ type: 'endStep', active: 'p' });
    await settle();
    if (G.s !== s) return;
    await endStepThings('p');
    if (G.s !== s) return;
    await extraEndSteps('p');
    if (G.s !== s) return;
    await aiWindow('endStep');
    if (G.s !== s) return;
  }
  // cleanup: discard down to your maximum hand size
  const max = maxHandSize('p');
  const hand = zoneOf('p', 'hand').slice();
  if (hand.length > max) {
    const k = hand.length - max;
    const picks = await hooks.playerChooser.pickCards({ forced: true, prompt: `Discard ${k} card${k === 1 ? '' : 's'} to your maximum hand size (${max})`, cards: hand, min: k, max: k, purpose: 'discard', aiScore: () => 0 });
    const chosen = (picks && picks.length === k ? picks : hand.slice(0, k)).filter((i) => card(i) && card(i).zone === 'hand');
    for (const i of chosen) discardCard(i);
    log('p', `You discard ${chosen.map((i) => nameTag(card(i))).join(', ')} to hand size.`);
    await settle();
    if (G.s !== s) return;
  }
  cleanupStep();
  hooks.render();
  await beginTurn(nextTurnOf('p'));
}

// ------------------------------------------------------------ player combat
export function toggleAttacker(iid) {
  const cb = G.s.combat;
  if (!cb || cb.by !== 'p' || cb.stage !== 'declare') return;
  const c = card(iid);
  if (!isCreature(c) || c.controller !== 'p') return;
  const k = cb.attackers.indexOf(iid);
  // goaded / "attacks each combat if able": it has to attack (unless attacking costs something — that's never required)
  if (k >= 0 && mustAttack(c) && !opponents('p').some((o) => cardsIn(o, 'battlefield').some(attackTaxOf))) {
    if (hooks.say) hooks.say(`${cardName(c)} ${c.goaded ? 'is goaded and' : ''} must attack this combat.`.replace('  ', ' '));
    return;
  }
  if (k >= 0) cb.attackers.splice(k, 1);
  else {
    if (!canAttack(c)) return;
    cb.attackers.push(iid);
  }
  hooks.render();
}

// Teyo, Mystic Barrier: "each player may attack only the nearest opponent in the last chosen direction"
function attackableOpps(pid) {
  const d = G.s.attackDir;
  if (!d || (d.until ? G.s.turn >= d.until : !(card(d.src) && card(d.src).zone === 'battlefield'))) return opponents(pid);
  const only = d.dir === 'left' ? leftOf(pid) : rightOf(pid);
  return opponents(pid).filter((o) => o === only);
}
// Planeswalkers and battles the attacker could go after instead of the player.
// In a pod: every opponent, and each of their planeswalkers and battles.
export function attackOptions(attackerPid) {
  const out = [];
  for (const def of attackableOpps(attackerPid)) {
    out.push({ id: def, label: def === 'p' ? 'You' : multiplayer() ? seatName(def) : 'The AI' });
    const jaceSafe = G.s.noAttackJace && G.s.noAttackJace.turn === G.s.turn && G.s.noAttackJace.owner === def;
    for (const c of cardsIn(def, 'battlefield')) if (isType(c, 'Planeswalker') && !(c.attachedTo && card(c.attachedTo) && isCreature(card(c.attachedTo)) && /is attached to a creature, [^.\n]+ can't be attacked/.test(oracle(c))) && !(jaceSafe && hasSubtype(c, 'Jace'))) out.push({ id: c.iid, label: `${cardName(c)} (${c.counters.loyalty || 0} loyalty)${multiplayer() ? ` — ${seatName(def)}` : ''}` });
    // battles: attack the ones your opponent protects (in 1v1, battles you control are protected by the AI)
    for (const c of seats().flatMap((k) => cardsIn(k, 'battlefield')))
      if (isType(c, 'Battle') && (c.protector || opp(c.controller)) === def) out.push({ id: c.iid, label: `${cardName(c)} (${c.counters.defense || 0} defense)` });
  }
  return out;
}

// "No more than one creature can attack ~ each combat" (The Eternal Wanderer, Tomik's grant): extras go at the player instead.
function attackLimits(cb, attackerPid) {
  const seen = {};
  for (const a of cb.attackers) {
    const t = (cb.targets || {})[a];
    const tc = t && !isPlayer(t) ? card(t) : null;
    if (!tc || !/No more than one creature can attack (?:~|this planeswalker|[^.]+?) each combat/i.test(oracle(tc))) continue;
    if (seen[t]) {
      const back = multiplayer() ? tc.controller : opp(attackerPid);
      cb.targets[a] = back;
      log(attackerPid, `Only one creature can attack ${nameTag(tc)}; ${nameTag(card(a))} attacks ${seatName(back)} instead.`);
    } else seen[t] = true;
  }
}

// Propaganda, Ghostly Prison, Sphere of Safety: what attacking costs
export function attackTax(attackers, targets, attackerPid) {
  let total = 0;
  // Summon: Yojimbo: "until your next turn, creatures can't attack you unless their controller pays {2} for each"
  for (const t of (G.s.attackTaxUntil || []).filter((x) => x.until > G.s.turn && (x.all || x.pid !== attackerPid))) for (const a of attackers) if (t.all || ((targets || {})[a] || opp(attackerPid)) === t.pid) total += t.n;
  for (const w of combatCosts(attackers, targets, attackerPid)) total += w.n;
  return total;
}

// Everything attacking or blocking costs right now: pays it, or answers false. blocks: { attacker: [blockers] } when it's for blocks
async function payCombat(pid, ids, targets, what) {
  const s = G.s, extra = what === 'attack' ? attackTax(ids, targets, pid) : (s.blockTaxUntil || []).filter((t) => t.turn === s.turn).reduce((a, t) => a + t.n * ids.length, 0);
  const costs = combatCosts(ids, targets, pid, what), { mana, life, other } = costSum(costs);
  const n = what === 'attack' ? extra : extra + costs.reduce((a, w) => a + w.n, 0), full = (n ? `{${n}}` : '') + costs.map((w) => w.sym).join('');
  if (!full && !life && !other.length) return true;
  const word = what === 'attack' ? 'attack' : 'block';
  if (life && s.players[pid].life < life) return false;
  if (full && pid === 'p') { if (T.payMana && !(await T.payMana('p', full, `${word === 'attack' ? 'Attack tax' : 'Cost to block'} (${full})`))) return false; } else if (full) {
    const p = await envFor(pid).pay(pid, full, 'Attack tax', {});
    if (!p) return false;
    applyPayment(pid, p);
  }
  for (const w of other) if (!(await payOtherCost(pid, w.text.replace(/^sacrifice /i, 'Sacrifice '), card(w.iid), envFor(pid)))) return false;
  if (life) changeLife(pid, -life, false);
  if (full || life) log(pid, `${pid === 'p' ? 'You pay' : `${aiName(pid)} pays`} ${[full, life && `${life} life`].filter(Boolean).join(' and ')} to ${word}.`);
  return true;
}
// the blockers that have a cost: paid for, or they don't block
async function payBlocks(cb, blocks, d) {
  const ids = [...new Set(Object.values(blocks).flat())].filter((b) => card(b) && card(b).controller === d);
  if (!ids.length) return blocks;
  const at = Object.fromEntries(ids.map((b) => [b, (Object.entries(blocks).find(([, v]) => v.includes(b)) || [])[0]]));
  const costly = ids.filter((b) => (G.s.blockTaxUntil || []).some((t) => t.turn === G.s.turn) || combatCosts([b], at, d, 'block').length);
  for (const b of costly) if (!(await payCombat(d, [b], at, 'block'))) { log(d, `${nameTag(card(b))} doesn't block: the cost wasn't paid.`); for (const a of Object.keys(blocks)) { blocks[a] = blocks[a].filter((x) => x !== b); if (!blocks[a].length) delete blocks[a]; } }
  return blocks;
}
// may this creature attack that player, planeswalker or battle?
function mayAttack(c, t) {
  const tc = isPlayer(t) ? null : card(t), def = tc ? tc.protector || tc.controller : t;
  return !attackBan(c, def, !!tc) && !hostLock(c, 'attack', def, !!tc) && (!!tc || attackUnless(c, def));
}

function attackRestrictions(attackers, targets) {
  const bad = illegalAttackers(attackers, targets)[0];
  return bad ? bad.why : null;
}
// "can't attack unless defending player controls an Island": send it at a player it can attack instead
function legalTargetsFor(cb) {
  {
    const ok = cb.attackers.length && card(cb.attackers[0]) ? attackableOpps(card(cb.attackers[0]).controller) : [];
    if (ok.length) for (const i of cb.attackers) { const t = cb.targets[i], tp = isPlayer(t) ? t : card(t) && (card(t).protector || card(t).controller); if (tp && !ok.includes(tp)) cb.targets[i] = ok[0]; }
  }
  for (const x of illegalAttackers(cb.attackers, cb.targets)) {
    const other = opponents(card(x.iid).controller).filter(inGame).find((o) => attackUnless(card(x.iid), o));
    if (other && isPlayer(cb.targets[x.iid]) && !attackUnless(card(x.iid), cb.targets[x.iid])) cb.targets[x.iid] = other;
  }
  // "Creatures can't attack you": someone else, or one of their planeswalkers
  for (const i of cb.attackers) {
    const c = card(i), t = cb.targets[i];
    if (!c || !t || mayAttack(c, t)) continue;
    const o = attackOptions(c.controller).find((q) => mayAttack(c, q.id));
    if (o) { cb.targets[i] = o.id; log(c.controller, `${nameTag(c)} can't attack ${isPlayer(t) ? seatName(t) : nameTag(card(t))}; it attacks ${isPlayer(o.id) ? seatName(o.id) : nameTag(card(o.id))} instead.`); }
  }
}

// Odric, Master Tactician: is the attacking player choosing the blocks this combat?
function odricActive(attackerPid) {
  if (plansFor('choose')) return true; // Invasion Plans
  const o = G.s.odric;
  return !!o && o.pid === attackerPid && o.turn === G.s.turn && o.n === ((G.s.combatNo || {})[attackerPid] || 0);
}
// the AI's plan, plus extra attackers for creatures that can block more than one, made legal
function finishAiBlocks(blocks, attackers, d) {
  for (const b of cardsIn(d, 'battlefield').filter((c) => isCreature(c) && !c.tapped)) {
    if (mustBlockEach(b) && !Object.values(blocks).some((v) => v.includes(b.iid))) { const a = attackers.find((x) => card(x) && canBlock(b, card(x))); if (a) blocks[a] = [...(blocks[a] || []), b.iid]; }
    if (Object.values(blocks).some((v) => v.includes(b.iid))) for (const a of extraBlockTargets(b, blocks, attackers)) blocks[a] = [...(blocks[a] || []), b.iid];
  }
  return legalizeBlocks(blocks);
}
// you choose a defending player's blocks: for each creature that could block, which attacker it blocks (or none)
async function odricPlayerBlocks(attackers, defender) {
  const blocks = {};
  const ch = T.choosers.p;
  for (const b of cardsIn(defender, 'battlefield').filter(isCreature)) {
    const can = attackers.filter((a) => card(a) && canBlock(b, card(a)));
    if (!can.length) continue;
    const opts = [{ label: "Doesn't block" }, ...can.map((a) => ({ label: `Blocks ${cardName(card(a))} (${power(card(a))}/${toughness(card(a))})` }))];
    const k = await ch.choose({ prompt: `Odric: how does ${seatName(defender)}'s ${cardName(b)} (${power(b)}/${toughness(b)}) block?`, options: opts, aiPick: () => 0 });
    if (k > 0) blocks[can[k - 1]] = [...(blocks[can[k - 1]] || []), b.iid];
  }
  return legalizeBlocks(blocks);
}
// the AI chooses an opponent's blocks: throw their creatures in front of attackers that kill them and survive
function odricAiBlocks(attackers, defender) {
  const blocks = {};
  const used = new Set();
  const pool = cardsIn(defender, 'battlefield').filter(isCreature);
  for (const a of attackers.map(card).filter(Boolean).sort((x, y) => power(y) - power(x))) {
    if (hasKw(a, 'menace')) continue;
    const kills = (b) => hasKw(a, 'deathtouch') || power(a) >= toughness(b) - (b.damage || 0);
    const survives = (b) => (hasKw(a, 'first strike') || hasKw(a, 'double strike')) && !hasKw(b, 'first strike') && !hasKw(b, 'double strike') ? true : power(b) < toughness(a) - (a.damage || 0) && !hasKw(b, 'deathtouch');
    const pick = pool.filter((b) => !used.has(b.iid) && canBlock(b, a) && kills(b) && survives(b) && !hasKw(b, 'indestructible')).sort((x, y) => cardValue(y) - cardValue(x))[0];
    // worth it when the blocker is worth more than the damage it would stop (or the attacker tramples over anyway)
    if (pick && (cardValue(pick) >= 2.5 || hasKw(a, 'trample'))) { blocks[a.iid] = [pick.iid]; used.add(pick.iid); }
  }
  return blocks;
}

export async function confirmAttacks() {
  const s = G.s;
  const cb = s.combat;
  const preset = cb.presetTarget;
  delete cb.presetTarget;
  if (!cb.attackers.length) {
    await endCombat('p');
    afterCombat();
    return hooks.render();
  }
  const bad = attackRestrictions(cb.attackers) || tooMany(cb.attackers, multiplayer() ? null : Object.fromEntries(cb.attackers.map((i) => [i, opp('p')])));
  if (bad) {
    log('p', bad);
    return hooks.render();
  }
  cb.stage = 'busy';
  if (preset) cb.targets = Object.fromEntries(cb.attackers.map((i) => [i, preset]));
  else if (attackOptions('p').length > 1) {
    cb.targets = await hooks.attackTargets(cb.attackers, attackOptions('p'));
    if (G.s !== s) return;
    if (!cb.targets) {
      cb.stage = 'declare';
      cb.targets = {};
      return hooks.render();
    }
  } else cb.targets = Object.fromEntries(cb.attackers.map((i) => [i, opp('p')]));
  { const many = tooMany(cb.attackers, cb.targets); if (many) { log('p', many); cb.stage = 'declare'; cb.targets = {}; return hooks.render(); } }
  legalTargetsFor(cb);
  attackLimits(cb, 'p');
  for (const line of fixGoadTargets(cb, 'p')) log('p', line + '.');
  {
    const ok = await payCombat('p', cb.attackers, cb.targets, 'attack');
    if (G.s !== s) return;
    if (!ok) {
      log('p', "You can't pay what this attack costs.");
      cb.stage = 'declare';
      return hooks.render();
    }
  }
  declareAttack(cb, 'p');
  cb.stage = 'triggers';
  hooks.render();
  fireAttacks(cb.attackers, 'p', opp('p'));
  await settle();
  if (G.s !== s || !s.combat) return;
  cb.attackers = cb.attackers.filter((i) => card(i) && card(i).zone === 'battlefield');
  await aiWindow('attackers', multiplayer() ? defendersOf(cb, 'p') : null); // removal on an attacker, a flash blocker, a fog
  if (G.s !== s || !s.combat) return;
  // your window after attack triggers, before blockers (pump an attacker, sacrifice something, flash in a creature…)
  if (hooks.combatWindow) {
    cb.stage = 'window';
    run.inWindow = true;
    try {
      await hooks.combatWindow('beforeBlocks');
    } finally {
      run.inWindow = false;
    }
    if (G.s !== s || !s.combat) return;
    cb.stage = 'triggers';
  }
  cb.attackers = cb.attackers.filter((i) => card(i) && card(i).zone === 'battlefield');
  // each defending AI blocks the creatures attacking it (and its planeswalkers and battles)
  cb.blocks = {};
  const defenders = multiplayer() ? defendersOf(cb, 'p') : ['ai'];
  for (const d of defenders) {
    const mine = multiplayer() ? cb.attackers.filter((i) => playerOfTarget(cb.targets[i], 'p') === d) : cb.attackers;
    const blocks = odricActive('p') ? await odricPlayerBlocks(mine, d) : asSeat(d, () => finishAiBlocks(aiChooseBlocks(mine), mine, d));
    await payBlocks(cb, blocks, d);
    if (G.s !== s || !s.combat) return;
    Object.assign(cb.blocks, blocks);
    const bl = Object.entries(blocks);
    if (bl.length)
      log(d, bl.map(([a, bs]) => (odricActive('p') ? `You have ${aiName(d)}'s ${bs.map((b) => nameTag(card(b))).join(' + ')} block ${nameTag(card(a))} (Odric)` : `${aiName(d)} blocks ${nameTag(card(a))} with ${bs.map((b) => nameTag(card(b))).join(' + ')}`)).join('. ') + '.');
    else log(d, odricActive('p') ? `You choose that ${aiName(d)} doesn't block (Odric).` : `${aiName(d)} does not block.`);
  }
  fireBlocks(cb, 'p');
  await settle();
  if (G.s !== s || !s.combat) return;
  await aiWindow('blocks', multiplayer() ? defenders : null); // combat tricks on its blockers
  if (G.s !== s || !s.combat) return;
  cb.stage = 'damage';
  hooks.render();
}

function declareAttack(cb, pid) {
  const s = G.s;
  for (const iid of cb.attackers) {
    const c = card(iid);
    c.attacking = true;
    if (!hasKw(c, 'vigilance')) {
      c.tapped = true;
      queueEvent({ type: 'tapped', iid, controller: pid });
      tappedHook(c);
    }
  }
  s.ts[pid].attacked = true;
  s.ts[pid].attackedWith = (s.ts[pid].attackedWith || 0) + cb.attackers.length; // Windbrisk Heights: "attacked with three or more creatures this turn"
  // which players were attacked this turn (Faramir: "if they didn't attack you that turn")
  s.ts[pid].attackedPlayers = [...new Set([...(s.ts[pid].attackedPlayers || []), ...cb.attackers.map((i) => cb.targets[i]).filter((t) => isPlayer(t))])];
  const at = (i) => {
    const t = cb.targets[i];
    if (isPlayer(t)) return multiplayer() ? ` → ${seatName(t)}` : '';
    return ` → ${nameTag(card(t))}`;
  };
  if (!multiplayer()) {
    log(pid, `${pid === 'p' ? 'You attack' : `${aiName(pid)} attacks`} with ${cb.attackers.map((i) => nameTag(card(i)) + at(i)).join(', ')}.`);
    return;
  }
  // pods: one line per thing being attacked — "AI 3 attacks AI 1 with …", "… attacks AI 2's Teferi with …"
  const groups = new Map();
  for (const i of cb.attackers) {
    const t = cb.targets[i] || opp(pid);
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(i);
  }
  const order = seats();
  const who = (t) => {
    if (isPlayer(t)) return seatName(t);
    const tc = card(t);
    const owner = playerOfTarget(t, pid);
    return tc ? `${owner === 'p' ? 'your' : `${seatName(owner)}'s`} ${nameTag(tc)}` : '?';
  };
  const lines = [...groups.entries()]
    .sort((x, y) => order.indexOf(playerOfTarget(x[0], pid)) - order.indexOf(playerOfTarget(y[0], pid)))
    .map(([t, ids]) => `${pid === 'p' ? 'You attack' : `${aiName(pid)} attacks`} ${who(t)} with ${ids.map((i) => nameTag(card(i))).join(', ')}.`);
  log(pid, lines.join(' '));
}

export async function resolvePlayerCombat() {
  const s = G.s;
  const cb = s.combat;
  cb.stage = 'busy';
  // you divide each attacker's damage among its blockers (and the player, with trample)
  if (G.settings.arenaMode && hooks.assignDamage) {
    cb.assign = {};
    for (const aid of cb.attackers) {
      const a = card(aid);
      const bl = (cb.blocks[aid] || []).filter((b) => card(b) && card(b).zone === 'battlefield');
      if (!a || a.zone !== 'battlefield' || !bl.length) continue;
      const trample = hasKw(a, 'trample');
      if (bl.length < 2 && !trample) continue;
      const dmg = Math.max(0, combatDmgOf(a));
      if (dmg <= 0) continue;
      const plan = await hooks.assignDamage(a, bl.map(card), dmg, trample, hasKw(a, 'deathtouch'));
      if (G.s !== s) return;
      if (plan) cb.assign[aid] = plan;
    }
  }
  maxBlockersRule(cb);
  applyCombat(cb.attackers, cb.blocks, opp('p'), cb.targets);
  hooks.render();
  await settle();
  if (G.s !== s) return;
  await endCombat('p');
  if (G.s !== s) return;
  afterCombat();
  hooks.render();
}

// "At the beginning of the next combat, …" (Legion's Initiative, The Wrath of Khan)
function nextCombat() {
  const s = G.s;
  for (const d of (s.delayed || []).filter((x) => x.at === 'combat')) {
    s.delayed.splice(s.delayed.indexOf(d), 1);
    if (d.turn && d.turn !== s.turn) continue;
    if (d.kind === 'returnAttack') { // Meandering Towershell: back tapped and attacking on its controller's next turn
      if (s.active !== d.pid || s.turn <= d.after) { s.delayed.push(d); continue; }
      const c = card(d.iid);
      if (c && c.zone === 'exile') { toBattlefield(d.iid, d.pid, { tapped: true }); s.joinNext = [...(s.joinNext || []), d.iid]; log(d.pid, `${nameTag(c)} returns tapped and attacking.`); }
      continue;
    }
    if (d.kind === 'returnHaste') {
      const back = d.ids.filter((i) => card(i) && card(i).zone === 'exile');
      for (const i of back) { toBattlefield(i, card(i).owner); const c = card(i); if (c) c.eotGrants = [...(c.eotGrants || []), 'haste']; }
      if (back.length) log(d.pid, `${back.length} creature${back.length === 1 ? ' returns' : 's return'} to the battlefield with haste.`);
    } else if (d.kind === 'steal') {
      const c = card(d.iid);
      if (!c || c.zone !== 'battlefield' || c.controller === d.pid) continue;
      const prev = c.controller;
      move(c.iid, 'battlefield', { controller: d.pid });
      c.zone = 'battlefield';
      s.delayed.push({ at: 'cleanup', kind: 'returnControl', iid: c.iid, pid: prev });
      log(d.pid, `${d.pid === 'p' ? 'You gain' : seatName(d.pid) + ' gains'} control of ${nameTag(c)} until end of turn.`);
    }
  }
}

async function endCombat(pid) {
  if (G.s.slaveCombat && G.s.slaved === G.s.slaveCombat) { G.s.slaved = null; G.s.slaveCombat = null; }
  const s = G.s;
  // Merciful Mandate: "end the combat phase" skips the end of combat step — no "at end of combat" triggers, and
  // "at end of combat" exiles/returns wait for the next combat
  const skipped = !!(s.combat && s.combat.ended);
  if (skipped) log('sys', 'The combat phase ended early: no end of combat step.');
  if (!skipped) fire({ type: 'endCombat', active: pid });
  for (const d of (s.delayed || []).filter((x) => x.at === 'endCombat')) { // Tahngarth goes home
    s.delayed.splice(s.delayed.indexOf(d), 1);
    const c = card(d.iid);
    if (d.kind === 'text' && d.zone && (!c || c.zone !== d.zone)) continue;
    if (d.kind === 'text') { queueEvent({ type: 'runText', iid: d.iid, pid: d.pid, text: d.text, why: 'end of combat' }); continue; }
    if (d.kind === 'destroyTok') { if (c && c.zone === 'battlefield') { log(d.pid, `${nameTag(c)} is destroyed.`); destroy(d.iid); } continue; }
    if (d.kind === 'exileTok') { if (c && c.zone === 'battlefield') { log(d.pid, `${nameTag(c)} is exiled.`); move(d.iid, 'exile'); } continue; }
    if (c && c.zone === 'battlefield' && c.controller !== d.pid) { move(d.iid, 'battlefield', { controller: d.pid }); log(d.pid, `${nameTag(c)} returns to its controller.`); }
  }
  for (const c of seats().flatMap(allOnField)) {
    if (skipped) { c.attacking = false; c.blocking = false; delete c.provokedBy; continue; }
    if ((s.endCombatBlink || []).includes(c.iid) && c.zone === 'battlefield') { // Fortune, Loyal Steed
      s.endCombatBlink = s.endCombatBlink.filter((i) => i !== c.iid);
      const o = c.owner;
      move(c.iid, 'exile');
      if (card(c.iid) && card(c.iid).zone === 'exile') { toBattlefield(c.iid, o); log(o, `${nameTag(card(c.iid))} is exiled and returns to the battlefield.`); }
      continue;
    }
    if (c.countersEndCombat && c.zone === 'battlefield') { // Clockwork Beetle, Frostweb Spider
      for (const x of c.countersEndCombat) if (x.k > 0) addCounters(c, x.kind, x.k); else { c.counters[x.kind] = Math.max(0, (c.counters[x.kind] || 0) + x.k); if (!c.counters[x.kind]) delete c.counters[x.kind]; }
      delete c.countersEndCombat;
    }
    if (c.destroyEndCombat && c.zone === 'battlefield') { // Infinite Authority
      const { turn, grow } = c.destroyEndCombat;
      delete c.destroyEndCombat;
      if (turn === s.turn) {
        destroy(c.iid);
        if (card(c.iid) && c.zone !== 'battlefield') {
          log(c.controller, `${nameTag(c)} is destroyed at end of combat.`);
          if (grow) (s.delayed = s.delayed || []).push({ at: 'endStep', kind: 'counters', iid: grow, pid: c.controller, n: 1 });
          continue;
        }
      }
    }
    if (c.endOfCombat) s.delayNow = true;
    if (c.endOfCombat === 'hand' && c.zone === 'battlefield') {
      delete c.endOfCombat;
      log(c.controller, `${nameTag(c)} returns to its owner's hand at end of combat.`);
      move(c.iid, 'hand');
      continue;
    }
    if (c.endOfCombat === 'exile' && c.zone === 'battlefield') {
      delete c.endOfCombat;
      log(c.controller, `${nameTag(c)} is exiled at end of combat.`);
      move(c.iid, 'exile');
    }
    if (c.endOfCombat === 'sacrifice' && c.zone === 'battlefield') {
      delete c.endOfCombat;
      log(c.controller, `${nameTag(c)} is sacrificed at end of combat.`);
      sacrifice(c.iid);
    }
    c.attacking = false;
    c.blocking = false;
    delete c.provokedBy;
  }
  stateBased();
  await settle();
  void s;
}

// Territorial Hellkite: number each player's combats so "your last combat" can be found
function bumpCombatNo(pid) {
  G.s.combatNo = G.s.combatNo || {};
  G.s.combatNo[pid] = (G.s.combatNo[pid] || 0) + 1;
  // Tifa: "if it's the first combat phase of your turn"
  if (!G.s.combatsThisTurn || G.s.combatsThisTurn.turn !== G.s.turn) G.s.combatsThisTurn = { turn: G.s.turn, n: 0 };
  G.s.combatsThisTurn.n++;
}
// `defender` is the default (in 1v1 the only) defending player; in a pod each attacker's own target decides it.
function fireAttacks(attackers, controller, defender) {
  const targets = (G.s.combat && G.s.combat.targets) || {};
  const defOf = (iid) => (multiplayer() ? playerOfTarget(targets[iid] || defender, controller) : defender);
  for (const iid of attackers) {
    if (card(iid)) {
      const a = card(iid);
      a.attackedTurn = G.s.turn;
      a.attackCount = { turn: G.s.turn, n: (a.attackCount && a.attackCount.turn === G.s.turn ? a.attackCount.n : 0) + 1 };
      if (a.token && G.s.ts[controller]) G.s.ts[controller].tokenAttacked = true; // Neyali
      if (a.isCommander && G.s.ts[controller]) G.s.ts[controller].cmdAttacked = true; // Neriv
      { const al = (G.s.attackLog = G.s.attackLog || {}); if (!al[controller] || al[controller].turn !== G.s.turn) al[controller] = { turn: G.s.turn, targets: [] }; if (!al[controller].targets.includes(defOf(iid))) al[controller].targets.push(defOf(iid)); } // O-Kagachi
      if (isPlayer(targets[iid] || defender)) { const was = a.attackedPids && a.attackedPids.turn === G.s.turn ? a.attackedPids.pids : []; a.attackedPids = { turn: G.s.turn, pids: [...was, targets[iid] || defender] }; } // Port Razer
      const n = (G.s.combatNo || {})[controller] || 0;
      if (!a.attackLog || a.attackLog.n !== n) a.attackLog = { n, players: [] };
      a.attackLog.players.push(defOf(iid));
    }
    fire({ type: 'attacks', iid, controller, defender: defOf(iid), target: targets[iid] || defender });
  }
  if (attackers.length === 1) fire({ type: 'attacksAlone', iid: attackers[0], controller, defender: defOf(attackers[0]) });
  if (attackers.length) fire({ type: 'youAttack', controller, defender: defOf(attackers[0]) });
  // grudges (pods): AI seats remember who attacked them
  if (multiplayer()) {
    const s = G.s;
    s.grudge = s.grudge || {};
    for (const iid of attackers) {
      const d = defOf(iid);
      if (!isAI(d)) continue;
      s.grudge[d] = s.grudge[d] || {};
      s.grudge[d][controller] = (s.grudge[d][controller] || 0) + 1 + Math.max(0, (card(iid) && power(card(iid))) || 0) * 0.25;
    }
  }
}

// attacker: the attacking player
function fireBlocks(cb, attacker) {
  cb.blocksDone = true; // the declare blockers step has happened ("Activate only during the declare blockers step")
  const defOf = (iid) => (multiplayer() ? playerOfTarget((cb.targets || {})[iid] || opp(attacker), attacker) : opp(attacker));
  for (const iid of cb.attackers) {
    const bl = (cb.blocks[iid] || []).filter((b) => card(b));
    if (bl.length) {
      fire({ type: 'blocked', iid, blockers: bl, defender: defOf(iid) });
      for (const b of bl) if (card(b)) card(b).blockedTurn = G.s.turn;
      for (const b of bl) {
        card(b).blocking = true;
        fire({ type: 'blocks', iid: b, attacker: iid, defender: attacker });
      }
    } else fire({ type: 'unblocked', iid, defender: defOf(iid) });
  }
}

function applyCombat(attackers, blocks, defender, targets = {}) {
  const s = G.s;
  const events = combatDamage(s.cards, attackers, blocks, defender, (iid) => card(iid).controller, targets);
  const lines = [];
  for (const x of s.miteMake || []) { createToken(genericTokenDef(1, 1, 'Phyrexian Mite', [], { types: 'Artifact Creature', oracle: "Toxic 1\nThis creature can't block.", keywords: ['Toxic'] }), x.pid, x.n); lines.push(`${x.n} damage is prevented and becomes ${x.n} Phyrexian Mites`); }
  s.miteMake = null;
  let toPlayer = 0;
  const toEach = {}; // damage dealt to each player (pods: an attack can be split across opponents)
  for (const ev of events) {
    const src = card(ev.from);
    if (!src) continue;
    // Angel of Salvation: shields on players
    if (ev.type === 'player' && s.dmgShield) {
      const vp = ev.to || defender;
      for (const sh of s.dmgShield) if (sh.turn === s.turn && sh.player === vp && sh.n > 0 && ev.amount > 0) { const k = Math.min(sh.n, ev.amount); sh.n -= k; ev.amount -= k; }
      if (ev.amount <= 0) { lines.push(`${nameTag(src)}'s damage is prevented`); continue; }
    }
    // Deflecting Palm
    if (ev.type === 'player') {
      const vp = ev.to || defender;
      const pm = (s.palm || []).find((x) => x.pid === vp && x.turn === s.turn && x.srcIid === ev.from);
      if (pm) {
        s.palm.splice(s.palm.indexOf(pm), 1);
        const ctl_ = src.controller;
        changeLife(ctl_, -ev.amount);
        lines.push(`${nameTag(src)}'s ${ev.amount} damage is prevented and dealt to ${seatName(ctl_)} (Deflecting Palm)`);
        continue;
      }
    }
    if (ev.lifelink) changeLife(ev.controller, ev.amount, false);
    if (ev.amount > 0) {
      if (ev.type !== 'player' && card(ev.to)) { const vt = card(ev.to); if (vt.dmgByTurn !== s.turn) vt.dmgBy = []; vt.dmgByTurn = s.turn; vt.dmgBy = [...(vt.dmgBy || []), ev.from]; }
      fire({ type: 'dealsDamage', iid: ev.from, amount: ev.amount, other: ev.type !== 'player' ? ev.to : null, player: ev.type === 'player' ? ev.to || defender : null, combat: true });
      if (ev.type !== 'player') fire({ type: 'dealtDamage', iid: ev.to, amount: ev.amount, other: ev.from, combat: true, controller: card(ev.to) && card(ev.to).controller });
      if (ev.type === 'creature') fire({ type: 'combatDamageCreature', iid: ev.from, amount: ev.amount, other: ev.to });
      if (ev.type === 'player') noteHurt(ev.from, ev.to || defender);
      if (ev.type === 'player') fire({ type: 'dealsDamagePlayer', iid: ev.from, amount: ev.amount, player: ev.to || defender });
    }
    if (ev.type === 'permanent') {
      const t = card(ev.to);
      if (!t || t.zone !== 'battlefield') continue;
      if (isType(t, 'Planeswalker')) {
        t.counters.loyalty = loyaltyAfter(t, ev.amount);
        lines.push(`${nameTag(src)} deals ${ev.amount} to ${nameTag(t)}`);
      } else if (isType(t, 'Battle')) {
        t.counters.defense = Math.max(0, (t.counters.defense || 0) - ev.amount);
        t.lastDamagedBy = ev.controller;
        lines.push(`${nameTag(src)} deals ${ev.amount} to ${nameTag(t)}`);
      } else if (isCreature(t)) { t.damage += ev.amount; hitBy(t, src, ev.amount); }
      continue;
    }
    if (ev.type !== 'player') continue;
    const victim = ev.to || defender;
    const dpl = s.players[victim];
    if (ev.infect) {
      dpl.poison += ev.amount;
      lines.push(`${nameTag(src)} gives ${ev.amount} poison`);
    } else {
      G.s.damageNow = true;
      setLife(victim, dpl.life - ev.amount, false);
      G.s.damageNow = false;
      toPlayer += ev.amount;
      toEach[victim] = (toEach[victim] || 0) + ev.amount;
      if (ev.commander) dpl.cmdDmg[ev.from] = (dpl.cmdDmg[ev.from] || 0) + ev.amount;
      lines.push(`${nameTag(src)} deals ${ev.amount}`);
    }
    s.ts[ev.controller].damagedOpp = true;
    { const x = src; if (x && x.def) s.ts[ev.controller].hitBy = [...(s.ts[ev.controller].hitBy || []), { types: typeLine(x).split('—').slice(1).join(' ').trim(), all: hasKw(x, 'changeling'), cmd: !!x.isCommander }]; } // prowl, freerunning
    if (ev.amount > 0 && multiplayer() && isAI(victim)) {
      s.grudge = s.grudge || {};
      s.grudge[victim] = s.grudge[victim] || {};
      s.grudge[victim][ev.controller] = (s.grudge[victim][ev.controller] || 0) + ev.amount;
    }
    if (ev.amount > 0) {
      fire({ type: 'combatDamagePlayer', iid: ev.from, controller: ev.controller, player: victim, amount: ev.amount });
      // Right of Vengeance: "Until end of turn, whenever a creature deals combat damage to you, destroy that creature and create a 2/1 red Klingon Warrior creature token with haste."
      for (const v of (s.vengeance || []).filter((x) => x.turn === s.turn && x.pid === victim)) {
        const from = card(ev.from);
        if (from && from.zone === 'battlefield') destroy(ev.from);
        createToken(genericTokenDef(2, 1, 'Klingon Warrior', ['R'], { keywords: ['haste'] }), victim, 1);
        log(victim, `Right of Vengeance: ${from ? nameTag(from) + ' is destroyed; ' : ''}a 2/1 Klingon Warrior with haste.`);
        void v;
      }
      if (G.s.ts[victim]) {
        G.s.ts[victim].dmgTaken = (G.s.ts[victim].dmgTaken || 0) + ev.amount;
        G.s.ts[victim].combatDmgTaken = true;
        if (card(ev.from)) (G.s.ts[victim].combatDmgFromTypes = G.s.ts[victim].combatDmgFromTypes || []).push(typeLine(card(ev.from)));
      }
      if (card(ev.from)) card(ev.from).dmgPlayerTurn = G.s.turn;
      if (card(ev.from)) { const x = card(ev.from), was = x.hitPids && x.hitPids.turn === G.s.turn ? x.hitPids.pids : []; x.hitPids = { turn: G.s.turn, pids: [...new Set([...was, victim])] }; } // Hope of Ghirapur
      // Gollum, Obsessed Stalker: "each opponent dealt combat damage this game by a creature named …"
      if (card(ev.from)) { const nm = DB[card(ev.from).def].name; s.hitByName = s.hitByName || {}; s.hitByName[nm] = [...new Set([...(s.hitByName[nm] || []), victim])]; }
      if (s.rebuke && s.rebuke.some((x) => x.turn === s.turn && x.pid === victim)) import('./effects.js').then((m) => m.rebukeCheck(card(ev.from), victim));
      // toxic N / poisonous N: extra poison on top of the damage
      const o = oracle(src);
      void o;
      const extra = kwNum(src, 'toxic') + kwNum(src, 'poisonous'); // (its own and what others give it: Karumonix, Virulent Sliver)
      if (extra) {
        dpl.poison += extra;
        lines.push(`${nameTag(src)} adds ${extra} poison`);
      }
      // ingest: that player exiles the top card of their library
      if (hasKw(src, 'ingest')) {
        const lib = zoneOf(victim, 'library');
        if (lib.length) {
          const top = card(lib[lib.length - 1]);
          move(top.iid, 'exile');
          lines.push(`${nameTag(src)} ingests ${nameTag(top)}`);
        }
      }
    }
  }
  // each player who was dealt combat damage (in 1v1: the defender)
  const victimOf = (e) => e.to || defender;
  const victims = multiplayer() ? seats().filter((k) => events.some((e) => e.type === 'player' && e.amount > 0 && victimOf(e) === k)) : [defender];
  // one event per attacking player with every player they hit (Hordewing Skaab: "the number of opponents dealt damage this way")
  {
    const byCtl = {};
    for (const e of events) if (e.type === 'player' && e.amount > 0) { const v = multiplayer() ? victimOf(e) : defender; const m = (byCtl[e.controller] = byCtl[e.controller] || {}); (m[v] = m[v] || []).push({ iid: e.from, amount: e.amount }); }
    for (const [controller, players] of Object.entries(byCtl)) fire({ type: 'combatDamageAll', controller, players });
  }
  for (const v of victims) {
    const hitters = [...new Set(events.filter((e) => e.type === 'player' && e.amount > 0 && (!multiplayer() || victimOf(e) === v)).map((e) => e.controller))];
    hitters.forEach((controller) => {
      const sources = [];
      for (const e of events) if (e.type === 'player' && e.amount > 0 && e.controller === controller && (!multiplayer() || victimOf(e) === v)) {
        const x = sources.find((y) => y.iid === e.from);
        if (x) x.amount += e.amount;
        else sources.push({ iid: e.from, amount: e.amount });
      }
      fire({ type: 'combatDamageOnce', controller, player: v, sources });
    });
    if (hitters.length && s.initiative === v) fire({ type: 'takeInitiative', pid: hitters[0] });
    if (hitters.length && s.monarch === v) {
      if (s.monarch !== hitters[0]) queueEvent({ type: 'becameMonarch', pid: hitters[0] });
      s.monarch = hitters[0];
      log(hitters[0], `${hitters[0] === 'p' ? 'You become' : multiplayer() ? `${seatName(hitters[0])} becomes` : 'The AI becomes'} the monarch.`);
    }
  }
  const lifelinkTotal = events.filter((e) => e.lifelink).reduce((a, e) => a + e.amount, 0);
  const atkr = multiplayer() ? (s.combat && s.combat.by) || s.active : opp(defender);
  const toText = multiplayer()
    ? Object.entries(toEach).map(([k, n]) => `${n} to ${seatName(k)}`).join(', ')
    : `${toPlayer} to ${seatName(defender)}`;
  if (lines.length) log(atkr, `Combat damage: ${lines.join(', ')}${toPlayer ? ` (${toText})` : ''}.`);
  if (lifelinkTotal) log(atkr, `Lifelink: ${atkr === 'p' ? 'you gain' : `${aiName(atkr)} gains`} ${lifelinkTotal}.`);
  // Forth Eorlingas!: "whenever one or more creatures you control deal combat damage to one or more players this turn, you become the monarch"
  { const hitBy = new Set(events.filter((e) => e.type === 'player' && e.amount > 0 && card(e.from)).map((e) => card(e.from).controller)); for (const p of hitBy) if ((s.monarchOnHit || {})[p] === s.turn && s.monarch !== p) { s.monarch = p; queueEvent({ type: 'becameMonarch', pid: p }); log(p, `${p === 'p' ? 'You become' : seatName(p) + ' becomes'} the monarch.`); } }
  inkshieldFlush();
  // Human Torch: "he deals that much damage to each other opponent"; Stensian Sanguinist: "~ becomes prepared"
  for (const e of events) {
    if (e.type !== 'player' || !(e.amount > 0)) continue;
    const a = card(e.from);
    if (!a) continue;
    a.lastHitTurn = s.turn; a.lastHitPlayer = e.to || defender; // the AI remembers who just hit it (casual removal)
    if (a.torchSplash === s.turn) for (const o of opponents(a.controller).filter((x) => x !== e.to && inGame(x))) { changeLife(o, -e.amount); log(a.controller, `${nameTag(a)} deals ${e.amount} damage to ${seatName(o)}.`); }
    if (a.prepareOnHit && card(a.prepareOnHit) && card(a.prepareOnHit).zone === 'battlefield' && !card(a.prepareOnHit).prepared) { card(a.prepareOnHit).prepared = true; log(a.controller, `${nameTag(card(a.prepareOnHit))} becomes prepared.`); }
  }
  // Judgment of Alexander: each commander creature you control deals damage equal to its power to the creature whose damage was prevented
  const retaliateQ = [];
  for (const [vp, po] of Object.entries(s.preventOppDmg || {})) {
    if (!(po.retaliate || po.reflect) || po.turn !== s.turn) continue;
    for (const aid of attackers) {
      const a = card(aid);
      if (a && a.controller !== vp && (targets[aid] || defender) === vp && !(blocks[aid] || []).length && combatDmgOf(a) > 0) retaliateQ.push({ pid: vp, iid: aid, reflect: po.reflect ? card(po.src) : null, amount: combatDmgOf(a) });
    }
  }
  for (const q of retaliateQ) {
    const t = card(q.iid);
    if (!t || t.zone !== 'battlefield') continue;
    if (s.preventOppDmg[q.pid].reflect) {
      t.damage = (t.damage || 0) + q.amount;
      fire({ type: 'dealtDamage', iid: t.iid, amount: q.amount, other: q.reflect ? q.reflect.iid : null });
      log(q.pid, `Comeuppance deals ${q.amount} damage to ${nameTag(t)}.`);
      continue;
    }
    for (const cm of cardsIn(q.pid, 'battlefield').filter((x) => x.isCommander && isCreature(x) && power(x) > 0)) {
      t.damage = (t.damage || 0) + power(cm);
      if (hasKw(cm, 'deathtouch')) t.deathtouched = true;
      fire({ type: 'dealsDamage', iid: cm.iid, amount: power(cm), other: t.iid });
      fire({ type: 'dealtDamage', iid: t.iid, amount: power(cm), other: cm.iid });
      log(q.pid, `${nameTag(cm)} deals ${power(cm)} damage to ${nameTag(t)} (Judgment of Alexander).`);
    }
  }
  stateBased();
  if (multiplayer()) for (const k of seats()) checkLoss(k);
  else checkLoss(defender);
}

// ------------------------------------------------------------ AI turn
// An AI seat's combat (runs inside asSeat(pid)). In a pod its attackers can go at different players; each
// defending player blocks the creatures attacking them.
async function aiCombat(pid = 'ai') {
  const s = G.s;
  const wait = (m = G.settings.aiSpeed) => hooks.wait(m);
  setStep('combat');
  bumpCombatNo(pid);
  nextCombat();
    fire({ type: 'beginCombat', active: pid });
  await settle();
  if (G.s !== s || s.winner || !inGame(pid)) return;
  // your priority in its beginning of combat (tap a would-be attacker, flash in a blocker) — only when it has something
  // that could attack and you have something you could do
  if (hooks.priorityWindow && cardsIn(pid, 'battlefield').some((c) => isCreature(c) && !c.tapped && (!c.sick || hasKw(c, 'haste')))) {
    await hooks.priorityWindow('aiBeginCombat', pid);
    if (G.s !== s || s.winner || !inGame(pid)) return;
  }
  if (s.slaveCombat && s.slaveCombat.of === pid && s.slaveCombat.turn === s.turn) s.slaved = s.slaveCombat; // Secret of Bloodbending: that combat only
  const slaved = aiSlaved() && hooks.slavedAttack;
  if (!slaved) await aiPrepareCombat(hooks);
  if (G.s !== s) return;
  let picked = null;
  if (slaved) picked = await hooks.slavedAttack();
  if (G.s !== s) return;
  let attackers = slaved ? (picked ? picked.attackers : []) : aiChooseAttackers();
  // creatures that can't attack in this group stay home ("can't attack alone", "can only attack alone")
  for (let bad = illegalAttackers(attackers); bad.length && attackers.length; bad = illegalAttackers(attackers)) attackers = attackers.filter((i) => i !== bad[0].iid);
  if (!attackers.length || attackRestrictions(attackers)) {
    await endCombat(pid);
    return;
  }
  s.combat = { by: pid, attackers, blocks: {}, targets: {}, stage: 'blocks', selected: null };
  s.combat.targets = slaved ? picked.targets : aiAttackTargets(attackers);
  legalTargetsFor(s.combat);
  attackLimits(s.combat, pid);
  attackers = capAttackers(s.combat); // Silent Arbiter, Crawlspace
  fixGoadTargets(s.combat, pid); // the AI just sends them elsewhere (no need to log its own planning)
  {
    // the AI pays attack taxes, dropping its weakest attackers until it can afford them
    attackers = attackers.filter((i) => !combatCosts([i], s.combat.targets, pid).some((w) => /sacrifice/i.test(w.text || ''))); // it keeps its lands
    s.combat.attackers = attackers;
    while (attackers.length && !(await payCombat(pid, attackers, s.combat.targets, 'attack'))) {
      attackers = attackers.slice().sort((x, y) => power(card(y)) - power(card(x))).slice(0, -1);
      s.combat.attackers = attackers;
    }
    if (!attackers.length) {
      await endCombat(pid);
      return;
    }
  }
  declareAttack(s.combat, pid);
  // table talk: an AI says so when it goes for the player who's running away with the game (once, until it turns on someone else)
  if (multiplayer() && !slaved && idea(pid, 'politics')) {
    const d = playerOfTarget(s.combat.targets[attackers[0]], pid);
    s.wentFor = s.wentFor || {};
    if (d && s.wentFor[pid] !== d && lead(pid, d) > 1.5) log(pid, `${aiName(pid)} goes after ${d === 'p' ? 'you: you have' : `${aiName(d)}, who has`} the strongest board.`);
    s.wentFor[pid] = d && lead(pid, d) > 1.5 ? d : null;
  }
  hooks.render();
  fireAttacks(attackers, pid, opp(pid));
  await settle();
  if (G.s !== s) return;
  attackers = attackers.filter((i) => card(i) && card(i).zone === 'battlefield');
  s.combat.attackers = attackers;
  const pod = multiplayer();
  const defenders = pod ? defendersOf(s.combat, pid) : ['p'];
  const aimedAt = (d) => s.combat.attackers.filter((i) => playerOfTarget(s.combat.targets[i], pid) === d);
  // pods: the AIs being attacked get to respond first (removal on an attacker, a flash blocker, a fog)
  if (pod) await aiWindow('attackers', defenders.filter(isAI));
  if (G.s !== s || !s.combat) return;
  const cb = s.combat;
  const atMe = pod ? aimedAt('p') : cb.attackers;
  const canAnyBlock = atMe.length && cardsIn('p', 'battlefield').some((b) => atMe.some((a) => card(a) && canBlock(b, card(a))));
  const odric = odricActive(pid);
  if (odric) {
    // Odric: the attacker decides how your creatures block
    cb.blocks = atMe.length ? odricAiBlocks(atMe, 'p') : {};
    if (!Object.keys(cb.blocks).length) log(pid, `${aiName(pid)} chooses that your creatures don't block (Odric).`);
    if (hooks.combatWindow) await hooks.combatWindow('aiAttack');
  } else if (canAnyBlock) await hooks.askBlocks(); // (you can also cast instants and activate abilities while choosing blocks)
  else if (hooks.combatWindow) await hooks.combatWindow('aiAttack');
  if (G.s !== s) return;
  // you can only block creatures attacking you (or your planeswalkers and battles)
  if (pod) for (const k of Object.keys(cb.blocks)) if (!atMe.includes(k)) delete cb.blocks[k];
  // provoked creatures that could have blocked their provoker must
  for (const b of cardsIn('p', 'battlefield')) {
    if (!b.provokedBy || !cb.attackers.includes(b.provokedBy) || b.tapped || !canBlock(b, card(b.provokedBy))) continue;
    if (pod && !atMe.includes(b.provokedBy)) continue;
    if (Object.values(cb.blocks).some((v) => v.includes(b.iid))) continue;
    cb.blocks[b.provokedBy] = [...(cb.blocks[b.provokedBy] || []), b.iid];
    log('p', `${nameTag(b)} is provoked into blocking.`);
  }
  // Lure and friends: everything of yours that can block that attacker does
  for (const a of atMe) for (const b of cardsIn('p', 'battlefield')) {
    const ac = card(a);
    if (!ac || !isCreature(b) || b.tapped || !drawnTo(b, ac) || (cb.blocks[a] || []).includes(b.iid) || !canBlock(b, ac)) continue;
    const on = Object.keys(cb.blocks).filter((k) => cb.blocks[k].includes(b.iid)), free = on.find((k) => !(card(k) && drawnTo(b, card(k))));
    if (on.length >= blockCapacity(b)) { if (!free) continue; cb.blocks[free] = cb.blocks[free].filter((x) => x !== b.iid); }
    cb.blocks[a] = [...(cb.blocks[a] || []), b.iid];
    log('p', `${nameTag(b)} has to block ${nameTag(ac)}.`);
  }
  // creatures that must block this combat (Tolsimir's Wolf, Berserker's Frenzy): put them in if they could block
  for (const b of cardsIn('p', 'battlefield')) {
    if ((b.mustBlockTurn !== s.turn && !mustBlockEach(b)) || b.tapped || !isCreature(b)) continue;
    const want = b.forcedBlockOn && atMe.includes(b.forcedBlockOn) && card(b.forcedBlockOn) && canBlock(b, card(b.forcedBlockOn)) ? b.forcedBlockOn : null;
    const blocking = Object.entries(cb.blocks).find(([, v]) => v.includes(b.iid));
    if (want ? blocking && blocking[0] === want : blocking) continue;
    const a = want || atMe.find((x) => card(x) && canBlock(b, card(x)));
    if (!a) continue;
    if (blocking) cb.blocks[blocking[0]] = blocking[1].filter((x) => x !== b.iid);
    cb.blocks[a] = [...(cb.blocks[a] || []), b.iid];
    log('p', `${nameTag(b)} has to block ${nameTag(card(a))}.`);
  }
  // attackers that must be blocked if able (Anzrag, Neyith): if you left one unblocked, a creature that can block it does
  for (const a of atMe) {
    const ac = card(a);
    if (!ac || !(ac.mustBeBlockedTurn === s.turn || mustBeBlockedNow(ac)) || (cb.blocks[a] || []).length) continue;
    const free = cardsIn('p', 'battlefield').filter((b) => isCreature(b) && !b.tapped && canBlock(b, ac) && !Object.values(cb.blocks).some((v) => v.includes(b.iid)));
    if (!free.length) continue;
    cb.blocks[a] = [free[0].iid];
    log('p', `${nameTag(ac)} must be blocked if able: ${nameTag(free[0])} blocks it.`);
  }
  legalizeBlocks(cb.blocks, (t) => log('p', t));
  await payBlocks(cb, cb.blocks, 'p');
  if (G.s !== s) return;
  const bl = Object.entries(cb.blocks).filter(([, v]) => v.length);
  if (bl.length) log('p', bl.map(([a, bs]) => `${odric ? `${aiName(pid)} has ${bs.map((b) => nameTag(card(b))).join(' + ')} block ${nameTag(card(a))} (Odric)` : `You block ${nameTag(card(a))} with ${bs.map((b) => nameTag(card(b))).join(' + ')}`}`).join('. ') + '.');
  // the other defending AIs block what's coming at them
  if (pod) for (const d of defenders.filter(isAI)) {
    const mine = aimedAt(d);
    if (!mine.length) continue;
    const blocks = odric ? odricAiBlocks(mine, d) : asSeat(d, () => finishAiBlocks(aiChooseBlocks(mine), mine, d));
    await payBlocks(cb, blocks, d);
    Object.assign(cb.blocks, blocks);
    const ent = Object.entries(blocks);
    if (ent.length) log(d, ent.map(([a, bs]) => `${aiName(d)} blocks ${nameTag(card(a))} with ${bs.map((b) => nameTag(card(b))).join(' + ')}`).join('. ') + '.');
    else log(d, `${aiName(d)} does not block.`);
  }
  fireBlocks(cb, pid);
  await settle();
  if (G.s !== s || !s.combat) return;
  if (pod) await aiWindow('blocks', defenders.filter(isAI)); // combat tricks on their blockers
  if (G.s !== s || !s.combat) return;
  await aiInstantWindow(hooks, 'ownBlocked'); // pump an attacker or remove a blocker
  if (G.s !== s || !s.combat) return;
  // your window after blocks, before damage: sacrifice a blocker (the attacker stays blocked), cast a trick…
  if (hooks.combatWindow && bl.length) await hooks.combatWindow('afterBlocks');
  if (G.s !== s || !s.combat) return;
  cb.attackers = cb.attackers.filter((i) => card(i) && card(i).zone === 'battlefield');
  maxBlockersRule(cb);
  applyCombat(cb.attackers, cb.blocks, opp(pid), cb.targets);
  hooks.render();
  await settle();
  if (G.s !== s) return;
  await endCombat(pid);
  s.combat = null;
  hooks.render();
  await wait();
}

// If something goes wrong in part of an AI's turn, that part ends and the turn goes on: one bad card must never freeze the game
async function steady(pid, part) {
  const s = G.s;
  try { return await part(); } catch (e) {
    if (G.strict) throw e; // tests want to see it
    console.error(`${aiName(pid)}'s turn`, e);
    if (G.s !== s) return undefined;
    s.stack = null; s.pstack = null;
    if (s.combat) { for (const i of s.combat.attackers || []) if (card(i)) card(i).attacking = false; s.combat = null; }
    log('sys', `Something went wrong during ${aiName(pid)}'s turn, so it moves on to its next step.`);
    hooks.render();
    return undefined;
  }
}
export async function runAiTurn(pid = 'ai') {
  const s = G.s;
  run.aiBusy = true;
  hooks.render();
  const wait = (m = G.settings.aiSpeed) => hooks.wait(m);
  // the turn stops early if this player leaves the game (pods) or the game ends
  const over = () => G.s !== s || s.winner || !inGame(pid);
  const ended = () => s.endTurnNow === s.turn; // Day's Undoing: "end the turn"
  try {
    await asSeat(pid, async () => {
      await wait();
      if (G.s !== s) return;
      if (aiSlaved() && hooks.slavedMain) await hooks.slavedMain(false);
      else if (!skips(pid, 'main')) await steady(pid, () => aiMainPhase(hooks));
      if (over()) return;
      if (!ended() && !skips(pid, 'combat')) await steady(pid, () => aiCombat(pid));
      while (!ended() && G.s === s && !s.winner && inGame(pid) && s.extraCombats > 0) {
        s.extraCombats--;
        // "an additional combat phase followed by an additional main phase": the AI gets a main phase between combats
        setStep('main2');
        hooks.render();
        await steady(pid, () => aiMainPhase(hooks, true));
        if (over() || ended()) break;
        untapForExtraCombat(pid);
        log('sys', 'An additional combat phase begins.');
        await steady(pid, () => aiCombat(pid));
      }
      if (over()) return;
      if (!ended()) {
        setStep('main2');
        hooks.render();
        fire({ type: 'main2', active: pid });
        await settle();
        if (over()) return;
      }
      if (!ended()) {
        if (aiSlaved() && hooks.slavedMain) await hooks.slavedMain(true);
        else if (!skips(pid, 'main')) await steady(pid, () => aiMainPhase(hooks, true));
      }
      if (over()) return;
      if (!ended()) await extraBeginningPhases(pid);
      if (over()) return;
      setStep('end');
      hooks.render();
      if (!ended()) {
        fire({ type: 'endStep', active: pid });
        await settle();
        if (over()) return;
        await endStepThings(pid);
        if (over()) return;
        // your priority in its end step: the classic moment for instants, flash and abilities
        if (hooks.priorityWindow) await hooks.priorityWindow('aiEndStep', pid);
        if (over()) return;
        await extraEndSteps(pid);
      }
      if (over()) return;
      // pods: the other AIs act at the end of this turn (flash creatures, instants, abilities)
      if (multiplayer()) await aiWindow('endStep');
      if (over()) return;
      aiCleanup();
      cleanupStep();
      hooks.render();
      await wait(Math.min(400, G.settings.aiSpeed));
    });
  } catch (e) {
    if (G.s === s) throw e; // the player quit to the deck menu mid-turn: the abandoned game just stops
    return;
  } finally {
    if (G.s === s) {
      run.aiBusy = false;
      hooks.render(); // the game may have ended mid-turn: show the game-over banner, not the "AI is thinking" spinner
    }
  }
  if (G.s !== s) return;
  if (!s.winner || s.continueAfterWin) {
    // a player who left mid-turn: clean up what's left of the turn and move on
    if (multiplayer() && !inGame(pid)) {
      s.combat = null;
      cleanupStep();
    }
    await beginTurn(nextTurnOf(pid));
  } else hooks.render();
}

export { isLand, DB, face, toBattlefield, dayNight, upkeepKeywords, endStepThings, cleanupStep, applyCombat };
export { fixGoadTargets as _fixGoadTargets }; // for tests
