// Game state, zones and the actions both players use.
import { DB } from './data.js';
import { colorsOf, isCreature, isLand, power, toughness, isDead, def, isType, hasKw, oracle, face, typeLine, hasSubtype, abilitiesGone, pairGrantText } from './rules.js';
import { repl, playerFlag } from './statics.js';
import { hasAsEnters } from './asenters.js';
import { damageTaker, lifeFloor, lifeInstead, countersInstead, tokensInstead, graveyardInstead, uncastExiled, millInstead, loseInstead, enterAttacking, drawInstead, drawCollector, angelSaves, destroyInstead } from './replace.js';
import { enterBan, counterBan, drawBan, gainBan, lifeLocked, zeroLifeOk, cantLose, cantWin, sacBan, forcedBan, treasureKept, stunKept, legendExempt, entersAs, tokenKept, staysTapped, playerCounterBan } from './bans.js';

export const ZONES = ['library', 'hand', 'battlefield', 'graveyard', 'exile', 'command'];
export const STEPS = ['untap', 'upkeep', 'draw', 'main1', 'combat', 'main2', 'end'];
export const STEP_LABEL = {
  untap: 'Untap', upkeep: 'Upkeep', draw: 'Draw', main1: 'Main 1', combat: 'Combat', main2: 'Main 2', end: 'End',
};

export const G = {
  s: null,
  undo: [],
  redo: [],
  listeners: new Set(),
  settings: {
    startingLife: 40,
    freeMulligan: true,
    commanderZone: 'ask',
    dorks: 'last',
    aiSpeed: 650,
    pauseOnAiSpells: true,
    autoTreasure: true,
    autoUntap: true,
    autoDraw: true,
    everyStep: true,
    arenaMode: true,
    aiStyle: 'casual',
    aiThinking: 'normal',
    boardLayout: 'organized',
    aiVoice: 'off',
  },
};

let nextId = 1;

// Game events waiting for triggered abilities (processed by triggers.js)
export const eventQueue = [];
// Avatar: "Whenever you waterbend, earthbend, firebend, or airbend" — remember which this turn
export function noteBend(pid, kind) {
  if (!G.s || !pid) return;
  const t = G.s.ts && G.s.ts[pid];
  if (t && !(t.bends || []).includes(kind)) t.bends = [...(t.bends || []), kind];
  queueEvent({ type: 'bend', pid, kind });
}
// "Whenever you exert a creature"
export function noteExert(c) {
  if (!c) return;
  c.exertedTurn = G.s.turn;
  c.noUntapUntil = nextTurnNumber(c.controller);
  queueEvent({ type: 'exerted', iid: c.iid, controller: c.controller });
}
// creatures that leave in the same synchronous run (one effect, one round of state-based actions) left simultaneously
let dTick = 0;
let dArmed = false;
function deathTick() {
  if (!dArmed) { dArmed = true; dTick++; queueMicrotask(() => { dArmed = false; }); }
  return dTick;
}
export const statHook = { fn: null }; // report.js counts what happens for the end-of-game report
// things that watch for events without being triggers (Mystic Reflection's replacement, Brynhildr's Chain): filled in by effects.js
export const eventHooks = [];
// effects that last "for as long as you control <this>": { src, ctl, undo(card) } on card.boundTo, swept with the other state checks
export function bindTo(c, src, ctl, patch) { c.boundTo = [...(c.boundTo || []), { src, ctl, ...patch }]; if (G.s) G.s.hasBound = true; }
function sweepBound(s) {
  let any = false;
  for (const c of Object.values(s.cards)) {
    if (!c.boundTo || !c.boundTo.length) continue;
    const keep = [];
    for (const b of c.boundTo) {
      const x = s.cards[b.src];
      if (x && x.zone === 'battlefield' && !x.phasedOut && (!b.ctl || x.controller === b.ctl) && (!b.whileTapped || x.tapped)) { keep.push(b); continue; }
      if (b.layerTs) c.layerFx = (c.layerFx || []).filter((e) => !b.layerTs.includes(e.ts));
      for (const k of b.grants || []) { const i = (c.grants || []).indexOf(k); if (i >= 0) c.grants = c.grants.filter((_, j) => j !== i); }
      if (b.text) c.extraText = String(c.extraText || '').split(b.text).join('').trim() || undefined;
      for (const k of b.keys || []) delete c[k];
      if (b.phase && c.phasedOut) { delete c.phaseLocked; }
      s.bfv = (s.bfv || 0) + 1;
    }
    c.boundTo = keep;
    if (keep.length) any = true;
  }
  s.hasBound = any;
}
// who has been dealt damage by what this turn (Spear of Heliod: "target creature that dealt damage to you this turn")
export function noteHurt(iid, pid) {
  const s = G.s;
  if (!s || !iid || !pid) return;
  if (!s.hurtBy || s.hurtBy.turn !== s.turn) s.hurtBy = { turn: s.turn, by: {} };
  (s.hurtBy.by[pid] = s.hurtBy.by[pid] || {})[iid] = true;
}
export function queueEvent(ev) {
  if (ev && ev.type === 'transformed' && G.s && G.s.cards[ev.iid]) { const c = G.s.cards[ev.iid]; c.flips = (c.flips || 0) + 1; ev.face = c.face || 0; } // how often it has turned over, and into what
  if (ev.type === 'dieRolled' && G.s && G.s.ts && G.s.ts[ev.pid]) (G.s.ts[ev.pid].rolled = G.s.ts[ev.pid].rolled || []).push(ev.result);
  if (ev.type === 'dealsDamagePlayer') noteHurt(ev.iid, ev.player);
  if (ev.type === 'dealsDamage' && G.s && G.s.cards[ev.iid] && ev.amount > 0) G.s.cards[ev.iid].dealtDamage = true; // "as long as it hasn't dealt damage yet"
  if (ev.type === 'dilemma' && G.s && G.s.ts && G.s.ts[ev.pid]) G.s.ts[ev.pid].dilemmas = (G.s.ts[ev.pid].dilemmas || 0) + 1; // Captain Benjamin Sisko, The Caretaker
  if (ev.type === 'crime' && G.s && G.s.ts && G.s.ts[ev.pid]) G.s.ts[ev.pid].crime = true; // "if you've committed a crime this turn"
  if (G.s && eventHooks.length) for (const f of eventHooks) f(ev);
  if (G.s && G.s.phase === 'play') eventQueue.push({ ...ev, turn: G.s.turn });
  if (statHook.fn && G.s && G.s.phase === 'play') { try { statHook.fn(ev); } catch (e) { /* the game report never stops a game */ } }
}
const uid = () => 'c' + nextId++;

export function onChange(fn) {
  G.listeners.add(fn);
}
export function emit() {
  for (const fn of G.listeners) fn(G.s);
}

export function snapshot() {
  if (!G.s) return;
  G.undo.push(JSON.stringify({ s: G.s, nextId }));
  if (G.undo.length > 60) G.undo.shift();
  G.redo = [];
}
function restore(json) {
  const o = JSON.parse(json);
  if (o.s) {
    nextId = o.nextId || nextId;
    return o.s;
  }
  return o;
}
export function undo() {
  if (!G.undo.length) return false;
  G.redo.push(JSON.stringify({ s: G.s, nextId }));
  G.s = restore(G.undo.pop());
  emit();
  return true;
}
export function redo() {
  if (!G.redo.length) return false;
  G.undo.push(JSON.stringify({ s: G.s, nextId }));
  G.s = restore(G.redo.pop());
  emit();
  return true;
}
// put a snapshot back in place (same object), used when a spell is cancelled mid-way
export function restoreInPlace(json) {
  const snap = restore(json);
  for (const k of Object.keys(G.s)) delete G.s[k];
  Object.assign(G.s, snap);
}

function shuffleArr(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function newPlayer(name) {
  const z = {};
  ZONES.forEach((k) => (z[k] = []));
  return {
    name, life: G.settings.startingLife, poison: 0, zones: z, cmdDmg: {}, tax: {}, mulligans: 0, lost: null,
    counters: { energy: 0, experience: 0, rad: 0, ticket: 0 }, speed: 0, ring: 0, ringBearer: null,
    dungeon: null, dungeonsCompleted: 0, cityBlessing: false,
  };
}

const isCreatureCard = (c) => /Creature/.test((DB[c.def].faces[c.face || 0] || DB[c.def].faces[0]).typeLine || DB[c.def].typeLine || '');
export function freshTurnStats(list = seats()) {
  const one = () => ({ loyaltyActivated: 0, spells: 0, noncreatureSpells: 0, lifeLost: 0, lifeGained: 0, damagedOpp: false, attacked: false, landsPlayed: 0, drawn: 0, cardsLeftGy: 0, permLeft: false, speedUp: false, discarded: [] });
  const ts = {};
  for (const k of list) ts[k] = one();
  return Object.assign(ts, { creatureDied: false, warped: false });
}

// newGame(yourDeck, aiDeck) is 1v1; newGame(yourDeck, ai1, ai2[, ai3]) seats a pod of 3-4 players.
export function newGame(pDeck, ...aiDecks) {
  nextId = 1;
  const list = ['p', ...AI_SEATS.slice(0, Math.max(1, aiDecks.length))];
  const pod = list.length > 2;
  const players = {};
  const decks = {};
  const allDecks = [pDeck, ...aiDecks];
  list.forEach((k, i) => {
    players[k] = newPlayer(k === 'p' ? 'You' : pod ? `AI ${i}` : 'AI');
    decks[k] = { name: allDecks[i].name };
  });
  const s = {
    seats: list,
    cards: {},
    players,
    decks,
    turn: 0,
    active: null,
    first: null,
    step: 'main1',
    landPlayed: false,
    landsPlayed: 0,
    combat: null,
    log: [],
    phase: 'mulligan',
    winner: null,
    monarch: null,
    initiative: null,
    dayNight: null,
    extraTurns: Object.fromEntries(list.map((k) => [k, 0])),
    extraCombats: 0,
    ts: freshTurnStats(list),
    delayed: [],
    pool: Object.fromEntries(list.map((k) => [k, []])),
  };
  G.s = s;
  eventQueue.length = 0;
  G.undo = [];
  G.redo = [];
  for (const [pid, deck] of list.map((k, i) => [k, allDecks[i]])) {
    for (const id of deck.commanders) {
      const iid = makeCard(id, pid, 'command');
      s.cards[iid].isCommander = true;
      s.players[pid].tax[iid] = 0;
    }
    for (const id of deck.companions || []) {
      const iid = makeCard(id, pid, 'command');
      s.cards[iid].isCompanion = true;
    }
    for (const id of deck.cards) makeCard(id, pid, 'library');
    shuffleArr(s.players[pid].zones.library);
  }
  // Turn order: everyone rolls a d20 (shown at the start of the game); highest goes first, ties roll again.
  // s.rolls = rounds of { pid: value } (a round for each tie-break).
  const name = (k) => (k === 'p' ? 'you' : s.players[k].name);
  if (!pod) {
    // 1v1: one random draw decides who starts (as the old coin flip did); the two dice are read from it
    const r = Math.random();
    s.first = r < 0.5 ? 'p' : 'ai';
    const u = (r < 0.5 ? r * 2 : (r - 0.5) * 2) * 190; // 190 = the number of (high, low) pairs of d20s
    let k = Math.floor(u);
    let hi = 2;
    while (k >= hi - 1) { k -= hi - 1; hi++; }
    const lo = k + 1;
    s.rolls = [{ [s.first]: hi, [s.first === 'p' ? 'ai' : 'p']: lo }];
    log('sys', `Dice for turn order: you roll ${s.rolls[0].p}, the AI rolls ${s.rolls[0].ai}. <b>${s.first === 'p' ? 'You go' : 'The AI goes'} first</b>.`);
  } else {
    // pods: the highest roll goes first, then play passes around the table in seating order.
    // Only players tied for the highest roll roll again.
    s.rolls = [];
    let rolling = list.slice();
    const scores = {};
    while (rolling.length > 1) {
      const round = {};
      for (const k of rolling) round[k] = 1 + Math.floor(Math.random() * 20);
      s.rolls.push(round);
      for (const k of rolling) scores[k] = (scores[k] || []).concat(round[k]);
      const top = Math.max(...rolling.map((k) => round[k]));
      rolling = rolling.filter((k) => round[k] === top);
    }
    s.first = rolling[0];
    const from = list.indexOf(s.first);
    const order = [...list.slice(from), ...list.slice(0, from)];
    log('sys', `Dice for turn order: ${list.map((k) => `${name(k)} ${scores[k].join(' then ')}`).join(', ')}. <b>${s.first === 'p' ? 'You go' : s.players[s.first].name + ' goes'} first</b>. Turn order: ${order.map(name).join(' → ')}.`);
  }
  for (const k of list) draw(k, 7, true);
  return s;
}

export function makeCard(defId, owner, zone, extra = {}) {
  const iid = uid();
  const inst = {
    iid, def: defId, owner, controller: owner, zone,
    tapped: false, face: 0, faceDown: false, counters: {}, ptMod: null, damage: 0,
    sick: true, token: !!extra.token, isCommander: false, x: null, y: null, ...extra,
  };
  G.s.cards[iid] = inst;
  if (zone) G.s.players[owner].zones[zone].push(iid);
  return iid;
}

// a card, or a token that stopped existing this turn
export const ghost = (iid) => card(iid) || (G.s.ghosts && G.s.ghosts.turn === G.s.turn && G.s.ghosts.by[iid]) || null;
export function card(iid) {
  return G.s.cards[iid];
}
export function zoneOf(pid, z) {
  return G.s.players[pid].zones[z];
}
// Phased-out permanents are treated as though they don't exist.
export function cardsIn(pid, z) {
  const out = G.s.players[pid].zones[z].map((i) => G.s.cards[i]).filter(Boolean);
  return z === 'battlefield' ? out.filter((c) => !c.phasedOut) : out;
}
export function allOnField(pid) {
  return G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter(Boolean);
}
// ------------------------------------------------------------ seats
// 'p' is you. AI seats are 'ai', 'ai2', 'ai3'. G.s.seats lists everyone in turn order (clockwise: each
// player's left-hand neighbour comes next). A 1v1 game is ['p', 'ai'], so everything below reduces to the
// two-player rules there.
export const AI_SEATS = ['ai', 'ai2', 'ai3'];
export function seats() {
  return (G.s && G.s.seats) || ['p', 'ai'];
}
export const isAI = (pid) => AI_SEATS.includes(pid);
// is this id a player (seat) rather than a card?
export const isPlayer = (x) => !!(x && G.s && G.s.players[x]) || x === 'p' || AI_SEATS.includes(x);
export const multiplayer = () => seats().length > 2;
export function inGame(pid) {
  const pl = G.s && G.s.players[pid];
  return !!pl && !pl.lost;
}
// players still in the game, in turn order
export function livingSeats() {
  return seats().filter(inGame);
}
// everyone except pid who is still in the game (in 1v1: the other player, even after they lost)
export function opponents(pid) {
  if (!multiplayer()) return seats().filter((k) => k !== pid);
  return livingSeats().filter((k) => k !== pid);
}
// the next player in turn order who is still in the game (the player to pid's left)
export function nextSeat(pid, dir = (G.s && G.s.turnDir) || 1) {
  const all = seats();
  const n = all.length;
  let k = all.indexOf(pid);
  for (let step = 0; step < n; step++) {
    k = (k + dir + n) % n;
    if (all[k] !== pid && inGame(all[k])) return all[k];
  }
  return all.find((x) => x !== pid) || pid;
}
// Who an AI seat is focusing on (threat assessment lives in ai.js and registers itself here).
export const seatHooks = { focus: null };
// "The" opponent. In 1v1 that's simply the other player. In a pod, code that still needs a single opponent
// (a default target, "that player" with nothing chosen) gets the one this seat is focused on: for an AI, its
// threat assessment; for you, the next opponent in turn order.
export function opp(pid) {
  if (!multiplayer()) return pid === 'p' ? 'ai' : 'p';
  const opps = opponents(pid);
  if (!opps.length) return nextSeat(pid);
  if (isAI(pid) && seatHooks.focus) {
    const f = seatHooks.focus(pid);
    if (f && opps.includes(f)) return f;
  }
  return nextSeat(pid);
}
// The turn number on which pid's next turn starts, for "until your next turn". In 1v1 this has always been
// counted as two turns from now; in a pod it depends on where pid sits relative to the active player.
export function nextTurnNumber(pid) {
  const s = G.s;
  if (!multiplayer()) return s.turn + 2;
  const order = livingSeats();
  const n = order.length;
  const a = order.indexOf(s.active);
  const k = order.indexOf(pid);
  if (a < 0 || k < 0) return s.turn + n;
  const d = (k - a + n) % n;
  return s.turn + (d === 0 ? n : d);
}
// A creature that joins an attack already in progress ("enters tapped and attacking"): in a pod it attacks
// the same player as the creature that made it, or else whoever most of the attackers are going after.
export function joinAttack(iid, srcIid) {
  const cb = G.s && G.s.combat;
  if (!cb || !multiplayer()) return;
  cb.targets = cb.targets || {};
  if (cb.targets[iid]) return;
  const from = srcIid && cb.targets[srcIid];
  if (from) {
    cb.targets[iid] = from;
    return;
  }
  const counts = {};
  for (const a of cb.attackers) if (cb.targets[a]) counts[cb.targets[a]] = (counts[cb.targets[a]] || 0) + 1;
  const best = Object.entries(counts).sort((x, y) => y[1] - x[1])[0];
  const c = G.s.cards[iid];
  cb.targets[iid] = best ? best[0] : opp(c ? c.controller : 'p');
}
// The player to your left takes the next turn (turn order passes to the left); the player to your right had
// the turn before yours. In 1v1 both are your opponent.
export const leftOf = (pid) => nextSeat(pid, 1);
export const rightOf = (pid) => nextSeat(pid, -1);
// Turn order starting with pid (the players still in the game), for "starting with you, each player …"
export function turnOrderFrom(pid) {
  const order = seats().filter((k) => k === pid || inGame(k));
  const k = Math.max(0, order.indexOf(pid));
  return [...order.slice(k), ...order.slice(0, k)];
}
// Replace "the AI" / "AI" in the text parts of an html line (not inside tags) with this seat's name.
// "AI 2" style names are left alone.
export function seatWords(html, pid) {
  const name = (G.s.players[pid] && G.s.players[pid].name) || pid;
  return html.split(/(<[^>]*>)/).map((part) => {
    if (part.startsWith('<')) return part;
    return part
      .replace(/\b[Tt]he AI's\b/g, `${name}'s`)
      .replace(/\b[Tt]he AI\b(?! \d)/g, name)
      .replace(/\bAI's\b/g, `${name}'s`)
      .replace(/\bAI\b(?! \d)(?!')/g, name);
  }).join('');
}
// ------------------------------------------------------------ goad
// Goad (rule 701.15): until the goading player's next turn the creature attacks each combat if able, and attacks
// a player other than the goading player if able. Several players can goad the same creature; each goad
// lasts until that player's next turn. `until` is the last turn number the goad is in effect.
export function goadUntil(by) {
  return multiplayer() ? nextTurnNumber(by) - 1 : G.s.turn + 1;
}
export function goad(c, by, until = goadUntil(by)) {
  if (!c) return;
  const g = c.goaded || {};
  const from = { ...(g.from || (g.by ? { [g.by]: g.until } : {})) };
  from[by] = Math.max(from[by] || 0, until);
  c.goaded = { by, until: Math.max(...Object.values(from)), from };
}
// Koloth, Tribble Hunter: "All Tribbles get +1/+0 and are goaded." — goaded by that permanent's controller while it's out
let goadSrcCache = { bfv: -1, s: null, list: [] };
function staticGoaders(c) {
  if (!c || !G.s || c.zone !== 'battlefield') return [];
  if (goadSrcCache.s !== G.s || goadSrcCache.bfv !== G.s.bfv || G.s.bfv === undefined) {
    const list = [];
    for (const k of Object.keys(G.s.players)) for (const i of G.s.players[k].zones.battlefield) {
      const x = G.s.cards[i];
      if (!x || x.phasedOut || abilitiesGone(x)) continue;
      const m = oracle(x).match(/(?:^|\n)All ([A-Z][\w-]+?)s get [+-]\d+\/[+-]\d+ and are goaded/);
      if (m) list.push({ type: m[1], by: x.controller });
      if (/other creatures with the same name as (?:~|this creature) are goaded/i.test(oracle(x))) list.push({ name: cardName(x), not: x.iid, by: x.controller }); // Mocking Doppelganger
    }
    goadSrcCache = { bfv: G.s.bfv, s: G.s, list };
  }
  return goadSrcCache.list.filter((g) => (g.name ? c.iid !== g.not && cardName(c) === g.name : hasSubtype(c, g.type))).map((g) => g.by);
}
// is it goaded right now?
export function isGoaded(c) {
  if (staticGoaders(c).length) return true;
  if (c && c.goadWhile && G.s && (!G.s.cards[c.goadWhile] || G.s.cards[c.goadWhile].zone !== 'battlefield' || (c.goadWhileCtl && G.s.cards[c.goadWhile].controller !== c.goadWhileCtl))) return false; // Hot Pursuit, Kang
  return !!(c && c.goaded && (!c.goaded.until || G.s.turn <= c.goaded.until));
}
// the players who goaded it (whose goad is still in effect)
export function goadersOf(c) {
  if (!isGoaded(c)) return [];
  const st = staticGoaders(c);
  if (!c.goaded) return [...new Set(st)];
  const from = c.goaded.from || { [c.goaded.by]: c.goaded.until };
  return [...new Set(Object.entries(from).filter(([, u]) => !u || G.s.turn <= u).map(([k]) => k).concat(st))];
}
// End of turn: drop goads that have run out (each goader separately).
export function expireGoads() {
  const s = G.s;
  for (const c of Object.values(s.cards)) {
    if (!c.goaded) continue;
    if (c.goaded.from) {
      const left = Object.entries(c.goaded.from).filter(([, u]) => !u || u > s.turn);
      if (!left.length) delete c.goaded;
      else {
        const from = Object.fromEntries(left);
        const [by, until] = left.sort((a, b) => b[1] - a[1])[0];
        c.goaded = { by, until, from };
      }
    } else if (c.goaded.until && c.goaded.until <= s.turn) delete c.goaded;
  }
}
// The legal attack targets for a goaded creature: players (and their permanents) other than its goaders.
// If every opponent goaded it, any of them will do.
export function goadOk(c, targetPlayer) {
  const g = goadersOf(c);
  if (!g.length || !multiplayer()) return true;
  const others = opponents(c.controller).filter((o) => !g.includes(o));
  return !others.length || !g.includes(targetPlayer);
}
// every permanent on the battlefield, seat by seat (phased-out ones excluded, like cardsIn)
export function allBattlefields() {
  return seats().flatMap((k) => cardsIn(k, 'battlefield'));
}
// Display names: "you", "the AI" in 1v1, "AI 2" style names in a pod
export function seatName(pid) {
  if (pid === 'p') return 'you';
  if (!multiplayer()) return 'the AI';
  return (G.s.players[pid] && G.s.players[pid].name) || pid;
}
// "You" / "The AI" / "AI 2", and "your" / "the AI's" / "AI 2's"
export const seatNameCap = (pid) => (pid === 'p' ? 'You' : multiplayer() ? seatName(pid) : 'The AI');
export const seatPoss = (pid) => (pid === 'p' ? 'your' : multiplayer() ? `${seatName(pid)}'s` : "the AI's");

export function cardName(inst) {
  if (!inst) return '?';
  if (inst.faceDown) return 'a face-down card';
  if (inst.nameOverride) return inst.nameOverride;
  const d = DB[inst.def];
  return (d.faces[inst.face || 0] || d.faces[0]).name;
}
export function nameTag(inst) {
  if (!inst) return '?';
  if (inst.faceDown) return '<i>a face-down card</i>';
  return `<span class="cn" data-def="${inst.def}" data-face="${inst.face || 0}">${esc(cardName(inst))}</span>`;
}
export function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Captain America, Living Legend: a creature you control that becomes tapped for the first time during your turn untaps
// tap a permanent and let "Whenever ~ becomes tapped" triggers see it
export function tapPerm(c) {
  if (!c || c.tapped) return;
  c.tapped = true;
  if (c.zone === 'battlefield') queueEvent({ type: 'tapped', iid: c.iid, controller: c.controller, by: (G.s && G.s.effectCtl) || null }); // by: whose spell or ability tapped it (Sharae)
  tappedHook(c); // Captain America
}
export function tappedHook(c) {
  if (!c || !G.s || c.zone !== 'battlefield' || !isCreature(c)) return;
  const first = c.firstTapTurn !== G.s.turn;
  c.firstTapTurn = G.s.turn;
  if (!first || G.s.active !== c.controller || !c.tapped) return;
  const cap = G.s.players[c.controller].zones.battlefield.map((i) => G.s.cards[i]).find((x) => x && !x.phasedOut && !abilitiesGone(x) && /Whenever a creature you control becomes tapped during your turn, if it's the first time that creature has become tapped this turn, untap it/i.test(oracle(x)));
  if (!cap) return;
  c.tapped = false;
  log(c.controller, `${nameTag(cap)}: ${nameTag(c)} untaps.`);
}
const logListeners = [];
export const onLog = (fn) => logListeners.push(fn);
export function log(who, html) {
  // pods: lines an AI seat logs about itself say "The AI …" in places; name the seat instead ("AI 2 …")
  if (multiplayer() && isAI(who) && typeof html === 'string') html = seatWords(html, who);
  G.s.log.push({ who, html, turn: G.s.turn });
  if (G.s.log.length > 500) G.s.log.shift();
  if (G.simming) return; // the AI is only imagining this
  for (const fn of logListeners) { try { fn(who, html); } catch (e) { /* a helper must never stop the game */ } }
  if (G.voiceHook) { try { G.voiceHook(who, html); } catch (e) { /* speech is a nicety */ } } // AI announcements (voice.js)
}

// ------------------------------------------------------------ zone movement
const RESET = ['plotSaid', 'copyWorn', 'crewSaidTurn', 'hitMarks', 'devoured', 'shifter', 'protector', 'wasT', 'heldBy', 'targetCap', 'dealtDamage', 'asPending', 'notedLife', 'fenceOf', 'sides', 'chosenNames2', 'noActUntil', 'onRegen', 'noCountersWhile', 'takesForTeam', 'regenSteal', 'tapOnLose', 'qDeck', 'lights', 'midway', 'ferris', 'ferried', 'dropTower', 'untilUpkeep', 'exilesVictims', 'foughtTurn', 'lastUpk', 'weaponry', 'spiesOn', 'onlyColorless', 'onlyDefendersBlock', 'sacWithSrc', 'noBlockIids', 'lostProt', 'cantUntapStep', 'attackWith', 'echoSoak', 'dblVsCreatures', 'angelfire', 'masked', 'notedMana', 'secretType', 'noPhaseBefore', 'strikeWith', 'protNonHumanTurn', 'exileOnLeave', 'cantUntapSrc', 'losesUntil', 'stored', 'whelp', 'noted', 'textIs', 'textSwap', 'lostKws', 'dealsNoDamage', 'asUnblockedTurn', 'dblDmgTurn', 'doublesTriggersOf', 'noActTapped', 'noActivateEver', 'phaseLockTapped', 'notedTypes', 'boundTo', 'loreWith', 'appleOf', 'phaseLocked', 'garth', 'textBy', 'tiedTo', 'putBy', 'countersEndCombat', 'noUntapWhileTapped', 'clonePending', 'eotLoses', 'cantAttackTurn', 'cantAttackWhile', 'cantAttackWhileCtl', 'whileGrants', 'batchKeys', 'unblockableUntil', 'voidCounter', 'deathLoses', 'copyDone', 'tripleVs', 'cantBlockWhile', 'ntGrants', 'noCombatDamageTurn', 'zenosChosen', 'harnessed', 'copyWhileTapped', 'notedMana', 'chosenNumber', 'chosenCardType', 'fromLibTurn', 'hiddenExile', 'ianSrc', 'exiledFromHand', 'mayCastFromGy', 'mayCastFromGyTurn', 'lockeGroup', 'tapped', 'damage', 'deathtouched', 'auraBuffs', 'eot', 'eotGrants', 'pacifiedBy', 'attachedTo', 'attacking',
  'blocking', 'animated', 'crewedTurn', 'saddledTurn', 'stationCreature', 'regen', 'goaded', 'detainedUntil', 'monstrous',
  'renowned', 'classLevel', 'proto', 'setPT', 'modesUsed', 'chosenColor', 'lostAbilities', 'endOfTurn', 'endOfTurnWho', 'eotUnlessBlessing', 'blightLand', 'becameLand', 'exileIfLeaves', 'noUntapUntil', 'phasedOut', 'phasedUntil', 'phaseInTapped', 'exiledLinked', 'sector', 'chosenType', 'floated',
  'cantBlockTurn', 'unblockableTurn', 'suspected', 'mutated', 'usedAbilities', 'usedTimes', 'kicked', 'bargained', 'castMode', 'xPaid', 'impending',
  'ringBearer', 'exileOnDeath', 'cantSacUntil', 'dmgDraw', 'addTypes', 'extraText', 'kohChosen', 'allTypesTurn', 'lastHitTurn', 'lastHitPlayer', 'pairedWith', 'forcedBlockOn', 'chosenPlayers', 'dmgBy', 'dmgByTurn', 'grantedText', 'grantedBy', 'eotText', 'controlWhile', 'craftedFrom', 'becomeAs', 'becameTreasure', 'minimusBy', 'larcenistBy', 'faceDownTypes', 'chosenMode', 'solved', 'unlocked', 'grants', 'ptMod', 'echoPaid', 'endOfCombat', 'bestowed',
  'morph', 'wardTwo', 'reconfigured', 'usedLoyaltyTurn', 'loyaltyUses', 'provokedBy', 'squadCount', 'offspringPaid', 'merged',
  'foretold', 'foretoldTurn', 'plotted', 'plottedTurn', 'onAdventure', 'mayPlay', 'mayPlayUntil', 'anyColorMana', 'mayPlayFreeUntil', 'castOnly', 'myTurnOnly', 'convokedBy', 'mayPlayFree', 'suspended',
  'rebound', 'encodedOn', 'hiddenBy', 'auraType', 'layerFx', 'addTypesTs', 'lostAt', 'lostGrantsN', 'lostEotN', 'switchPT', 'dutyVs', 'vowVs', 'raggerVs', 'eggFor', 'secretOpp', 'grantedUnearth', 'grantedUnearthTurn', 'grantedFlashback', 'grantedFlashbackTurn', 'kodamaPut', 'mustBlockTurn', 'loseIndestructibleTurn', 'monarchOnDeath', 'enlistedTurn', 'escaped', 'noUntapWhile', 'noUntapWhileCtl', 'luciusReturn', 'necromancyOf', 'preventDmgTurn', 'spelljacked', 'settlementBy', 'playIfTokenAttacked', 'playIfNtSac', 'indestructibleFrom', 'goadWhile', 'goadWhileCtl', 'playTax', 'playTapped', 'typeWhileCounter', 'dmgToCounters', 'playOneOf', 'lifeOnCast', 'playWhileCtl', 'exiledWithSrc', 'prepared', 'exileIfDiesTurn', 'warped', 'manifested', 'castFrom', 'castFace', 'aiSkip', 'ntTurn', 'noAttackUntil', 'noBlockUntil'];

/**
 * Move a card between zones (possibly across controllers' battlefields).
 * opts: {to:'top'|'bottom'|index, x, y, controller, tapped, faceDown, silent, cause}
 */
// Creatures and planeswalkers that just left the table, and how: the screen shows a rare animation for some of them (moments.js).
// Nothing in the rules reads this. `on` is only set by the app; `how` is set around the move by whatever caused it.
export const farewell = { on: false, how: '', list: [] };
const because = (how, fn) => { const was = farewell.how; farewell.how = was || how; try { return fn(); } finally { farewell.how = was; } };
function sayFarewell(c, zone, ctl) {
  const how = farewell.how || (zone === 'exile' ? 'exile' : '');
  if (!how || c.faceDown || c.phasedOut || !(isCreature(c) || isType(c, 'Planeswalker'))) return;
  // (a creature shrunk by -X/-X has lost its power as well: go by the size printed on the card)
  if (farewell.list.length < 200) farewell.list.push({ how, iid: c.iid, def: c.def, face: c.face || 0, name: cardName(c), ctl, power: isCreature(c) ? Math.max(power(c), how === 'shrink' ? parseInt((face(c) || {}).power, 10) || 0 : 0) : 0, commander: !!c.isCommander, walker: isType(c, 'Planeswalker'), colors: colorsOf(c).join('') });
}
export function move(iid, zone, opts = {}) {
  const s = G.s;
  const c = s.cards[iid];
  if (!c) return;
  const fromZone = c.zone;
  if (s.agentSearch && fromZone === 'library' && c.owner === s.agentSearch.pid && zone !== 'exile' && !opts.drawn) { // Opposition Agent
    const ag = s.agentSearch;
    zone = 'exile'; opts = {};
    queueMicrotask(() => { const e = s.cards[iid]; if (G.s === s && e && e.zone === 'exile') Object.assign(e, { mayPlay: ag.by, mayPlayUntil: 1e9, anyColorMana: true, castOnly: false, myTurnOnly: false, tapped: false }); });
  }
  if (c.token && fromZone === 'battlefield' && zone === 'exile' && tokenKept(c)) { log(c.controller, `${nameTag(c)} isn't exiled (The Master, Multiplied).`); return; }
  c.playedFromSrc = fromZone === 'exile' && zone === 'battlefield' ? c.exiledWithSrc || c.exiledWith || c.exiledBy || null : null; // Prowl, Voltaic Visionary: "a card exiled with this"
  if (fromZone === 'battlefield' || zone === 'battlefield') s.bfv = (s.bfv || 0) + 1; // board changed (rules.js caches by this)
  const fromCtl = fromZone === 'battlefield' ? c.controller : c.owner;
  let requested = zone;
  // Samwise the Stouthearted: "a permanent card in your graveyard that was put there from the battlefield this turn"
  if (fromZone === 'battlefield' && zone === 'graveyard') c.fromBfTurn = s.turn;
  if (fromZone === 'library' && zone === 'graveyard') c.milledTurn = s.turn; // The Master, Transcendent
  const libToGy = fromZone === 'library' && zone === 'graveyard'; // The Fourteenth Doctor: "put there from your library this turn"
  if (zone === 'graveyard') c.gyTurn = s.turn; // Garna: "put there from anywhere this turn"
  // Lynde, Cheerful Tormentor: a Curse put into your graveyard from the battlefield returns attached to you at the next end step
  if (fromZone === 'battlefield' && zone === 'graveyard' && /\bCurse\b/.test(DB[c.def].typeLine || '') && Object.values(s.cards).some((x) => x.zone === 'battlefield' && x.controller === c.owner && /Whenever a Curse is put into your graveyard from the battlefield, return it to the battlefield attached to you/i.test(DB[x.def].faces[0].oracle || ''))) (s.delayed = s.delayed || []).push({ at: 'endStep', kind: 'returnAura', iid: c.iid, pid: c.owner, player: c.owner });
  // Xira: "When that creature dies, if it has an egg counter on it, draw a card and create a 1/1 black Insect creature token with flying."
  if (fromZone === 'battlefield' && zone === 'graveyard' && (c.counters || {}).egg > 0 && c.eggFor) { const ep = c.eggFor; queueMicrotask(() => { if (G.s !== s) return; draw(ep, 1, true); createToken(genericTokenDef(1, 1, 'Insect', ['B'], { keywords: ['flying'] }), ep, 1); log(ep, `Xira: ${ep === 'p' ? 'you draw' : 'draws'} a card and ${ep === 'p' ? 'create' : 'creates'} an Insect.`); }); }
  // Ugin, the Ineffable: "When that token leaves the battlefield, put the exiled card into your hand."
  if (fromZone === 'battlefield' && zone !== 'battlefield' && c.leaveToHand) { const x = s.cards[c.leaveToHand]; const who = c.leaveToHandPid; delete c.leaveToHand; if (x && x.zone === 'exile') queueMicrotask(() => { if (G.s !== s || !s.cards[x.iid] || s.cards[x.iid].zone !== 'exile') return; move(x.iid, 'hand'); s.cards[x.iid].faceDown = false; log(who, `${who === 'p' ? 'You put' : seatName(who) + ' puts'} the card exiled with the Spirit into ${who === 'p' ? 'your' : 'its'} hand.`); }); }
  // Cass, Hand of Vengeance: remember what was attached as it left
  if (fromZone === 'battlefield' && zone !== 'battlefield') c.lastAttached = Object.values(s.cards).filter((x) => x.attachedTo === iid && x.zone === 'battlefield').map((x) => x.iid);
  // Don't Blink: "if one or more creatures would enter from exile or after being cast from exile, their owners shuffle them into their libraries instead"
  if (zone === 'battlefield' && s.dontBlinkTurn === s.turn && !c.token && (fromZone === 'exile' || (fromZone === 'stack' && c.castFrom === 'exile')) && /\bCreature\b/.test(((DB[c.def].faces[c.face || 0] || DB[c.def].faces[0]).typeLine || '').split('—')[0])) {
    move(iid, 'library');
    shuffle(c.owner);
    log(c.owner, `${nameTag(c)} is shuffled into ${c.owner === 'p' ? 'your' : 'its owner\'s'} library instead (Don't Blink).`);
    return;
  }
  // Grafdigger's Cage, Weathered Runestone, Worms of the Earth: it stays where it is
  if (zone === 'battlefield' && fromZone && fromZone !== 'battlefield' && fromZone !== 'stack') {
    const no = enterBan(c, fromZone);
    if (no) { log(c.owner, `${nameTag(c)} can't enter the battlefield (${cardName(no)}).`); return; }
  }
  // Primeval Spawn: "If this creature would enter and it wasn't cast or no mana was spent to cast it, exile it instead."
  if (zone === 'battlefield' && fromZone && fromZone !== 'battlefield' && !c.token && !c.faceDown && !opts.faceDown && !(c.castFrom && c.castTurn === s.turn && c.manaSpent > 0) && /(?:^|\n)If this creature would enter and it wasn't cast or no mana was spent to cast it, exile it instead/.test((DB[c.def].faces[0] || {}).oracle || '')) {
    log(c.owner, `${nameTag(c)} is exiled instead of entering.`); if (fromZone === 'exile') return; zone = requested = 'exile';
  }
  // Containment Priest: a nontoken creature that wasn't cast is exiled instead of entering
  if (zone === 'battlefield' && fromZone && fromZone !== 'battlefield' && !c.faceDown && !opts.faceDown && !(c.castFrom && c.castTurn === s.turn)) {
    const cp = uncastExiled(c);
    if (cp) { log(c.owner, `${nameTag(c)} is exiled instead of entering (${cardName(cp)}).`); if (fromZone === 'exile') return; zone = requested = 'exile'; }
  }
  // Yawgmoth's Will: "If a card would be put into your graveyard from anywhere this turn, exile that card instead."
  if (zone === 'graveyard' && !c.token && (s.yawgWill || []).some((x) => x.turn === s.turn && x.pid === c.owner)) zone = requested = 'exile';
  if (fromZone === 'battlefield' && zone === 'graveyard' && c.deathLoses && isCreature(c)) { const ow = c.owner; delete c.deathLoses; loseGame(ow, 'The Deck of Many Things'); }
  // a melded permanent leaving the battlefield: its two cards go to that zone instead (Brisela, Hanweir)
  if (fromZone === 'battlefield' && zone !== 'battlefield' && c.meldParts) {
    const parts = c.meldParts;
    const pz = s.players[c.owner].zones.battlefield;
    s.players[c.owner].zones.battlefield = pz.filter((i) => i !== iid);
    for (const [k, z] of Object.entries(s.players[c.controller].zones)) s.players[c.controller].zones[k] = z.filter((i) => i !== iid);
    delete s.cards[iid];
    for (const p of parts) if (s.cards[p]) move(p, zone, opts);
    return;
  }
  // replacements: finality counters, "exile it if it would leave", Rest in Peace and friends
  if (fromZone === 'battlefield' && zone !== 'battlefield') {
    if ((c.counters || {}).finality && zone === 'graveyard') zone = 'exile';
    // Cosmic Intervention: "If a permanent you control would be put into a graveyard from the battlefield this turn, exile it instead. Return it … at the beginning of the next end step."
    if (zone === 'graveyard' && !c.token && (s.cosmic || []).some((x) => x.turn === s.turn && x.pid === c.controller)) {
      zone = requested = 'exile';
      s.delayed = s.delayed || [];
      s.delayed.push({ at: 'endStep', kind: 'returnFromExile', iid, pid: c.owner });
    }
    if (c.exileIfLeaves) zone = 'exile';
    if (c.exileIfDiesTurn === s.turn && zone === 'graveyard') zone = requested = 'exile'; // The War Doctor: "would die this turn, exile it instead" (it doesn't die)
  }
  let voidIt = false;
  if (zone === 'graveyard' && repl('gyExile', c.owner)) { zone = requested = 'exile'; voidIt = !!repl('gyVoid', c.owner); }
  // "If … would die, exile it instead", Blightsteel Colossus, Kalitas, Dryad Militant …
  let insteadOf = null;
  if (zone === 'graveyard' && (insteadOf = graveyardInstead(c, fromZone))) {
    zone = requested = insteadOf.zone;
    if (insteadOf.bottom) opts = { ...opts, to: 0 };
    if (insteadOf.side) queueEvent({ type: 'runText', iid: (insteadOf.x || c).iid, pid: insteadOf.me, why: `instead of ${cardName(c)} going to a graveyard`, text: insteadOf.side });
    if (insteadOf.counters && zone === 'exile') queueMicrotask(() => { const e = s.cards[iid]; if (G.s === s && e && e.zone === 'exile') e.counters = { ...(e.counters || {}), [insteadOf.counters[0]]: insteadOf.counters[1] }; });
    if (insteadOf.shuffle) queueMicrotask(() => { if (G.s === s) shuffle(c.owner); });
  }
  // "Whenever one or more cards are put into exile …" (Laelia, The War Doctor): one batch per effect
  if (insteadOf && insteadOf.x && zone === 'exile' && /exiled with (?:~|this|it\b)|exiled with [A-Z]/i.test((DB[insteadOf.x.def].faces[insteadOf.x.face || 0] || DB[insteadOf.x.def].faces[0]).oracle || '')) c.exiledWith = insteadOf.x.iid; // Valgavoth, Terror Eater
  // "cards exiled with ~" (Koh, the Face Stealer…): remember what the resolving card exiled
  if (zone === 'exile' && fromZone && fromZone !== 'exile' && s.effectSrc && !c.exiledWith && s.effectSrc !== iid) {
    const es = s.cards[s.effectSrc];
    if (es && /exiled with (?:~|this|it\b)|exiled with [A-Z]/i.test((DB[es.def].faces[es.face || 0] || DB[es.def].faces[0]).oracle || '')) c.exiledWith = s.effectSrc;
  }
  if (zone === 'exile') { c.exiledOnTurn = s.turn; c.exiledByPid = s.effectCtl || null; c.exiledBySrcId = s.effectSrc || null; }
  if (zone === 'exile' && fromZone && fromZone !== 'exile') {
    const batch = eventQueue.find((e) => e.type === 'exiledBatch');
    const item = { iid, from: fromZone, owner: c.owner, controller: fromZone === 'battlefield' ? c.controller : c.owner, by: s.effectCtl || null }; // by: whose spell or ability is resolving (Hero of Bretagard)
    if (batch) batch.items.push(item);
    else queueEvent({ type: 'exiledBatch', items: [item] });
  }
  // events for triggered abilities
  if (fromZone === 'battlefield' && zone !== 'battlefield') {
    const pairGrant = c.pairedWith ? pairGrantText(c) : ''; // soulbond: a dying creature keeps what its pair gave it (Doom Weaver)
    // soulbond: the pair breaks when either leaves
    if (c.pairedWith && s.cards[c.pairedWith] && s.cards[c.pairedWith].pairedWith === iid) delete s.cards[c.pairedWith].pairedWith;
    delete c.pairedWith;
    s.ts[c.controller].permLeft = true;
    if (!isLand(c)) s.ts.nonlandLeft = true;
    const attachedHere = Object.values(s.cards).filter((a) => a.attachedTo === iid && a.zone === 'battlefield');
    if (requested === 'graveyard' && isCreature(c)) {
      // T'Pring: "Whenever a creature that fought this way dies this turn, you draw a card."
      if (c.tpringDraw && c.tpringDraw.turn === s.turn) { const tp = c.tpringDraw.pid; delete c.tpringDraw; draw(tp, 1, true); log(tp, `T'Pring: ${tp === 'p' ? 'you draw' : seatName(tp) + ' draws'} a card.`); }
      s.ts.creatureDied = true;
      s.ts.creaturesDiedN = (s.ts.creaturesDiedN || 0) + 1;
      (s.ts.diedCreatures = s.ts.diedCreatures || []).push({ name: cardName(c), tl: typeLine(c) });
      c.wasTapped = !!c.tapped; c.lastHost = c.attachedTo || null;
      const lk = { iid, def: c.def, tapped: !!c.tapped, attachedTo: c.attachedTo || null, attacking: !!c.attacking, lifeLostOnEnter: c.lifeLostOnEnter, face: c.face || 0, controller: c.controller, owner: c.owner, token: c.token, counters: { ...(c.counters || {}) }, granted: [c.extraText, c.eotText, pairGrant].filter(Boolean).join('\n') || undefined, tick: deathTick() };
      // creatures that die at the same time "see" each other die (Blood Artist dying alongside a board wipe)
      s.recentDead = [...(s.recentDead || []).filter((x) => x.tick === lk.tick), lk];
      queueEvent({
        tick: lk.tick,
        type: 'dies', iid, def: c.def, face: c.face || 0, controller: c.controller, owner: c.owner, token: c.token,
        power: power(c), toughness: toughness(c), counters: { ...(c.counters || {}) }, isCommander: c.isCommander, merged: c.merged || [],
        granted: [c.extraText, c.eotText, pairGrant].filter(Boolean).join('\n') || undefined, // "When this creature dies, …" it gained (Rabid Attack)
        wasBlitzed: c.castMode === 'blitz', wasGoaded: isGoaded(c), wasAttacking: !!c.attacking, wasBlocking: !!c.blocking, dmgBy: c.dmgByTurn === s.turn ? c.dmgBy || [] : [], attached: attachedHere.map((a) => a.iid), attachedCtl: Object.fromEntries(attachedHere.map((a) => [a.iid, a.controller])),
      });
    } else if (requested === 'graveyard') queueEvent({ type: 'putIntoGraveyard', iid, def: c.def, controller: c.controller, owner: c.owner, token: c.token, fromBattlefield: true, counters: { ...(c.counters || {}) } });
    {
      const lt = s.leftTurn && s.leftTurn.turn === s.turn ? s.leftTurn : (s.leftTurn = { turn: s.turn, creature: {} }); // Tale of Momo, Temporal Intervention
      if (isCreature(c)) lt.creature[c.controller] = true;
      if (!isLand(c)) lt.nonland = true;
    }
    queueEvent({ type: 'leaves', iid, def: c.def, face: c.face || 0, controller: c.controller, owner: c.owner, token: c.token, to: zone, by: s.effectCtl || null, craft: !!s.craftExileNow, wasAttacking: !!c.attacking, power: isCreature(c) ? power(c) : undefined, creature: isCreature(c), artifact: isType(c, 'Artifact'), counters: { ...(c.counters || {}) }, attached: attachedHere.map((a) => a.iid) });
    if (zone === 'graveyard' && (c.counters || {}).oil > 0) s.ts[c.controller].oilDied = true; // Churning Reservoir
    if (requested === 'graveyard' && isCreature(c)) (s.ts[c.controller].diedTypes = s.ts[c.controller].diedTypes || []).push(typeLine(c));
  }
  if (fromZone === 'graveyard' && zone === 'hand') queueEvent({ type: 'gyToHand', iid, owner: c.owner, def: c.def });
  if (fromZone === 'graveyard' && zone !== 'graveyard') {
    s.ts[c.owner].cardsLeftGy++;
    // "Whenever one or more cards leave your graveyard": one event per batch
    const lg = eventQueue.find((e) => e.type === 'leftGraveyard' && e.owner === c.owner);
    if (lg) { lg.n++; (lg.defs = lg.defs || []).push(c.def); }
    else queueEvent({ type: 'leftGraveyard', owner: c.owner, n: 1, def: c.def, defs: [c.def] });
  }
  // tokens count only for "is put into a graveyard from the battlefield" triggers (Ygra and Food, Disciple of the Vault and Treasure)
  if (zone === 'graveyard' && fromZone === 'battlefield' && /Artifact/.test((DB[c.def] || {}).typeLine || '')) G.s.artToGy = { turn: G.s.turn, n: (G.s.artToGy && G.s.artToGy.turn === G.s.turn ? G.s.artToGy.n : 0) + 1 };
  // surveil, "put the rest into your graveyard": from the library too, though nothing was milled
  if (zone === 'graveyard' && fromZone === 'library' && !milling) {
    const last = eventQueue.findLast((e) => e.type === 'mill' && e.notMill && e.pid === c.owner && e.batch === (G.s.evBatch || 0));
    if (last) last.ids.push(iid); else queueEvent({ type: 'mill', pid: c.owner, ids: [iid], notMill: true, batch: G.s.evBatch || 0 });
  }
  if (zone === 'graveyard' && fromZone !== 'graveyard' && (!c.token || fromZone === 'battlefield')) queueEvent({ type: 'toGraveyard', ...(c.token ? { token: true } : {}), iid, def: c.def, owner: c.owner, from: fromZone, controller: fromZone === 'battlefield' ? c.controller : c.owner });
  // "Its controller …" after it left (Path to Exile on a creature you'd stolen): remember who controlled it
  if (fromZone === 'battlefield' && zone !== 'battlefield') (s.lastCtl = s.lastCtl || {})[iid] = c.controller;
  // last known power and toughness, with counters and pumps (Swords to Plowshares: "life equal to its power")
  if (fromZone === 'battlefield' && zone !== 'battlefield' && isCreature(c)) (s.lki = s.lki || {})[iid] = { p: power(c), t: toughness(c), wasLand: isLand(c), wornIds: Object.values(s.cards).filter((x) => x.attachedTo === iid && x.zone === 'battlefield').map((x) => x.iid), worn: Object.values(s.cards).filter((x) => x.attachedTo === iid && x.zone === 'battlefield').map((x) => ((DB[x.def] || {}).typeLine || '').match(/\b(?:Aura|Equipment)\b/)).filter(Boolean).map((x) => x[0]), counters: { ...(c.counters || {}) }, tapped: !!c.tapped, attachedTo: c.attachedTo || null, attacking: !!c.attacking, blocking: c.blocking || null, controller: fromCtl || c.controller, lifeLostOnEnter: c.lifeLostOnEnter };
  else if (fromZone === 'battlefield' && zone !== 'battlefield') (s.lki = s.lki || {})[iid] = { counters: { ...(c.counters || {}) }, tapped: !!c.tapped, attachedTo: c.attachedTo || null, controller: fromCtl || c.controller };
  if (fromZone === 'battlefield' && zone !== 'battlefield' && c.becameLand) s.lki[iid].wasLand = true; // Princess Yue dying as Moon
  // Gwen Stacy: "You may play that card for as long as you control this creature" ends when it leaves or changes control
  if (fromZone === 'battlefield' && (zone !== 'battlefield' || (opts.controller && opts.controller !== c.controller)))
    for (const x of Object.values(s.cards)) if (x.playWhileCtl === iid) {
      delete x.playWhileCtl;
      x.mayPlay = null;
    }
  if (farewell.on && fromZone === 'battlefield' && (requested === 'graveyard' || requested === 'exile')) sayFarewell(c, requested, fromCtl);
  // remove from old zone
  if (fromZone) {
    const arr = s.players[fromCtl].zones[fromZone];
    const k = arr.indexOf(iid);
    if (k >= 0) arr.splice(k, 1);
  }
  // commander replacement
  delete c.cmdAsk;
  // (a spell stays recorded in the zone it was cast from while it's on the stack: opts.fromStack marks a
  // countered or resolving spell, so a commander cast from the command zone still gets the choice)
  if (c.isCommander && !opts.noCommandZone && (opts.fromStack || (fromZone !== zone && fromZone !== 'command'))) {
    const auto = isAI(c.owner) || G.settings.commanderZone === 'auto';
    const gyEx = zone === 'graveyard' || zone === 'exile';
    if (auto && gyEx) zone = 'command';
    // the player decides: it goes there, and a prompt offers the command zone
    else if (!auto && (gyEx || ((zone === 'hand' || zone === 'library') && (fromZone === 'battlefield' || fromZone === 'stack' || opts.fromStack)))) c.cmdAsk = zone;
  }
  if (zone === 'command' && c.isCommander && fromZone !== 'command') queueEvent({ type: 'toCommand', pid: c.owner, iid }); // Myth Unbound
  // a mutated pile moves together
  if (c.merged && c.merged.length && fromZone === 'battlefield' && zone !== 'battlefield') {
    const under = c.merged;
    c.merged = [];
    for (const m of under) {
      const mc = s.cards[m];
      if (!mc) continue;
      mc.zone = null;
      if (mc.token && zone !== 'battlefield') delete s.cards[m];
      else move(m, zone === 'command' ? 'graveyard' : zone);
    }
  }
  // a copy of a card (Flawless Forgery's cast copy): a token once it's a permanent, gone once it leaves the stack otherwise
  if (c.copyCard && zone !== fromZone) {
    if (zone === 'battlefield') { c.token = true; delete c.copyCard; }
    else {
      delete s.cards[iid];
      return null;
    }
  }
  // tokens cease to exist outside the battlefield
  if ((zone === 'hand' || zone === 'library') && c.stickers) { for (const x of (s.players[c.owner].stickers || [])) if (c.stickers.some((y) => y.text === x.text)) x.used = false; delete c.stickers; } // stickers come off in hidden zones
  if ((c.token || c.noDeck) && zone !== 'battlefield') { // (an Attraction goes to the junkyard, which nothing looks at)
    // what it was, for the rest of the turn: "draw cards equal to the sacrificed creature's power" (Life's Legacy) works on tokens too
    if (!s.ghosts || s.ghosts.turn !== s.turn) s.ghosts = { turn: s.turn, by: {} };
    s.ghosts.by[iid] = { iid, def: c.def, token: true, zone: 'gone', fromBfTurn: s.turn, owner: c.owner, controller: fromCtl || c.controller, counters: { ...(c.counters || {}) }, face: c.face || 0, layerFx: c.layerFx || [] };
    delete s.cards[iid];
    if (combatRef()) dropFromCombat(iid);
    return null;
  }
  const leavingField = fromZone === 'battlefield' && zone !== 'battlefield';
  // Grafted Exoskeleton leaving: the creature it was attached to is sacrificed
  if (leavingField && c.attachedTo && s.cards[c.attachedTo] && s.cards[c.attachedTo].zone === 'battlefield' && /becomes unattached from a permanent, (?:sacrifice|destroy) that permanent/i.test(oracle(c))) {
    const host = c.attachedTo, ruin = /from a permanent, destroy that permanent/i.test(oracle(c)); // Captain's Hook destroys
    c.attachedTo = null;
    queueMicrotask(() => { if (G.s === s && s.cards[host] && s.cards[host].zone === 'battlefield') { log(s.cards[host].controller, `${nameTag(s.cards[host])} is ${ruin ? 'destroyed' : 'sacrificed'} (its Equipment came off).`); if (ruin) destroy(host); else sacrifice(host); } });
  }
  if (leavingField && c.copyHost) { const h = s.cards[c.copyHost]; if (h && h.zone === 'battlefield' && h.copyUntil === 'aura') { endCopy(h); s.bfv = (s.bfv || 0) + 1; } delete c.copyHost; } // Metamorphic Alteration
  if (leavingField && /exiled with this creature's delve ability/.test(DB[c.def].faces[0].oracle || '')) for (const x of Object.values(s.cards)) if (x.delvedFor === c.iid) delete x.delvedFor;
  if (leavingField && c.origDef) endCopy(c);
  // Fight for the Throne: "When the creature an opponent controls dies this turn, if you control your commander, you become the monarch."
  if (leavingField && zone === 'graveyard' && c.monarchOnDeath && c.monarchOnDeath.turn === s.turn && Object.values(s.cards).some((x) => x.zone === 'battlefield' && x.isCommander && x.controller === c.monarchOnDeath.pid)) { const mp = c.monarchOnDeath.pid; if (s.monarch !== mp) { s.monarch = mp; queueEvent({ type: 'becameMonarch', pid: mp }); log(mp, `${mp === 'p' ? 'You become' : 'The AI becomes'} the monarch.`); } }
  // Lucius the Eternal: "When that creature leaves the battlefield, return this card from exile to the battlefield"
  if (leavingField && c.luciusReturn) { const lu = c.luciusReturn; queueMicrotask(() => { const l = s.cards[lu]; if (G.s === s && l && l.zone === 'exile') { toBattlefield(lu, l.owner); log(l.owner, `${nameTag(l)} returns from exile.`); } }); }
  if (zone === 'graveyard' && s.ts && s.ts[c.owner]) s.ts[c.owner].toGyCount = (s.ts[c.owner].toGyCount || 0) + 1; // Fraying Sanity
  if (leavingField || (zone !== 'battlefield' && fromZone !== 'battlefield')) {
    if (c.becameLand) delete c.nameOverride;
    for (const k of RESET) delete c[k];
    if (libToGy) c.fromLibTurn = s.turn;
    // Skullbriar: "Counters remain on Skullbriar as it moves to any zone other than a player's hand or library."
    if (!(!['hand', 'library'].includes(zone) && !['hand', 'library'].includes(fromZone) && /\bCounters remain on [^.\n]+ as it moves to any zone other than a player's hand or library/.test((DB[c.def].faces[0] || {}).oracle || ''))) c.counters = {};
    c.grants = [];
    c.ptMod = null;
    c.damage = 0;
    c.tapped = false;
    if (zone !== 'exile') c.faceDown = false;
    c.face = 0;
    c.controller = c.owner;
    c.x = c.y = null;
    if (combatRef()) dropFromCombat(iid);
  }
  if (voidIt) c.voidCounter = true; // Dauthi Voidwalker: exiled with a void counter
  if (zone === 'battlefield' && fromZone !== 'battlefield') {
    c.sick = true;
    c.enteredTurn = s.turn;
    c.enteredFrom = fromZone || null; // "a land you control enters from anywhere other than your hand
    c.ts = nextStamp();
    // Rooms: the door that was cast enters unlocked ("When you unlock this door" triggers); put onto the battlefield otherwise, both stay locked
    if (/Room/.test(DB[c.def].typeLine || '') && DB[c.def].faces.length === 2 && /Room/.test(DB[c.def].faces[1].typeLine || '')) {
      const k = fromZone === 'stack' || c.castFace !== undefined ? c.castFace || 0 : -1;
      c.unlocked = [k === 0, k === 1];
      c.face = 0;
      if (k >= 0) queueEvent({ type: 'unlock', iid, door: k, controller: opts.controller || c.controller });
    }
    if (fromZone !== 'stack') c.castMode = c.castMode || null;
  }
  if (opts.controller && fromZone === 'battlefield' && zone === 'battlefield' && c.controller !== opts.controller) queueEvent({ type: 'controlLost', iid, from: c.controller, to: opts.controller }); // Khârn the Betrayer
  if (opts.controller && fromZone === 'battlefield' && zone === 'battlefield' && c.controller !== opts.controller && c.pairedWith) { if (s.cards[c.pairedWith] && s.cards[c.pairedWith].pairedWith === iid) delete s.cards[c.pairedWith].pairedWith; delete c.pairedWith; } // soulbond: control changed
  if (opts.controller) c.controller = opts.controller;
  // Gather Specimens: creatures that would enter under an opponent's control this turn enter under its caster's instead
  if (zone === 'battlefield' && fromZone !== 'battlefield' && s.gatherTo && s.gatherTo.turn === s.turn && c.controller !== s.gatherTo.pid && /Creature/.test(((DB[c.def] || {}).faces || [{}])[c.face || 0]?.typeLine || '')) c.controller = s.gatherTo.pid;
  if (opts.tapped !== undefined) c.tapped = opts.tapped;
  if (opts.faceDown !== undefined) c.faceDown = opts.faceDown;
  if (opts.face !== undefined && DB[c.def] && DB[c.def].faces && DB[c.def].faces.length > opts.face) c.face = opts.face; // enters transformed: its back face's enter rules apply (Esper Terra's lore counter)
  if (opts.x !== undefined) c.x = opts.x;
  if (opts.y !== undefined) c.y = opts.y;
  if (s.way && fromZone !== zone) s.way.push({ iid, def: c.def, from: fromZone, to: zone, ctl: fromCtl });
  c.zone = zone;
  const owner = zone === 'battlefield' ? c.controller : c.owner;
  const arr = s.players[owner].zones[zone];
  if (opts.to === 'bottom') {
    if (zone === 'library') arr.unshift(iid);
    else arr.push(iid);
  } else if (typeof opts.to === 'number') arr.splice(opts.to, 0, iid);
  else arr.push(iid);
  if (zone === 'battlefield' && fromZone !== 'battlefield') {
    entering(c, opts);
    // what entered under whose control this turn ("if two or more nonland permanents entered the battlefield under your control this turn")
    const tsc = s.ts && s.ts[c.controller];
    if (tsc) (tsc.entered = tsc.entered || []).push({ iid, types: typeLine(c), token: !!c.token, faceDown: !!c.faceDown });
  }
  // the turn's history for "if …" conditions
  if (s.ts && fromZone !== zone) {
    const tso = s.ts[c.owner];
    if (zone === 'graveyard' && tso) {
      tso.toGy = (tso.toGy || 0) + 1;
      if (fromZone !== 'battlefield') tso.toGyNotBf = (tso.toGyNotBf || 0) + 1;
      if (isCreatureCard(c)) tso.creatureToGy = true;
      if (!c.token && /Artifact|Creature|Enchantment|Land|Planeswalker|Battle/.test(DB[c.def].typeLine || '')) tso.descended = (tso.descended || 0) + 1; // descend
    }
    if (fromZone === 'graveyard' && tso && isCreatureCard(c)) tso.creatureLeftGy = true;
    if (zone === 'exile') s.ts.exiledAny = true;
    if (fromZone === 'battlefield' && zone === 'hand') (s.ts[fromCtl] || {}).bouncedToHand = true;
    if (fromZone === 'battlefield' && zone === 'graveyard') {
      const tl = DB[c.def].typeLine || '';
      if (/Artifact|Creature/.test(tl)) s.ts.artOrCreatureToGy = true;
      if (/Enchantment/.test(tl) && tso) tso.enchantmentToGy = true;
      if (/Land/.test(tl) && tso) tso.landToGy = true;
    }
  }
  if (zone === 'library' && s.phase === 'play' && !(opts.quietLib) && seats().some((p) => cardsIn(p, 'battlefield').some((x) => /cards are put into (?:a|your) library from anywhere/i.test((DB[x.def].faces[x.face || 0] || {}).oracle || '')))) queueEvent({ type: 'toLibrary', iid, owner: c.owner });
  // theft (Jhoira, Control Magic, Treachery…): remember it so the player gets a popup naming the card
  if (zone === 'battlefield' && s.phase === 'play' && !c.token && c.controller !== c.owner && (fromZone !== 'battlefield' || fromCtl !== c.controller)) {
    s.stealNotes = [...(s.stealNotes || []), { iid, by: c.controller, from: c.owner, fromZone }];
  }
  return c;
}

// ------------------------------------------------------------ lands that enter tapped (sometimes)
const NUMW = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const COLORW = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
function permMatches(x, phrase) {
  phrase = phrase.toLowerCase().trim().replace(/^(?:a|an|another) /, '');
  const tl = typeLine(x).toLowerCase();
  if (/^basic lands?$/.test(phrase)) return /\bbasic\b/.test(tl) && isLand(x);
  if (/^lands?$/.test(phrase)) return isLand(x);
  if (/^legendary creatures?$/.test(phrase)) return /legendary/.test(tl) && isCreature(x);
  const cols = phrase.match(/^((?:white|blue|black|red|green)(?:,? (?:or )?(?:white|blue|black|red|green))*) permanents?$/);
  if (cols) {
    const want = cols[1].split(/,? or |, /).map((w) => COLORW[w.trim()]);
    return want.some((w) => (DB[x.def].colors || []).includes(w));
  }
  // "Forest or an Island", "Mount or Vehicle", "planeswalker", "Equipment", "Swamps"
  return phrase.split(/,? or (?:a |an )?|, (?:a |an )?/).some((w) => {
    w = w.trim().replace(/s$/, '');
    return w && new RegExp('\\b' + w + 's?\\b', 'i').test(tl);
  });
}
// "If this creature was kicked, it enters with …", "If you control two or more other lands, this land enters tapped", "Adamant — If at least
// three white mana was spent …": the line counts only when its condition is true, and then reads as if the condition weren't there
function enterText(c, o) {
  return o.split('\n').flatMap((l) => {
    const m = l.match(/^(?:[^\n.]*? — )?If ([^,\n]+), ((?:it|he|she|~|this [a-z]+|[A-Z][^,.\n]*?) enters\b.*)$/i);
    if (!m || /\bwould\b|\bdies\b/.test(m[1])) return [l];
    return enterCond(c, m[1]) ? ['It' + m[2].replace(/^.*?(?= enters\b)/, '')] : [];
  }).join('\n')
    .replace(/enters tapped and with /gi, 'enters tapped with ')
    .replace(/ on it plus an additional (\S+) counter on it for each /gi, ' on it. It enters with a $1 counter on it for each ') // Sheriff of Safe Passage
    .replace(/(It enters with (?:two|three|four)) additional /g, '$1 ')
    .replace(/(enters(?: tapped)? with (?:[a-z]+|\d+) \S+ counters?) and (an?|two|three) ([a-z]+ counters?) on (it|him|her)\b/gi, '$1 on $4. It enters with $2 $3 on $4');
}
function enterCond(c, text) {
  const cond = text.toLowerCase(), pid = c.controller;
  let q;
  if ((q = cond.match(/ was kicked with its (\{.+\}) kicker$/))) return (c.kickedWith || []).some((x) => x.toLowerCase() === q[1]);
  if (/ was(?:n't)? kicked$/.test(cond)) return !!c.kicked === !/wasn't/.test(cond);
  if ((q = cond.match(/^at least three (white|blue|black|red|green) mana was spent to cast this spell$/))) return ((c.spentColors || {})[COLORW[q[1]]] || 0) >= 3;
  if (/^at least three mana of the same color was spent to cast this spell$/.test(cond)) return Object.entries(c.spentColors || {}).some(([k, v]) => /^[WUBRG]$/.test(k) && v >= 3);
  if ((q = cond.match(/^you control (\w+) or more (other |untapped )?lands$/))) return cardsIn(pid, 'battlefield').filter((x) => isLand(x) && x.iid !== c.iid && !(q[2] === 'untapped ' && x.tapped)).length >= (NUMW[q[1]] || +q[1]);
  if (!condHook()) return false;
  try { return condHook()(cond, { me: pid, src: c, did: [], unknown: [] }) === true; } catch (e) { return false; }
}
// true = tapped, false = untapped, {ask, life} = you may pay life (the player decides)
export function entersTapped(c, o = oracle(c).replace(/\([^)]*\)/g, ''), quiet = false) {
  // quiet: the AI only asking how a land would enter (no reveal happens, so nothing is logged)
  const s = G.s;
  const pid = c.controller;
  o = enterText(c, o);
  // its own "enters tapped" line — not a trigger about other permanents entering tapped (Amulet of Vigor) or a static for others
  const line = o.split('\n').find((l) => /enters?(?: the battlefield)? tapped/i.test(l) && !/^\s*(?:When|Whenever|At)\b/i.test(l) && !/(?:you control|opponents? controls?|permanents|creatures|lands) enters? (?:the battlefield )?tapped/i.test(l));
  if (!line) return false;
  const others = cardsIn(pid, 'battlefield').filter((x) => x.iid !== c.iid);
  let m;
  if ((m = line.match(/you may pay (\d+) life\. If you don't, (?:it|~|this land|[^,.]+) enters tapped/i))) return { ask: true, life: +m[1] };
  // Theorist's Sanctum: "As this land enters, you may behold a Jace. If you don't, this land enters tapped."
  if ((m = o.match(/you may behold an? ([A-Z][\w-]+|[a-z]+)\. If you don't, (?:it|~|this land|[^,.]+) enters tapped/i))) {
    const k = m[1];
    const fits = (x) => hasSubtype({ ...x, zone: 'battlefield' }, k) || new RegExp('\\b' + k + '\\b', 'i').test(typeLine({ ...x, zone: 'battlefield' }));
    const seen = others.find(fits) || cardsIn(pid, 'hand').find(fits);
    if (seen) {
      if (!quiet) log(pid, `${pid === 'p' ? 'You behold' : 'The AI beholds'} ${nameTag(seen)}, so ${nameTag(c)} enters untapped.`);
      return false;
    }
    return true;
  }
  if (/you may reveal (?:a|an) ([^.]+?) card from your hand/i.test(line)) {
    const kinds = line.match(/you may reveal (?:a|an) ([^.]+?) card from your hand/i)[1];
    const inHand = cardsIn(pid, 'hand').some((x) => permMatches({ ...x, zone: 'battlefield' }, kinds) || kinds.split(/ or (?:a |an )?/).some((k) => new RegExp('\\b' + k.trim() + '\\b', 'i').test(typeLine(x))));
    const control = /or you control (?:a|an) ([A-Za-z]+)/i.test(line) && others.some((x) => permMatches(x, line.match(/or you control (?:a|an) ([A-Za-z]+)/i)[1]));
    if (inHand && !quiet) log(pid, `${pid === 'p' ? 'You reveal' : 'The AI reveals'} a ${esc(kinds)} card so ${nameTag(c)} enters untapped.`);
    return !(inHand || control);
  }
  if ((m = line.match(/you may behold (?:a|an) ([A-Za-z]+)/i))) return !(others.some((x) => permMatches(x, m[1])) || cardsIn(pid, 'hand').some((x) => new RegExp('\\b' + m[1] + '\\b', 'i').test(typeLine(x))));
  if ((m = line.match(/unless you control (\w+) or (fewer|more) other ([a-z ]+?)s?\.?$/i))) {
    const k = NUMW[m[1].toLowerCase()] || +m[1];
    const n = others.filter((x) => permMatches(x, m[3])).length;
    return m[2].toLowerCase() === 'fewer' ? n > k : n < k;
  }
  if ((m = line.match(/unless you control (\w+) or more ([a-z ]+?)s?\.?$/i))) {
    const k = NUMW[m[1].toLowerCase()] || +m[1];
    return others.filter((x) => permMatches(x, m[2])).length < k;
  }
  if ((m = line.match(/unless you control (?:a|an) ([^.]+?)\.?$/i))) return !others.some((x) => permMatches(x, m[1]));
  if (/unless you have two or more opponents/i.test(line)) return opponents(pid).filter((o) => G.s.players[o] && !G.s.players[o].lost).length < 2; // Battlebond lands: untapped in a pod
  if ((m = line.match(/unless a player has (\d+) or less life/i))) return !Object.values(s.players).some((pl) => pl.life <= +m[1]);
  if ((m = line.match(/unless your opponents control (\w+) or more lands/i))) return opponents(pid).flatMap((o) => cardsIn(o, 'battlefield')).filter(isLand).length < (NUMW[m[1]] || +m[1]);
  if (/unless it's your turn/i.test(line)) return s.active !== pid;
  if (/if it's not your turn/i.test(line)) return s.active !== pid;
  if (/unless it's your first, second, or third turn of the game/i.test(line)) return Math.ceil(s.turn / 2) > 3;
  if (/During your first three turns of the game, [^.]* enters tapped if you were the starting player/i.test(line)) return s.first === pid && Math.ceil(s.turn / 2) <= 3;
  if (/if it was played from your hand/i.test(line)) return true;
  if (/unless|if /i.test(line)) return false; // a condition we don't know: let the player tap it by hand
  return true;
}

// Things that happen as a permanent enters: counters it enters with, enters-tapped effects, events.
function entering(c, opts) {
  const s = G.s;
  // Sheltered Valley: "If this land would enter, instead sacrifice each other permanent named Sheltered Valley you control, then put this land onto the battlefield."
  if (!c.faceDown && /If this land would enter, instead sacrifice each other permanent named/.test(oracle(c))) for (const x of cardsIn(c.controller, 'battlefield')) if (x.iid !== c.iid && cardName(x) === cardName(c)) { log(c.controller, `${nameTag(x)} is sacrificed for the new one.`); sacrifice(x.iid); }
  // Essence of the Wild: "Creatures you control enter as a copy of this creature."
  if (!c.faceDown && !c.copyDone && isCreature(c)) {
    const e = cardsIn(c.controller, 'battlefield').find((x) => x.iid !== c.iid && !x.phasedOut && !x.faceDown && /(?:^|\n)Creatures you control enter as a copy of this creature/.test(oracle(x)) && !abilitiesGone(x));
    if (e) { c.origDef = c.origDef || c.def; c.origFace = c.origFace || c.face || 0; c.def = e.def; c.face = e.face || 0; delete c.proto; }
  }
  if (c.faceDown) {
    queueEvent({ type: 'enters', iid: c.iid, controller: c.controller, creature: true, token: c.token });
    return;
  }
  const o = enterText(c, oracle(c).replace(/\([^)]*\)/g, '').replace(/(^|\n)[^\n]*?You may cast this (?:card|creature) from your graveyard[^\n]*/g, '$1')); // (its "if you do, it enters with …" is for that: cast.js)
  const f = face(c);
  if (isType(c, 'Planeswalker') && c.counters.loyalty === undefined) { c.counters.loyalty = /^x$/i.test(f.loyalty || '') ? c.xPaid || 0 : parseInt(f.loyalty, 10) || 0; G.s.bfv = (G.s.bfv || 0) + 1; } // Nissa, Steward of Elements: X
  if (isType(c, 'Battle') && c.counters.defense === undefined) c.counters.defense = parseInt(f.defense, 10) || 0;
  if (hasSubtype(c, 'Siege')) c.protector = opp(c.controller); // (in a pod its controller picks who protects it: triggers.js)
  let m;
  // "enters with N +1/+1 counters", "enters with X …", modular, graft, fading, vanishing, sunburst-ish
  for (const mm of o.replace(/( counters? on (?:it|him|her)),? and with [^\n]*$/gim, '$1.').matchAll(/enters(?: the battlefield)?(?: tapped)? with (a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\d+) ([+-]\d+\/[+-]\d+|[a-z]+) counters? on (?:it|him|her|them)( for each time (?:it|he|she|~|this [a-z]+) was kicked)?( for each (?!time (?:it|he|she|~|this [a-z]+) was kicked)[^.\n]+?)?(?: (if|unless) ([^.\n]+))?(?=[.\n]|$)/gi)) {
    const words = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const nW = mm[1].toLowerCase();
    let k = nW === 'x' ? c.xPaid || 0 : words[nW] || parseInt(nW, 10) || 0;
    // Everflowing Chalice, Batroc: "… for each time it was kicked" (multikicker)
    if (mm[3]) k *= typeof c.kicked === 'number' ? c.kicked : c.kicked ? 1 : 0;
    // Ascendant Packleader: "… with a +1/+1 counter on it if you control a permanent with mana value 4 or greater"
    // Jeska: "… with a loyalty counter on her for each time you've cast a commander from the command zone this game"
    if (mm[4] && countHook()) {
      let v = null;
      try { v = countHook()(c.controller, mm[4].replace(/^ for each /i, '').replace(/ and\/or /g, ' or '), c.iid); } catch (e) { v = null; }
      // Luxknight Breacher: "for each other creature and/or artifact you control"
      const or = mm[4].match(/^ for each (other )?([a-z]+) (?:and\/or|or|and) ([a-z]+) you control$/i);
      if (or) v = cardsIn(c.controller, 'battlefield').filter((x) => !(or[1] && x.iid === c.iid) && (permMatches(x, or[2]) || permMatches(x, or[3]))).length;
      if (typeof v === 'number') k *= v;
    }
    if (mm[5] && condHook()) {
      let v = null;
      try { v = condHook()(mm[6].trim().toLowerCase(), { me: c.controller, src: c, did: [], unknown: [] }); } catch (e) { v = null; }
      if (v !== null && v !== undefined && (mm[5].toLowerCase() === 'if' ? !v : !!v)) k = 0;
    }
    if (k) addCounters(c, mm[2].toLowerCase(), k, { silent: true });
  }
  // Kavu Titan, Pouncing Kavu, Prison Barricade: "… and with trample", 'and with "This creature can attack …"'
  for (const m2 of o.matchAll(/\benters with [^.\n"]*? counters? on (?:it|him|her),? and with (?:"([^"]+)"|(haste|trample|flying|fear|first strike|menace|vigilance|lifelink|reach|deathtouch|shadow|protection from [a-z ]+))/gi)) {
    if (m2[1]) c.extraText = `${c.extraText ? c.extraText + '\n' : ''}${m2[1]}`; else c.grants = [...(c.grants || []), m2[2].toLowerCase()];
  }
  // Apocalypse Hydra: "If X is 5 or more, it enters with an additional X +1/+1 counters on it."
  { const ax = o.match(/\bIf X is (\d+) or more, it enters with an additional X (\S+) counters on it/i); if (ax && (c.xPaid || 0) >= +ax[1]) addCounters(c, ax[2].toLowerCase(), c.xPaid, { silent: true }); }
  enterWithCount(c, o);
  // Oath of Gideon, Dragonstorm Globe, Grumgully, Metallic Mimic, Giada: "Each [other] <kind> you control enters with an additional +1/+1 counter on it"
  enterCounterBonus(c);
  if (/(?:^|\n)(?:This creature|~|[^\n.]+?) enters prepared\b/.test(o)) c.prepared = true; // Blazing Firesinger
  if ((m = o.match(/\bModular (\d+)/))) addCounters(c, '+1/+1', +m[1], { silent: true });
  if ((m = o.match(/\bGraft (\d+)/))) addCounters(c, '+1/+1', +m[1], { silent: true });
  // Amplify N: N counters for each card in your hand that shares a creature type with it (revealing costs nothing, so all of them are)
  if ((m = o.match(/(?:^|\n)Amplify (\d+)/))) {
    const kin = (typeLine(c).split(' — ')[1] || '').split(' ').filter(Boolean), shown = cardsIn(c.controller, 'hand').filter((x) => x.iid !== c.iid && kin.some((k) => hasSubtype(x, k)));
    if (shown.length) { addCounters(c, '+1/+1', +m[1] * shown.length, { silent: true }); log(c.controller, `${nameTag(c)}: amplify reveals ${shown.map((x) => nameTag(x)).join(', ')}.`); }
  }
  if ((m = o.match(/\bFading (\d+)/))) addCounters(c, 'fade', +m[1], { silent: true });
  if ((m = o.match(/\bVanishing (\d+)/))) addCounters(c, 'time', +m[1], { silent: true });
  if (/\bSunburst\b/.test(o) && c.colorsSpent) addCounters(c, isCreature(c) ? '+1/+1' : 'charge', c.colorsSpent, { silent: true });
  if (c.xPaid && /\bRavenous\b/.test(o)) addCounters(c, '+1/+1', c.xPaid, { silent: true });
  if (/^\(?As this Saga enters/m.test(o) || hasSubtype(c, 'Saga')) {
    if (c.counters.lore === undefined) c.counters.lore = 0;
  }
  // Horizon Explorer: "Lands you control enter untapped."
  const enterRule = entersAs(c), forceUntap = enterRule === 'untapped';
  const et = forceUntap ? false : entersTapped(c, o);
  if (forceUntap) c.tapped = false;
  if (et === true) c.tapped = true;
  else if (et && et.ask) {
    // "you may pay 2 life": it enters tapped; the controller is asked right away and it untaps if they pay
    c.tapped = true;
    queueEvent({ type: 'payToUntap', iid: c.iid, controller: c.controller, life: et.life });
  }
  if (enterRule === 'tapped') c.tapped = true;
  // Cone of Cold (20): "Until your next turn, creatures your opponents control enter tapped."
  if (isCreature(c) && (G.s.oppCreaturesEnterTapped || []).some((x) => x.pid !== c.controller && G.s.turn < x.until)) c.tapped = true;
  if (G.s.allEnterTapped === G.s.turn) c.tapped = true;
  if (/^Living weapon|\bLiving weapon\b/m.test(o) || /\bFor Mirrodin!/m.test(o) || /\bJob select\b/i.test(o)) queueEvent({ type: 'germ', iid: c.iid, controller: c.controller });
  if (!c.copyDone && !c.origDef && /You may have [^.\n]+ enter(?: the battlefield)?(?: tapped)? as a copy of/i.test(DB[c.def].faces[c.face || 0].oracle || DB[c.def].faces[0].oracle || '')) c.clonePending = true; // see stateBased
  if (hasAsEnters(c)) c.asPending = true; // Sutured Ghoul, The Mimeoplasm: handled first thing when its enters event is
  dinosaurs(c);
  queueEvent({ type: 'enters', iid: c.iid, controller: c.controller, creature: isCreature(c), token: c.token, land: isLand(c), def: c.def });
  if (isLand(c)) queueEvent({ type: 'landfall', iid: c.iid, controller: c.controller, from: c.enteredFrom });
  void opts;
  void s;
}

// "enters with X +1/+1 counters on it, where X is …", "a number of … counters equal to …", "twice X", "your choice of a … or … counter"
function enterWithCount(c, o) {
  const line = o.split('\n').find((l) => /^(?:[^\n.]*? — )?[^\n.:"]*? enters (?:tapped )?with (?:x|twice x|a number of|your choice of|an? \+1\/\+1 counter, )/i.test(l) && !/^(?:each|another|other|whenever|when|if) /i.test(l));
  if (!line) return;
  const put = (kind, k) => { if (k > 0) addCounters(c, kind.toLowerCase(), k, { silent: true }); };
  const count = (ph) => { const f = condHook.amount; return f ? f(ph.trim(), c) || 0 : 0; };
  let m;
  if ((m = line.match(/enters (?:tapped )?with (twice )?x ([+-]\d+\/[+-]\d+|[a-z]+) counters? on (?:it|him|her|them),? where x is ([^.\n]+)/i))) {
    if (c.xPaid) removeEnterX(c, m[2].toLowerCase());
    return put(m[2], count(m[3]) * (m[1] ? 2 : 1));
  }
  if ((m = line.match(/enters (?:tapped )?with twice x ([+-]\d+\/[+-]\d+|[a-z]+) counters? on (?:it|him|her|them)/i))) return put(m[1], 2 * (c.xPaid || 0));
  if ((m = line.match(/enters (?:tapped )?with a number of ([+-]\d+\/[+-]\d+|[a-z]+) counters on (?:it|him|her|them) equal to ([^.\n]+)/i))) return put(m[1], count(m[2]));
  if ((m = line.match(/enters (?:tapped )?with your choice of (two different counters on it from among )?([^.\n]+?)(?: counter)?(?: on (?:it|him|her))?\.?$/i))) {
    const kinds = m[2].split(/,? or |,? and |, /).map((k) => k.replace(/^an? /i, '').replace(/ counters?$/i, '').trim().toLowerCase()).filter(Boolean);
    return queueEvent({ type: 'enterCounterChoice', iid: c.iid, controller: c.controller, kinds, n: m[1] ? 2 : 1 });
  }
  if (/enters with a \+1\/\+1 counter, /i.test(line)) for (const k of line.matchAll(/an? ([+-]\d+\/[+-]\d+|[a-z]+) counter/gi)) put(k[1], 1);
}
// Displaced Dinosaurs: "As a historic permanent you control enters, it becomes a 7/7 Dinosaur creature in addition to its other types."
function dinosaurs(c) {
  const tl = typeLine(c);
  if (!/\b(?:Artifact|Legendary|Saga)\b/.test(tl)) return;
  if (!cardsIn(c.controller, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /As a historic permanent you control enters, it becomes a 7\/7 Dinosaur creature/i.test(oracle(x)))) return;
  c.animated = { ts: nextStamp(), p: 7, t: 7, types: 'Dinosaur Creature', until: 'forever', setsPT: true };
}
function removeEnterX(c, kind) { if (c.counters[kind]) { c.counters[kind] -= c.xPaid; if (c.counters[kind] <= 0) delete c.counters[kind]; } }
// "Each [other] <kind> you control enters with an additional … counter" for a permanent entering now. With onlySub, only
// the effects that care about that creature type (Adaptive Automaton's chosen type, picked as it enters: Giada sees it).
export function enterCounterBonus(c, onlySub = null) {
  const s = G.s;
  // Zameck Guildmage: "This turn, each creature you control enters with an additional +1/+1 counter on it."
  if (!onlySub && isCreature(c) && (s.enterPlusTurn || []).some((x) => x.pid === c.controller && x.turn === s.turn)) addCounters(c, '+1/+1', (s.enterPlusTurn || []).filter((x) => x.pid === c.controller && x.turn === s.turn).length, { silent: true });
  const NUM = { an: 1, a: 1, one: 1, two: 2, three: 3, four: 4 };
  for (const src of cardsIn(c.controller, 'battlefield')) {
    // Blue, Loyal Raptor: "For each kind of counter on ~, each other Dinosaur you control enters with a counter of that kind on it."
    if (!onlySub && src.iid !== c.iid && !src.phasedOut && !src.faceDown && /For each kind of counter on /.test(oracle(src)) && !abilitiesGone(src)) {
      const k = oracle(src).match(/For each kind of counter on [^\n]*?, each other ([A-Z][\w-]+|creature) you control enters with a counter of that kind on it/);
      if (k && (k[1] === 'creature' ? isCreature(c) : hasSubtype(c, k[1]))) for (const kind of Object.keys(src.counters || {})) if (src.counters[kind] > 0) addCounters(c, kind, 1, { silent: true });
    }
    if (src.phasedOut || src.faceDown || !/ enters? (?:the battlefield )?with /.test(oracle(src)) || abilitiesGone(src)) continue;
    for (const line of oracle(src).replace(/\([^)]*\)/g, '').split('\n')) {
      const m = line.match(/^(?:[^\n.—"]*? — )?(?:As long as ([^,]+), )?(each |other |[A-Z][\w-]*(?=.* you control))(.*?) you control(?: (of the chosen type|that's an? [^.]+?|that has an Adventure|that wasn't cast from your hand))? enters? (?:the battlefield )?with (.+?) counters? on (?:it|them)([^\n]*)$/i);
      if (!m) continue;
      let subj = `${/^(?:each|other) $/i.test(m[2]) ? '' : m[2]}${m[3]}`.trim();
      const other = /^other /i.test(m[2]) || /^other /i.test(subj);
      subj = subj.replace(/^other /i, '').replace(/ and /g, ' or ');
      if (other && src.iid === c.iid) continue;
      if (onlySub && !(new RegExp('\\b' + onlySub, 'i').test(subj) || (/chosen type/.test(m[4] || '') && src.chosenType === onlySub))) continue;
      const one = subj.toLowerCase().replace(/\b(creature|permanent|artifact|planeswalker|enchantment|vehicle|token)s\b/g, '$1').replace(/^faeries$/, 'faerie').replace(/^([a-z]+[^s])s$/, '$1');
      if (!(condHook.fits ? condHook.fits(c, one) : isCreature(c))) continue;
      const tail = m[4] || '';
      let q;
      if (/^of the chosen/.test(tail) && !(src.chosenType && hasSubtype(c, src.chosenType))) continue;
      if ((q = tail.match(/^that's an? (.+)$/)) && !q[1].split(/ or an? /).some((t) => hasSubtype(c, t))) continue;
      if (/Adventure$/.test(tail) && !(DB[c.def].faces || []).some((x) => /\bAdventure\b/.test(x.typeLine || ''))) continue;
      if (/^that wasn't cast/.test(tail) && c.castFrom === 'hand' && c.enteredFrom !== 'graveyard') continue;
      if (m[1]) { let v = null; try { v = condHook()(m[1].toLowerCase(), { me: c.controller, src, did: [], unknown: [] }); } catch (e) { v = null; } if (v !== true) continue; }
      // how many, and of what
      let k = 0, kind = '';
      if ((q = m[5].match(/^a number of additional (\S+)$/))) {
        kind = q[1];
        const eq = m[6].match(/^ equal to (.+?)'s (power|toughness)\b/);
        k = eq ? Math.max(0, eq[2] === 'power' ? power(src) : toughness(src)) : 0;
        if (/ and as a Mutant in addition to its other types/.test(m[6])) c.addTypes = `${c.addTypes || ''} Mutant`.trim();
      } else if ((q = m[5].match(/^an additional X (\S+)$/))) { kind = q[1]; k = (src.counters || {})[kind] || 0; } else if ((q = m[5].match(/^(an|one|two|three|four|\d+) additional (\S+)$/))) { kind = q[2]; k = NUM[q[1]] || +q[1]; } else continue;
      if ((q = m[6].match(/^ if its mana value is (\d+) or less\. Otherwise, it enters with (two|three|four) additional /))) { if ((DB[c.def].cmc || 0) > +q[1]) k = NUM[q[2]]; }
      if ((q = m[6].match(/^ for each (.+?)\.?$/))) k *= enterEach(c, src, q[1]);
      if (k) addCounters(c, kind.toLowerCase(), k, { silent: true });
    }
  }
}
function enterEach(c, src, phrase) {
  const pid = c.controller;
  let q;
  if ((q = phrase.match(/^mana from (a Treasure|an artifact source) spent to cast (?:it|them)$/))) return (c.spentFrom || {})[/Treasure/.test(q[1]) ? 'treasure' : 'artifact'] || 0; // Kalain, Coin of Mastery
  if ((q = phrase.match(/^(.+?) you already control$/))) {
    const t = q[1].match(/^creature type among non-([A-Z]\w+) creatures$/);
    const have = cardsIn(pid, 'battlefield').filter((x) => x.iid !== c.iid && !x.phasedOut);
    if (t) return new Set(have.filter((x) => isCreature(x) && !hasSubtype(x, t[1])).flatMap((x) => (typeLine(x).split('—')[1] || '').trim().split(/\s+/).filter(Boolean))).size;
    return have.filter((x) => (/creature/.test(q[1]) ? isCreature(x) : hasSubtype(x, q[1]))).length;
  }
  if (/^opponent who lost life this turn$/.test(phrase)) return opponents(pid).filter((o) => ((G.s.ts || {})[o] || {}).lifeLost > 0).length; // Gev
  let v = null;
  try { v = countHook()(pid, phrase, src.iid); } catch (e) { v = null; }
  return typeof v === 'number' ? v : 0;
}


// Counters, with Hardened Scales / Doubling Season style replacements for the controller.
export function addCounters(c, kind, n, opts = {}) {
  if (!c || n === 0) return 0;
  if (n > 0 && c.noCountersWhile && G.s.cards[c.noCountersWhile] && G.s.cards[c.noCountersWhile].zone === 'battlefield') return 0; // Suncleanser
  c.counters = c.counters || {};
  if (n > 0 && kind !== 'loyalty-cost' && counterBan(c, kind)) return 0; // Solemnity, Blightbeetle, Tatterkite
  // Darksteel Angel & co.: "Creatures you control can't have -1/-1 counters put on them."
  if (n > 0 && kind === '-1/-1' && c.zone === 'battlefield' && isCreature(c) && cardsIn(c.controller, 'battlefield').some((x) => !x.phasedOut && /Creatures you control can't have -1\/-1 counters put on them/i.test(oracle(x)))) return 0;
  if (n > 0 && c.zone === 'battlefield' && kind !== 'loyalty-cost') {
    n = countersInstead(c, kind, n, opts.by || G.curActor || c.controller); // Hardened Scales, Doubling Season, Vorinclex …
    if (n <= 0) return 0;
  }
  const loreBefore = kind === 'lore' ? c.counters.lore || 0 : 0;
  const plusBefore = c.counters['+1/+1'] || 0;
  // +1/+1 and -1/-1 counters annihilate each other
  c.counters[kind] = Math.max(0, (c.counters[kind] || 0) + n);
  if (kind === '+1/+1' || kind === '-1/-1') {
    const a = c.counters['+1/+1'] || 0;
    const b = c.counters['-1/-1'] || 0;
    const k = Math.min(a, b);
    if (k) {
      c.counters['+1/+1'] = a - k;
      c.counters['-1/-1'] = b - k;
    }
  }
  for (const key of Object.keys(c.counters)) if (!c.counters[key] && key !== 'loyalty' && key !== 'lore' && key !== 'defense') delete c.counters[key];
  const by = opts.by || G.curActor || null;
  if (n > 0) c.counterTurn = G.s.turn; // "if you put a counter on ~ this turn" 
  if (n > 0 && by && G.s.ts && G.s.ts[by] && c.zone === 'battlefield' && isCreature(c)) G.s.ts[by].counterOnCreature = true;
  // Botanical Brawler: "if it's the first time +1/+1 counters have been put on that permanent this turn"
  const firstPlus = n > 0 && kind === '+1/+1' && c.plusPutTurn !== G.s.turn;
  if (n > 0 && kind === '+1/+1') c.plusPutTurn = G.s.turn;
  if (n > 0 && !opts.silent) queueEvent({ type: 'counterPut', iid: c.iid, kind, n, controller: c.controller, by, firstThisTurn: firstPlus });
  // Protean Hydra: "Whenever a +1/+1 counter is removed from this creature" (taken off, or cancelled by a -1/-1 counter)
  { const gone = plusBefore - (c.counters['+1/+1'] || 0); if (gone > 0 && c.zone === 'battlefield' && !opts.silent) queueEvent({ type: 'counterRemoved', iid: c.iid, kind: '+1/+1', n: gone, controller: c.controller }); }
  if (kind !== '+1/+1' && n < 0 && c.zone === 'battlefield' && !opts.silent) queueEvent({ type: 'counterRemoved', iid: c.iid, kind, n: -n, controller: c.controller }); // Chandra, Fire Artisan
  // adding lore counters to a Saga triggers each chapter it reaches, whatever put them there (Satsuki, Clash of the Eikons, Sigurd, Doubling Season)
  if (kind === 'lore' && n > 0 && c.zone === 'battlefield' && /^[IVX]+(?:, [IVX]+)* — /m.test(oracle(c))) {
    for (let v = loreBefore + 1; v <= c.counters.lore; v++) queueEvent({ type: 'chapter', iid: c.iid, chapter: v, controller: c.controller });
  }
  // counters can switch statics on (Spacecraft at 2+, levelers) — refresh the static-ability cache
  if (c.zone === 'battlefield' && G.s) G.s.bfv = (G.s.bfv || 0) + 1;
  return n;
}

function combatRef() {
  return G.s.combat;
}
function dropFromCombat(iid) {
  const cb = G.s.combat;
  cb.attackers = cb.attackers.filter((a) => a !== iid);
  delete cb.blocks[iid];
  if (cb.targets) delete cb.targets[iid];
  for (const k of Object.keys(cb.blocks)) {
    if (!cb.blocks[k].includes(iid)) continue;
    cb.blocks[k] = cb.blocks[k].filter((b) => b !== iid);
    // a blocked creature stays blocked even if its blockers leave combat (it deals no damage unless it has trample)
    if (!cb.blocks[k].length) cb.wasBlocked = { ...(cb.wasBlocked || {}), [k]: true };
  }
}
// Is this attacker blocked? (true even after all its blockers have left the battlefield)
export function isBlocked(aid) {
  const cb = G.s && G.s.combat;
  return !!(cb && (((cb.blocks || {})[aid] || []).length || (cb.wasBlocked || {})[aid]));
}

export function libTop(pid, n = 1) {
  const lib = zoneOf(pid, 'library');
  return lib.slice(Math.max(0, lib.length - n)).reverse();
}

// Draw replacements: Teferi's Ageless Insight / Alhammarret's Archive / Thought Reflection ("draw two cards instead"),
// Notion Thief ("instead you skip that draw and you draw a card"). Each draw is replaced once by each effect.
function drawReplacement(pid) {
  const s = G.s;
  const ts = s.ts[pid];
  // the first card you draw in your draw step is exempt from "except the first one…"
  let exempt = false;
  if (s.step === 'draw' && s.active === pid && !ts.drawStepDrew) {
    exempt = true;
    ts.drawStepDrew = true;
  }
  // Urabrask, Heretic Praetor: "the next time they would draw a card this turn, instead they exile the top card…"
  // Words of Worship and co.: "The next time you would draw a card this turn, … instead"
  const wd = (s.drawWords || []).findIndex((x) => x.pid === pid && x.turn === s.turn);
  if (wd >= 0) { const [w] = s.drawWords.splice(wd, 1); queueEvent({ type: 'runText', iid: w.by, pid, text: w.text }); return { skipQuietly: true }; }
  const ux = (s.nextDrawExile || {})[pid];
  if (ux && ux.turn === s.turn) { delete s.nextDrawExile[pid]; return { exileInstead: ux }; }
  const oracleOf = (x) => oracle(x); // the active text ("Max speed — " lines only at max speed)
  const field = (who) => s.players[who].zones.battlefield.map((i) => s.cards[i]).filter((x) => x && !x.phasedOut && !abilitiesGone(x));
  const others = opponents(pid).flatMap(field); // every opponent's permanents
  const barred = drawBan(pid); // Omen Machine, Maralen of the Mornsong
  if (barred) return { blocked: barred, all: true };
  // the first draw of the turn that isn't the draw step's own (Reed Richards)
  const other = drawInstead(pid, exempt, ts);
  if (other) return other;
  // Notion Thief (an opponent of the drawer)
  // Chains of Mephistopheles (anyone's): discard instead (then draw), or mill if they can't
  const chains = [...field(pid), ...others].find((x) => /If a player would draw a card except the first one they draw in each of their draw steps, that player discards a card instead/i.test(oracleOf(x)));
  if (chains && !exempt) return { deferred: 'chains', by: chains };
  // Underrealm Lich (yours): look at the top three, keep one, the rest go to the graveyard
  const lich = field(pid).find((x) => /If you would draw a card, instead look at the top three cards of your library, then put one into your hand and the rest into your graveyard/i.test(oracleOf(x)));
  if (lich) return { deferred: 'lich', by: lich };
  const thief = others.find((x) => /If an opponent would draw a card except the first one they draw in each of their draw steps, instead (?:you skip|that player skips) that draw and you draw a card/i.test(oracleOf(x)));
  if (thief && !exempt) return { stolenBy: thief.controller, by: thief };
  // Narset, Parter of Veils (opponents) / Spirit of the Labyrinth (everyone): no more than one card each turn
  const limit = others.find((x) => /Each opponent can't draw more than one card each turn/i.test(oracleOf(x)))
    || [...field(pid), ...others].find((x) => /Each player can't draw more than one card each turn/i.test(oracleOf(x)));
  if (limit && (ts.drawn || 0) >= 1) return { blocked: limit };
  let mult = 1;
  const why = [];
  for (const x of field(pid)) {
    const o = oracleOf(x);
    if (/If you would draw a card except the first one you draw in each of your draw steps, draw two cards instead/i.test(o)) {
      if (!exempt) {
        mult *= 2;
        why.push(x);
      }
    } else if (/If you would draw a card, draw two cards instead/i.test(o)) {
      mult *= 2;
      why.push(x);
    }
  }
  return { mult, why };
}

// Timestamps (rule 613.7): permanents get one as they enter; continuous effects get one when they start
export function nextStamp() {
  if (!G.s) return 0;
  G.s.tick = (G.s.tick || 0) + 1;
  return G.s.tick;
}
// "loses all abilities": abilities granted before this are gone, ones granted after it still apply (layer 6)
export function loseAllAbilities(c, until = true) {
  c.lostAbilities = until;
  c.lostAt = nextStamp();
  c.lostGrantsN = (c.grants || []).length;
  c.lostEotN = (c.eotGrants || []).length;
}

export function draw(pid, n = 1, silent = false, opts = {}) {
  // Alms Collector: "If an opponent would draw two or more cards, instead you and that player each draw a card."; Quantum Riddler: one more
  if (G.s.phase === 'play' && !opts.noRepl && n > 0) {
    const ac = drawCollector(pid, n);
    if (ac.by) { log(ac.by, `${nameTag(ac.src)}: ${pid === 'p' ? 'you' : seatName(pid)} and ${ac.by === 'p' ? 'you' : seatName(ac.by)} each draw one card instead.`); draw(ac.by, 1, silent); n = 1; } else n = ac.n;
  }
  // a spell being cast from the top of the library (Mystic Forge) is on the stack, not in the library
  const onStack = new Set([G.s.stack && G.s.stack.iid, G.s.pstack && G.s.pstack.iid, ...(G.s.resolving || [])].filter(Boolean));
  let lib = zoneOf(pid, 'library').filter((i) => !onStack.has(i));
  let drawn = 0;
  for (let k = 0; k < n; k++) {
    lib = zoneOf(pid, 'library').filter((i) => !onStack.has(i));
    if (G.s.phase === 'play' && !opts.noRepl) {
      const r = drawReplacement(pid);
      if (r.skipQuietly) continue;
      if (r.text) { log(pid, `${nameTag(r.by)}: instead of drawing, ${pid === 'p' ? 'you' : seatName(pid)} ${r.say}.`); queueEvent({ type: 'runText', iid: r.by.iid, pid, why: 'instead of a draw', text: r.text }); continue; }
      if (r.exileTop) {
        const ids = lib.slice(-r.exileTop).reverse();
        for (const i of ids) { move(i, 'exile', r.faceDown ? { faceDown: true } : {}); const c = card(i); if (c) { c.exiledWith = r.by.iid; if (r.faceDown) c.faceDown = true; else Object.assign(c, { mayPlay: pid, mayPlayUntil: G.s.turn }); } }
        log(pid, `${nameTag(r.by)}: ${pid === 'p' ? 'you exile' : `${seatName(pid)} exiles`} ${r.faceDown ? 'a card face down' : ids.map((i) => nameTag(card(i))).join(' and ')} instead of drawing.`);
        continue;
      }
      if (r.fromPile) { move(r.fromPile, 'hand'); log(pid, `${nameTag(r.by)}: the top card of the exiled pile goes to ${pid === 'p' ? 'your' : 'their'} hand instead of a draw.`); continue; }
      if (r.lose) { loseGame(pid, nameTag(r.by)); continue; }
      if (r.deferred) {
        // the draw is replaced; the choice (what to discard / which card to keep) is made right after this effect
        queueEvent({ type: 'replacedDraw', kind: r.deferred, pid, by: r.by.iid });
        continue;
      }
      if (r.exileInstead) {
        const top = lib[lib.length - 1];
        if (top) {
          move(top, 'exile');
          const c = card(top);
          if (c) Object.assign(c, { mayPlay: pid, mayPlayUntil: G.s.turn });
          log(pid, `${pid === 'p' ? 'Your draw is' : 'That draw is'} replaced: ${nameTag(c)} is exiled; ${pid === 'p' ? 'you' : 'they'} may play it this turn.`);
        }
        continue;
      }
      if (r.blocked) {
        log(pid, `${nameTag(r.blocked)}: ${pid === 'p' ? "you can't" : "the AI can't"} ${r.all ? 'draw cards' : 'draw more than one card this turn'}.`);
        continue;
      }
      if (r.stolenBy) {
        log(r.stolenBy, `${nameTag(r.by)}: ${pid === 'p' ? 'you skip that draw' : 'the AI skips that draw'} and ${r.stolenBy === 'p' ? 'you draw' : 'the AI draws'} a card instead.`);
        draw(r.stolenBy, 1, true, { noRepl: true });
        continue;
      }
      if (r.mult > 1) {
        log(pid, `${r.why.map((x) => nameTag(x)).join(', ')}: ${pid === 'p' ? 'you draw' : 'the AI draws'} ${r.mult} cards instead of 1.`);
        drawn += draw(pid, r.mult, true, { noRepl: true });
        continue;
      }
    }
    // dredge: you chose to dredge a card instead of this draw
    const pl = G.s.players[pid];
    if (pl.dredge && card(pl.dredge.iid) && card(pl.dredge.iid).zone === 'graveyard' && lib.length >= pl.dredge.n) {
      const d = pl.dredge;
      pl.dredge = null;
      mill(pid, d.n);
      move(d.iid, 'hand');
      log(pid, `${pid === 'p' ? 'You dredge' : 'The AI dredges'} ${nameTag(card(d.iid))} instead of drawing.`);
      continue;
    }
    if (!lib.length) {
      // Laboratory Maniac / Jace, Wielder of Mysteries: "If you would draw a card while your library has no cards in it, you win the game instead."
      const lab = G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).find((x) => x && !x.phasedOut && /If you would draw a card while your library has no cards in it, you win the game instead/i.test((DB[x.def].faces[x.face || 0] || {}).oracle || ''));
      if (lab && G.s.phase === 'play') {
        log(pid, `${nameTag(lab)}: ${pid === 'p' ? 'you win' : 'the AI wins'} the game instead of drawing from an empty library!`);
        winGame(pid, nameTag(lab));
        break;
      }
      if (G.s.phase === 'play') {
        log(pid, `${pid === 'p' ? 'You try' : 'The AI tries'} to draw from an empty library.`);
        loseGame(pid, 'drew from an empty library');
      }
      break;
    }
    if (G.s.plagiarize && G.s.plagiarize.turn === G.s.turn && G.s.plagiarize.from === pid && G.s.players[G.s.plagiarize.to].zones.library.length) { draw(G.s.plagiarize.to, 1, true, { noRepl: true }); continue; }
    const iid = lib[lib.length - 1];
    move(iid, 'hand');
    if (G.s.cards[iid]) G.s.cards[iid].drawnTurn = G.s.turn; // Sylvan Library: "cards in your hand drawn this turn"
    drawn++;
    const ts = G.s.ts[pid];
    ts.drawn++;
    if (G.s.phase === 'play') queueEvent({ type: 'draw', pid, iid, nth: ts.drawn });
  }
  if (!silent && drawn) log(pid, `${pid === 'p' ? 'You draw' : 'AI draws'} ${drawn} card${drawn > 1 ? 's' : ''}.`);
  return drawn;
}

export function shuffle(pid) {
  shuffleArr(zoneOf(pid, 'library'));
  if (G.s && G.s.phase === 'play') queueEvent({ type: 'shuffled', pid }); // Psychogenic Probe
}

let milling = false;
export function mill(pid, n) {
  n = millInstead(pid, n); // Bruvac, The Water Crystal
  const ids = libTop(pid, n);
  milling = true;
  try { ids.forEach((i) => move(i, 'graveyard')); } finally { milling = false; }
  for (const i of ids) if (G.s.cards[i]) G.s.cards[i].fromLibTurn = G.s.turn; // Coram: "put there from libraries this turn"
  if (ids.length) log(pid, `${pid === 'p' ? 'You mill' : 'AI mills'} ${ids.map((i) => nameTag(card(i))).join(', ')}.`);
  if (ids.length) queueEvent({ type: 'mill', pid, ids });
  return ids;
}

// Discard: madness cards go to exile and may be cast; everything else to the graveyard.
export function discard(iid) {
  const c = card(iid);
  if (!c) return;
  const pid = c.owner;
  { const no = forcedBan('discard', pid, G.s.effectCtl); if (no) { log(pid, `${pid === 'p' ? "You don't" : `${seatName(pid)} doesn't`} discard (${cardName(no)}).`); return; } } // Tamiyo, Collector of Tales
  G.s.ts[pid].discarded.push(iid);
  if (/\bMadness\b/.test(oracle(c))) {
    move(iid, 'exile');
    c.madness = true;
    queueEvent({ type: 'madness', iid, pid });
  } else if (G.s.effectCtl && opponents(pid).includes(G.s.effectCtl) && /If a spell or ability an opponent controls causes you to discard (?:this card|~), put it onto the battlefield instead of putting it into your graveyard/i.test((DB[c.def].faces[0] || {}).oracle || '')) {
    log(pid, `${nameTag(c)} goes onto the battlefield instead of the graveyard.`); toBattlefield(iid, pid); // Wilt-Leaf Liege, Loxodon Smiter
  } else {
    move(iid, 'graveyard');
    if (G.s.effectCtl && cardsIn(pid, 'battlefield').some((x) => !x.phasedOut && (/if an effect causes you to discard a card, discard it, but you may put it on top of your library/i.test(oracle(x)) || (opponents(pid).includes(G.s.effectCtl) && /if a spell or ability an opponent controls causes you to discard a card, you may reveal that card and put it on top of your library/i.test(oracle(x)))))) queueEvent({ type: 'replacedDraw', kind: 'leng', iid, pid }); // Library of Leng
  }
  queueEvent({ type: 'discard', iid, pid, by: G.s.effectCtl || null });
}

export function setLife(pid, value, reason) {
  const pl = G.s.players[pid];
  const before = pl.life;
  if (value > before && (playerFlag(pid, 'noLifeGain') || gainBan(pid))) value = before;
  if (value !== before && lifeLocked(pid)) value = before; // Platinum Emperion
  if (value <= 0 && before > 0) { const an = angelSaves(pid); if (an) { an.x.face = 1; queueEvent({ type: 'transformed', iid: an.x.iid, controller: pid }); log(pid, `${nameTag(an.x)}: ${pid === 'p' ? 'your' : `${seatName(pid)}'s`} life total becomes ${an.life} instead.`); value = an.life; } } // Enduring Angel
  if (pl.lifeLocked && G.s.turn < pl.lifeLocked) value = before; // Teferi's Protection
  if (value < before && pl.noLifeLossTurn === G.s.turn) value = before; // Courageous Resolve (fateful hour)
  pl.life = value;
  const ts = G.s.ts && G.s.ts[pid];
  if (ts) {
    if (value < before) {
      ts.lifeLost += before - value;
      // in a pod, the player whose turn it is gets the credit (in 1v1, the other player)
      const by = multiplayer() ? (G.s.active && G.s.active !== pid ? G.s.active : null) : opp(pid);
      if (by && G.s.ts[by]) G.s.ts[by].damagedOpp = true;
      queueEvent({ type: 'lifeLost', pid, amount: before - value, byDamage: !!G.s.damageNow, tick: deathTick() });
      // Start your engines!: speed goes up once on your turn when an opponent loses life
      const o = by || opp(pid);
      const po = G.s.players[o];
      if (G.s.active === o && po.speed > 0 && po.speed < 4 && !G.s.ts[o].speedUp) {
        po.speed++;
        G.s.ts[o].speedUp = true;
        log(o, `${(o === 'p' ? 'Your' : seatNameCap(o) + "'s")} speed increases to ${po.speed}${po.speed === 4 ? ' (max speed)' : ''}.`);
      }
    } else if (value > before) {
      ts.lifeGained += value - before;
      queueEvent({ type: 'lifeGained', pid, amount: value - before, src: s_effectSrc() });
      // Vizkopa Guildmage: "Whenever you gain life this turn, each opponent loses that much life."
      for (const v of (G.s.vizkopa || []).filter((x) => x.pid === pid && x.turn === G.s.turn)) for (const o of opponents(pid).filter(inGame)) changeLife(o, -(value - before));
    }
  }
  if (reason !== false && value !== before)
    log(pid, `${pid === 'p' ? 'Your' : 'AI'} life ${before} → <b>${value}</b>${reason ? ' (' + reason + ')' : ''}.`);
  checkLoss(pid);
}
// Casual AI: plays like a friendly pod (fewer all-in swings, saves removal and counters for real threats)
export const casualAI = () => (G.settings.aiStyle || 'casual') !== 'competitive';

// While drawing the screen nothing changes, so rules text and static effects can be computed once per card.
export const readCache = { on: false, oracle: new WeakMap(), mods: new WeakMap(), field: null, anthems: null };
// the real card behind a temporary copy ({...card, tapped: false}) when the copy reads the same rules text
export function cacheTwin(inst) {
  const o = G.s && G.s.cards[inst.iid];
  if (!o) return null;
  if (o === inst) return o;
  if (o.face === inst.face && o.faceDown === inst.faceDown && o.zone === inst.zone && o.controller === inst.controller && o.counters === inst.counters
    && o.extraText === inst.extraText && o.unlocked === inst.unlocked && o.chosenType === inst.chosenType && o.chosenMode === inst.chosenMode && o.def === inst.def && o.lostAbilities === inst.lostAbilities) return o;
  return null;
}
// The AI plans with copies ("what if it were attacking?"). While one plan is being made the same copy is handed out each time, so what was
// worked out about it (keywords, bonuses, power) can be kept. Never change a copy made here.
export function fixedCopy(c, tag, extra) {
  if (!readCache.on) return { ...c, ...extra };
  const m = readCache.copies || (readCache.copies = new Map()), k = `${c.iid}|${tag}`, was = m.get(k);
  if (was && was.of === c) return was.copy;
  const copy = { ...c, ...extra, fixed: true };
  m.set(k, { of: c, copy });
  return copy;
}
// The arena (tests/games/arena.mjs) plays the AI against itself with some ideas switched on or off for one seat.
// In the app: the "AI thinking" setting. Normal has the quick ideas; Smarter adds the ones that take time.
const READY = ['fetch', 'abilities', 'gear', 'firebreath', 'finisher', 'costs', 'politics'];
const SMART = [...READY, 'imagine', 'mana', 'attack', 'engine', 'lands', 'trial', 'hits'];
export const BASE_IDEAS = () => (G.settings.aiThinking === 'smart' ? SMART : READY); // (for tests/games)
export const idea = (pid, k) => ((G.aiBrain && G.aiBrain[pid]) || (G.settings.aiThinking === 'smart' ? SMART : READY)).includes(k);
// Read the board as it is this instant, even while a plan is cached ("what if my creatures had +3/+3?")
export function freshRead(fn) {
  const was = { ...readCache };
  readCache.on = false;
  G.s.bfv = (G.s.bfv || 0) + 1;
  try { return withReadCache(fn); } finally { Object.assign(readCache, was); G.s.bfv++; }
}
export function withReadCache(fn) {
  if (readCache.on) return fn();
  readCache.on = true;
  readCache.oracle = new WeakMap();
  readCache.mods = new WeakMap();
  readCache.field = null;
  readCache.anthems = null;
  readCache.statics = null;
  readCache.threat = null;
  readCache.block = null;
  readCache.mana = null;
  readCache.bans = null;
  readCache.banLines = null;
  readCache.kw = null;
  readCache.layerFx = null;
  readCache.manaGrants = null;
  readCache.attached = null;
  readCache.copies = null;
  readCache.pt = null;
  readCache.fighters = null;
  try {
    return fn();
  } finally {
    readCache.on = false;
    readCache.field = null;
    readCache.anthems = null;
  }
}

// Mindslaver / Emrakul: you control the AI during this turn
export function aiSlaved() {
  const s = G.s;
  return !!(s && s.slaved && isAI(s.slaved.of) && s.slaved.turn === s.turn);
}
// Sen Triplets: `by` may play lands and cast spells from `of`'s hand this turn
export function handControl(by, of) {
  const s = G.s;
  const h = s && s.handControl;
  return !!(h && h.turn === s.turn && h.by === by && (!of || h.of === of));
}

// paying life is losing life, but some cards care about the payment itself (Font of Agonies)
export function payLife(pid, n, reason) {
  if (!(n > 0)) return;
  changeLife(pid, -n, reason);
  queueEvent({ type: 'paidLife', pid, amount: n });
}
export function setDayNight(v) {
  const was = G.s.dayNight;
  G.s.dayNight = v;
  if (was && was !== v) queueEvent({ type: 'dayNight', to: v });
}
const s_effectSrc = () => (G.s && G.s.effectSrc) || null;
export function changeLife(pid, delta, reason) {
  if (delta < 0 && G.s && G.s.phase === 'play') for (const c of seats().flatMap((p) => cardsIn(p, 'battlefield'))) if ((c.enchantedPlayer === pid || c.attachedTo === pid) && !c.phasedOut && /If enchanted player would lose life, they lose twice that much life instead/i.test((DB[c.def].faces[0] || {}).oracle || '')) delta *= 2; // Selenia's Curse
  // Bilbo, Birthday Celebrant & co.: "If you would gain life, you gain that much life plus 1 instead."
  if (delta > 0 && G.s && G.s.phase === 'play') {
    const plus = cardsIn(pid, 'battlefield').filter((c) => !c.phasedOut && /If you would gain life, you gain that much life plus 1 instead/i.test(oracle(c))).length;
    delta += plus;
    // Rhox Faithmender, Boon Reflection, Alhammarret's Archive: "you gain twice that much life instead" (each one doubles)
    const dbl = cardsIn(pid, 'battlefield').filter((c) => !c.phasedOut && /If you would gain life, you gain twice that much life instead/i.test(oracle(c))).length;
    delta *= 2 ** dbl;
  }
  if (G.s && G.s.phase === 'play' && delta) delta = lifeInstead(pid, delta); // Tainted Remedy, Sulfuric Vortex, Bloodletter of Aclazotz
  if (delta < 0 && G.s && G.s.damageNow) { const fl = lifeFloor(pid); if (fl !== null) delta = Math.max(delta, Math.min(0, fl - G.s.players[pid].life)); } // Worship
  // Archon of Coronation: "As long as you're the monarch, damage doesn't cause you to lose life."
  if (delta < 0 && G.s && G.s.damageNow && G.s.monarch === pid && cardsIn(pid, 'battlefield').some((c) => !c.phasedOut && !abilitiesGone(c) && /as long as you're the monarch, damage doesn't cause you to lose life/i.test(oracle(c)))) delta = 0;
  // Angel's Grace: "damage that would reduce your life total to less than 1 reduces it to 1 instead"
  if (delta < 0 && G.s && G.s.damageNow && G.s.players[pid].lifeFloorTurn === G.s.turn) delta = Math.max(delta, Math.min(0, 1 - G.s.players[pid].life));
  setLife(pid, G.s.players[pid].life + delta, reason);
}

export function checkLoss(pid) {
  const pl = G.s.players[pid];
  if (pl.lost) return;
  // Lich, Phyrexian Unlife, Transcendence: "You don't lose the game for having 0 or less life."
  if (pl.life <= 0 && !hasLoseImmunity(pid) && !zeroLifeOk(pid)) loseGame(pid, 'life total reached 0');
  else if (pl.poison >= 10 && !hasLoseImmunity(pid)) loseGame(pid, '10 poison counters');
  else if (!hasLoseImmunity(pid) && Object.values(pl.cmdDmg).some((v) => v >= 21)) loseGame(pid, '21 commander damage');
}
function hasLoseImmunity(pid) {
  if (G.s.players[pid] && G.s.players[pid].cantLoseTurn === G.s.turn) return true;
  if (cantLose(pid)) return true; // Platinum Angel; Abyssal Persecutor for its controller's opponents
  return cardsIn(pid, 'battlefield').some((c) => c.cantLoseGrant || /You can't lose the game/i.test(oracle(c))); // The Book of Exalted Deeds grants it to an Angel
}

export function loseGame(pid, why) {
  why = why || 'lost the game';
  if (G.s && G.s.players[pid] && !G.s.players[pid].lost && G.s.players[pid].stunningTurn !== G.s.turn) queueEvent({ type: 'playerLost', pid }); // Share the Spoils, Ramses
  const pl = G.s.players[pid];
  if (pl.lost || G.s.winner) return;
  if (pl.stunningTurn === G.s.turn) { // Stunning Reversal
    delete pl.stunningTurn;
    draw(pid, 7, true);
    if (pl.life !== 1) setLife(pid, 1);
    pl.poison = Math.min(pl.poison || 0, 9);
    log('sys', `${pid === 'p' ? 'You draw' : seatName(pid) + ' draws'} seven cards instead of losing; life total becomes 1.`);
    return;
  }
  // "If you would lose the game, instead …": Exquisite Archangel, The Golden Throne, Lich's Mirror
  const save = loseInstead(pid);
  if (save) {
    const what = save.m[1].toLowerCase();
    log('sys', `${nameTag(save.x)}: ${pid === 'p' ? "you don't lose" : `${seatName(pid)} doesn't lose`} the game (${why}).`);
    if (/shuffle your hand, your graveyard, and all permanents you own into your library/.test(what)) {
      for (const z of ['hand', 'graveyard']) for (const x of cardsIn(pid, z)) move(x.iid, 'library');
      for (const x of Object.values(G.s.cards).filter((y) => y.zone === 'battlefield' && y.owner === pid)) move(x.iid, 'library');
      shuffle(pid); draw(pid, 7, true); setLife(pid, 20);
    } else { move(save.x.iid, 'exile'); setLife(pid, /starting life total/.test(what) ? pl.startLife || G.s.startLife || 40 : 1); }
    if (pl.poison >= 10) pl.poison = 0;
    for (const k of Object.keys(pl.cmdDmg || {})) if (pl.cmdDmg[k] >= 21) pl.cmdDmg[k] = 0;
    return;
  }
  pl.lost = why;
  if (!multiplayer()) {
    G.s.winner = opp(pid);
    log('sys', `<b>${pid === 'p' ? 'You lose' : 'The AI loses'}</b> — ${why}.`);
    return;
  }
  G.s.lastLoss = why;
  log('sys', `<b>${pid === 'p' ? 'You lose' : pl.name + ' loses'}</b> — ${why}.`);
  leaveGame(pid);
  const left = livingSeats();
  if (left.length === 1) {
    G.s.winner = left[0];
    log('sys', `<b>${left[0] === 'p' ? 'You win' : G.s.players[left[0]].name + ' wins'}</b> — last player standing.`);
  } else if (pid === 'p') {
    // you're out: the game is over for you (the AI with the most life is shown as the winner)
    G.s.winner = left.slice().sort((a, b) => G.s.players[b].life - G.s.players[a].life)[0];
  }
}
// "You win the game": in a pod every opponent loses
export function winGame(pid, why) {
  if (cantWin(pid)) { log(pid, `${pid === 'p' ? "You can't" : `${seatName(pid)} can't`} win the game right now.`); return; } // Platinum Angel, Abyssal Persecutor
  if (!multiplayer()) return loseGame(opp(pid), why);
  for (const o of opponents(pid)) loseGame(o, why);
}

// Rule 800.4a: when a player leaves a multiplayer game, everything they own leaves with them, anything of
// theirs someone else controls goes too, and anything of someone else's they control goes back to its owner.
function leaveGame(pid) {
  const s = G.s;
  for (const c of Object.values(s.cards)) {
    if (c.owner === pid) {
      if (c.zone) {
        const z = s.players[c.controller] && s.players[c.controller].zones[c.zone];
        const k = z ? z.indexOf(c.iid) : -1;
        if (k >= 0) z.splice(k, 1);
        const zo = s.players[pid].zones[c.zone];
        const ko = zo ? zo.indexOf(c.iid) : -1;
        if (ko >= 0) zo.splice(ko, 1);
      }
      c.zone = null;
      c.leftGame = true;
      delete c.attachedTo;
    } else if (c.controller === pid && c.zone === 'battlefield') {
      const z = s.players[pid].zones.battlefield;
      z.splice(z.indexOf(c.iid), 1);
      c.controller = c.owner;
      s.players[c.owner].zones.battlefield.push(c.iid);
      c.attacking = false;
      c.blocking = false;
    }
  }
  // auras and equipment left on nothing fall off / go to the graveyard through the normal checks
  for (const c of Object.values(s.cards)) if (c.attachedTo && s.cards[c.attachedTo] && s.cards[c.attachedTo].leftGame) delete c.attachedTo;
  if (s.combat) {
    s.combat.attackers = s.combat.attackers.filter((i) => s.cards[i] && !s.cards[i].leftGame && s.combat.targets[i] !== pid && !(s.cards[s.combat.targets[i]] || {}).leftGame);
    for (const k of Object.keys(s.combat.blocks || {})) s.combat.blocks[k] = s.combat.blocks[k].filter((b) => s.cards[b] && !s.cards[b].leftGame && s.cards[b].controller !== pid);
  }
  // the monarch / initiative passes to the active player (or the next player, if it was their own turn)
  const heir = s.active && s.active !== pid && inGame(s.active) ? s.active : nextSeat(pid);
  if (s.monarch === pid) {
    if (s.monarch !== heir) queueEvent({ type: 'becameMonarch', pid: heir });
    s.monarch = heir;
    log(heir, `${heir === 'p' ? 'You become' : s.players[heir].name + ' becomes'} the monarch.`);
  }
  if (s.initiative === pid) {
    // the new holder takes the initiative properly (and ventures into the Undercity)
    s.initiative = null;
    queueEvent({ type: 'takeInitiative', pid: heir });
  }
  s.delayed = (s.delayed || []).filter((d) => d.pid !== pid && d.controller !== pid);
  s.pool[pid] = [];
}

// Untap step: stun counters and "doesn't untap" effects
export function untapAll(pid) {
  const untappedNow = [];
  // Endbringer, Seedborn Muse-style: "Untap ~ during each other player's untap step."
  // Seedborn Muse ("Untap all permanents you control …"), Unwinding Clock ("Untap all artifacts you control …"): the whole group
  const groupUntap = new Set();
  for (const src of seats().filter((k) => k !== pid).flatMap((k) => cardsIn(k, 'battlefield'))) {
    if (src.phasedOut || abilitiesGone(src)) continue;
    const gm = oracle(src).replace(/and\/or/g, 'and').match(/Untap all ([a-z ]+?) you control during each other player's untap step/i);
    if (!gm) continue;
    // Murkfiend Liege: "all green and/or blue creatures"
    { const cg = gm[1].toLowerCase().match(/^(white|blue|black|red|green) and (white|blue|black|red|green) creatures$/); if (cg) { for (const c of cardsIn(src.controller, 'battlefield')) if (isCreature(c) && [cg[1], cg[2]].some((w) => colorsOf(c).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[w]))) groupUntap.add(c.iid); continue; } }
    const kinds = gm[1].toLowerCase().replace(/s$/, '').split(/ and | or |, /).map((w) => w.trim().replace(/s$/, ''));
    for (const c of cardsIn(src.controller, 'battlefield')) {
      if (kinds.some((k) => k === 'permanent' || (k === 'creature' ? isCreature(c) : isType(c, k[0].toUpperCase() + k.slice(1))))) groupUntap.add(c.iid);
    }
  }
  for (const c of seats().filter((k) => k !== pid).flatMap((k) => cardsIn(k, 'battlefield'))) {
    if (!c.tapped || c.phasedOut) continue;
    if (!groupUntap.has(c.iid) && !/Untap (?:~|this [a-z]+) during each other player's untap step/i.test(oracle(c).split(DB[c.def].name).join('~'))) continue;
    if ((c.counters || {}).stun) {
      c.counters.stun--;
      if (!c.counters.stun) delete c.counters.stun;
      continue;
    }
    c.tapped = false;
    untappedNow.push(c.iid);
  }
  for (const c of cardsIn(pid, 'battlefield')) {
    c.sick = false;
    if (!c.tapped) continue;
    if ((c.counters || {}).stun) {
      if (stunKept(c)) continue; // Fear of Sleep Paralysis
      c.counters.stun--;
      if (!c.counters.stun) delete c.counters.stun;
      continue;
    }
    if (c.noUntapUntil && c.noUntapUntil > G.s.turn) continue;
    if (c.cantUntapSrc) continue;
    if (staysTapped(c)) continue; // Meekstone, Back to Basics, Intruder Alarm
    if (G.s.keepTapped && G.s.keepTapped.turn === G.s.turn && G.s.keepTapped.ids.includes(c.iid)) continue; // Winter Orb: chosen in game.js
    if (c.cantUntapStep && G.s.step === 'untap') continue; // Somnophore // Spider-Woman: bindTo clears it when she leaves
    if (c.noUntapWhileTapped && G.s.cards[c.noUntapWhileTapped] && G.s.cards[c.noUntapWhileTapped].zone === 'battlefield' && G.s.cards[c.noUntapWhileTapped].tapped) continue; // Rust Tick, Deserter's Quarters
    if (c.noUntapWhile && G.s.cards[c.noUntapWhile] && G.s.cards[c.noUntapWhile].zone === 'battlefield' && (!c.noUntapWhileCtl || G.s.cards[c.noUntapWhile].controller === c.noUntapWhileCtl)) continue; // Origin of Iron Man, Merchant Raiders
    if (c.pacifiedBy && /doesn't untap/i.test(oracle(card(c.pacifiedBy) || c))) continue;
    if (c.tapped && Object.values(G.s.cards).some((x) => x.zone === 'battlefield' && x.attachedTo === c.iid && /If this creature would untap during your untap step, remove a \+1\/\+1 counter from it instead\. If you do, untap it/.test((DB[x.def].faces[0] || {}).oracle || ''))) { if (!((c.counters || {})['+1/+1'] > 0)) continue; c.counters['+1/+1']--; if (!c.counters['+1/+1']) delete c.counters['+1/+1']; } // Bewitching Leechcraft
    if ((c.counters || {}).wind && seats().some((p) => cardsIn(p, 'battlefield').some((x) => !x.phasedOut && /If a permanent with a wind counter on it would untap during its controller's untap step, remove all wind counters from it instead/.test(oracle(x))))) { delete c.counters.wind; continue; } // Freyalise's Winds
    c.tapped = false;
    untappedNow.push(c.iid);
  }
  // Mesmeric Orb: "Whenever a permanent becomes untapped, …"
  for (const i of untappedNow) if (card(i)) card(i).wasT = false; // (told here, not again by stateBased)
  if (untappedNow.length) queueEvent({ type: 'untapped', ids: untappedNow, pid, untapStep: G.s.step === 'untap' && G.s.active === pid });
}

// "becomes a copy of it until end of turn": put the original card back
export function endCopy(c) {
  if (!c.origDef) return;
  c.def = c.origDef;
  c.face = c.origFace || 0;
  delete c.origDef;
  delete c.origFace;
  delete c.copyUntil;
  delete c.nameOverride;
  delete c.addTypes;
  if (c.copyNotLegendary) { delete c.notLegendary; delete c.copyNotLegendary; } // Shuri
}
export function cleanupDamage() {
  const s = G.s;
  for (const c of Object.values(s.cards)) {
    c.damage = 0;
    c.deathtouched = false;
    c.attacking = false;
    c.blocking = false;
    if (c.copyUntil === 'eot' || (typeof c.copyUntil === 'number' && c.copyUntil <= G.s.turn + 1)) endCopy(c);
    if (c.ntTurn && c.ntTurn > s.turn) continue; // "until your next turn" effects last through the opponent's turn
    delete c.ntTurn;
    c.eot = null;
    c.eotGrants = null;
    if (c.animated && c.animated.until === 'eot') delete c.animated;
    if (c.animated && typeof c.animated.until === 'number' && c.animated.until <= G.s.turn + 1) delete c.animated; // "until your next turn" (Karn, Wrenn)
    if (c.lostAbilities === 'eot') delete c.lostAbilities;
    else if (c.lostAbilities) c.lostEotN = 0; // this turn's granted abilities are gone; next turn's start fresh
    if (c.switchPT === 'eot') delete c.switchPT;
    if (c.layerFx) c.layerFx = c.layerFx.filter((e) => e.until !== 'eot' && !(typeof e.until === 'number' && e.until <= G.s.turn + 1));
    delete c.eotText;
    if (c.setPTUntil === 'eot') {
      delete c.setPT;
      delete c.setPTUntil;
    }
  }
}

// ------------------------------------------------------------ destroy / sacrifice
// Destroy respects indestructible, regeneration shields, shield counters and umbra armor.
export function destroy(iid, opts = {}) {
  const c = card(iid);
  if (!c || c.zone !== 'battlefield') return false;
  if (hasKw(c, 'indestructible') && !opts.ignoreIndestructible) { if (farewell.on && !farewell.how) because('indestructible', () => sayFarewell(c, '', c.controller)); return false; }
  if ((c.counters || {}).shield) {
    c.counters.shield--;
    if (!c.counters.shield) delete c.counters.shield;
    log(c.controller, `${nameTag(c)} loses a shield counter instead of being destroyed.`);
    return false;
  }
  { const di = destroyInstead(c); // Mossbridge Troll, Harmonious Emergence
    if (di && di.regen && !opts.noRegen) c.regen = (c.regen || 0) + 1;
    if (di && di.aura) { log(c.controller, `${nameTag(di.aura)} is sacrificed instead of ${nameTag(c)} being destroyed.`); sacrifice(di.aura.iid); c.eotGrants = [...(c.eotGrants || []), 'indestructible']; return false; } }
  if (c.regen > 0 && !opts.noRegen) {
    c.regen--; c.regenTurn = G.s.turn; if (c.onRegen) { if (c.onRegen.kind) addCounters(c, c.onRegen.kind, 1); else draw(opp(c.controller), 1, true); delete c.onRegen; }
    if (c.regenSteal && c.regenSteal.turn === G.s.turn && c.regenSteal.pid !== c.controller) { const np = c.regenSteal.pid; delete c.regenSteal; queueMicrotask(() => { if (c.zone === 'battlefield') { move(c.iid, 'battlefield', { controller: np }); c.controller = np; c.sick = true; log(np, `${nameTag(c)} changes sides.`); } }); } // Debt of Loyalty
    c.tapped = true;
    c.damage = 0;
    c.deathtouched = false;
    if (G.s.combat) dropFromCombat(iid);
    log(c.controller, `${nameTag(c)} regenerates.`);
    return false;
  }
  const mystic = cardsIn(c.controller, 'battlefield').some((a) => !a.phasedOut && !abilitiesGone(a) && /(?:^|\n)Auras attached to permanents you control have umbra armor/i.test(oracle(a))); // Umbra Mystic
  const umbra = Object.values(G.s.cards).find((a) => a.zone === 'battlefield' && a.attachedTo === iid && (/(?:^|\n|, )(?:Umbra|Totem) armor\b/i.test(oracle(a)) || (mystic && hasSubtype(a, 'Aura'))));
  if (umbra) {
    c.damage = 0;
    c.deathtouched = false;
    log(c.controller, `${nameTag(umbra)} is destroyed instead of ${nameTag(c)}.`);
    move(umbra.iid, 'graveyard');
    return false;
  }
  const was = { controller: c.controller, creature: isCreature(c), def: c.def };
  because('destroy', () => move(iid, 'graveyard'));
  // Karmic Justice: "Whenever a spell or ability an opponent controls destroys a noncreature permanent you control"
  if (G.s.effectCtl) queueEvent({ type: 'destroyed', iid, controller: was.controller, by: G.s.effectCtl, noncreature: !was.creature, def: was.def });
  return true;
}

export function sacrifice(iid) {
  const c = card(iid);
  if (!c || c.zone !== 'battlefield') return false;
  // Stilt-Man: 'It gains "This permanent can't be sacrificed" until the end of your next turn.'; Hithlain Rope: "~ can't be sacrificed."
  if ((c.cantSacUntil && G.s.turn <= c.cantSacUntil) || new RegExp(`(?:^|\\n)(?:${(DB[c.def].name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|This (?:permanent|artifact|creature)) can't be sacrificed`, 'i').test(oracle(c))) {
    log(c.controller, `${cardName(c)} can't be sacrificed.`);
    return false;
  }
  {
    const no = sacBan(c) || (treasureKept(c) && c) || (c.token && tokenKept(c)) || forcedBan('sacrifice', c.controller, G.s.effectCtl); // Assault Suit, Garland; Sigarda, Host of Herons
    if (no) { log(c.controller, `${nameTag(c)} isn't sacrificed (${cardName(no)}).`); return false; }
  }
  queueEvent({ type: 'sacrificed', iid, def: c.def, controller: c.controller, token: c.token, types: typeLine(c) });
  if (G.s.ts && G.s.ts[c.controller]) (G.s.ts[c.controller].sacTypes = G.s.ts[c.controller].sacTypes || []).push(typeLine(c));
  G.s.sacDefs = G.s.sacDefs && G.s.sacDefs.turn === G.s.turn ? G.s.sacDefs : { turn: G.s.turn }; (G.s.sacDefs[c.controller] = G.s.sacDefs[c.controller] || []).push(c.def);
  if (G.s.ts && G.s.ts[c.controller]) G.s.ts[c.controller].sacrificed = (G.s.ts[c.controller].sacrificed || 0) + 1;
  if (G.s.ts && G.s.ts[c.controller] && !c.token) G.s.ts[c.controller].ntSac = true; // Evendo Brushrazer
  because('sacrifice', () => move(iid, 'graveyard'));
  return true;
}

// State-based actions
// "Players can't get counters" (Solemnity), "You can't get poison counters" (Melira): whatever was just given is taken back
function playerCounterGuard(s) {
  for (const p of seats()) {
    const pl = s.players[p];
    if (!pl || pl.lost) continue;
    const now = { poison: pl.poison || 0, ...(pl.counters || {}) }, was = pl.ctrSeen || {};
    for (const [k, v] of Object.entries(now)) {
      if (!(v > (was[k] || 0)) || !playerCounterBan(p, k)) continue;
      if (k === 'poison') pl.poison = was[k] || 0; else pl.counters[k] = was[k] || 0;
      log(p, `${p === 'p' ? "You can't" : `${seatName(p)} can't`} get ${k} counters.`);
    }
    pl.ctrSeen = { poison: pl.poison || 0, ...(pl.counters || {}) };
  }
}
// does this card's printed text have it anywhere? (looked up once per card)
function defSays(d, key, re) {
  const t = d._says && d._says.o === d.faces ? d._says : (d._says = { o: d.faces });
  return t[key] ?? (t[key] = (d.faces || []).some((f) => re.test(f.oracle || '')));
}
export function stateBased() {
  if (G.s && G.s.delayNow) G.s.delayNow = false;
  const s = G.s;
  // "When this card becomes plotted, …" (Aloe Alchemist, Longhorn Sharpshooter)
  for (const p of seats()) for (const c of cardsIn(p, 'exile')) if (c.plotted && !c.plotSaid) { c.plotSaid = true; queueEvent({ type: 'plotted', iid: c.iid, controller: c.owner, pid: c.owner }); }
  // a change that lasts for as long as its source stays (Tide Shaper)
  for (const p of seats()) for (const c of cardsIn(p, 'battlefield')) if ((c.layerFx || []).some((e) => /^with:/.test(e.until))) { const keep = c.layerFx.filter((e) => !/^with:/.test(e.until) || (s.cards[e.until.slice(5)] || {}).zone === 'battlefield'); if (keep.length < c.layerFx.length) { c.layerFx = keep; s.bfv = (s.bfv || 0) + 1; } }
  // a creature that's a copy only while an Equipment is on it (Blade of Shared Souls, Assimilation Aegis)
  for (const p of seats()) for (const c of cardsIn(p, 'battlefield')) if (c.copyWorn && !(s.cards[c.copyWorn] && s.cards[c.copyWorn].zone === 'battlefield' && s.cards[c.copyWorn].attachedTo === c.iid)) { delete c.copyWorn; endCopy(c); s.bfv = (s.bfv || 0) + 1; }
  // Volrath's Shapeshifter: "As long as the top card of your graveyard is a creature card, this creature has the full text of that card and has the text "{2}: Discard a card.""
  if (s.players) for (const p of seats()) for (const c of cardsIn(p, 'battlefield')) {
    const own = c.shifter || c.def;
    if (c.faceDown || !DB[own] || !defSays(DB[own], 'shifter', /has the full text of that card and has the text/)) continue;
    const g = s.players[c.controller].zones.graveyard, top = s.cards[g[g.length - 1]], want = top && !top.token && /\bCreature\b/.test((DB[top.def].faces[0] || {}).typeLine || '') ? top.def : own;
    if (c.def === want) continue;
    c.shifter = own; c.origDef = own; c.origFace = 0; c.def = want; c.face = 0; c.extraText = want === own ? '' : '{2}: Discard a card.'; s.bfv = (s.bfv || 0) + 1;
    if (want === own) { delete c.origDef; delete c.origFace; delete c.shifter; }
    log(c.controller, want === own ? `${nameTag(c)} is itself again.` : `Volrath's Shapeshifter has the full text of ${DB[want].name}.`);
  }
  // Call to Arms: sacrificed when the chosen color isn't the most common one (or is tied)
  for (const p of seats()) for (const c of cardsIn(p, 'battlefield')) if (c.chosenColor && c.chosenPlayer && /When the chosen color isn't the most common color among nontoken permanents/.test((DB[c.def].faces[0] || {}).oracle || '') && s.players[c.chosenPlayer]) {
    const n = (k) => cardsIn(c.chosenPlayer, 'battlefield').filter((x) => !x.token && colorsOf(x).includes(k)).length, me = n(c.chosenColor);
    if (!me || ['W', 'U', 'B', 'R', 'G'].some((k) => k !== c.chosenColor && n(k) >= me)) { log(p, `${nameTag(c)} is sacrificed: its color isn't the most common.`); sacrifice(c.iid); }
  }
  // something untapped it outside the untap step: "Whenever ~ becomes untapped" (Pain Seer, Mesmeric Orb)
  { const up = {};
    for (const p of seats()) for (const c of cardsIn(p, 'battlefield')) {
      if (c.wasT && !c.tapped && !c.phasedOut) (up[p] = up[p] || []).push(c.iid);
      if (c.wasT || c.tapped) c.wasT = !!c.tapped;
      if (c.protector && s.players[c.protector] && s.players[c.protector].lost && opponents(c.controller).length) c.protector = opponents(c.controller).find((o) => !s.players[o].lost) || c.protector; // a Siege whose protector left the game
    }
    for (const p of Object.keys(up)) queueEvent({ type: 'untapped', ids: up[p], pid: p }); }
  playerCounterGuard(s);
  if (s.hasBound) sweepBound(s);
  // Zygon Infiltrator: "becomes a copy of that creature for as long as that creature remains tapped"
  for (const c of Object.values(s.cards)) {
    if (!c.copyWhileTapped || c.zone !== 'battlefield') continue;
    const t = s.cards[c.copyWhileTapped];
    if (!t || t.zone !== 'battlefield' || !t.tapped) { endCopy(c); delete c.copyWhileTapped; }
  }
  // Storied: "If you control three or more artifacts, legendaries, and/or Sagas, you have an enduring story for the rest of the game."
  for (const pid of Object.keys(s.players)) {
    const P = s.players[pid];
    if (!P || P.enduringStory || !P.zones) continue;
    const perms = P.zones.battlefield.map((i) => s.cards[i]).filter((c) => c && !c.phasedOut);
    if (!perms.some((c) => !c.faceDown && /(?:^|\n)Storied\b/.test(DB[c.def].faces[c.face || 0].oracle || ''))) continue;
    const n = perms.filter((c) => { const tl = DB[c.def].faces[c.face || 0].typeLine || DB[c.def].typeLine || ''; return /\b(?:Artifact|Legendary|Saga)\b/.test(tl); }).length;
    if (n >= 3) { P.enduringStory = true; log(pid, `${pid === 'p' ? 'You have' : seatName(pid) + ' has'} an enduring story.`); }
  }
  // rule 704.5q: +1/+1 and -1/-1 counters on the same permanent cancel out, however they got there
  // (wither/infect damage, counters added by hand, delayed returns…)
  for (const c of Object.values(s.cards)) {
    const cs = c.counters;
    if (!cs || !(cs['+1/+1'] > 0) || !(cs['-1/-1'] > 0)) continue;
    const k = Math.min(cs['+1/+1'], cs['-1/-1']);
    cs['+1/+1'] -= k;
    cs['-1/-1'] -= k;
    if (!cs['+1/+1']) delete cs['+1/+1'];
    if (!cs['-1/-1']) delete cs['-1/-1'];
  }
  // Dandân, Covetous Dragon, Phylactery Lich: "When you control no Islands, sacrifice this creature." (checked as the state arises)
  for (const c of Object.values(s.cards)) {
    if (c.zone !== 'battlefield' || c.phasedOut || c.asPending) continue;
    const d = DB[c.def];
    if (!d || !defSays(d, 'controlNo', /When you control no /)) continue;
    if (abilitiesGone(c)) continue;
    const m = oracle(c).match(/(?:^|\n)When you control no ([^,]+), sacrifice (?:~|this [a-z]+|[A-Z][^.]*)\./);
    if (!m) continue;
    const what = m[1].toLowerCase();
    const mine = s.players[c.controller].zones.battlefield.map((i) => s.cards[i]).filter((x) => x && !x.phasedOut);
    const has = /^other creatures$/.test(what) ? mine.some((x) => x.iid !== c.iid && isCreature(x))
      : /^permanents with (\w+) counters on them$/.test(what) ? mine.some((x) => ((x.counters || {})[what.split(' ')[2]] || 0) > 0)
      : /^snow lands$/.test(what) ? mine.some((x) => isLand(x) && /\bSnow\b/.test(typeLine(x)))
      : /^(lands|artifacts|enchantments|creatures)$/.test(what) ? mine.some((x) => isType(x, what[0].toUpperCase() + what.slice(1, -1)))
      : /^[a-z]+s$/.test(what) ? mine.some((x) => hasSubtype(x, what[0].toUpperCase() + what.slice(1, -1)))
      : true;
    if (!has) { log(c.controller, `${nameTag(c)} is sacrificed (${c.controller === 'p' ? 'you control' : 'its controller controls'} no ${what}).`); sacrifice(c.iid); }
  }
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    // Thancred Waters: indestructible for as long as you control Thancred
    for (const c of Object.values(s.cards)) {
      if (c.zone !== 'battlefield' || !c.indestructibleFrom) continue;
      const src = s.cards[c.indestructibleFrom];
      if (!src || src.zone !== 'battlefield' || src.controller !== c.controller) {
        const i = (c.grants || []).indexOf('indestructible');
        if (i >= 0) c.grants.splice(i, 1);
        delete c.indestructibleFrom;
      }
    }
    // "gain control of target creature for as long as ~ remains on the battlefield" (The Akroan War, Old Man of the Sea…)
    for (const c of Object.values(s.cards)) {
      if (c.zone !== 'battlefield' || !c.controlWhile) continue;
      const src = s.cards[c.controlWhile.src];
      const gone = !src || src.zone !== 'battlefield' || (c.controlWhile.youControl && src.controller !== c.controlWhile.by) || (c.controlWhile.counter && !((c.counters || {})[c.controlWhile.counter] > 0)) || (c.controlWhile.attached && src.attachedTo !== c.iid) || (c.controlWhile.tapped && !src.tapped);
      if (gone) {
        const back = c.controlWhile.prev;
        // Opportunistic Dragon: the stolen permanent gets its abilities back and can fight again
        if (c.controlWhile.strip) {
          delete c.lostAbilities;
          if (c.pacifiedBy === c.controlWhile.src) c.pacifiedBy = null;
        }
        delete c.controlWhile;
        if (back && back !== c.controller) {
          move(c.iid, 'battlefield', { controller: back });
          c.zone = 'battlefield';
          log(back, `${nameTag(c)} returns to ${seatPoss(back)} control.`);
          changed = true;
        }
      }
    }
    // auras fall off when what they enchant leaves; equipment just unattaches
    for (const a of Object.values(s.cards)) {
      // an Aura that never found anything to enchant (it gets until the turn is over: one that's just entering is still being attached)
      if (a.zone === 'battlefield' && !a.attachedTo && !a.enchantedPlayer && !a.attachedPlayer && !a.phasedOut && !a.faceDown && (a.layerFx || /\bAura\b/.test(DB[a.def].typeLine || '')) && /\bAura\b/.test(typeLine(a)) && !/Creature/.test(typeLine(a))) {
        if (a.looseTurn === undefined) a.looseTurn = s.turn;
        else if (a.looseTurn !== s.turn) { delete a.looseTurn; log(a.controller, `${nameTag(a)} goes to the graveyard (nothing to enchant).`); move(a.iid, 'graveyard'); changed = true; continue; }
      } else if (a.looseTurn !== undefined) delete a.looseTurn;
      if (a.zone === 'battlefield' && a.attachedTo && (!s.cards[a.attachedTo] || s.cards[a.attachedTo].zone !== 'battlefield' || s.cards[a.attachedTo].phasedOut)) {
        if (s.cards[a.attachedTo] && s.cards[a.attachedTo].phasedOut) continue;
        a.attachedTo = null;
        if (a.bestowed) {
          // bestow: when what it enchants leaves, it stops being an Aura and stays as a creature
          delete a.bestowed;
          log(a.controller, `${nameTag(a)} is no longer attached and becomes a creature.`);
          changed = true;
          continue;
        }
        if (/\bAura\b/.test(typeLine(a))) {
          log(a.controller, `${nameTag(a)} goes to the graveyard (nothing to enchant).`);
          move(a.iid, 'graveyard');
          changed = true;
        }
      }
    }
    for (const c of Object.values(s.cards)) {
      if (c.zone !== 'battlefield') continue;
      if (c.pacifiedBy && (!s.cards[c.pacifiedBy] || s.cards[c.pacifiedBy].zone !== 'battlefield')) c.pacifiedBy = null;
      if (c.auraBuffs)
        for (const k of Object.keys(c.auraBuffs))
          if (!s.cards[k] || s.cards[k].zone !== 'battlefield' || s.cards[k].attachedTo !== c.iid) { delete c.auraBuffs[k]; if (c.attachedTo) queueEvent({ type: 'rewear' }); }
      // layered effects from an Aura that's gone (Frogify, Darksteel Mutation…)
      if (c.layerFx && c.layerFx.some((e) => /^(?:aura|atype):/.test(String(e.until)))) {
        const keep = c.layerFx.filter((e) => {
          if (!/^(?:aura|atype):/.test(String(e.until))) return true;
          const k = String(e.until).replace(/^(?:aura|atype):/, '');
          return s.cards[k] && s.cards[k].zone === 'battlefield' && s.cards[k].attachedTo === c.iid;
        });
        if (keep.length !== c.layerFx.length) c.layerFx = keep;
      }
      // Tishana's Tidebinder: only while the creature that did it is still here
      if (String(c.lostAbilities || '').startsWith('src:')) {
        const k = c.lostAbilities.slice(4);
        if (!s.cards[k] || s.cards[k].zone !== 'battlefield') delete c.lostAbilities;
      }
      // the Aura that took its abilities / set its type is gone
      if (String(c.lostAbilities || '').startsWith('aura:')) {
        const k = c.lostAbilities.slice(5);
        if (!s.cards[k] || s.cards[k].zone !== 'battlefield' || s.cards[k].attachedTo !== c.iid) {
          delete c.lostAbilities;
          if (c.auraType && c.auraType.src === k) {
            delete c.auraType;
            delete c.setPT;
          }
        }
      }
    }
    legendRule();
    const died = [];
    withReadCache(() => { for (const pid of seats()) {
      for (const c of cardsIn(pid, 'battlefield')) {
        // a clone that was just put onto the battlefield by an effect hasn't chosen what to copy yet (that happens as its
        // enters event is handled): it isn't a 0/0 Clone in the meantime (Temporal Tribulation returning Colossal Clone Master)
        if ((c.clonePending && !c.copyDone && !c.origDef) || c.asPending) continue;
        if (isCreature(c) && toughness(c) <= 0) died.push({ c, zero: true });
        else if (isCreature(c) && isDead(c)) died.push({ c });
        else if (isType(c, 'Planeswalker') && !isCreature(c) && (c.counters.loyalty || 0) <= 0 && c.enteredTurn !== undefined
          && !s.players[c.controller].zones.battlefield.some((i) => s.cards[i] && !s.cards[i].phasedOut && /Planeswalkers you control aren't put into their owners' graveyards for having 0 loyalty/i.test(oracle(s.cards[i])))) died.push({ c, zero: true, pw: true });
        else if (isType(c, 'Battle') && (c.counters.defense || 0) <= 0 && c.counters.defense !== undefined) died.push({ c, battle: true });
      }
    } });
    for (const { c, zero, pw, battle } of died) {
      if (!card(c.iid) || c.zone !== 'battlefield') continue;
      const name = nameTag(c);
      if (battle) {
        queueEvent({ type: 'battleDefeated', iid: c.iid, controller: c.controller, def: c.def });
        log(c.controller, `${name} is defeated.`);
        move(c.iid, 'exile');
        changed = true;
        continue;
      }
      if (zero) {
        because(pw ? 'loyalty' : 'shrink', () => move(c.iid, 'graveyard'));
        log(c.controller, `${name} ${pw ? 'runs out of loyalty' : 'dies'}.`);
        changed = true;
      } else if (because(c.deathtouched && (c.damage || 0) < toughness(c) ? 'deathtouch' : 'damage', () => destroy(c.iid))) {
        const gone = card(c.iid);
        log(c.controller, `${name} ${gone && gone.zone === 'exile' ? 'is exiled instead of dying' : 'dies'}${c.isCommander ? ' (to the command zone)' : ''}.`);
        changed = true;
      }
    }
    // the city's blessing
    for (const pid of seats()) {
      const pl = s.players[pid];
      if (!pl.cityBlessing && cardsIn(pid, 'battlefield').length >= 10 && cardsIn(pid, 'battlefield').some((c) => /\bAscend\b/.test(oracle(c)))) {
        pl.cityBlessing = true;
        log(pid, `${pid === 'p' ? 'You get' : 'The AI gets'} the city's blessing.`);
      }
    }
    for (const pid of seats()) checkLoss(pid);
    if (!changed) break;
  }
}

// ------------------------------------------------------------ legend rule
// The Ring tempts you: how far along its abilities your Ring-bearer is (0 if this creature isn't your Ring-bearer)
export function ringLevel(c) {
  if (!c || !c.ringBearer || c.zone !== 'battlefield' || !G.s) return 0;
  const pl = G.s.players[c.controller];
  return pl && pl.ringBearer === c.iid ? Math.min(4, pl.ring || 0) : 0;
}
export const RING_TEXT = [
  'Your Ring-bearer is legendary and can\'t be blocked by creatures with greater power.',
  'Whenever your Ring-bearer attacks, draw a card, then discard a card.',
  'Whenever your Ring-bearer becomes blocked by a creature, that creature\'s controller sacrifices it at end of combat.',
  'Whenever your Ring-bearer deals combat damage to a player, each opponent loses 3 life.',
];

export function isLegendary(c) {
  if (ringLevel(c) >= 1) return true;
  if (c.notLegendary || c.faceDown) return false;
  return /\bLegendary\b/.test(typeLine(c).split('—')[0]);
}
const oracleOf = (c) => oracle(c);

export function legendViolations() {
  const out = [];
  for (const pid of seats()) {
    if (G.s.legendRuleOff && G.s.legendRuleOff[pid] === G.s.turn) continue; // Hall of Echoes: "this turn"
    const groups = {};
    for (const c of cardsIn(pid, 'battlefield')) {
      if (!isLegendary(c) || legendExempt(c)) continue;
      const nm = cardName(c);
      (groups[nm] = groups[nm] || []).push(c);
    }
    for (const [nm, cs] of Object.entries(groups)) {
      if (cs.length < 2) continue;
      if (cs.length === 2 && cs.some((c) => /exactly two permanents named[^.]*legend rule["”] doesn['’]t apply/i.test(oracleOf(c)))) continue;
      out.push({ controller: pid, name: nm, ids: cs.map((c) => c.iid) });
    }
  }
  return out;
}

const legendAsked = new Set();
function legendRule() {
  for (const v of legendViolations()) {
    if (isAI(v.controller)) {
      const cs = v.ids.map((i) => G.s.cards[i]);
      const score = (c) => Object.values(c.counters || {}).reduce((a, b) => a + b, 0) * 2 +
        Object.values(G.s.cards).filter((o) => o.attachedTo === c.iid).length * 3 + v.ids.indexOf(c.iid) * 0.1 +
        (c.token ? 0 : 1.5) + (c.isCommander ? 10 : 0); // keep the real card (a commander above all) over a token copy
      cs.sort((a, b) => score(b) - score(a));
      for (const c of cs.slice(1)) {
        log(v.controller, `Legend rule: ${seatName(v.controller)} keeps one ${nameTag(c)} and puts the other into the graveyard.`);
        move(c.iid, 'graveyard');
      }
    } else {
      const key = v.ids.slice().sort().join(',');
      if (legendAsked.has(key)) continue;
      legendAsked.add(key);
      if (G.settings.arenaMode) queueEvent({ type: 'legendRule', controller: 'p', ids: v.ids, name: v.name });
      else log('p', `Legend rule: you control ${v.ids.length} copies of ${esc(v.name)} — keep one and put the rest into the graveyard.`);
    }
  }
}

// Put a card onto the battlefield, choosing a free spot for the player's side.
const s_life = (p) => G.s.players[p].life;
export function toBattlefield(iid, pid, opts = {}) {
  if (G.s) G.s.lastEntered = iid; // "That creature is a black Zombie…" after a reanimation
  const c = card(iid);
  // Xantcha, Pendant of Prosperity, Captive Audience: "enters under the control of an opponent of your choice"
  if (c && !opts.faceDown && !c.faceDown && DB[c.def] && /\benters under the control of an opponent of your choice\./.test((DB[c.def].faces[c.face || 0] || {}).oracle || '')) {
    const foes = opponents(pid).filter(inGame);
    if (foes.length) pid = foes.includes(opts.giveTo) ? opts.giveTo : [...foes].sort((a, b) => s_life(b) - s_life(a))[0];
  }
  const pos = pid === 'p' && (opts.x === undefined || opts.x === null) ? freeSpot(c) : {};
  const r = move(iid, 'battlefield', { controller: pid, ...pos, ...opts });
  // Rite of Harmony: "Whenever a creature or enchantment you control enters this turn, draw a card."
  const e = card(iid);
  if (e && e.zone === 'battlefield' && G.s.combat && G.s.active === pid && !e.attacking && enterAttacking(pid, e)) { e.tapped = true; e.attacking = true; G.s.combat.attackers.push(iid); joinAttack(iid); } // Kira Nerys
  if (e && e.zone === 'battlefield' && (G.s.riteHarmony || []).length) for (const x of G.s.riteHarmony) if (x.turn === G.s.turn && x.pid === e.controller && (isCreature(e) || /Enchantment/.test(DB[e.def].typeLine || ''))) draw(e.controller, 1);
  return r;
}

export const CARD_W = 88;
export const CARD_H = 123;

export function freeSpot(c) {
  const land = c && isLand(c) && !isCreature(c);
  const taken = allOnField('p').filter((o) => o.iid !== c.iid && o.x !== null);
  const W = (typeof window !== 'undefined' && window.__fieldWidth) || 900;
  const H = (typeof window !== 'undefined' && window.__fieldHeight) || 360;
  const stepX = CARD_W + 10;
  const rows = land
    ? [Math.max(8, H - CARD_H - 10), Math.max(8, H - CARD_H * 2 - 22)]
    : [10, 10 + CARD_H + 12, 10 + (CARD_H + 12) * 2];
  for (const y of rows) {
    for (let x = 22; x + CARD_W <= W - 22; x += stepX) {
      const hit = taken.some((o) => Math.abs(o.x - x) < CARD_W * 0.6 && Math.abs(o.y - y) < CARD_H * 0.6);
      if (!hit) return { x, y };
    }
  }
  return { x: 22 + Math.random() * Math.max(0, W - CARD_W - 44), y: 10 + Math.random() * 40 };
}

export function commanderTax(pid, iid) {
  return (G.s.players[pid].tax[iid] || 0) * 2;
}

// Tokens, doubled by Parallel Lives / Doubling Season style effects.
// Treasure, Clue, Food… made by different cards are the same token: use one definition for each,
// so they stack together and count the same (keeping the real token art when we have it).
const tokenCanon = {};
function canonicalToken(defId) {
  const d = DB[defId];
  if (!d) return defId;
  const name = d.name;
  if (!ARTIFACT_TOKENS[name] || !/Token/i.test(d.typeLine || '') || /Creature/.test(d.typeLine || '')) return defId;
  const cur = tokenCanon[name] && DB[tokenCanon[name]] ? tokenCanon[name] : null;
  const hasImg = (x) => !!(DB[x] && DB[x].faces[0] && DB[x].faces[0].img);
  if (!cur || (!hasImg(cur) && hasImg(defId))) {
    tokenCanon[name] = defId;
    // tokens already out switch to the one with art, so they all stack
    if (cur && G.s) for (const c of Object.values(G.s.cards)) if (c.token && c.def === cur) c.def = defId;
  }
  return tokenCanon[name];
}

export const TOKEN_CAP = 1000;
// remembers what this spell or ability has made ("those tokens", Martial Coup's "all other creatures")
export function createToken(...a) {
  const made = createTokenRaw(...a), e = G.curEnv;
  if (e && e.src && e.src.iid && Array.isArray(made)) for (const t of made) { const x = card((t && t.iid) || t); if (x && x.madeBy === undefined) x.madeBy = e.src.iid; } // "tokens created with this creature"
  if (e && Array.isArray(made) && made.length) e.newTokens = [...(e.newTokens || []), ...made.map((t) => (t && t.iid) || t)];
  return made;
}
function createTokenRaw(defId, pid, n = 1, opts = {}) {
  defId = canonicalToken(defId);
  // Crafty Cutpurse: "each token that would be created under an opponent's control this turn is created under your control instead"
  if (G.s && G.s.cutpurse) { const th = Object.entries(G.s.cutpurse).find(([k, t]) => t === G.s.turn && k !== pid && opponents(pid).includes(k)); if (th) pid = th[0]; }
  // the player's own choice for this effect (Jinnie Fay's Cats or Dogs, Mirrormind Crown's copies)
  if (G.s && G.s.tokenPick && G.s.tokenPick.pid === pid && !opts.noAdd && !opts.noDouble) {
    const tp = G.s.tokenPick;
    defId = tp.def;
    opts = { ...opts, extra: { ...(tp.extra || {}) }, face: tp.face };
    if (tp.first) G.s.tokenPick = null;
  }
  if (G.s) G.s.tokenFirst = { ...(G.s.tokenFirst || {}), [pid]: { turn: G.s.turn } };
  // Academy Manufactor: "If you would create a Clue, Food, or Treasure token, instead create one of each." Each Manufactor
  // applies once more to the whole batch (two of them turn one Treasure into three of each).
  let manuExtra = null;
  if (G.s && !opts.noManufactor && DB[defId]) {
    const tl = DB[defId].faces[0].typeLine || DB[defId].typeLine || '';
    const kind = ['Clue', 'Food', 'Treasure'].find((k) => new RegExp(`\\b${k}\\b`).test(tl));
    const mf = kind ? cardsIn(pid, 'battlefield').filter((x) => !x.phasedOut && !abilitiesGone(x) && /If you would create a Clue, Food, or Treasure token, instead create one of each/i.test(oracle(x))).length : 0;
    if (mf) {
      // the replacement makes ordinary Clue, Food and Treasure tokens: a special version (Vraska, Soul of Stone's 1/1
      // Sculpture Treasure creature) becomes a regular Treasure
      const each = n * 3 ** (mf - 1);
      n = each;
      defId = canonicalToken(genericTokenDef(0, 0, kind));
      manuExtra = ['Clue', 'Food', 'Treasure'].filter((k) => k !== kind).map((k) => ({ k, n: each }));
    }
  }
  const made = [];
  let count = n;
  // several identical triggers resolving as one batch (Scute Swarm ×500): make that many times as many
  if (G.s && G.s.tokenMult > 1) count *= G.s.tokenMult;
  // "…plus an additional …" replacements first, then doublers (the order that gives you the most)
  const plan = opts.noDouble ? { defId, times: 1, extra: [], same: 0 } : tokensInstead(defId, pid, n);
  if (opts.noAdd) { plan.extra = []; plan.same = 0; }
  if (plan.defId !== defId) { defId = plan.defId; opts = { ...opts, extra: undefined, face: undefined }; }
  count = (count + plan.same) * plan.times;
  // Kaya, Geist Hunter −2: "Until end of turn, if one or more tokens would be created under your control, twice that many …"
  if (!opts.noDouble && G.s) for (const d of G.s.tokenDoubler || []) if (d.pid === pid && d.turn === G.s.turn) count *= 2;

  // safety valve: Scute Swarm doubling, token loops — stop at TOKEN_CAP tokens per player so the game can't grind to a halt
  const have = G.s ? cardsIn(pid, 'battlefield').filter((c) => c.token).length : 0;
  if (have + count > TOKEN_CAP) {
    const allowed = Math.max(0, TOKEN_CAP - have);
    if (G.s && G.s.tokenCapWarned !== G.s.turn) {
      G.s.tokenCapWarned = G.s.turn;
      log(pid, `Token limit reached: ${seatName(pid)} can have at most ${TOKEN_CAP} tokens, so ${count - allowed} token${count - allowed === 1 ? ' wasn\'t' : "s weren't"} created.`);
    }
    count = allowed;
  }
  for (let k = 0; k < count; k++) {
    const iid = makeCard(defId, pid, null, { token: true, ...(opts.extra || {}) });
    toBattlefield(iid, pid, { tapped: opts.tapped, ...(opts.face ? { face: opts.face } : {}) }); // a copy of a transformed permanent enters back face up (a Saga back face gets its lore counter)
    made.push(iid);
  }
  // the additional tokens come after the ones asked for (callers use the first for "it"/"that token")
  for (const o of plan.extra) createToken(o.def, pid, o.n, { noAdd: true, tapped: false });
  for (const e of manuExtra || []) createToken(genericTokenDef(0, 0, e.k), pid, e.n, { noManufactor: true, tapped: opts.tapped });
  if (made.length) queueEvent({ type: 'tokensCreated', pid, ids: made });
  return made;
}

// Generic tokens used when the real token isn't known.
const ARTIFACT_TOKENS = {
  Treasure: ['Artifact', '{T}, Sacrifice this artifact: Add one mana of any color.'],
  Clue: ['Artifact', '{2}, Sacrifice this artifact: Draw a card.'],
  Food: ['Artifact', '{2}, {T}, Sacrifice this artifact: You gain 3 life.'],
  Blood: ['Artifact', '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.'],
  Map: ['Artifact', '{1}, {T}, Sacrifice this artifact: Target creature you control explores. Activate only as a sorcery.'],
  Powerstone: ['Artifact', "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell."],
  Gold: ['Artifact', 'Sacrifice this artifact: Add one mana of any color.'],
  Junk: ['Artifact', '{T}, Sacrifice this artifact: Exile the top card of your library. You may play that card this turn. Activate only as a sorcery.'],
  Shard: ['Enchantment', '{2}, Sacrifice this enchantment: Scry 1, then draw a card.'],
  Lander: ['Artifact', '{2}, {T}, Sacrifice this artifact: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.'],
  Mutagen: ['Artifact', '{1}, {T}, Sacrifice this artifact: Put a +1/+1 counter on target creature. Activate only as a sorcery.'],
};
const ROLE_TOKENS = {
  Monster: 'Enchant creature\nEnchanted creature gets +1/+1 and has trample.',
  Royal: 'Enchant creature\nEnchanted creature gets +1/+1 and has ward {1}.',
  Sorcerer: 'Enchant creature\nEnchanted creature gets +1/+1 and has "Whenever this creature attacks, scry 1."',
  Virtuous: 'Enchant creature\nEnchanted creature gets +1/+1 for each enchantment you control.',
  Wicked: 'Enchant creature\nEnchanted creature gets +1/+1.\nWhen this Aura is put into a graveyard from the battlefield, each opponent loses 1 life.',
  'Young Hero': 'Enchant creature\nEnchanted creature has "Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it."',
  Cursed: 'Enchant creature\nEnchanted creature has base power and toughness 1/1.',
};
// Named creature tokens whose stats aren't written on the card that makes them
const NAMED_CREATURE_TOKENS = {
  Gingerbrute: { p: 1, t: 1, typeLine: 'Token Artifact Creature — Food Golem', oracle: "Haste\n{1}: This token can't be blocked this turn except by creatures with haste.\n{2}, {T}, Sacrifice this token: You gain 3 life.", keywords: ['haste'] },
};
export function namedTokenDef(label) {
  const n = NAMED_CREATURE_TOKENS[label];
  if (!n) return null;
  const id = `gen-named-${label}`;
  if (!DB[id]) {
    DB[id] = {
      id, name: label, layout: 'token', cmc: 0, manaCost: '', typeLine: n.typeLine, colors: [], ci: [], keywords: n.keywords || [], produced: [], tokens: [], doubleFaced: false, isToken: true,
      faces: [{ name: label, manaCost: '', typeLine: n.typeLine, oracle: n.oracle, power: String(n.p), toughness: String(n.t), img: null, imgLarge: null }],
    };
  }
  return id;
}
export function genericTokenDef(p, t, label, color, extra = {}) {
  const art = ARTIFACT_TOKENS[label];
  const role = ROLE_TOKENS[label.replace(/ Role$/, '')];
  const id = art ? `gen-${label}` : role ? `gen-role-${label}` : `gen-${p}-${t}-${label}-${(extra.keywords || []).join('_')}-${extra.types || ''}${extra.noncreature ? '-nc' : ''}${extra.name ? '-' + extra.name : ''}`.replace(/\s+/g, '_');
  if (!DB[id]) {
    let typeLine;
    let oracleText = '';
    if (art) {
      typeLine = `Token ${art[0]} — ${label}`;
      oracleText = art[1];
    } else if (role) {
      typeLine = `Token Enchantment — Aura Role`;
      oracleText = role;
    } else {
      typeLine = extra.noncreature ? `Token ${extra.types}${extra.noSub ? '' : ` — ${label}`}` : `Token ${extra.types ? extra.types + ' ' : ''}Creature — ${label}`;
      oracleText = (extra.keywords || []).map((k) => k[0].toUpperCase() + k.slice(1)).join(', ');
      if (extra.oracle) oracleText = extra.oracle; // a token with its own ability text (Outlaws' Merriment's Rogue)
    }
    const name = extra.name || (role ? `${label.replace(/ Role$/, '')} Role` : label);
    DB[id] = {
      id, name, layout: 'token', cmc: 0, manaCost: '', typeLine,
      colors: color ? [].concat(color) : [], ci: [], keywords: (extra.keywords || []).map((k) => k.toLowerCase()),
      produced: label === 'Treasure' || label === 'Gold' ? ['W', 'U', 'B', 'R', 'G'] : label === 'Powerstone' ? ['C'] : [],
      tokens: [], doubleFaced: false, isToken: true,
      faces: [{ name, manaCost: '', typeLine, oracle: oracleText, power: art || role || extra.noncreature ? undefined : String(p), toughness: art || role || extra.noncreature ? undefined : String(t), img: null, imgLarge: null }],
    };
  }
  return id;
}

// Inkshield: "For each 1 damage prevented this way, create a 2/1 white and black Inkling creature token with flying."
export function inkshieldFlush() {
  // Selfless Squire: "Whenever damage that would be dealt to you is prevented, put that many +1/+1 counters on this creature."
  const q = (G.s && G.s.preventedQ) || [];
  if (q.length) {
    G.s.preventedQ = [];
    for (const e of q) for (const c of cardsIn(e.pid, 'battlefield')) if (!abilitiesGone(c) && /Whenever damage that would be dealt to you is prevented, put that many \+1\/\+1 counters on/i.test(oracle(c))) { addCounters(c, '+1/+1', e.n); log(e.pid, `${nameTag(c)} gets ${e.n} +1/+1 counter${e.n === 1 ? '' : 's'}.`); }
  }
  const ik = G.s && G.s.inkshield;
  if (!ik || !(ik.n > 0)) return;
  const k = ik.n;
  ik.n = 0;
  createToken(genericTokenDef(2, 1, 'Inkling', ['W', 'B'], { keywords: ['flying'] }), ik.pid, k);
  log(ik.pid, `Inkshield: ${k} Inkling${k === 1 ? '' : 's'}.`);
}

export function attackersTotalPower() {
  const cb = G.s.combat;
  return cb ? cb.attackers.reduce((a, i) => a + Math.max(0, power(card(i))), 0) : 0;
}

export { def };

// effects.js's evalCond, for the files it imports (state.js, rules.js)
export function condHook(fn) { if (fn) condHook.fn = fn; return condHook.fn; }
export function countHook(fn) { if (fn) countHook.fn = fn; return countHook.fn; }
