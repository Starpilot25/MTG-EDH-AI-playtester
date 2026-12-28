// Casting spells, playing lands and activating abilities — one pipeline for both players.
// Handles alternative costs (flashback, escape, dash, evoke, bestow, mutate, morph…), additional
// costs (kicker, buyback, entwine, bargain, casualty…), cost changes (convoke, delve, affinity,
// improvise, commander tax, Thalia/Helm effects), split/adventure/MDFC halves, storm, cascade,
// split second, rebound, cipher, and the special actions (cycling, ninjutsu, foretell, plot…).
import { DB } from './data.js';
import {
  isLand, isCreature, isType, hasSubtype, oracle, face, hasKw, kwNum, kwCost, power, toughness, cardValue,
  manaAbility, tapFodder, payCost, parseCost, isPermanentCard, typeLine, colorsOf, maxSpeedText, abilitiesGone, tapSick, manaValueOf,
} from './rules.js';
import {
  G, card, cardsIn, zoneOf, move, draw, log, nameTag, toBattlefield, createToken, genericTokenDef, stateBased,
  commanderTax, shuffle, opp, cardName, addCounters, queueEvent, sacrifice, discard as discardCard, mill as millCards,
  libTop, esc, makeCard, changeLife, payLife, aiSlaved,
  tappedHook,
} from './state.js';
import { tapPerm } from './state.js';
import {
  activationConds, activationTiming, usedUp, resolveEffects, spellText, etbText, costOf, attachAura, attachTo, activatedAbilities, zoneAbilities, Cancelled,
  matchesFilter, matchesAny, analyze, modeValue, stripName, spellFilterOk, counterHasTarget,
  isModified, legalTargets, aimFits, predictTargets, pickModes, mustChooseMode, enterAsCopy, attachLooseAuras, evalCond, canTarget,
} from './effects.js';
import { costDelta, costPips, costWord, countPhrase, repl } from './statics.js';
import { helpers } from './rules.js';
import { fire, settle, resolveCastSelfNow, resolveDilemmasNow, T } from './triggers.js';
import { seats, opponents, isAI, multiplayer, allBattlefields, seatName, inGame } from './state.js';
import { oldSetOf } from './oldsets.js';
import { nameLockedAbility, nameSpellTax, nameSpellBanned, nameLandBanned } from './rules.js';
import { nextTurnNumber, noteBend, noteExert } from './state.js';
import { goad, joinAttack } from './state.js';
import { seatNameCap } from './state.js';
import { spellFloor } from './replace.js';
import { cardLines, anyCardGiver } from './grants.js';
import { topAccess, topOptions, payOptions, kwCostChange, cheaper, krrik, linkedPermits, gravePermits, useGrave, viaSource, usePermit, uncounterable } from './permits.js';
import { extraPayments, extraShort, loyaltyTax, attachBan, castBan, activateBan, landBan, searchBan, costBan } from './bans.js';

const isLandFace = (f) => /\bLand\b/.test((f.typeLine || '').split('—')[0]);
const instantFace = (f) => /\bInstant\b/.test((f.typeLine || '').split('—')[0]);

// ------------------------------------------------------------ mana sources
// Restricted mana ("Spend this mana only to cast an Angel spell", Orb of Dragonkind's "Dragon spells or abilities of Dragons"):
// may it pay for this spell or ability?
// The restriction in the card's own words ("to cast spells with mana value 4 or greater", "to cast Room spells and unlock doors"): does this payment fit?
const OUTLAW = ['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'];
export function spendFits(words, spell, opts = {}) {
  const p = String(words).replace(/[.\s]+$/, ''), d = spell && DB[spell.def], f = d && (d.faces[spell.face || 0] || d.faces[0]), tl = f ? f.typeLine || d.typeLine || '' : '', cost = f ? f.manaCost || (spell.face ? '' : d.manaCost) || '' : '';
  const isKind = (w) => {
    const k = w.trim().replace(/^(?:an?|the) /i, '').replace(/ (?:spells?|sources?|permanents?|cards?)$/i, '');
    if (!k || /^spells?$/i.test(k)) return true;
    if (/^outlaws?$/i.test(k)) return OUTLAW.some((t) => hasSubtype({ ...spell, zone: 'hand' }, t));
    if (/^colorless$/i.test(k)) return !(d.colors || []).length;
    if (/^multicolored$/i.test(k)) return (d.colors || []).length > 1;
    if (/^legendary$/i.test(k)) return /\bLegendary\b/.test(tl);
    if (/^non[a-z]+$/.test(k)) return !new RegExp(k.slice(3), 'i').test(tl);
    return k.split(' ').every((z) => { if (/^colorless$/i.test(z)) return !(d.colors || []).length; if (/^multicolored$/i.test(z)) return (d.colors || []).length > 1; const s = z.replace(/(?<!s)s$/, ''); return new RegExp(`\\b${s}\\b`, 'i').test(tl) || (/^[A-Z]/.test(s) && hasSubtype({ ...spell, zone: 'hand' }, s)); });
  };
  const any = (t) => t.split(/,? and\/or |,? or |,? and |, /).some(isKind);
  const xCost = /costs that contain \{X\}/i.test(p);
  if (xCost) return /\{X\}/.test(opts.ability ? opts.costText || '' : cost);
  if (/cumulative upkeep/i.test(p)) return !!opts.upkeep;
  if (opts.ability || (spell && spell.zone === 'battlefield')) {
    if (/unlock doors?/i.test(p) && /\bRoom\b/.test(d ? d.typeLine || tl : '')) return true;
    if (/Class level/i.test(p) && /\bClass\b/.test(tl)) return true;
    if (/equip abilit/i.test(p) && opts.equip) return true;
    const m = p.match(/activate (?:an )?(equip )?abilit(?:y|ies)(?: of (.+?))?(?=,? or (?:cast|pay)\b|$)/i);
    if (!m || m[1] || !opts.ability) return false;
    return !m[2] || (!!d && any(m[2]));
  }
  if (opts.turnUp) return /\bturn (?:permanents|creatures|a permanent)(?: [a-z ]+)? face up/i.test(p);
  if (!spell || !/\bcast\b/i.test(p)) return false;
  const said = p.replace(/^.*?\bcast /i, '').replace(/,? (?:or|and) (?:to )?(?:activate|gain|unlock|turn|foretell|pay)\b.*$/i, '').replace(/, (?:unlock|activate|and that spell)\b.*$/i, '');
  // each kind of spell on its own: "spells with mana value 5 or greater or spells with {X} in their mana costs"
  return said.split(/ or (?!(?:greater|less|more)\b)(?=[^,]*?\bspells? (?:with|that)\b|a kicked)/i).some((q0) => {
  let q = q0, m;
  const cut = (re) => { m = q.match(re); if (m) q = q.replace(re, ''); return m; }, from = spell.zone === 'stack' ? spell.castFrom || 'hand' : spell.zone;
  if (/^(?:your |a )?commanders?$/i.test(q)) return !!spell.isCommander;
  if (/kicked spells?|face-down|last card exiled/i.test(q)) return false;
  if (cut(/ you don't own/i) && spell.owner === (spell.controller || spell.owner)) return false;
  if (cut(/ with no abilities/i) && (f.oracle || '').trim()) return false;
  if (cut(/ with mana value (\d+) or (greater|less|more)/i)) { const v = manaValueOf(cost); if (/less/i.test(m[2]) ? v > +m[1] : v < +m[1] && !/\{X\}/.test(cost)) return false; } // (an {X} spell can grow into it)
  if (cut(/ with (?:exactly )?(two|three|four|five) (?:or more )?colors/i)) { const k = { two: 2, three: 3, four: 4, five: 5 }[m[1].toLowerCase()], n = (d.colors || []).length; if (/or more/.test(m[0]) ? n < k : n !== k) return false; }
  if (cut(/ that's one or more colors/i) && !(d.colors || []).length) return false;
  if (cut(/ without \{X\} in its mana cost/i) && /\{X\}/.test(cost)) return false;
  if (cut(/ with \{X\} in (?:its|their) mana costs?/i) && !/\{X\}/.test(cost)) return false;
  if (cut(/ (?:that have|that has|with) (foretell|devoid|freerunning|flashback|disturb)/i) && !new RegExp(`(?:^|\\n)${m[1]}\\b`, 'i').test(f.oracle || '')) return false;
  if (cut(/ from (?:your|a) graveyards?/i) && from !== 'graveyard') return false;
  if (cut(/ from exile/i) && from !== 'exile') return false;
  if (cut(/ from anywhere other than your hand/i) && from === 'hand') return false;
  return any(q);
  });
}
function restrictedOk(onlyFor, abilitiesOf, spell, opts) {
  if (!onlyFor || onlyFor === 'nogeneric') return true;
  if (/^if:/.test(onlyFor)) return spendFits(onlyFor.slice(3), spell, opts);
  if (onlyFor === 'abilities') return !!opts.ability; // The Enigma Jewel
  if (onlyFor === 'equipSpellOrAbility') return opts.ability ? !!opts.equip : !!spell && spell.zone !== 'battlefield' && /\bEquipment\b/.test((DB[spell.def].faces[spell.face || 0] || {}).typeLine || DB[spell.def].typeLine || ''); // Freya Crescent, Ronin
  if (onlyFor === 'spells') return !opts.ability && !!spell && spell.zone !== 'battlefield'; // Klauth: "Spend this mana only to cast spells."
  if (onlyFor === 'notHand') return !!opts.ability || !spell || spell.zone !== 'hand'; // Karolina Dean: "can't be spent to cast spells from your hand"
  // (no spell being cast — ward, "unless you pay", abilities — is fine too)
  if (onlyFor === 'artifactOrAbility') return !!opts.ability || !spell || spell.zone === 'battlefield' || (/\bArtifact\b/.test((DB[spell.def].faces[spell.face || 0] || {}).typeLine || DB[spell.def].typeLine || '')); // Powerstone
  if (onlyFor === 'fromExile') return !!spell && spell.zone === 'exile' && !opts.ability;
  if (onlyFor === 'fromGraveyard') return !!spell && spell.zone === 'graveyard' && !opts.ability; // Rootcoil Creeper
  if (onlyFor === 'spellNotHand') return !opts.ability && !!spell && spell.zone !== 'hand' && spell.zone !== 'battlefield'; // Mm'menon, the Right Hand
  if (onlyFor === 'commander') return !opts.ability && !!spell && spell.zone !== 'battlefield' && !!spell.isCommander; // Queen's Diamond
  if (onlyFor === 'colorless') return !!spell && !opts.ability && spell.zone !== 'battlefield' && !(DB[spell.def].colors || []).length;
  if (opts.ability) return !!(abilitiesOf && spell && spell.zone === 'battlefield' && (/^[a-z]/.test(abilitiesOf) ? new RegExp(`\\b${abilitiesOf}\\b`, 'i').test(DB[spell.def].faces[spell.face || 0].typeLine || DB[spell.def].typeLine || '') : hasSubtype(spell, abilitiesOf)));
  if (!spell || spell.zone === 'battlefield') return false;
  const tl = DB[spell.def].faces[spell.face || 0].typeLine || DB[spell.def].typeLine;
  return /^[A-Z]/.test(onlyFor) ? hasSubtype({ ...spell, zone: 'hand' }, onlyFor) : onlyFor === 'noncreature' ? !/Creature/.test(tl) : new RegExp(onlyFor.split(' or ').join('|'), 'i').test(tl);
}
// Mana floating in the pool may carry its restriction: "R@Dragon+" = red, only for Dragon spells (+ = and Dragons' abilities)
export function poolSym(sym) {
  const [col, rest] = String(sym).split('@');
  if (!rest) return { col, onlyFor: null, abilitiesOf: null };
  const abil = rest.endsWith('+');
  const onlyFor = abil ? rest.slice(0, -1) : rest;
  return { col, onlyFor, abilitiesOf: abil ? onlyFor : null };
}
export function tagPoolSym(col, m) {
  if (m && m.noGeneric && !m.onlyFor) return `${col}@nogeneric`; // Jegantha
  return m && m.onlyFor ? `${col}@${m.onlyFor}${m.abilitiesOf ? '+' : ''}` : col;
}

// Interface Ace, Giant Ox, Dionus: "crews Vehicles / saddles Mounts using its toughness rather than its power"
const crewPow = (x) => (x && /(?:crews? Vehicles|saddles Mounts)(?: and (?:crews? Vehicles|saddles Mounts))? using its toughness rather than its power|creatures? you control crews? Vehicles using (?:its|their) toughness/i.test(oracle(x)) ? toughness(x) : power(x));
// lines in play that let mana count as another color for this spell: { any } or { from, to }
function asThough(pid, spell) {
  const out = [], C1 = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  for (const x of cardsIn(pid, 'battlefield')) {
    if (x.phasedOut || x.faceDown || !/as though it were/.test((DB[x.def].faces[0] || {}).oracle || '') || abilitiesGone(x)) continue;
    for (const l of oracle(x).split('\n')) {
      const m = l.match(/^You may spend (white|blue|black|red|green) mana as though it were (white|blue|black|red|green) mana\.$/), a = l.match(/^You may spend mana as though it were mana of any color to cast ([A-Z][a-z]+) spells\.$/);
      if (m) out.push({ from: C1[m[1]], to: C1[m[2]] }); else if (a && spell && new RegExp(`\\b${a[1]}\\b`).test(typeLine(spell))) out.push({ any: true });
    }
  }
  return out;
}
export function manaSources(pid, opts = {}) {
  const out = [];
  const pool = (G.s.pool && G.s.pool[pid]) || [];
  const spell = opts.spell || (opts.self ? card(opts.self) : null);
  pool.forEach((sym, k) => {
    const p = poolSym(sym);
    if (!restrictedOk(p.onlyFor, p.abilitiesOf, spell, opts)) return;
    out.push({ iid: 'pool:' + k, colors: p.col === 'ANY' ? ['W', 'U', 'B', 'R', 'G', 'C'] : [p.col], amount: 1, kind: 'pool', ...(p.onlyFor === 'nogeneric' ? { noGeneric: true } : {}) });
  });
  for (const c of cardsIn(pid, 'battlefield')) {
    let m = manaAbility(c);
    if (!m) continue;
    // a second, bigger ability that only some spells may use (Shrine of the Forsaken Gods)
    const alt = (m.alts || []).filter((a) => restrictedOk(a.onlyFor, a.abilitiesOf, spell, opts)).sort((a, b) => b.amount - a.amount)[0];
    if (alt && (alt.amount > m.amount || (alt.amount === m.amount && alt.colors.length > m.colors.length))) m = { ...m, ...alt };
    if (!restrictedOk(m.onlyFor, m.abilitiesOf, spell, opts)) continue;
    // Nyx Lotus: one color, as much as your devotion — pick the color this spell actually needs
    if (m.byColor && spell && DB[spell.def]) {
      const mc = (DB[spell.def].faces[spell.face || 0] || {}).manaCost || DB[spell.def].manaCost || '';
      const pips = (col) => (mc.match(new RegExp(`\\{${col}(?:/[A-Z])?\\}`, 'g')) || []).length;
      const best = Object.entries(m.byColor).sort((a, b) => Math.min(b[1], pips(b[0])) - Math.min(a[1], pips(a[0])) || b[1] - a[1])[0];
      if (best) m = { ...m, colors: [best[0]], amount: best[1] };
    }
    if (m.manualOnly) continue; // Loot, the Pathfinder's exhaust mana: only when tapped by hand
    out.push({ iid: c.iid, colors: m.colors, amount: m.amount, sac: !!m.sac, each: m.each, pain: m.pain, filterAlt: m.filterAlt, ...(m.filterPair ? { filterPair: m.filterPair } : {}), energy: m.energy, energyNeed: m.energyNeed, activation: m.activation || 0, restricted: !!m.onlyFor, noGeneric: !!m.noGeneric });
  }
  // Relic of Legends: "Tap an untapped legendary creature you control: Add one mana of any color." — each such creature is a source
  {
    const relic = cardsIn(pid, 'battlefield').find((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)Tap an untapped legendary creature you control: Add one mana of any color/i.test(oracle(x)));
    if (relic) for (const c of cardsIn(pid, 'battlefield')) if (isCreature(c) && !c.tapped && /\bLegendary\b/.test(typeLine(c)) && !out.some((o) => o.iid === c.iid) && c.iid !== (opts.self || null))
      out.push({ iid: c.iid, colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, relicVia: relic.iid });
    // Urza, Lord High Artificer: "Tap an untapped artifact you control: Add {U}." — each untapped artifact (one that taps for
    // mana itself is used that way first; summoning sickness doesn't matter, it isn't the artifact's own {T} ability)
    for (const x of cardsIn(pid, 'battlefield')) {
      if (x.phasedOut || abilitiesGone(x)) continue;
      const um = oracle(x).match(/(?:^|\n)Tap an untapped (artifact|creature) you control: Add (one mana of any color|\{[WUBRGC]\})\./i);
      if (!um) continue;
      const cols = /any color/i.test(um[2]) ? ['W', 'U', 'B', 'R', 'G'] : [um[2][1]];
      for (const c of cardsIn(pid, 'battlefield')) if (!c.tapped && !c.phasedOut && (um[1].toLowerCase() === 'artifact' ? isType(c, 'Artifact') : isCreature(c)) && !out.some((o) => o.iid === c.iid) && c.iid !== (opts.self || null))
        out.push({ iid: c.iid, colors: cols, amount: 1, relicVia: x.iid });
    }
  }
  // Channel: "any time you could activate a mana ability, you may pay 1 life. If you do, add {C}."
  if (G.s.lifeForC && G.s.lifeForC[pid] === G.s.turn) {
    const k = Math.max(0, Math.min(10, G.s.players[pid].life - 1));
    for (let i = 0; i < k; i++) out.push({ iid: 'life:' + i, colors: ['C'], amount: 1, kind: 'lifeC' });
  }
  // Waterbend: untapped artifacts and creatures can each pay {1} of the waterbend cost
  if (opts.waterbend)
    for (const c of cardsIn(pid, 'battlefield')) if ((isCreature(c) || isType(c, 'Artifact')) && !c.tapped && c.iid !== opts.self && !out.some((o) => o.iid === c.iid)) out.push({ iid: c.iid, colors: [], amount: 1, kind: 'waterbend' });
  if (opts.convoke)
    for (const c of cardsIn(pid, 'battlefield')) if (isCreature(c) && !c.tapped && !out.some((o) => o.iid === c.iid)) out.push({ iid: c.iid, colors: colorsOf(c).length ? colorsOf(c) : [], amount: 1, kind: 'convoke' });
  if (opts.improvise)
    for (const c of cardsIn(pid, 'battlefield')) if (isType(c, 'Artifact') && !c.tapped && !out.some((o) => o.iid === c.iid)) out.push({ iid: c.iid, colors: [], amount: 1, kind: 'improvise' });
  if (opts.delve) for (const c of cardsIn(pid, 'graveyard')) if (c.iid !== opts.self) out.push({ iid: c.iid, colors: [], amount: 1, kind: 'delve' });
  // "Spend only mana produced by creatures to cast this spell" (Myr Superion), "You can't spend mana to cast this spell" (Hogaak)
  if (spell && spell.zone !== 'battlefield' && !opts.ability && DB[spell.def]) {
    const o = (DB[spell.def].faces[spell.face || 0] || DB[spell.def].faces[0]).oracle || '', from = o.match(/Spend only mana produced by (creatures|basic lands) to cast this spell/i);
    const free = (s) => ['convoke', 'delve', 'improvise'].includes(s.kind);
    if (/You can't spend mana to cast this spell/i.test(o)) return out.filter(free);
    // "You may spend white mana as though it were red mana" (Sunglasses of Urza); "… mana of any color to cast Case spells" (Case File Auditor)
    for (const l of asThough(pid, spell)) for (const s of out) if (!free(s) && (l.any || (s.colors || []).includes(l.from))) s.colors = l.any ? ['W', 'U', 'B', 'R', 'G'] : [...new Set([...s.colors, l.to])], s.each = undefined;
    if (from) return out.filter((s) => free(s) || (() => { const x = card(s.iid); return !!x && (from[1].toLowerCase() === 'creatures' ? isCreature(x) : /\bBasic\b/.test(typeLine(x))); })());
  }
  return out;
}

// Pristine Talisman, Gold Myr-likes: "{T}: Add {C}. You gain 1 life." — the life comes with the mana
export function manaLifeGain(c) {
  const m = c && oracle(c).match(/\{T\}: Add [^.\n]+\. You gain (\d+) life/);
  return m ? +m[1] : 0;
}
// Tap / sacrifice / exile what paid for a cost.
// How many different colors of mana paid for a spell: its colored pips are paid in their colors; the other payers
// each made one of the colors they can make, chosen to add as many new colors as possible (the player picks).
// how much mana of each color paid for a spell: its colored pips, then the lands and rocks behind the generic part
// (one that makes several colors counts as the color the card asks about: "if {R} was spent", Adamant)
function spentByColor(manaCost, payerOptions, text) {
  const out = {};
  const pips = (manaCost.match(/\{([^}]+)\}/g) || []).map((x) => x.slice(1, -1));
  let colored = 0;
  for (const q of pips) { const cs = q.split('/').filter((x) => /^[WUBRG]$/.test(x)); if (cs.length === 1 && !/\d/.test(q)) { out[cs[0]] = (out[cs[0]] || 0) + 1; colored++; } }
  const W = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: 'C' };
  const wants = [...String(text || '').matchAll(/\{([WUBRG])\} was spent|least three (white|blue|black|red|green|colorless) mana/gi)].map((m) => (m[1] ? m[1].toUpperCase() : W[m[2].toLowerCase()]));
  for (const o of payerOptions.slice(colored)) { const c = o.find((x) => wants.includes(x)) || (o.length === 1 ? o[0] : o.find((x) => /^[WUBRG]$/.test(x))); if (c) out[c] = (out[c] || 0) + 1; }
  return out;
}
function colorsSpentBy(manaCost, payerOptions) {
  const pips = (manaCost.match(/\{([^}]+)\}/g) || []).map((x) => x.slice(1, -1));
  const fixed = new Set();
  let colored = 0;
  for (const p of pips) {
    const cs = p.split('/').filter((x) => /^[WUBRG]$/.test(x));
    if (cs.length === 1 && !/\d/.test(p)) { fixed.add(cs[0]); colored++; }
  }
  const free = payerOptions.slice(colored).map((o) => o.filter((x) => /^[WUBRG]$/.test(x) && !fixed.has(x)));
  // greedy matching: colors with the fewest sources get a payer first
  const got = new Set();
  const left = free.map((o, i) => ({ o, i }));
  for (const col of ['W', 'U', 'B', 'R', 'G'].filter((x) => !fixed.has(x)).sort((a, b) => free.filter((o) => o.includes(a)).length - free.filter((o) => o.includes(b)).length)) {
    const k = left.findIndex((x) => x.o.includes(col));
    if (k >= 0) { got.add(col); left.splice(k, 1); }
  }
  return fixed.size + got.size;
}
export function applyPayment(pid, pay, forIid = null) {
  if (!pay) return;
  if (pay.phyLife) {
    payLife(pid, pay.phyLife, false);
    log(pid, `${pid === 'p' ? 'You pay' : 'The AI pays'} ${pay.phyLife} life for Phyrexian mana.`);
  }
  // Jeweled Amulet: remember what kind of mana paid for this
  // every color each paying source could have made, for converge / sunburst ("for each color of mana spent to cast it")
  try {
    G.s.lastPayOptions = (pay.payers || []).map((iid) => {
      if (String(iid).startsWith('pool:')) { const m = ((G.s.pool || {})[pid] || [])[+String(iid).slice(5)]; const k = typeof m === 'string' ? m : (m && (m.color || m.c)) || ''; return k === 'ANY' ? ['W', 'U', 'B', 'R', 'G'] : [k]; }
      return ((manaAbility(card(iid)) || { colors: [] }).colors || []).map((x) => (x === 'ANY' ? ['W', 'U', 'B', 'R', 'G'] : [x])).flat();
    });
  } catch (e) { G.s.lastPayOptions = []; }
  try { G.s.lastPayColors = (pay.payers || []).map((iid) => (String(iid).startsWith('pool:') ? ((G.s.pool || {})[pid] || [])[+String(iid).slice(5)] : ((manaAbility(card(iid)) || { colors: [] }).colors || [])[0])).filter(Boolean); } catch (e) { G.s.lastPayColors = []; }
  { // Kalain: "for each mana from a Treasure spent to cast them"
    const from = (pay.payers || []).map((iid) => (String(iid).startsWith('pool:') ? null : card(iid))).filter(Boolean);
    G.s.lastPayFrom = { treasure: from.filter((x) => hasSubtype(x, 'Treasure')).length, artifact: from.filter((x) => isType(x, 'Artifact')).length };
  }
  const usedPool = [];
  for (const iid of new Set(pay.payers || [])) {
    const g = !String(iid).startsWith('pool:') && card(iid) && !card(iid).tapped ? manaLifeGain(card(iid)) : 0;
    if (g) {
      changeLife(pid, g, false);
      log(pid, `${nameTag(card(iid))}: ${pid === 'p' ? 'you gain' : 'the AI gains'} ${g} life.`);
    }
  }
  for (const iid of pay.payers || []) {
    if (String(iid).startsWith('pool:')) usedPool.push(+iid.slice(5));
    else if (card(iid)) {
      tapPerm(card(iid));
      tappedHook(card(iid));
    }
  }
  // "Whenever … is tapped for mana" triggers (C.A.M.P., Treasure Nabber, Barbflare Gremlin's damage)
  for (const iid of new Set(pay.payers || [])) { const c = !String(iid).startsWith('pool:') && card(iid); if (c) queueEvent({ type: 'manaTapped', iid: c.iid, pid, land: isLand(c), artifact: isType(c, 'Artifact'), amount: (manaAbility({ ...c, tapped: false, sick: false }) || {}).amount || 1 }); }
  // Harold and Bob's Forest: "{T}: Add three mana of any one color. You get two rad counters."
  for (const iid of new Set(pay.payers || [])) {
    const c = !String(iid).startsWith('pool:') && card(iid);
    const rm = c && oracle(c).match(/\{T\}: Add [^.\n]+\. You get (two|three|one|a|\d+) rad counters?\./i);
    if (rm) { const k = { a: 1, one: 1, two: 2, three: 3 }[rm[1].toLowerCase()] || +rm[1] || 1; G.s.players[pid].counters.rad = (G.s.players[pid].counters.rad || 0) + k; log(pid, `${nameTag(c)}: ${pid === 'p' ? 'you get' : seatName(pid) + ' gets'} ${k} rad counters.`); }
    { const hm = c && oracle(c).match(/\{T\}(?:, [^:\n]+)?: Add [^.\n]+\. Put an? ([a-z-]+) counter on (?:~|this land|this artifact|this permanent)\./i); if (hm && c.zone === 'battlefield') addCounters(c, hm[1].toLowerCase(), 1); } // Eumidian Hatchery
  }
  // Springleaf Drum: tap another creature as part of the cost
  for (const iid of new Set(pay.payers || [])) {
    const c = !String(iid).startsWith('pool:') && card(iid);
    const m = c && manaAbility(c);
    const dm = c && oracle(c).match(/(?:^|\n)\{T\}, Tap an untapped ([a-z ]*?creature|[A-Z][\w-]+) you control: Add /);
    if (!dm || (m && !m.tapOther && !/^\{T\}, Tap an untapped/m.test(oracle(c)))) continue;
    const f = tapFodder(pid, dm[1], [c.iid])[0];
    if (f) { tapPerm(f); log(pid, `${nameTag(c)}: ${pid === 'p' ? 'you tap' : seatName(pid) + ' taps'} ${nameTag(f)}.`); }
  }
  for (const sp of pay.special || []) {
    if (sp.kind === 'lifeC') { payLife(pid, 1, false); continue; }
    if (sp.kind === 'pool') usedPool.push(+String(sp.iid).slice(5));
    else if (sp.kind === 'delve') { move(sp.iid, 'exile'); if (forIid && card(sp.iid)) card(sp.iid).delvedFor = forIid; /* Soulflayer */ }
    else if (card(sp.iid)) tapPerm(card(sp.iid));
  }
  if (usedPool.length && G.s.pool) G.s.pool[pid] = G.s.pool[pid].filter((_, k) => !usedPool.includes(k));
  // the rest of a multi-mana source's mana floats (Sol Ring tapped for a one-mana spell leaves {C})
  if ((pay.leftover || []).length) {
    G.s.pool = G.s.pool || Object.fromEntries(seats().map((k) => [k, []]));
    G.s.pool[pid].push(...pay.leftover);
    if (pid === 'p') log('p', `Unused mana floats in your pool: ${pay.leftover.map((x) => (x === 'ANY' ? '{any}' : `{${x}}`)).join('')}.`);
  }
  // Rain of Riches: remember that mana from a Treasure went into this payment
  const tp = G.s.treasurePool;
  if (usedPool.length && tp && tp.pid === pid && tp.turn === G.s.turn) G.s.treasureSpent = { pid, turn: G.s.turn };
  if ((pay.sacs || []).some((iid) => card(iid) && hasSubtype(card(iid), 'Treasure'))) G.s.treasureSpent = { pid, turn: G.s.turn };
  // Mr. House: "an additional six-sided die for each mana from Treasures spent to activate this ability"
  G.s.lastPayTreasures = { pid, n: (pay.sacs || []).filter((iid) => card(iid) && hasSubtype(card(iid), 'Treasure')).length + (usedPool.length && tp && tp.pid === pid && tp.turn === G.s.turn ? Math.min(usedPool.length, tp.n || 1) : 0) };
  if (usedPool.length && tp && tp.pid === pid && tp.turn === G.s.turn && tp.n) tp.n = Math.max(0, tp.n - usedPool.length);
  for (const iid of pay.sacs || []) if (card(iid) && card(iid).zone === 'battlefield') sacrifice(iid);
  // Aether Hub / Servant of the Conduit: the energy their colored mana cost
  const eUsed = new Map();
  for (const e of pay.energies || []) if (card(e.iid) && !eUsed.has(e.iid)) eUsed.set(e.iid, e.n);
  if (eUsed.size) {
    const P = G.s.players[pid];
    const tot = Math.min(P.counters.energy || 0, [...eUsed.values()].reduce((a, b) => a + b, 0));
    P.counters.energy -= tot;
    if (G.s.ts && G.s.ts[pid]) G.s.ts[pid].energyPaid = (G.s.ts[pid].energyPaid || 0) + tot;
    log(pid, `${[...eUsed.keys()].map((i) => nameTag(card(i))).join(', ')} ${pid === 'p' ? 'use' : 'uses'} ${tot} energy.`);
  }
  // pain lands and friends: 1 damage (or life) for each colored mana they made
  const ctrPaid = (i) => card(i) && (oracle(card(i)).match(/\{T\}, Remove an? ([a-z]+) counter from (?:this land|~|this artifact|this permanent): Add one mana of any color\./) || [])[1];
  for (const i of (pay.pains || []).filter(ctrPaid)) {
    const c = card(i), k = ctrPaid(i);
    if ((c.counters || {})[k] > 0) { c.counters[k]--; if (!c.counters[k]) delete c.counters[k]; }
    log(pid, `${nameTag(c)}: ${pid === 'p' ? 'you remove' : seatName(pid) + ' removes'} a ${k} counter for any-color mana.`);
  }
  const hurt = (pay.pains || []).filter((i) => card(i) && !ctrPaid(i));
  if (hurt.length) {
    changeLife(pid, -hurt.length, false);
    log(pid, `${hurt.map((i) => nameTag(card(i))).join(', ')} ${hurt.length === 1 ? 'costs' : 'cost'} ${seatName(pid)} ${hurt.length} life.`);
  }
}

export { anyColorCost };
export function emptyPools(endOfTurn = false) {
  if (!G.s || !G.s.pool) return;
  if (G.s.opalPool) G.s.opalPool = {};
  if (G.s.studyPool) G.s.studyPool = {};
  G.s.artPool = {}; // Chaos Control: mana an artifact put in the pool is gone with the pool
  const next = Object.fromEntries(seats().map((k) => [k, []]));
  for (const pid of seats()) {
    const left = G.s.pool[pid] || [];
    if (!left.length) continue;
    const field = cardsIn(pid, 'battlefield').map((x) => oracle(x));
    // Upwelling, Kruphix, Omnath, Horizon Stone…
    if (allBattlefields().some((x) => /Players don't lose unspent mana as steps and phases end/i.test(oracle(x)))) next[pid] = left;
    else if (field.some((o) => /If you would lose unspent (?:green )?mana, that mana becomes colorless instead/i.test(o))) next[pid] = left.map(() => 'C');
    // Fangorn ("green"), The Last Agni Kai (red, until end of turn): that color stays in the pool
    else if (!endOfTurn && (field.some((o) => /You don't lose unspent (red|green) mana as steps and phases end/i.test(o)) || ((G.s.keepColor || {})[pid] && G.s.keepColor[pid].turn === G.s.turn)) && left.some((x) => { const col = poolSym(x).col; const kc = (G.s.keepColor || {})[pid]; return (kc && kc.turn === G.s.turn && kc.col === col) || field.some((o) => new RegExp(`You don't lose unspent ${col === 'R' ? 'red' : col === 'G' ? 'green' : 'zzz'} mana`, 'i').test(o)); })) {
      const kc = (G.s.keepColor || {})[pid];
      const keepCol = (col) => (kc && kc.turn === G.s.turn && kc.col === col) || field.some((o) => new RegExp(`You don't lose unspent ${col === 'R' ? 'red' : col === 'G' ? 'green' : 'zzz'} mana`, 'i').test(o));
      next[pid] = left.filter((x) => keepCol(poolSym(x).col));
      const gone = left.length - next[pid].length;
      if (pid === 'p' && gone) log('p', `Unused mana empties from your pool (${gone}); some colored mana stays.`);
    } else if (!endOfTurn && field.some((o) => /You don't lose unspent red mana as steps and phases end/i.test(o)) && left.some((x) => poolSym(x).col === 'R')) {
      // Leyline Tyrant: red mana stays (until the turn ends)
      next[pid] = left.filter((x) => poolSym(x).col === 'R');
      const gone = left.length - next[pid].length;
      if (pid === 'p' && gone) log('p', `Unused mana empties from your pool (${gone}); your red mana stays (Leyline Tyrant).`);
    } else {
      // Photon: "Until end of turn, you don't lose this mana as steps and phases end"
      const k = G.s.keepMana && G.s.keepMana[pid];
      const kept = [];
      if (k && k.turn === G.s.turn && !endOfTurn && !(k.untilCombatEnd && ['main2', 'end', 'cleanup'].includes(G.s.step))) {
        const want = [...k.list];
        for (const sym of left) {
          const j = want.indexOf(sym);
          if (j >= 0) {
            kept.push(sym);
            want.splice(j, 1);
          }
        }
        k.list = kept.slice();
      }
      next[pid] = kept;
      if (pid === 'p' && left.length > kept.length) log('p', `Unused mana empties from your pool (${left.length - kept.length}).`);
    }
  }
  // Yurlok: "A player losing unspent mana causes that player to lose that much life."
  { const n = allBattlefields().filter((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)A player losing unspent mana causes that player to lose that much life/i.test(oracle(x))).length; if (n) for (const pid of seats()) { const lost = (G.s.pool[pid] || []).length - next[pid].length; if (lost > 0) { changeLife(pid, -lost * n, false); log(pid, `Yurlok: ${pid === 'p' ? 'you lose' : `${seatName(pid)} loses`} ${lost * n} life for unspent mana.`); } } }
  G.s.pool = next;
  if (!Object.values(next).some((x) => x.length)) G.s.treasurePool = null;
}

// ------------------------------------------------------------ ways to cast a card
function altCost(text, name) {
  const m = text.match(new RegExp('(?:^|\\n)' + name + ' ((?:\\{[^}]+\\})+)', 'i'));
  return m ? m[1] : null;
}
function altCostAny(text, name) {
  text = String(text || '').replace(/(^|\n)[A-Z][a-z]+ costs [^\n]*/g, '$1');
  const m = text.match(new RegExp('(?:^|\\n)' + name + '(?:(?: |—)((?:\\{[^}]+\\})+))?(?:—|,? ?)([^\\n(]*)', 'i'));
  return m ? { mana: m[1] || '', other: (m[2] || '').trim().replace(/\. .*$/, '').replace(/\.$/, '') } : null;
}

// A keyword's price, mana and the rest: "Kicker {2}{B}", "Kicker—Sacrifice a creature.", "Blitz—{2}{B}{B}, Pay 2 life." → { mana, other }
export function kwPrice(text, name) {
  const m = String(text || '').replace(/\([^)]*\)/g, '').match(new RegExp('(?:^|\\n)' + name + '(?: ((?:\\{[^}]+\\})+)|—(?:((?:\\{[^}]+\\})+)(?:, |(?=\\.|\\s|$)))?([^\\n]*))', 'i'));
  if (!m) return null;
  let other = (m[3] || '').trim().replace(/\. .*$/, '').replace(/\.$/, ''), mana = m[1] || m[2] || '';
  const pm = other.match(/^Pay ((?:\{[WUBRGCS\d/]+\})+)$/i); // "Equip—Pay {3}"
  if (pm) { mana += pm[1]; other = ''; }
  return { mana, other };
}
// would an AI hand this over for a kicker or a copy? (tokens, spare life, a full graveyard)
const cheapFor = (pid, c, t0) => {
  const t = String(t0).toLowerCase(); let m;
  if ((m = t.match(/pay (\d+) life/)) && G.s.players[pid].life - +m[1] < 15) return false;
  if (/sacrifice .*lands?\b/.test(t)) return cardsIn(pid, 'battlefield').filter(isLand).length >= 8;
  if (/sacrifice/.test(t)) return cardsIn(pid, 'battlefield').some((x) => x.iid !== c.iid && x.token && (isCreature(x) || isType(x, 'Artifact')));
  if (/discard/.test(t)) return cardsIn(pid, 'hand').length >= 5;
  return !/^return/.test(t);
};
// Playing from the top of your library: Mystic Forge, Future Sight, Courser of Kruphix, Bolas's Citadel, Vizier of the Menagerie…
// Returns what pid may do with the top card of their library right now.
// Crucible of Worlds, Ramunap Excavator, Mole Man: "You may play lands from your graveyard."
export function gyLandsOk(pid) {
  return cardsIn(pid, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)You may play lands from your graveyard\b/i.test(oracle(x)));
}
export { topAccess };
// May this player play lands from where this card is (hand, exile, top of the library, graveyard)?
export function landsFrom(pid, c) {
  const s = G.s;
  if (c.zone === 'hand') return true;
  if (c.zone === 'exile' && !viaSource(c) && c.mayPlay === pid && !c.castOnly && (c.mayPlayUntil || 0) >= s.turn && (!c.myTurnOnly || s.active === pid) && !(c.playFrom > s.turn) && (!c.playIfTokenAttacked || (s.ts[pid] || {}).tokenAttacked) && (!c.playIfNtSac || (s.ts[pid] || {}).ntSac)) return true;
  if (c.zone === 'library') return isLibraryTop(pid, c) && topAccess(pid).lands;
  if (c.zone === 'graveyard' && c.owner === pid && gyLandsOk(pid)) return true;
  if (c.zone === 'graveyard' && gravePermits(pid, c).some((p) => p.land)) return true;
  return linkedPermits(pid, c).some((p) => p.land);
}
// cards exiled with a permanent (or surveilled) that this player may play right now
export const linkedOk = (pid, c) => linkedPermits(pid, c).length > 0;
function isHistoricDef(d) {
  const tl = (d.faces[0] || {}).typeLine || d.typeLine || '';
  return /\b(?:Artifact|Legendary|Saga)\b/.test(tl);
}
// The Fourth Doctor: playing a historic card from the top uses it up for the turn, and makes a Food
export async function fourthDoctorUsed(pid, c) {
  if (!c || !isHistoricDef(DB[c.def])) return;
  const doc = cardsIn(pid, 'battlefield').find((x) => !x.phasedOut && x.topOnceTurn !== G.s.turn && /Once each turn, you may play a historic land or cast a historic spell from the top of your library\. When you do, create a Food token/i.test(oracle(x)));
  if (!doc) return;
  doc.topOnceTurn = G.s.turn;
  G.s.handPermit = { ...(G.s.handPermit || {}), [doc.iid]: G.s.turn };
  const { resolveEffects } = await import('./effects.js');
  const did = await resolveEffects('Create a Food token.', doc, { me: pid, choosers: T.choosers, forced: true });
  log(pid, `${nameTag(doc)}: ${did.join('; ') || 'creates a Food token'}.`);
}
function topFilterOk(f, d) {
  if (!f) return true;
  if (f === 'historic') return isHistoricDef(d);
  // "creature @power>=4": a stat condition after the types
  const st = f.match(/@(power|mv)(>=|<=)(\d+)$/);
  if (st) {
    const f0 = d.faces[0] || {};
    const v = st[1] === 'power' ? parseInt(f0.power, 10) : d.cmc || 0;
    if (Number.isNaN(v) || (st[2] === '>=' ? v < +st[3] : v > +st[3])) return false;
    f = f.replace(/\s*@.*$/, '');
    if (!f) return true;
  }
  const full = (d.faces[0] || {}).typeLine || d.typeLine || '';
  const tl = full.split('—')[0];
  return f.split(/\s+/).every((w) => (w === 'colorless' ? !(d.colors || []).length : w === 'noncreature' ? !/Creature/.test(tl) : new RegExp('\\b' + w + 's?\\b', 'i').test(full)));
}
export function isLibraryTop(pid, c) {
  const lib = zoneOf(pid, 'library');
  return !!c && c.zone === 'library' && c.owner === pid && lib[lib.length - 1] === c.iid;
}
// An Aura spell needs something it can enchant to be cast (Daybreak Coronet: "Enchant creature with another Aura attached to it")
// what other cards give this one while it isn't on the battlefield: "Each nonland card in your graveyard has escape …" (grants.js)
const given = (c, f) => (c.zone && c.zone !== 'battlefield' && anyCardGiver() ? cardLines(c, f.oracle || '') : '');
export function castOptions(pid, c) {
  const raw = castOptionsRaw(pid, c);
  if (!raw.length) return raw;
  // "rather than pay the mana cost for spells you cast": Fist of Suns, Omniscience, As Foretold … (permits.js), from wherever it's being cast
  for (const x of raw) if (x.cost) x.cost = krrik(pid, x.cost);
  const plain = raw.find((x) => (x.mode === 'normal' || x.mode === 'impulse' || x.mode === 'handPermit') && !x.free && (x.face || 0) === 0);
  if (plain) raw.push(...payOptions(pid, c, plain));
  if (castOnlyWhy(pid, c)) return [];
  const now = sorceryTime(pid);
  const opts = quickOptions(pid, c, raw).flatMap((o) => selfPriced(pid, c, o)).filter((o) => !castBan(pid, c, o, now));
  if (!opts.length) return opts;
  // Reflector Mage: "can't cast spells with the same name as that creature until your next turn"
  if (!c.faceDown && bottled(c)) return []; // City in a Bottle
  if ((G.s.nameLocks || []).some((l) => l.pid === pid && l.until > G.s.turn && l.name === DB[c.def].name)) return [];
  // Avatar's Wrath: "Until your next turn, your opponents can't cast spells from anywhere other than their hands."
  const ho = G.s.handOnlyUntil;
  if (ho && ho.pids.includes(pid) && G.s.turn < ho.until && c.zone !== 'hand') return opts.filter((x) => isLandFace((DB[c.def].faces[x.face || 0] || DB[c.def].faces[0])));
  const o = (DB[c.def].faces[0] || {}).oracle || '';
  if (/^Enchant creature with another Aura attached to it/m.test(o)) {
    const ok = seats().flatMap((k) => cardsIn(k, 'battlefield')).some((x) => isCreature(x) && !x.phasedOut && canTarget(x, pid, c) && Object.values(G.s.cards).some((a) => a.zone === 'battlefield' && a.attachedTo === x.iid && a.iid !== c.iid && hasSubtype(a, 'Aura')));
    if (!ok) return opts.filter((x) => x.mode === 'bestow');
  }
  if (G.s.players[pid].anyManaTurn === G.s.turn) return opts.map((x) => (x.cost !== undefined ? { ...x, cost: anyColorCost(x.cost) } : x)); // North Star
  return opts;
}
// "Cast this spell only during combat." / "… only if you control a snow land." — why not now, or null
export function castOnlyWhy(pid, c) {
  if (!c || c.faceDown || !G.s) return null;
  const text = ((DB[c.def].faces[0] || {}).oracle || '').match(/(?:^|\n)Cast this spell only [^\n]+/);
  if (!text || /only from your graveyard/.test(text[0])) return null;
  const when = activationTiming(text[0], pid);
  if (when) return when;
  for (const q of activationConds(stripName(text[0], c))) if (evalCond(q, { me: pid, src: c, did: [], unknown: [] }) === false) return `Cast only if ${q}.`;
  return null;
}
// the spell waiting on the stack that this player could be answering (for an AI in a pod: yours, or another AI's)
export const spellAcross = (pid) => { const s = G.s; if (pid === 'p') return s.stack ? s.stack.iid : null; const x = s.pstack || (s.stack && !s.stack.ability && s.stack.by !== pid ? s.stack : null); return x ? x.iid : null; };
export const sorceryTime = (pid) => G.s.active === pid && (G.s.step === 'main1' || G.s.step === 'main2') && !G.s.stack && !(G.s.combat && G.s.combat.stage && G.s.combat.stage !== 'declare');
// "Aura and Equipment spells", "colorless spells and artifact spells", "creature spells with mana value 3 or less"
function spellPhraseFits(phrase, c, f) {
  const d = DB[c.def], tl = f.typeLine || '';
  let p = phrase.replace(/ (?:without paying .*|this turn)$/i, '').trim();
  const mv = p.match(/ with mana value (\d+) or less$/i); if (mv) { if ((d.cmc || 0) > +mv[1]) return false; p = p.slice(0, mv.index); }
  if (/ with enchant creature$/i.test(p)) { if (!/\bEnchant creature\b/i.test(f.oracle || '')) return false; p = p.replace(/ with enchant creature$/i, ''); }
  if (!/spells$/i.test(p)) return false;
  return p.split(/ and /).some((part) => part.replace(/ ?spells$/i, '').trim().toLowerCase().split(/\s+/).filter(Boolean).every((w) => costWord(w, d, c, tl)));
}
// may this card be cast at instant speed because of something on the battlefield? (Shimmer Myr, Sigarda's Aid, Yeva, Tidal Barracuda …)
function flashGranted(pid, c, f, opt) {
  if (/\bLand\b/.test((f.typeLine || '').split('—')[0])) return false;
  const ts = (G.s.ts || {})[pid] || {};
  const noCreatureYet = /\bCreature\b/.test(f.typeLine || '') && !(ts.castSpells || []).some((x) => /\bCreature\b/.test(x.tl));
  for (const src of allBattlefields()) {
    if (src.phasedOut || abilitiesGone(src) || !/as though (?:they|it) had flash/i.test(oracle(src))) continue;
    const mine = src.controller === pid;
    for (const line of stripName(oracle(src), src).replace(/"[^"]*"/g, '').replace(/\([^)]*\)/g, '').split('\n')) {
      const mm = mine && noCreatureYet && /^(?:You may cast the first creature spell you cast each turn as though it had flash|The first creature spell you cast each turn .*can be cast as though it had flash)/i.test(line);
      if (mm) return true;
      if (mine && c.zone === 'library' && /If you cast a spell this way, you may cast it as though it had flash/i.test(line) && /from the top of your library/i.test(line)) return true; // Elsha
      const m = line.match(/^(?:[A-Z][\w' ]* — )?(?:(.+?), )?(any player|you) may cast ([^.]*?)(?: and)? as though they had flash/i);
      if (!m || /this turn|\{|^[+−-]?\d+:|^when|until your next turn/i.test(m[1] || '') || / this turn$|\{/i.test(m[3])) continue;
      if (!mine && !/any player/i.test(m[2])) continue;
      if (/without paying their mana costs/i.test(m[3]) && !opt.aluren) continue;
      const when = (m[1] || '').toLowerCase();
      if (when === "during each opponent's end step") { if (!(opponents(src.controller).includes(G.s.active) && G.s.step === 'end')) continue; }
      else if (when) { const q = when.match(/^as long as (.+)$/); if (!q || evalCond(q[1], { me: src.controller, src, did: [], unknown: [] }) !== true) continue; }
      if (spellPhraseFits(m[3], c, f)) return true;
    }
  }
  return false;
}
// "You may cast this spell as though it had flash [if you pay {2} more / if it targets a commander / if you control a Faerie …]":
// outside your main phase the ordinary way to cast it becomes that one
function quickOptions(pid, c, raw) {
  const f = DB[c.def].faces[0] || {}, o = stripName(f.oracle || '', c);
  const extra = [];
  // Weftwalking: "The first spell each player casts during each of their turns may be cast without paying its mana cost."
  if (c.zone === 'hand' && !/\bLand\b/.test((f.typeLine || '').split(' — ')[0]) && !raw.some((x) => x.free) && G.s.active === pid && !(((G.s.ts || {})[pid] || {}).spells > 0)) {
    const src = allBattlefields().find((x) => !x.phasedOut && !abilitiesGone(x) && /The first spell each player casts during each of their turns may be cast without paying its mana cost/.test(oracle(x)));
    if (src) extra.push({ face: 0, from: 'hand', mode: 'normal', label: `Cast without paying its mana cost (${cardName(src)})`, cost: '', free: true });
  }
  // Aluren: any player may cast small creature spells for nothing
  if (c.zone === 'hand' && /\bCreature\b/.test(f.typeLine || '') && !raw.some((x) => x.free)) {
    for (const src of allBattlefields()) {
      const m = !src.phasedOut && !abilitiesGone(src) && oracle(src).match(/Any player may cast ([^.]+?) without paying their mana costs/i);
      if (m && spellPhraseFits(m[1], c, f)) { extra.push({ face: 0, from: 'hand', mode: 'normal', label: `Cast without paying its mana cost (${cardName(src)})`, cost: '', free: true, aluren: true }); break; }
    }
  }
  // Primal Prayers: "You may cast creature spells with mana value 3 or less by paying {E} rather than paying their mana costs."
  if (c.zone === 'hand' && ((G.s.players[pid].counters || {}).energy || 0) > 0) {
    const src = cardsIn(pid, 'battlefield').find((x) => { const m = !x.phasedOut && !abilitiesGone(x) && oracle(x).match(/You may cast ([^.]+?) by paying \{E\} rather than paying their mana costs/i); return m && spellPhraseFits(m[1], c, f); });
    if (src) extra.push({ face: 0, from: 'hand', mode: 'altcost', label: `Pay {E} instead of its mana cost (${cardName(src)})`, cost: '', other: 'pay {E}', quick: /cast it as though it had flash/i.test(oracle(src)) });
  }
  // the Patrons and Blast-Furnace Hellkite: "Goblin offering"
  const off = (f.oracle || '').match(/(?:^|\n)([A-Z][a-z]+) offering \(/);
  if (off && raw.some((x) => x.mode === 'normal' && !x.free)) {
    const base = raw.find((x) => x.mode === 'normal' && !x.free), seen = new Set();
    for (const x of cardsIn(pid, 'battlefield').filter((y) => y.iid !== c.iid && !y.phasedOut && (off[1] === 'Artifact' ? isType(y, 'Artifact') : hasSubtype(y, off[1])))) {
      const mc = (DB[x.def].faces[x.face || 0] || DB[x.def].faces[0]).manaCost || '';
      if (seen.has(cardName(x))) continue; seen.add(cardName(x));
      const gen = (mc.match(/\{(\d+)\}/g) || []).reduce((a, y) => a + +y.slice(1, -1), 0), pips = (mc.match(/\{[WUBRGC]\}/g) || []).map((y) => y[1]);
      let cost = minusPips(base.cost, pips);
      cost = cost.replace(/\{(\d+)\}/, (y, k) => (+k > gen ? `{${+k - gen}}` : '')) || '{0}';
      extra.push({ ...base, label: `${off[1]} offering: sacrifice ${cardName(x)}`, cost, offer: x.iid, quick: true });
    }
  }
  const all = [...raw, ...extra];
  if (instantFace(f) || sorceryTime(pid) || hasKw(c, 'flash') || !/as though it had flash/i.test(o)) return all;
  const out = [];
  for (const x of all) {
    if (x.quick || x.sorcery || (x.face || 0) !== 0 || !['normal', 'impulse', 'altcost'].includes(x.mode)) { out.push(x); continue; }
    let m;
    const line = o.replace(/\([^)]*\)/g, '').split('\n').find((l) => /cast (?:this spell|this creature|~)[^.]*as though it had flash/i.test(l)) || '';
    if ((m = line.match(/if you pay ((?:\{[^}]+\})+) more/i))) out.push(x.free ? { ...x, cost: m[1], free: undefined, quick: true } : { ...x, cost: `${x.cost || ''}${m[1]}`, quick: true, label: `${x.label} at instant speed (${m[1]} more)` });
    else if ((m = line.match(/if it targets (an? [^.]+?)\.?$/i))) { out.push(x); if (aimable(pid, c, m[1])) out.push({ ...x, quick: true, aimCost: { n: 0, at: m[1] }, label: `${x.label} at instant speed (target ${m[1]})` }); }
    else if ((m = line.match(/if X is (\d+) or less/i))) out.push({ ...x, quick: true, xMax: +m[1], label: `${x.label} at instant speed (X ${m[1]} or less)` });
    else if ((m = line.match(/if you (behold an? (\w+)) as an additional cost/i))) (['battlefield', 'hand'].some((z) => cardsIn(pid, z).some((y) => y.iid !== c.iid && hasSubtype(y, m[2]))) ? (y) => out.push(y) : () => out.push(x))({ ...x, quick: true, mode: 'altcost', other: m[1].toLowerCase(), label: `${x.label} at instant speed (${m[1]})` });
    else if (/if it's cast using teamwork/i.test(line)) out.push({ ...x, quick: true, mustTeam: true, label: `${x.label} at instant speed (teamwork)` });
    else if (/by tapping three untapped creatures you control with flying/i.test(line)) { if (altPayable(pid, c, 'tap three untapped creatures you control with flying')) out.push({ ...x, quick: true, mode: 'altcost', other: 'tap three untapped creatures you control with flying', label: `${x.label} at instant speed (tap three fliers)` }); }
    else {
      m = line.match(/(?:^|— )(?:If|As long as) (.+?), you may cast/i) || line.match(/as though it had flash if (.+?)\.?$/i);
      const free = /without paying its mana cost/i.test(line);
      if (!m || evalCond(m[1], { me: pid, src: c, did: [], unknown: [] }) === true) out.push({ ...x, quick: true, ...(free ? { cost: '', free: true, label: 'Cast without paying its mana cost' } : {}) });
      else out.push(x);
    }
  }
  return out;
}
// the card's own "costs {U} less …" and "costs {3} less if it targets …" (the second is its own way to cast it: cheaper, but aimed)
function selfPriced(pid, c, opt) {
  if (opt.free || !opt.cost || !/\{/.test(opt.cost)) return [opt];
  { // Morophon: "cost {W}{U}{B}{R}{G} less"; Jade Leech: "cost {G} more"; Killian: "Spells you cast that target a creature cost {2} less"
    const { less, more } = costPips(pid, c, c.zone, opt.face || 0);
    if (less.length || more.length) opt = { ...opt, cost: minusPips(opt.cost, less, cardsIn(pid, 'battlefield').some((x) => /costs \{[WUBRG]\} \(or \{1\}\) less/.test(DB[x.def].faces[0].oracle || ''))) + more.map((p) => `{${p}}`).join('') || '{0}' };
  }
  const f = DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0];
  const aimed = /\{\d+\}/.test(opt.cost) ? aimedDiscounts(pid, c, f) : [];
  if (aimed.length) return [...(/ to cast/.test(f.oracle || '') ? selfPricedOwn(pid, c, opt, f) : [opt]), ...aimed.map((a) => ({ ...opt, aimCost: a, label: `${opt.label} for {${a.n}} less (target ${a.say || a.at})` }))];
  return / to cast/.test(f.oracle || '') ? selfPricedOwn(pid, c, opt, f) : [opt];
}
// "Spells you cast that target a creature cost {2} less to cast" (Killian), "… that target this creature …" (Elderwood Scion), "Aura spells you cast that target enchanted creature cost {3} less" (Strong Back)
function aimedDiscounts(pid, c, f) {
  const aura = /\bAura\b/.test(f.typeLine || ''), words = (f.oracle || '').replace(/\([^)]*\)/g, '');
  if (!(aura || (/\b(?:Instant|Sorcery)\b/.test(f.typeLine || '') && /\btarget\b/i.test(words)))) return [];
  const out = [];
  for (const src of allBattlefields()) {
    if (src.phasedOut || abilitiesGone(src) || !/ that target /.test(oracle(src))) continue;
    for (const m of stripName(oracle(src), src).matchAll(/(?:^|\n|")(?:(Aura) )?spells( you cast| your opponents cast|) that target ([^.\n]+?) cost \{(\d+)\} less to cast/gi)) {
      if (m[1] && !aura) continue;
      if (/you/.test(m[2]) && !/opponents/.test(m[2]) && src.controller !== pid) continue;
      if (/opponents/.test(m[2]) && !opponents(src.controller).includes(pid)) continue;
      const self = /^(?:~|this creature|this permanent)$/i.test(m[3]) ? src : /^enchanted creature$/i.test(m[3]) ? src.attachedTo && card(src.attachedTo) : null;
      if (/^enchanted (?!creature)/i.test(m[3])) continue;
      if (self === undefined || (/^(?:~|this|enchanted)/i.test(m[3]) && !self)) continue;
      const could = (x) => canTarget(x, pid, c) && (aura ? /\bEnchant (?:creature|permanent)/i.test(words) : /\btarget (?:[a-z ,]*?)(?:creature|permanent)|any target/i.test(words));
      if (self) { if (could(self) && !(isAI(pid) && (/\bgets? \+|\bcounters? on target/i.test(words) || aura) !== (self.controller === pid))) out.push({ n: +m[4], at: '#' + self.iid, say: cardName(self) }); }
      else if (could({ ...src }) || /creature/.test(m[3])) { if ((aura ? /\bEnchant creature/i.test(words) : /\btarget (?:[a-z ,-]*?)creature|any target/i.test(words)) && allBattlefields().some((x) => isCreature(x) && canTarget(x, pid, c) && (!isAI(pid) || (/\bgets? \+|\bcounters? on target/i.test(words) ? x.controller === pid : x.controller !== pid)))) out.push({ n: +m[4], at: m[3].toLowerCase() }); }
    }
  }
  return out;
}
function selfPricedOwn(pid, c, opt, f) {
  const cls = selfCosts(stripName(f.oracle || '', c).replace(/\([^)]*\)/g, ''));
  if (!cls.length) return [opt];
  const o = { ...opt }, out = [o];
  for (const cl of cls) if (cl.pips.length && !cl.target && !cl.more) for (let k = selfCostTimes(pid, c, cl); k > 0; k--) o.cost = minusPips(o.cost, cl.pips);
  for (const cl of cls) {
    if (!cl.target || !aimable(pid, c, cl.target)) continue;
    const amt = `{${Math.abs(cl.n)}}`.replace('{0}', '') + cl.pips.map((p) => `{${p}}`).join('');
    if (cl.more) o.notAim = cl.target;
    out.push({ ...o, notAim: undefined, cost: cl.more ? o.cost + cl.pips.map((p) => `{${p}}`).join('') : minusPips(o.cost, cl.pips), aimCost: { n: cl.n, at: cl.target }, label: `${o.label} for ${amt} ${cl.more ? 'more' : 'less'} (target ${cl.target})` });
  }
  return out;
}
function castOptionsRaw(pid, c) {
  const d = DB[c.def];
  const zone = c.zone;
  const f0 = d.faces[0];
  const o0 = stripName(maxSpeedText(f0.oracle || '', pid) + given(c, f0), c);
  const opts = [];
  const add = (o) => opts.push({ face: 0, from: zone, ...o });
  const s = G.s;
  const ts = s.ts[pid];
  // Mystic Forge & co.: the top card of your library
  if (zone === 'library' && isLibraryTop(pid, c) && !isLandFace(f0)) {
    for (const o of topOptions(pid, c, f0, f0.manaCost || d.manaCost || '')) add(o);
    return opts;
  }
  if (zone === 'hand' || (zone === 'command' && c.isCommander)) {
    // a card with no mana cost (Lotus Bloom, Ancestral Vision) can't be cast normally — only suspended
    const noCost = !(f0.manaCost || d.manaCost) && !/\bLand\b/.test(f0.typeLine || '');
    // Asmoranomardicadaistinaculdacar: "As long as you've discarded a card this turn, you may pay {B/R} to cast this spell."
    if (noCost) { const am = o0.match(/(?:^|\n)As long as ([^,\n]+), you may pay ((?:\{[^}]+\})+) to cast (?:this spell|~)/); if (am && evalCond(am[1].toLowerCase(), { me: pid, src: c, did: [], unknown: [] }) === true) add({ mode: 'normal', label: `Cast for ${am[2]}`, cost: am[2] }); }
    if (!isLandFace(f0) && !noCost) add({ mode: 'normal', label: zone === 'command' ? `Cast commander (tax +${commanderTax(pid, c.iid)})` : d.faces[1] && (d.layout === 'split' || d.layout === 'modal_dfc') ? `Cast ${f0.name}` : 'Cast', cost: f0.manaCost || d.manaCost || '' });
    // Dracogenesis, Omniscience: "You may cast Dragon spells without paying their mana costs."
    // Yusri, Fortune's Flame (five flips won): "you may cast spells from your hand this turn without paying their mana costs"
    if (!isLandFace(f0) && zone === 'hand' && G.s.freeFromHand && G.s.freeFromHand[pid] === G.s.turn) add({ mode: 'normal', label: 'Cast without paying its mana cost (this turn)', cost: '', free: true });
    if (d.layout === 'split' && d.faces[1]) {
      add({ mode: 'normal', face: 1, label: `Cast ${d.faces[1].name}`, cost: d.faces[1].manaCost });
      if (/\bFuse\b/.test(d.faces[1].oracle || '') && zone === 'hand') add({ mode: 'fuse', label: 'Cast both halves (fuse)', cost: f0.manaCost + d.faces[1].manaCost });
      if (/\bAftermath\b/.test(d.faces[1].oracle || '')) opts.splice(opts.findIndex((x) => x.face === 1), 1);
    }
    // an Omen half is never an Adventure, even if the card data calls the card one
    if (d.layout === 'adventure' && d.faces[1] && /\bOmen\b/.test(d.faces[1].typeLine || '')) add({ mode: 'omen', face: 1, label: `Cast ${d.faces[1].name} (Omen)`, cost: d.faces[1].manaCost });
    else if (d.layout === 'adventure' && d.faces[1]) add({ mode: 'adventure', face: 1, label: `Cast ${d.faces[1].name} (Adventure)`, cost: d.faces[1].manaCost });
    if ((d.layout === 'modal_dfc' || d.layout === 'omen') && d.faces[1] && !isLandFace(d.faces[1])) add({ mode: d.layout === 'omen' ? 'omen' : 'back', face: 1, label: `Cast ${d.faces[1].name}${d.layout === 'omen' ? ' (Omen)' : ''}`, cost: d.faces[1].manaCost });
    let m;
    const alts = [
      ['Dash', 'dash'], ['Evoke', 'evoke'], ['Blitz', 'blitz'], ['Bestow', 'bestow'], ['Overload', 'overload'], ['Surge', 'surge'],
      ['Spectacle', 'spectacle'], ['Prowl', 'prowl'], ['Emerge', 'emerge'], ['Warp', 'warp'], ['Freerunning', 'freerunning'], ['Web-slinging', 'webslinging'],
      ['Sneak', 'sneak'],
    ];
    for (const [kw, mode] of alts) {
      // Ashling, the Limitless: "Elemental permanent spells you cast from your hand gain evoke {4} as you cast them."
      const given = kw === 'Evoke' && zone === 'hand' && !/Instant|Sorcery/.test((f0.typeLine || '').split('—')[0]) && (/\bElemental\b/.test(f0.typeLine || '') || hasKw(c, 'changeling')) && cardsIn(pid, 'battlefield').map((x) => !x.phasedOut && !abilitiesGone(x) && oracle(x).match(/(?:^|\n)Elemental permanent spells you cast from your hand gain evoke ((?:\{[^}]+\})+)/)).find(Boolean);
      const price = kwPrice(o0, kw) || (given && { mana: given[1] }), cost = price && (price.mana || '{0}');
      if (!cost || (price.other && !altPayable(pid, c, price.other))) continue;
      if (mode === 'surge' && ts.spells < 1) continue;
      if (mode === 'spectacle' && !opponents(pid).some((o) => (s.ts[o] || {}).lifeLost > 0)) continue;
      // prowl: combat damage from a creature that shares a creature type; freerunning: from an Assassin or a commander
      const types = (f0.typeLine || '').split('—').slice(1).join(' ').trim().split(/\s+/).filter(Boolean);
      if (mode === 'prowl' && !(ts.hitBy || []).some((h) => h.all || types.some((w) => h.types.split(/\s+/).includes(w)))) continue;
      if (mode === 'freerunning' && !(ts.hitBy || []).some((h) => h.all || h.cmd || /\bAssassin\b/.test(h.types))) continue;
      if (mode === 'webslinging' && !cardsIn(pid, 'battlefield').some((x) => isCreature(x) && x.tapped)) continue;
      if (mode === 'sneak' && !(s.active === pid && unblockedAttackers(pid).length)) continue;
      add({ mode, label: `${kw} ${[price.mana, price.other].filter(Boolean).join(', ')}`, cost, ...(price.other ? { other: price.other } : {}) });
    }
    // "You may pay {W} and tap four untapped creatures you control with flying rather than pay this spell's mana cost." (Sephara, Force of Will…)
    if ((m = o0.match(/(?:^|\n)You may (.+?) rather than pay (?:this spell's|~'s) mana cost\./i)) && !/^cast\b/i.test(m[1])) {
      let rest = m[1];
      let mana = '';
      const pm = rest.match(/\bpay ((?:\{[^}]+\})+)(?:,? and |, |$)/i);
      if (pm) {
        mana = pm[1];
        rest = rest.replace(pm[0], '').replace(/^,? ?and /i, '').trim();
      }
      if (altPayable(pid, c, rest)) add({ mode: 'altcost', label: `Alternative cost: ${m[1]}`, cost: mana, other: rest || undefined, free: !mana && !rest ? true : undefined });
    }
    if (!(s.players[pid].castGame > 0) && /If this spell is the first spell you've cast this game, you may cast it without paying its mana cost/i.test(o0) && c.zone === 'hand') add({ mode: 'alt', label: 'Cast for free (first spell of the game)', cost: '', free: true });
    // Invigorate: "If you control a Forest, rather than pay this spell's mana cost, you may have an opponent gain 3 life."
    if ((m = o0.match(/(?:^|\n)If ([^,\n]+), rather than pay (?:this spell's|~'s) mana cost, you may (have an opponent gain \d+ life)\./i))) {
      let ok = false;
      try { ok = !!evalCond(m[1].trim().toLowerCase(), { me: pid, src: c }); } catch (e) { ok = false; }
      if (ok && opponents(pid).some(inGame)) add({ mode: 'altcost', label: `Alternative cost: ${m[2]}`, cost: '', other: m[2] });
    }
    // Ramosian Rally, Orim's Cure: "If you control a Plains, you may tap an untapped creature you control rather than pay this spell's mana cost."
    if ((m = o0.match(/(?:^|\n)If ([^,\n]+), you may ((?!pay \{|cast )[^.\n]+?) rather than pay (?:this spell's|~'s) mana cost\./i))) {
      let ok = false;
      try { ok = !!evalCond(m[1].trim().toLowerCase(), { me: pid, src: c }); } catch (e) { ok = false; }
      if (ok && altPayable(pid, c, m[2])) add({ mode: 'altcost', label: `Alternative cost: ${m[2]}`, cost: '', other: m[2] });
    }
    // Mindbreak Trap and the other Traps: "If an opponent cast three or more spells this turn, you may pay {0} rather than pay this spell's mana cost."
    if ((m = o0.match(/(?:^|\n)If ([^,\n]+), you may pay ((?:\{[^}]+\})+) rather than pay (?:this spell's|~'s|[^.\n]+?'s) mana cost\./i))) {
      const cond = m[1].trim();
      let ok = false;
      try { ok = !!evalCond(cond.toLowerCase(), { me: pid, src: c }); } catch (e) { ok = false; }
      if (ok) add({ mode: 'altcost', label: `Alternative cost: ${m[2]} (${cond})`, cost: m[2] === '{0}' ? '' : m[2], free: m[2] === '{0}' ? true : undefined });
    }
    // Deadly Rollick, Fierce Guardianship, Deflecting Swat: "If you control a commander, you may cast this spell without paying its mana cost."
    if ((m = o0.match(/(?:^|\n)If ([^,\n]+), you may cast (?:this spell|~) without paying its mana cost\./i))) {
      const cond = m[1].trim();
      const ok = /^you control a commander$/i.test(cond) ? cardsIn(pid, 'battlefield').some((x) => x.isCommander)
        : (() => { try { return !!evalCond(cond.toLowerCase(), { me: pid, src: c }); } catch (e) { return false; } })();
      if (ok) add({ mode: 'freecast', label: `Cast without paying its mana cost (${cond})`, cost: '', free: true });
    }
    if ((m = o0.match(/(?:^|\n)Prototype ((?:\{[^}]+\})+) — (\d+)\/(\d+)/))) add({ mode: 'prototype', label: `Prototype ${m[1]} (${m[2]}/${m[3]})`, cost: m[1], proto: { p: +m[2], t: +m[3], cost: m[1] } });
    if ((m = o0.match(/(?:^|\n)Cleave ((?:\{[^}]+\})+)/))) add({ mode: 'cleave', label: `Cleave ${m[1]}`, cost: m[1] });
    if ((m = o0.match(/(?:^|\n)More Than Meets the Eye ((?:\{[^}]+\})+)/)) && d.faces[1]) add({ mode: 'mtmte', face: 1, label: `More Than Meets the Eye ${m[1]} (${d.faces[1].name})`, cost: m[1] });
    if ((m = o0.match(/(?:^|\n)Mutate ((?:\{[^}]+\})+)/))) {
      if (cardsIn(pid, 'battlefield').some((x) => isCreature(x) && !hasSubtype(x, 'Human') && x.owner === pid)) add({ mode: 'mutate', label: `Mutate ${m[1]}`, cost: m[1] });
    }
    if ((m = o0.match(/(?:^|\n)Awaken (\d+)—((?:\{[^}]+\})+)/))) add({ mode: 'awaken', label: `Awaken ${m[1]} — ${m[2]}`, cost: m[2], awaken: +m[1] });
    if ((m = o0.match(/(?:^|\n)Impending (\d+)—((?:\{[^}]+\})+)/))) add({ mode: 'impending', label: `Impending ${m[1]} — ${m[2]}`, cost: m[2], impending: +m[1] });
    if (/(?:^|\n)(?:Morph|Megamorph|Disguise)[ —]/.test(o0)) add({ mode: 'faceDown', label: 'Cast face down for {3}', cost: '{3}' });
    // World War Hulk I: "The next red or green creature spell you cast this turn can be cast without paying its mana cost."
    if (s.freeNext && s.freeNext[pid] && s.freeNext[pid].turn === s.turn && !isLandFace(f0) && matchesAny(c, s.freeNext[pid].filter)) add({ mode: 'normal', label: `Cast without paying its mana cost (${s.freeNext[pid].from})`, cost: '', free: true });
    // Marshland Bloodcaster: "Rather than pay the mana cost of the next spell you cast this turn, you may pay life equal to that spell's mana value."
    if (s.lifeCostNext && s.lifeCostNext[pid] === s.turn && !isLandFace(f0)) { const mv = DB[c.def].cmc || 0; if (s.players[pid].life > mv) add({ mode: 'altcost', label: `Pay ${mv} life instead of its mana cost`, cost: '', free: true, payLife: mv }); }
  }
  if (zone !== 'graveyard' && /You may cast (?:~|this card) from your graveyard, but not from anywhere else/i.test(o0)) return []; // Haakon
  if (zone === 'graveyard') {
    let a;
    // Coram, the Undertaker: "During each of your turns, you may play a land and cast a spell from among cards in graveyards that were
    // put there from libraries this turn."
    if (c.fromLibTurn === s.turn && s.active === pid && !isLandFace(f0) && !(s.coramSpell && s.coramSpell[pid] === s.turn)
      && cardsIn(pid, 'battlefield').some((x) => /cast a spell from among cards in graveyards that were put there from libraries this turn/i.test(oracle(x))))
      add({ mode: 'coram', label: 'Cast (milled this turn)', cost: f0.manaCost || d.manaCost || '' });
    // Locke, Treasure Hunter: "Until end of turn, you may cast a spell from among those cards."
    if (((c.mayCastFromGy === pid && c.mayCastFromGyTurn === s.turn) || (c.owner === pid && (s.yawgWill || []).some((x) => x.turn === s.turn && x.pid === pid))) && !isLandFace(f0)) add({ mode: 'impulse', label: 'Cast from graveyard (this turn)', cost: f0.manaCost || d.manaCost });
    // Hildibrand Manderville: "you may cast it from your graveyard as an Adventure until the end of your next turn"
    if (c.advFromGyUntil >= s.turn && c.advFromGyBy === pid && d.layout === 'adventure' && d.faces[1]) add({ mode: 'adventure', face: 1, label: `Cast ${d.faces[1].name} (Adventure, from graveyard)`, cost: d.faces[1].manaCost });
    // Ninja Teen: "Creature cards in your graveyard have sneak {3}{B}."
    if (s.active === pid && c.owner === pid && /\bCreature\b/.test(f0.typeLine || '') && unblockedAttackers(pid).length) for (const x of cardsIn(pid, 'battlefield')) {
      const q = !x.phasedOut && !abilitiesGone(x) && oracle(x).match(/(?:^|\n)Creature cards in your graveyard have sneak ((?:\{[^}]+\})+)/i);
      if (q) { add({ mode: 'sneak', label: `Sneak ${q[1]} (${cardName(x)})`, cost: q[1] }); break; }
    }
    if ((a = altCostAny(o0, 'Flashback'))) add({ mode: 'flashback', label: `Flashback ${a.mana}${a.other ? ' — ' + a.other : ''}`, cost: a.mana, other: a.other });
    else if (c.grantedFlashback && c.grantedFlashbackTurn === s.turn) add({ mode: 'flashback', label: `Flashback ${c.grantedFlashback}`, cost: c.grantedFlashback });
    else if (c.tempFlashback === s.turn && !isLandFace(f0)) add({ mode: 'flashback', label: `Flashback ${c.tempFlashCost || f0.manaCost}`, cost: c.tempFlashCost || f0.manaCost });
    if (c.grantedEscape && c.grantedEscapeTurn === s.turn && !altCostAny(o0, 'Escape')) add({ mode: 'escape', label: `Escape ${f0.manaCost || d.manaCost}, exile two other cards`, cost: f0.manaCost || d.manaCost, other: 'Exile two other cards from your graveyard' }); // Desdemona
    if ((a = altCostAny(o0, 'Escape'))) add({ mode: 'escape', label: `Escape ${a.mana}${a.other ? ', ' + a.other : ''}`, cost: a.mana, other: a.other });
    if (/Jump-start/.test(c.eotText || '')) add({ mode: 'jumpstart', label: 'Jump-start (discard a card)', cost: f0.manaCost });
    else if (/(?:^|\n)Jump-start\b/.test(o0)) add({ mode: 'jumpstart', label: 'Jump-start (discard a card)', cost: f0.manaCost });
    // Six: "During your turn, nonland permanent cards in your graveyard have retrace."
    const sixRetrace = s.active === pid && !isLandFace(f0) && isPermanentCard({ faces: [f0] })
      && cardsIn(pid, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /During your turn, nonland permanent cards in your graveyard have retrace/i.test(oracle(x)));
    if ((/(?:^|\n)Retrace\b/.test(o0) || sixRetrace) && cardsIn(pid, 'hand').some((x) => x.iid !== c.iid && isLand(x))) add({ mode: 'retrace', label: 'Retrace (discard a land)', cost: f0.manaCost });
    if (d.layout === 'split' && d.faces[1] && /\bAftermath\b/.test(d.faces[1].oracle || '')) add({ mode: 'aftermath', face: 1, label: `Cast ${d.faces[1].name} (Aftermath)`, cost: d.faces[1].manaCost });
    const dist = altCost(o0, 'Disturb');
    if (dist && d.faces[1]) add({ mode: 'disturb', face: 1, label: `Disturb ${dist}`, cost: dist });
    const harm = altCost(o0, 'Harmonize');
    if (harm) add({ mode: 'harmonize', label: `Harmonize ${harm}`, cost: harm });
    const may = altCost(o0, 'Mayhem');
    if (may && ts.discarded.includes(c.iid)) add({ mode: 'mayhem', label: `Mayhem ${may}`, cost: may });
    // "You may cast this card from your graveyard …", Lurrus, Karador, Muldrotha, Kess … (permits.js)
    if (!isLandFace(f0)) for (const p of gravePermits(pid, c)) {
      if (!p.spell) continue;
      if (p.using) { for (const o of castOptionsRaw(pid, { ...c, zone: 'hand' })) if (o.mode === p.using) add({ ...o, label: `${o.label} (from graveyard)` }); continue; }
      if (p.other && !altPayable(pid, c, p.other)) continue;
      if (p.removeCounters && cardsIn(pid, 'battlefield').filter(isCreature).reduce((a, x) => a + Object.entries(x.counters || {}).reduce((b, [k, v]) => b + (k === 'loyalty' ? 0 : Math.max(0, v)), 0), 0) < p.removeCounters) continue;
      const base = p.cost || f0.manaCost || d.manaCost || '', how = p.other || (p.removeCounters ? `Remove ${p.removeCounters} counters` : '');
      add({ mode: p.self ? 'fromGraveyard' : 'gyPermit', permitSrc: p.src, permit: p, label: `Cast from graveyard${p.name ? ` (${p.name})` : ''}${how ? `: ${how}` : ''}`, cost: p.more ? `{${p.more}}${base}` : base, ...(p.other ? { other: p.other } : {}), ...(p.removeCounters ? { removeCounters: p.removeCounters } : {}) });
    }
    if (cardsIn(pid, 'battlefield').some((x) => /Spells you cast from your graveyard cost|each nonland card in your graveyard has mayhem/i.test(oracle(x))) && ts.discarded.includes(c.iid) && !isLandFace(f0) && !may)
      add({ mode: 'mayhem', label: `Mayhem ${f0.manaCost}`, cost: f0.manaCost });
  }
  if (zone === 'exile') {
    if (c.qDeck === pid && s.active === pid && cardsIn(pid, 'hand').length) add({ mode: 'qDeck', label: `Exile a card from hand: cast a copy (${f0.manaCost || '{0}'})`, cost: f0.manaCost || '{0}' }); // Q, Stacking the Deck
    if (c.foretold && c.foretoldTurn < s.turn) {
      const fc = c.foretellCost || altCost(o0, 'Foretell'); // Ethereal Valkyrie gives a card a foretell cost
      if (fc) add({ mode: 'foretold', label: `Cast foretold (${fc})`, cost: fc });
    }
    if (c.plotted && c.plottedTurn < s.turn) add({ mode: 'plotted', label: 'Cast plotted card (free)', cost: '', free: true, sorcery: true });
    if (c.onAdventure) add({ mode: 'normal', label: `Cast ${f0.name} (from Adventure)`, cost: f0.manaCost });
    const anyMana = c.anyColorMana || (c.owner !== pid && cardsIn(pid, 'battlefield').some((x) => /You may spend mana as though it were mana of any color to cast spells you don't own/i.test(oracle(x))));
    // Ian Malcolm: only while he's on the battlefield, and one spell each turn
    if (c.playWhileType && !cardsIn(pid, 'battlefield').some((x) => hasSubtype(x, c.playWhileType) && isType(x, 'Planeswalker'))) return opts; // Lukka
    const ianOk = (!c.playFrom || s.turn >= c.playFrom) && (!c.ianSrc || (card(c.ianSrc) && card(c.ianSrc).zone === 'battlefield' && (s.ianUsed || {})[pid + ':' + c.ianSrc] !== s.turn));
    const neyaliOk = (!c.playIfTokenAttacked || !!(s.ts[pid] || {}).tokenAttacked) && (!c.playIfNtSac || !!(s.ts[pid] || {}).ntSac) && (!c.playIfCmdAttacked || !!(s.ts[pid] || {}).cmdAttacked);
    if (c.mayPlay === pid && !viaSource(c) && (c.mayPlayUntil || 0) >= s.turn && !isLandFace(f0) && (!c.myTurnOnly || s.active === pid) && ianOk && neyaliOk) add({ mode: 'impulse', label: anyMana ? 'Cast from exile (mana of any color)' : 'Cast from exile', cost: anyMana ? anyColorCost(f0.manaCost || d.manaCost) : f0.manaCost || d.manaCost });
    if (c.mayPlayFree === pid && (c.mayPlayFreeUntil ?? 1e9) >= s.turn && !isLandFace(f0)) add({ mode: 'hideaway', label: c.lifeOnCast ? `Cast for ${d.cmc || 0} life` : 'Cast for free', cost: '', free: true });
    if (c.warped) add({ mode: 'normal', label: 'Cast (warped earlier)', cost: f0.manaCost });
  }
  // "You may cast spells from among cards exiled with ~" (Nightveil Specter, Valgavoth …)
  if ((zone === 'exile' || zone === 'graveyard') && !isLandFace(f0)) for (const p of linkedPermits(pid, c)) {
    if (!p.spell) continue;
    const cost = f0.manaCost || d.manaCost || '', how = p.free ? 'free' : p.payLife !== undefined ? `pay ${p.payLife} life` : p.removeCounters ? `remove ${p.removeCounters} counters` : p.anyMana ? 'mana of any color' : '';
    add({ mode: p.once ? 'handPermit' : 'impulse', permitSrc: p.once ? p.src : undefined, linkSrc: p.src, label: `Cast from ${zone} (${p.name}${how ? `: ${how}` : ''})`, cost: p.free || p.payLife !== undefined ? '' : p.anyMana ? anyColorCost(cost) : cost,
      ...(p.free || p.payLife !== undefined ? { free: true } : {}), ...(p.payLife ? { payLife: p.payLife } : {}), ...(p.quick ? { quick: true } : {}), ...(p.removeCounters ? { removeCounters: p.removeCounters } : {}), ...(p.finality ? { finality: true } : {}), ...(p.after ? { after: p.after } : {}) });
  }
  return opts.filter((x) => x.cost !== undefined);
}

// Can the non-mana part of an alternative cost be paid right now? (only checks what's easy to check)
export function altPayable(pid, c, text) {
  const t = String(text || '').toLowerCase();
  const W = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  let m;
  if ((m = t.match(/tap (a|an|one|two|three|four|five|six|\d+) untapped ([a-z ]+?)s? you control(?: with ([a-z ]+))?(?:$|,| and)/))) {
    const k = W[m[1]] || +m[1];
    const pool = cardsIn(pid, 'battlefield').filter((x) => !x.tapped && matchesFilter(x, m[2]) && (!m[3] || hasKw(x, m[3])));
    if (pool.length < k) return false;
  }
  if ((m = t.match(/pay (\d+) life/)) && G.s.players[pid].life < +m[1]) return false;
  if ((m = t.match(/\bpay (?:(\w+) \{e\}|((?:\{e\})+))/)) && ((G.s.players[pid].counters || {}).energy || 0) < (m[2] ? m[2].length / 3 : NUM[m[1]] || 0)) return false;
  // enough to sacrifice, discard, return, reveal or exile
  for (const q of t.split(/, and |, | and (?=sacrifice|discard|pay|exile|tap|return|remove|reveal)/)) {
    const cnt = (z) => NUM[z] || +z || 1, own = (z) => (q2) => cardsIn(pid, z).filter((x) => x.iid !== c.iid && q2(x)).length;
    const kind = (k) => (x) => !k || k.trim().split(/ (?:or|and\/or) /).some((w) => { const v = w.replace(/^(?:an? |other |another )/, '').trim(); return !v || (x.zone === 'battlefield' ? matchesFilter(x, v) : matchesFilter(x, `${v} card`)); });
    if ((m = q.match(/^sacrifice (an?|another|two|three|four|five) (?:other )?([a-z /]+?)$/)) && own('battlefield')(kind(m[2].replace(/s$/, ''))) < cnt(m[1])) return false;
    if ((m = q.match(/^discard (an?|two|three|four) ?([a-z ]*?) ?cards?(?: at random)?$/)) && own('hand')(kind(m[2])) < cnt(m[1])) return false;
    if ((m = q.match(/^reveal an? ([a-z]+) card in your hand$/)) && !own('hand')(kind(m[1]))) return false;
    if ((m = q.match(/^exile (an?|another|two|three|four|five|six|seven|eight|\d+) (?:other )?([a-z /]*?) ?cards? from your graveyard$/)) && own('graveyard')(kind(m[2])) < cnt(m[1])) return false;
    if ((m = q.match(/^return a creature you control other than (\S+) to its owner's hand$/)) && !own('battlefield')((x) => isCreature(x) && !cardName(x).toLowerCase().startsWith(m[1]))) return false;
    if ((m = q.match(/^return (an?|two) ([a-z ]+?)s? you control to (?:its|their) owner's hand$/)) && own('battlefield')(kind(m[2])) < cnt(m[1])) return false;
  }
  if ((m = t.match(/collect evidence (\d+)/)) && cardsIn(pid, 'graveyard').filter((x) => x.iid !== c.iid).reduce((a, x) => a + (DB[x.def].cmc || 0), 0) < +m[1]) return false;
  if ((m = t.match(/exile (?:a|an) ([a-z ]+?) card from your hand/)) && !cardsIn(pid, 'hand').some((x) => x.iid !== c.iid && matchesFilter(x, m[1]))) return false;
  return true;
}

// City in a Bottle: nobody casts spells or plays lands first printed in Arabian Nights
export const bottled = (c) => oldSetOf(DB[c.def].name) === 'arabian nights' && seats().some((q) => cardsIn(q, 'battlefield').some((x) => DB[x.def].name === 'City in a Bottle' && !x.faceDown));
// "You may spend mana as though it were mana of any color to cast those spells": colored symbols become generic
function anyColorCost(cost) {
  let gen = 0;
  const keep = [];
  for (const sym of String(cost || '').match(/\{[^}]+\}/g) || []) {
    const v = sym.slice(1, -1);
    if (/^\d+$/.test(v)) gen += +v;
    else if (/^[WUBRG](?:\/[WUBRGP])?$|^[WUBRG]\/P$|^2\/[WUBRG]$/.test(v)) gen += /^2\//.test(v) ? 2 : 1;
    else keep.push(sym);
  }
  return keep.join('') + (gen ? `{${gen}}` : keep.length ? '' : '{0}');
}

// "This spell costs {2} less to cast if a creature died this turn", "{U} less for each …", "{3} less if it targets a tapped creature":
// one entry per clause, { n: generic, pips: ['U'], sign folded in, cond, each, target }
const selfCostSeen = new Map();
function selfCosts(o) {
  let v = selfCostSeen.get(o);
  if (v) return v;
  v = [];
  for (const m of String(o || '').matchAll(/(?:^|\n|\. |— )(?:(during|as long as|if) ([^,.\n]+), )?(?:this spell|~) costs? ((?:\{[^}]+\})+) (less|more) to cast([^.\n]*)(?=\.|\n|$)/gi)) {
    let amt = m[3], dir = m[4].toLowerCase(), rest = m[1] ? ` ${m[1]} ${m[2]}` : m[5];
    for (;;) {
      const nx = rest.match(/^(.*?) and (?:costs? )?((?:\{[^}]+\})+) (less|more) to cast(.*)$/i);
      const tail = (nx ? nx[1] : rest).trim().toLowerCase();
      const syms = amt.match(/\{[^}]+\}/g).map((x) => x.slice(1, -1)), sg = dir === 'more' ? -1 : 1;
      if (!syms.some((x) => /^X$/i.test(x)) && tail && !/ this way$|beyond the first/.test(tail)) {
        const cl = { n: sg * syms.filter((x) => /^\d+$/.test(x)).reduce((a, x) => a + +x, 0), pips: syms.filter((x) => !/^\d+$/.test(x)), more: sg < 0 };
        let q;
        if ((q = tail.match(/^if it targets (.+)$/))) cl.target = q[1];
        else if ((q = tail.match(/^for each (.+)$/))) cl.each = q[1];
        else if ((q = tail.match(/^(?:if|as long as) (.+)$/))) cl.cond = q[1];
        else if (/^during /.test(tail)) cl.when = tail;
        else cl.cond = null;
        if (cl.cond !== null) v.push(cl);
      }
      if (!nx) break;
      [amt, dir, rest] = [nx[2], nx[3].toLowerCase(), ' ' + nx[4].trim()];
    }
  }
  selfCostSeen.set(o, v);
  return v;
}
// how many times a clause applies right now
function selfCostTimes(pid, c, cl) {
  if (cl.each) {
    const v = selfEach(pid, cl.each);
    return Math.max(0, v !== null ? v : countPhrase(pid, cl.each, helpers, c.iid) || 0);
  }
  if (cl.when) return (/^during your turn$/.test(cl.when) ? G.s.active === pid : /^during your end step$/.test(cl.when) ? G.s.active === pid && G.s.step === 'end' : /^during turns other than yours$/.test(cl.when) ? G.s.active !== pid : false) ? 1 : 0;
  if (/^(?:it's bargained|evidence was collected)$/.test(cl.cond)) return 0; // known only once the cost is paid (castSpell)
  const own = selfCond(pid, cl.cond);
  if (own !== null) return own ? 1 : 0;
  try { return evalCond(cl.cond, { me: pid, src: c, did: [], unknown: [], casting: true }) === true ? 1 : 0; } catch (e) { return 0; }
}
const isWord = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const creatureTypes = (x) => (isCreature(x) ? (typeLine(x).split('—')[1] || '').trim().split(/\s+/).filter(Boolean) : []);
function selfEach(pid, each) {
  const mine = cardsIn(pid, 'battlefield').filter((x) => !x.phasedOut), ts = (G.s.ts || {})[pid] || {};
  let q;
  if (/^creature type among creatures you control$/.test(each)) return new Set(mine.flatMap(creatureTypes)).size;
  if (/^modified creature you control$/.test(each)) return mine.filter((x) => isCreature(x) && isModified(x)).length;
  if ((q = each.match(/^creature you control with power (\d+) or greater$/))) return mine.filter((x) => isCreature(x) && power(x) >= +q[1]).length;
  if (/^instant and sorcery spell you've cast this turn$/.test(each)) return (ts.castSpells || []).filter((x) => /\b(?:Instant|Sorcery)\b/.test(x.tl)).length;
  return null;
}
function selfCond(pid, cond) {
  const mine = cardsIn(pid, 'battlefield').filter((x) => !x.phasedOut), ts = (G.s.ts || {})[pid] || {}, foes = opponents(pid).filter(inGame), cast = ts.castSpells || [];
  let q;
  if ((q = cond.match(/^there are (\w+) or more nonland permanents on the battlefield$/))) return seats().flatMap((k) => cardsIn(k, 'battlefield')).filter((x) => !isLand(x)).length >= isWord[q[1]];
  if ((q = cond.match(/^you have (\w+) or more instant and\/or sorcery cards in your graveyard$/))) return cardsIn(pid, 'graveyard').filter((x) => /\b(?:Instant|Sorcery)\b/.test(DB[x.def].typeLine || '')).length >= isWord[q[1]];
  if (/^a player's life total is less than or equal to half their starting life total$/.test(cond)) return seats().filter(inGame).some((k) => G.s.players[k].life <= ((G.settings || {}).startingLife || 40) / 2);
  if (/^you've cast another spell this turn$/.test(cond)) return (ts.spells || 0) > 0;
  if (/^you've cast a noncreature spell this turn$/.test(cond)) return cast.some((x) => !/\bCreature\b/.test(x.tl));
  if (/^you've cast (?:an|another) instant or sorcery spell this turn$/.test(cond)) return cast.some((x) => /\b(?:Instant|Sorcery)\b/.test(x.tl));
  if ((q = cond.match(/^your opponents control (\w+) or more creatures$/))) return foes.reduce((a, k) => a + cardsIn(k, 'battlefield').filter(isCreature).length, 0) >= isWord[q[1]];
  if (/^an opponent controls no basic lands$/.test(cond)) return foes.some((k) => !cardsIn(k, 'battlefield').some((x) => isLand(x) && /\bBasic\b/.test(typeLine(x))));
  if (/^you control a human creature and a non-human creature$/.test(cond)) return mine.some((x) => isCreature(x) && hasSubtype(x, 'Human')) && mine.some((x) => isCreature(x) && !hasSubtype(x, 'Human'));
  if (/^you control at least two creatures that share a creature type$/.test(cond)) { const cs = mine.filter(isCreature); return cs.some((a, i) => cs.slice(i + 1).some((b) => creatureTypes(a).some((t) => hasSubtype(b, t)) || creatureTypes(b).some((t) => hasSubtype(a, t)))); }
  if ((q = cond.match(/^an opponent has drawn (\w+) or more cards this turn$/))) return foes.some((k) => (((G.s.ts || {})[k] || {}).drawn || 0) >= isWord[q[1]]);
  if (/^a creature is attacking you$/.test(cond)) return ((G.s.combat || {}).attackers || []).some((i) => card(i) && card(i).controller !== pid && ((G.s.combat.targets || {})[i] || pid) === pid);
  if (/^a player attacked you during their last turn$/.test(cond)) return foes.some((k) => { const l = (G.s.attackLog || {})[k]; return !!l && l.targets.includes(pid); });
  if (/^a creature left the battlefield under your control this turn$/.test(cond)) return (G.s.leftTurn || {}).turn === G.s.turn && !!(G.s.leftTurn.creature || {})[pid];
  if (/^a nonland permanent left the battlefield this turn or a spell was warped this turn$/.test(cond)) return ((G.s.leftTurn || {}).turn === G.s.turn && !!G.s.leftTurn.nonland) || !!(G.s.ts || {}).warped;
  return null;
}
// is there something this spell could target that makes it cheaper? (the AI only counts targets it would want)
function aimable(pid, c, phrase) {
  const p = phrase.replace(/^(?:an?|another) /, '');
  let q;
  if (/\bspell\b/.test(p)) {
    const sp = [G.s.stack && card(G.s.stack.iid), G.s.pstack && card(G.s.pstack.iid)].find((x) => x && x.zone === 'stack' && x.controller !== pid);
    return !!sp && aimFits(sp, phrase, pid, c);
  }
  if ((q = p.match(/^(.+?) cards?\b(.*)$/))) return seats().flatMap((k) => cardsIn(k, 'graveyard')).some((x) => aimFits(x, phrase, pid, c));
  const helps = !/\bgain control\b/i.test(oracle(c)) && /\bgets? \+|\bcounters? on target|you control|enchanted [a-z]+ has (?:indestructible|hexproof|protection|flying|ward)/i.test(oracle(c));
  return legalTargets(p, pid, c).some((x) => !isAI(pid) || / you control\b/.test(p) || (helps ? x.controller === pid : x.controller !== pid));
}
// or1: "costs {U} (or {1}) less" (Eluge): with no {U} left, one generic mana instead
const minusPips = (cost, pips, or1 = false) => pips.reduce((a, p) => (or1 && !a.includes(`{${p}}`) ? a.replace(/\{([1-9]\d*)\}/, (m, d) => (+d > 1 ? `{${+d - 1}}` : '')) : a.replace(`{${p}}`, '')), cost);
// Generic mana added or removed by the card itself and the battlefield.
function undauntedSlot(u, tl) {
  if (u.art && /\bArtifact\b/.test(tl) && /\bCreature\b/.test(tl)) return 'art';
  if (u.space && /\bSpacecraft\b/.test(tl)) return 'space';
  return null;
}
// "The first face-down creature spell you cast each turn costs {3} less to cast" (Kadena), "Face-down creature spells you cast cost {1} less" (Dream Chisel)
function faceDownChange(pid) {
  let n = 0;
  for (const src of cardsIn(pid, 'battlefield')) {
    if (src.phasedOut || abilitiesGone(src)) continue;
    let m;
    if ((m = oracle(src).match(/The first face-down creature spell you cast each turn costs \{(\d+)\} less to cast/)) && !(((G.s.ts || {})[pid] || {}).faceDownCast > 0)) n -= +m[1];
    if ((m = oracle(src).match(/Face-down creature spells you cast cost \{(\d+)\} less to cast/))) n -= +m[1];
  }
  return n;
}
function genericAdjust(pid, c, opt) {
  const d = DB[c.def];
  const f = d.faces[opt.face || 0] || d.faces[0];
  // (reminder text out: Affinity's "(This spell costs {1} less to cast for each artifact you control.)" was counted twice)
  const o = stripName((f.oracle || '') + given(c, f), c).replace(/\([^)]*\)/g, '');
  let delta = costDelta(pid, c, c.zone, opt.face || 0) + kwCostChange(pid, { flashback: 'flashback', dash: 'dash', blitz: 'blitz', escape: 'escape', evoke: 'evoke', madness: 'madness' }[opt.mode]);
  if (opt.mode === 'faceDown') delta += faceDownChange(pid);
  if (c.zone === 'command' && c.isCommander) delta += commanderTax(pid, c.iid);
  // Soul Partition: "A spell cast by an opponent this way costs {2} more to cast."
  if (c.zone === 'exile' && c.costMoreFromExile && opponents(c.costMoreFromExile.by).includes(pid)) delta += c.costMoreFromExile.n;
  // Panoptic Projektor: "The next face-down creature spell you cast this turn costs {3} less to cast."
  if (opt.mode === 'faceDown' && G.s.faceDownDiscount && G.s.faceDownDiscount[pid] && G.s.faceDownDiscount[pid].turn === G.s.turn) delta -= G.s.faceDownDiscount[pid].n;
  let m;
  if ((m = o.match(/(?:This spell|~) costs \{X\} less to cast, where X is (?:the number of |your |the total )?([^.]+)\./i))) delta -= countPhrase(pid, m[1], helpers, c.iid) || 0;
  for (const cl of selfCosts(o)) if (cl.n && !cl.target) delta -= cl.n * selfCostTimes(pid, c, cl);
  if (opt.aimCost) delta -= opt.aimCost.n;
  if (/for each other artifact or creature you've sacrificed this turn/i.test(o)) delta -= 2 * (((G.s.ts || {})[pid] || {}).sacTypes || []).filter((t) => /Artifact|Creature/.test(t)).length; // Dargo
  if ((m = o.match(/(?:^|\n|, )Affinity for ([^\n(]+)/i))) delta -= countPhrase(pid, m[1].trim() + ' you control', helpers, c.iid) || 0;
  // Ballad of the Black Flag, Will Scion of Peace: "<Kind> spells you cast this turn cost {N} less to cast."
  for (const td of ((G.s.turnDiscounts || {})[pid] || [])) {
    if (td.turn !== G.s.turn) continue;
    const tl = f.typeLine || d.typeLine || '';
    const cols = (d.colors || []);
    const ok = td.kind === 'all' ? true : td.kind === 'fromExile' ? c.zone === 'exile' : td.kind === 'ids' ? td.ids.includes(c.iid) : td.kind === 'historic' ? /\b(?:Artifact|Legendary|Saga)\b/.test(tl)
      : td.colors ? td.colors.some((x) => cols.includes(x))
      : td.types.some((t) => new RegExp('\\b' + t + '\\b', 'i').test(tl));
    if (ok) delta -= td.n;
  }
  // Spellbinding Soprano: instants and sorceries cost {1} less this turn
  if (G.s.isDiscount && G.s.isDiscount[pid] && G.s.isDiscount[pid].turn === G.s.turn && /\b(?:Instant|Sorcery)\b/.test(f.typeLine || d.typeLine || '')) delta -= G.s.isDiscount[pid].n;
  // Will Kenrith −2: "Until your next turn, instant, sorcery, and planeswalker spells that player casts cost {2} less to cast."
  for (const r of (G.s.costLessUntil || [])) if (r.pid === pid && r.until > G.s.turn && new RegExp(`\\b(?:${r.types})\\b`).test(f.typeLine || d.typeLine || '')) delta -= r.n;
  // Mutated Cultist: "The next spell you cast this turn costs {1} less for each counter removed this way."
  if (G.s.nextSpellLess && G.s.nextSpellLess[pid] && G.s.nextSpellLess[pid].turn === G.s.turn && (!G.s.nextSpellLess[pid].isOnly || /\b(?:Instant|Sorcery)\b/.test(f.typeLine || d.typeLine || ''))) delta -= G.s.nextSpellLess[pid].n; // Kaza: instants and sorceries only
  // Don & Raph: "the next noncreature spell you cast this turn has affinity for artifacts"
  else if (G.s.affinityNext && G.s.affinityNext[pid] === G.s.turn && !/\bCreature\b/.test((f.typeLine || d.typeLine || '').split('—')[0]) && !/\bLand\b/.test(f.typeLine || d.typeLine || '')) delta -= cardsIn(pid, 'battlefield').filter((x) => isType(x, 'Artifact')).length;
  // Saheeli, the Gifted: "the next spell you cast this turn has affinity for artifacts" (any spell, not on top of its own affinity)
  if (G.s.affinityNextAny && G.s.affinityNextAny[pid] === G.s.turn && !/Affinity for artifacts/i.test(o) && !/\bLand\b/.test(f.typeLine || d.typeLine || '')) delta -= cardsIn(pid, 'battlefield').filter((x) => isType(x, 'Artifact')).length;
  const nOpp = opponents(pid).filter((k) => G.s.players[k] && !G.s.players[k].lost).length;
  if (/\bUndaunted\b/.test(o)) delta -= nOpp; // "This spell costs {1} less to cast for each opponent you have."
  // Võx: "the next artifact creature spell and the next Spacecraft spell you cast this turn have undaunted"
  else if (G.s.undauntedNext && G.s.undauntedNext[pid] && G.s.undauntedNext[pid].turn === G.s.turn && undauntedSlot(G.s.undauntedNext[pid], f.typeLine || d.typeLine || '')) delta -= nOpp;
  // Sami, Wildcat Captain: "Spells you cast have affinity for artifacts." (once per such permanent; not on top of the spell's own affinity)
  if (!/Affinity for artifacts/i.test(o)) {
    const giver = cardsIn(pid, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)Spells you cast have affinity for artifacts/i.test(oracle(x)));
    if (giver) delta -= cardsIn(pid, 'battlefield').filter((x) => isType(x, 'Artifact')).length;
  }
  if (opt.extraGeneric) delta += opt.extraGeneric;
  if (c.playTax && c.zone === 'exile' && opt.mode === 'impulse') delta += c.playTax; // Lightstall Inquisitor: "Each spell cast this way costs {1} more"
  return delta;
}

const AMONG_N = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function amongK(m) { return AMONG_N[m[1].toLowerCase()] || +m[1] || 0; }
function amongPiles(pid, m) {
  const k = m[2].toLowerCase();
  const kind = m[3].toLowerCase().replace(/s$/, '').replace(/ and\/or /g, ' or ');
  const piles = cardsIn(pid, 'battlefield').filter((x) => ((x.counters || {})[k] || 0) > 0 && (kind === 'permanent' || matchesFilter(x, kind))).map((x) => ({ x, k, v: x.counters[k] }));
  piles.sort((a, b) => (isCreature(a.x) ? 1 : 0) - (isCreature(b.x) ? 1 : 0) || b.v - a.v);
  return { piles, total: piles.reduce((a, p) => a + p.v, 0) };
}
// "removing N counters from among creatures you control": take off the ones that hurt first (-1/-1, stun), then +1/+1 from the biggest piles
function removeCountersAmong(pid, n, src) {
  let left = n;
  const order = (k) => (k === '-1/-1' ? 0 : k === 'stun' ? 1 : k === '+1/+1' ? 3 : 2);
  const piles = [];
  for (const x of cardsIn(pid, 'battlefield').filter(isCreature)) for (const [k, v] of Object.entries(x.counters || {})) if (k !== 'loyalty' && v > 0) piles.push({ x, k, v });
  piles.sort((a, b) => order(a.k) - order(b.k) || b.v - a.v);
  const took = [];
  for (const pl of piles) {
    if (!left) break;
    const t = Math.min(left, pl.v);
    pl.x.counters[pl.k] -= t;
    if (!pl.x.counters[pl.k]) delete pl.x.counters[pl.k];
    left -= t;
    took.push(`${t} ${pl.k} from ${nameTag(pl.x)}`);
  }
  log(pid, `${nameTag(src)}: removes ${took.join(', ')}.`);
}
// The cost as it will actually be paid, for showing on buttons and menus (Goreclaw, Helm of Awakening, commander tax…)
export function displayCost(pid, c, opt) {
  const cost = String((opt && opt.cost) || '');
  if (!opt || opt.free || !cost) return cost;
  const delta = genericAdjust(pid, c, opt);
  if (!delta) return cost;
  const syms = cost.match(/\{[^}]+\}/g) || [];
  const gen = syms.filter((x) => /^\{\d+\}$/.test(x)).reduce((a, x) => a + +x.slice(1, -1), 0);
  const rest = syms.filter((x) => !/^\{\d+\}$/.test(x));
  const g = Math.max(0, gen + delta);
  const xs = rest.filter((x) => x === '{X}');
  const others = rest.filter((x) => x !== '{X}');
  const out = xs.join('') + (g ? `{${g}}` : '') + others.join('');
  return out || '{0}';
}
export function effectiveCost(pid, c, opt) {
  const eff = { cost: opt.free ? '' : opt.cost || '', generic: opt.free ? 0 : genericAdjust(pid, c, opt) };
  // Trinisphere: "each spell that would cost less than three mana to cast costs three mana to cast"
  const floor = spellFloor();
  if (floor && !/\{X\}/i.test(eff.cost)) {
    const pips = (eff.cost.match(/\{[^}]+\}/g) || []).map((x) => x.slice(1, -1)), gen = pips.reduce((a, x) => a + (/^\d+$/.test(x) ? +x : 0), 0), col = pips.filter((x) => !/^\d+$/.test(x)).length;
    const total = col + Math.max(0, gen + eff.generic);
    if (total < floor) eff.generic = Math.max(eff.generic, -gen) + floor - total;
  }
  return eff;
}

// Can this card be cast right now (timing only)?
export function timingOk(pid, c, opt) {
  const s = G.s;
  if (opt.mode === 'sneak') opt = { ...opt, quick: true }; // cast during your declare blockers step
  { const sk = (s.skipPart || {})[pid]; if (sk && sk.turn === s.turn && sk.part === 'main' && s.active === pid && !instantFace(DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]) && !hasKw(c, 'flash')) return false; } // Fatespinner: no main phase this turn
  if (s.noCreatureTurn && s.noCreatureTurn[pid] === s.turn && /\bCreature\b/.test((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '')) return false; // Cease-Fire
  if (s.noNoncreature && s.noNoncreature[pid] > s.turn && !/\bCreature\b/.test((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '')) return false; // Hope of Ghirapur
  if (s.noSpellsTurn && s.noSpellsTurn[pid] === s.turn) return false; // Revel in Silence
  if (s.noISTurn && s.noISTurn[pid] === s.turn && /\b(?:Instant|Sorcery)\b/.test((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '')) return false; // Azor, Abeyance
  if (s.noSpellsUntil && s.noSpellsUntil[pid] > s.turn) return false; // Innocuous Researcher
  if (nameSpellBanned(c, pid)) return false; // Meddling Mage, Nevermore
  if (s.noNoncreatureTurn && s.noNoncreatureTurn.turn === s.turn && s.noNoncreatureTurn.pids.includes(pid) && !/\bCreature\b/.test(((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '').split('—')[0])) return false; // Ranger-Captain of Eos
  if (s.noCreatureSpellsUntil && s.noCreatureSpellsUntil >= s.turn && /\b(?:Creature|Planeswalker)\b/.test(((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '').split('—')[0])) return false; // Single Combat
  if (s.flashNext && s.flashNext[pid] === s.turn && !opt.sorcery) return true; // Ride the Avalanche
  if (s.flashNextType && s.flashNextType[pid] && s.flashNextType[pid].turn === s.turn && !opt.sorcery && ((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '').split('—')[1] && ((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '').split('—')[1].includes(s.flashNextType[pid].type)) return true; // Progenitor's Icon
  if (s.flashTurn && s.flashTurn[pid] === s.turn && !opt.sorcery) return true; // Emergence Zone, Alchemist's Refuge, Borne Upon a Wind
  // Winding Canyons: "You may cast creature spells this turn as though they had flash."
  if (s.flashTurnKind && !opt.sorcery && s.flashTurnKind.some((x) => x.pid === pid && x.turn === s.turn && (() => { const tl = ((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || ''); const k = x.kind; return k === 'noncreature' ? !/\bCreature\b/.test(tl) : k === 'instant and sorcery' ? /\b(?:Instant|Sorcery)\b/.test(tl) : k === 'green' ? (DB[c.def].colors || []).includes('G') : new RegExp('\\b' + k + '\\b', 'i').test(tl); })())) return true;
  if (s.sorceryFlash && (s.sorceryFlash[pid] || 0) >= s.turn && /\bSorcery\b/.test((DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || '')) return true; // Teferi, Time Raveler +1
  const d = DB[c.def];
  const f = d.faces[opt.face || 0] || d.faces[0];
  { // Colossal Rattlewurm: "~ has flash as long as you control a Desert"
    const fl = !opt.sorcery && !instantFace(f) && (f.oracle || '').match(/(?:^|\n)[^.\n]{1,60} has flash as long as ([^.\n]+)/);
    if (fl && evalCond(fl[1].toLowerCase(), { me: pid, src: c, did: [], unknown: [] }) === true) return true;
  }
  if (opt.quick) return true; // "You may cast this spell as though it had flash if …"
  if (opt.sorcery || !(instantFace(f) || hasKw(c, 'flash') || opt.mode === 'faceDown' && false)) {
    if (!opt.sorcery && flashGranted(pid, c, f, opt)) return true;
    return sorceryTime(pid);
  }
  return true;
}

// ------------------------------------------------------------ casting
/**
 * env: {choosers, pay(pid, cost, label, opts) -> pay|null, render, wait, respond(iid) -> 'resolve'|'counter',
 *       aiCounter(spell) -> bool, pos, free, costOverride, mode, quiet}
 * Returns true when the spell was cast.
 */
// spells cast "from your graveyard … if that spell would be put into your graveyard, exile it instead" (Helmut Zemo, Snapcaster-likes)
// Goliath Daydreamer (a dream counter), Lilah (plotted): what happens to a spell exiled as it resolved
function exiledAsItResolved(iid) {
  const s = G.s, c = card(iid);
  if (!c || c.zone !== 'exile') return;
  if (s.exileCounter && s.exileCounter[iid]) { c.counters = { ...(c.counters || {}), [s.exileCounter[iid]]: 1 }; delete s.exileCounter[iid]; }
  if (s.plotOnExile && s.plotOnExile[iid]) { Object.assign(c, { plotted: true, plottedTurn: s.turn }); delete s.plotOnExile[iid]; }
  suspendExiled(iid);
}
// Taigam: the spell is exiled with time counters and suspended instead of resolving
function suspendExiled(iid) {
  const s = G.s, c = card(iid);
  // Aethersnatch, Sudden Substitution: the taken permanent spell resolves for its new controller
  // Thranduil's Decree: exiled as it was countered, castable for free from there
  if (s.freeOnExile && s.freeOnExile[iid] && c && c.zone === 'exile') { Object.assign(c, { mayPlayFree: s.freeOnExile[iid], mayPlayFreeUntil: 1e9 }); delete s.freeOnExile[iid]; }
  if (s.stealSpell && s.stealSpell.iid === iid && c && c.zone === 'exile') { const p = s.stealSpell.pid; delete s.stealSpell; toBattlefield(iid, p); log(p, `${nameTag(c)} enters under ${p === 'p' ? 'your' : seatName(p) + "'s"} control.`); return; }
  if (!s.suspendOnExile || !s.suspendOnExile[iid] || !c || c.zone !== 'exile') return;
  c.counters = { ...(c.counters || {}), time: s.suspendOnExile[iid] };
  c.suspended = true;
  delete s.suspendOnExile[iid];
}
function exileInstead(iid) {
  const m = G.s.exileOnResolve;
  if (!m || !m[iid]) return false;
  delete m[iid];
  // River Song's Diary, Rod of Absorption: "exile it instead … as it resolves" — exiled with the artifact
  if (G.s.linkOnExile && G.s.linkOnExile[iid]) { const c = card(iid); if (c) c.exiledWith = G.s.linkOnExile[iid]; delete G.s.linkOnExile[iid]; }
  return true;
}
// a cast that stops partway (an error, or a choice cancelled while it waits on the stack) must not leave its stack slot
// filled: that slot is what blocks land drops and sorcery-speed actions ("Lands can only be played in your main phase")
// Power Artifact, Training Grounds, Heartstone, Zirda: "…activated abilities … cost {N} less to activate. This effect can't
// reduce the mana in that cost to less than one mana." Returns the cost with the generic part lowered.
export function reducedAbilityCost(pid, c, ab, cost, equipTarget) {
  if (!cost || !c || !ab || ab.kind === 'mana' || ab.kind === 'loyalty' || c.zone !== 'battlefield') return cost;
  let n = 0;
  if (ab.kind === 'equip') n += equipReduction(pid, c, equipTarget);
  // (Training Grounds, Zirda, Agatha… are already in ab.mana: boardAbilityCost in effects.js)
  const floor = false;
  if (!n) return cost;
  const before = (cost.match(/\{[^}]+\}/g) || []).filter((y) => y !== '{X}').length;
  if (n < 0) return cost;
  let left = n;
  let out = cost.replace(/\{(\d+)\}/, (mm, d) => { const k = Math.max(0, +d - left); left -= +d - k; return k ? `{${k}}` : ''; });
  const after = (out.match(/\{[^}]+\}/g) || []).filter((y) => y !== '{X}').length;
  if (floor && before > 0 && after === 0 && !/\{X\}/.test(out)) out = '{1}' + out;
  return out;
}

// Equip cost reductions (generic mana only):
//   Fighter Class, Bureau Headmaster, Éowyn: "Equip abilities you activate cost {N} less to activate."
//   Nahiri, Storm of Stone: "During your turn, … equip abilities you activate cost {1} less to activate."
//   Bladehold War-Whip: "Equip abilities you activate of other Equipment cost {1} less to activate."
//   Strong Back: "… that target enchanted creature …"; Cloud, Helitrooper: "… that target Cloud / this creature …"
//   Auriok Steelshaper: "Equip costs you pay cost {1} less."
//   Ghostfire Blade: "This Equipment's equip ability costs {2} less to activate if it targets a colorless creature."
//   Firion's token copies: 'This Equipment's equip abilities cost {2} less to activate.'
export function equipReduction(pid, c, target) {
  let n = 0;
  for (const x of cardsIn(pid, 'battlefield')) {
    if (x.phasedOut || x.faceDown || abilitiesGone(x)) continue;
    const nm = DB[x.def].name.split(' // ')[0];
    const short = nm.split(/,| of | the /)[0].trim();
    const o = oracle(x);
    for (const m of o.matchAll(/(?:^|\n|, and |and )(During your turn, [^\n]*?)?[Ee]quip abilities you activate( of other Equipment)?(?: that target (enchanted creature|this creature|[A-Z][^\n]*?))? cost \{(\d+)\} less to activate/g)) {
      if (m[1] && G.s.active !== pid) continue;
      if (m[2] && x.iid === c.iid) continue;
      if (m[3]) {
        if (!target) continue;
        const ok = m[3] === 'enchanted creature' ? x.attachedTo === target.iid : (m[3] === 'this creature' || m[3] === nm || m[3] === short) ? x.iid === target.iid : false;
        if (!ok) continue;
      }
      n += +m[4];
    }
    const sm = o.match(/(?:^|\n)Equip costs you pay cost \{(\d+)\} less/);
    if (sm) n += +sm[1];
  }
  // Bladegraft Aspirant: "Activated abilities of Equipment you control that target this creature cost {1} less to activate."
  if (target && target.controller === pid) { const q = oracle(target).match(/(?:^|\n)Activated abilities of Equipment you control that target (?:this creature|~) cost \{(\d+)\} less to activate/i); if (q) n += +q[1]; }
  const own = (oracle(c) + '\n' + (c.extraText || '')).match(/This Equipment's equip abilit(?:y|ies) costs? \{(\d+)\} less to activate(?: if it targets an? ([a-z]+) creature)?/);
  if (own) {
    const col = own[2];
    const ok = !col || (target && (col === 'colorless' ? !(colorsOf(target) || []).length : (colorsOf(target) || []).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[col])));
    if (ok) n += +own[1];
  }
  return n;
}
// Bruenor Battlehammer, Forge Anew, Kíli: "You may pay {0} rather than pay the equip cost of the first equip ability you
// activate each turn" (Forge Anew: "during each of your turns"; Kíli: "As long as you have an enduring story")
export function freeFirstEquip(pid) {
  const ts0 = (G.s.ts && G.s.ts[pid]) || {};
  if (ts0.equipActivated) return false;
  return cardsIn(pid, 'battlefield').some((x) => {
    if (x.phasedOut || x.faceDown || abilitiesGone(x)) return false;
    const m = oracle(x).match(/(?:^|\n)(As long as you have an enduring story, )?you may pay \{0\} rather than pay the equip cost of the first equip ability you activate (each turn|during each of your turns)/i);
    if (!m) return false;
    if (m[1] && !(G.s.players[pid] && G.s.players[pid].enduringStory)) return false;
    if (/your turns/.test(m[2]) && G.s.active !== pid) return false;
    return true;
  });
}

// "Spend only black mana on X": the pip each X costs
// what X mana of a restricted kind can be paid with: "Spend only black mana on X", or "No more than one mana of each color may be spent this way" (Emblazoned Golem)
export const xPays = (only, k) => {
  if (only !== 'each') return [only.repeat(k)];
  if (k > 5) return [];
  const out = [], go = (at, s, left) => { if (!left) return out.push(s); for (let i = at; i <= 5 - left; i++) go(i + 1, `${s}{${'WUBRG'[i]}}`, left - 1); };
  go(0, '', k);
  return out;
};
export const xOnlyOf = (text) => { if (/Spend only colored mana on X\. No more than one mana of each color may be spent this way/i.test(text || '')) return 'each'; const m = String(text || '').match(/Spend only (white|blue|black|red|green)(?: and\/or (white|blue|black|red|green))? mana on X/i), K = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }; return m ? (m[2] ? `{${K[m[1].toLowerCase()]}/${K[m[2].toLowerCase()]}}` : `{${K[m[1].toLowerCase()]}}`) : undefined; };
// "any number of target creatures you control": how many there are to choose (legal), how many an AI would want (good), and for damage what each is worth
function manyTargets(pid, c, text) {
  const t = text.toLowerCase(), foes = opponents(pid).filter((o) => !s_lost(o)), all = [pid, ...foes];
  if (/any number of targets/.test(t)) {
    const cs = all.flatMap((p) => cardsIn(p, 'battlefield')).filter((x) => isCreature(x) || isType(x, 'Planeswalker'));
    return { legal: cs.length + all.length, good: 1, scores: cs.filter((x) => x.controller !== pid && isCreature(x) && !hasKw(x, 'indestructible') && !hasKw(x, 'hexproof') && !hasKw(x, 'shroud')).map((x) => ({ toughness: toughness(x) - (x.damage || 0), value: cardValue(x) })).sort((a, b) => b.value - a.value) };
  }
  if (/any number of target (?:players|opponents)/.test(t)) return { legal: /opponents/.test(t) ? foes.length : all.length, good: foes.filter((o) => cardsIn(o, 'battlefield').some(isCreature)).length };
  const ph = (t.match(/any number of target ((?:artifacts and\/or enchantments|enchantments|creatures))( you control)?/) || []);
  const pool = all.flatMap((p) => cardsIn(p, 'battlefield')).filter((x) => !x.phasedOut && (/^creat/.test(ph[1]) ? isCreature(x) : isType(x, 'Enchantment') || (/^art/.test(ph[1]) && isType(x, 'Artifact'))) && (!ph[2] || x.controller === pid) && canTarget(x, pid, c));
  const harm = /destroy any|gain control|can't block|to their owners'|exile any number of target creatures and/.test(t);
  return { legal: pool.length, good: pool.filter((x) => (harm ? x.controller !== pid : x.controller === pid) && (!/sphinx/.test(t) || power(x) < 4)).length };
}
const s_lost = (o) => !G.s.players[o] || G.s.players[o].lost;
// How often an AI pays a repeatable extra (replicate, squad): as often as the mana left over allows, up to what's useful
function extraTimes(pid, c, f, info, cost, most) {
  if (!isAI(pid)) return 0;
  const base = (f.manaCost || DB[c.def].manaCost || '').replace(/\{X\}/g, '') + (info.extraMana || ''), src = manaSources(pid, { spell: c });
  let k = 0;
  while (k < Math.min(most, 6) && payCost(base + cost.repeat(k + 1), src)) k++;
  return k;
}
export async function castSpell(pid, iid, opt, env) {
  const s = G.s;
  try {
    return await castSpellInner(pid, iid, opt, env);
  } catch (e) {
    for (const k of ['stack', 'pstack']) if (s[k] && s[k].iid === iid && !s[k].ability) s[k] = null;
    throw e;
  }
}
async function castSpellInner(pid, iid, opt, env) {
  if (opt && opt.mode === 'qDeck') { // Q, Stacking the Deck: exile a card from hand, then cast a copy of the stacked card
    const src = card(iid);
    const [x] = await env.choosers[pid].pickCards({ prompt: `Exile a card from your hand to copy ${cardName(src)}`, cards: cardsIn(pid, 'hand').map((c) => c.iid), min: 1, max: 1, purpose: 'exile', src, aiScore: (c) => -cardValue(c) });
    if (!x) throw new Cancelled();
    move(x, 'exile');
    const made = makeCard(src.def, pid, 'exile'); const id = made.iid || made;
    card(id).copyCard = true; card(id).mayPlay = pid; card(id).mayPlayUntil = G.s.turn;
    return castSpellInner(pid, id, { ...opt, mode: 'impulse' }, env);
  }
  const s = G.s;
  const c = card(iid);
  if (!c) return false;
  const d = DB[c.def];
  const ch = env.choosers[pid];
  const fIdx = opt.face || 0;
  if (opt.permitSrc && opt.mode !== 'gyPermit' && (s.handPermit || {})[opt.permitSrc] === s.turn) return false; // already used this turn
  const f = d.faces[fIdx] || d.faces[0];
  const o = stripName((f.oracle || '') + given(c, f), c);
  const fromZone = c.zone;
  if (s.silenced && (s.silenced.pids || [s.silenced.pid]).includes(pid) && s.silenced.turn === s.turn && !opt.copy) {
    log(pid, `${who_(pid)} can't cast spells this turn.`);
    return false;
  }
  if (!opt.copy) {
    const why = castBan(pid, c, opt, sorceryTime(pid)); // Rule of Law, Drannith Magistrate …
    if (why) { log(pid, `${who_(pid)} can't cast ${nameTag(c)}. ${esc(why)}`); return false; }
  }
  // a counterspell needs a spell it can aim at (Mental Misstep: mana value 1)
  if (!opt.copy && opt.mode !== 'faceDown' && !fIdx && /counter target/i.test(o) && !isPermanentCard({ faces: [f] }) && !counterHasTarget({ ...c, castMode: opt.mode }, pid)) return env.say ? env.say(`${f.name} has no spell it can counter.`) : false;
  if (c.faceDown && fromZone === 'exile' && opt.mode !== 'faceDown') c.faceDown = false; // foretold / hidden cards are revealed as they're cast
  const offTime = !opt.copy && !sorceryTime(pid) && /If you cast it any time a sorcery couldn't have been cast/i.test(o);
  const info = { kicked: 0, x: 0, modes: null, gift: false, bargained: false, additionalPaid: false, entwined: false, buyback: false, replicate: 0, squad: 0, offspring: false, casualty: null, extraGeneric: 0, spreeCost: '' };
  const label = f.name;
  // --- modes chosen up front when they change the cost (escalate, spree, entwine, tiered)
  const modal = (spellText({ ...c, face: fIdx }) || '').match(/Choose (one or both|one or more|one|two|three|any number)[^—]*—\s*\n?((?:\s*•[^\n]*\n?)+)/i);
  const escalate = kwCost(c, 'Escalate', o);
  const entwP = kwPrice(o, 'Entwine'), entwine = entwP && (entwP.mana || (altPayable(pid, c, entwP.other) ? '{0}' : null));
  const spree = /(?:^|\n)Spree\b/.test(o);
  const tiered = /(?:^|\n)Tiered\b/.test(o);
  if (modal && (escalate || spree || entwine || tiered)) {
    const modes = modal[2].split('•').map((x) => x.trim()).filter(Boolean);
    if (entwine) {
      const yes = await ch.confirm(label, `Pay entwine ${entwP.mana || entwP.other} to choose all modes?`, entwP.other ? { aiPick: () => cheapFor(pid, c, entwP.other) } : { cost: entwine });
      if (yes && (!entwP.other || (await payOtherCost(pid, entwP.other, c, env)))) {
        info.entwined = true;
        info.extraMana = (info.extraMana || '') + entwine;
        info.modes = modes.map((_, k) => k);
      }
    }
    if (!info.modes) {
      const want = modal[1].toLowerCase();
      const max = /^one$/.test(want) ? 1 : /^two$/.test(want) ? 2 : modes.length;
      info.modes = await ch.chooseModes({
        prompt: `${label}: choose ${want}`, modes, min: /any number/.test(want) ? 0 : 1, max: spree || escalate ? modes.length : max, src: c, spree, escalate: escalate && escalate.mana,
        aiScore: (t) => modeValue(t.replace(/^\+?(?:\{[^}]+\})+ — /, ''), { ...env, me: pid, src: c }), // what the mode would do on this board
      });
      if (!info.modes || (!info.modes.length && !/any number/.test(want))) throw new Cancelled();
      if (escalate && info.modes.length > 1 && !escalate.mana && escalate.other) {
        // Collective Effort, Collective Brutality: escalate paid by tapping a creature or discarding a card, once for each extra mode
        let paid = 1;
        while (paid < info.modes.length && (await payOtherCost(pid, escalate.other, c, env))) paid++;
        info.modes = info.modes.slice(0, paid);
      } else if (escalate && info.modes.length > 1) for (let k = 1; k < info.modes.length; k++) info.extraMana = (info.extraMana || '') + escalate.mana;
      if (spree || tiered) for (const k of info.modes) {
        const sm = modes[k].match(/^\+((?:\{[^}]+\})+)/);
        if (sm) info.extraMana = (info.extraMana || '') + sm[1];
      }
    }
  }
  // --- kicker / multikicker
  const kick0 = kwPrice(o, 'Kicker');
  const kick = o.match(/(?:^|\n)Kicker((?: (?:\{[^}]+\})+)?)(?: and\/or ((?:\{[^}]+\})+))?/i);
  if (kick && !env.free) {
    const k1 = (kick[1] || '').trim();
    if (kick0 && kick0.other) {
      // "Kicker—Sacrifice a creature.", "Kicker—{2}{B}, Discard a creature card."
      const can = altPayable(pid, c, kick0.other) && (!kick0.mana || !isAI(pid) || ch.budget >= manaValueOf(kick0.mana));
      if (can && (await ch.confirm(label, `Kicker: ${[kick0.mana, kick0.other].filter(Boolean).join(', ')}?`, { aiPick: () => cheapFor(pid, c, kick0.other) })) && (await payOtherCost(pid, kick0.other, c, env))) {
        info.kicked = 1; info.kickedWith = [kick0.mana || kick0.other];
        if (kick0.mana) { info.extraMana = (info.extraMana || '') + kick0.mana; if (isAI(pid)) ch.budget -= manaValueOf(kick0.mana); }
      }
    } else if (k1.startsWith('{')) {
      const yes = await ch.confirm(label, `Kick ${label} for ${k1}?`, { cost: k1, kicker: true });
      if (yes) {
        info.kicked = 1;
        info.kickedWith = [k1];
        info.extraMana = (info.extraMana || '') + geckoKick(pid, k1);
      }
      if (kick[2] && (await ch.confirm(label, `Also pay the second kicker ${kick[2]}?`, { cost: kick[2], kicker: true }))) {
        info.kicked2 = true;
        info.kickedWith = [...(info.kickedWith || []), kick[2]];
        info.extraMana = (info.extraMana || '') + kick[2];
      }
    }
  }
  const mk = altCost(o, 'Multikicker');
  if (mk && !env.free) {
    // AI: kick as many times as the mana it has allows
    const mv = (cost) => ((cost || '').match(/\{(\d+)\}/g) || []).reduce((a, x) => a + +x.slice(1, -1), 0) + ((cost || '').match(/\{[WUBRGCS](?:\/[WUBRGP])?\}/g) || []).length;
    const avail = isAI(pid) ? manaSources(pid, { spell: c }).reduce((a, s_) => a + (s_.amount || 1), 0) : 0;
    let aiTimes = isAI(pid) && mv(mk) ? Math.max(0, Math.min(10, Math.floor((avail - mv(f.manaCost || DB[c.def].manaCost) - mv(info.extraMana)) / mv(mk)))) : 0;
    // an X spell (Comet Storm): split the mana between X and extra targets so X × targets is biggest
    if (isAI(pid) && /\{X\}/.test(f.manaCost || DB[c.def].manaCost || '') && mv(mk)) {
      const spare = avail - mv(f.manaCost || DB[c.def].manaCost) - mv(info.extraMana);
      const targets = opponents(pid).filter((o) => G.s.players[o] && !G.s.players[o].lost).length + opponents(pid).flatMap((o) => cardsIn(o, 'battlefield')).filter((x) => isCreature(x) || isType(x, 'Planeswalker')).length;
      let best = 0, bestV = -1;
      for (let k = 0; k <= 10 && k + 1 <= targets; k++) { const x = spare - k * mv(mk); if (x < 1) break; const v = x * (k + 1); if (v > bestV) { bestV = v; best = k; } }
      aiTimes = best;
    }
    // colors count too: Marshal's Anthem kicked nine times needs nine white
    while (aiTimes > 0 && isAI(pid) && !/\{X\}/.test(f.manaCost || '') && !payCost((f.manaCost || DB[c.def].manaCost || '') + (info.extraMana || '') + mk.repeat(aiTimes), manaSources(pid, { spell: c }))) aiTimes--;
    const times = await ch.chooseNumber({ prompt: `Multikicker ${mk}: how many times?`, min: 0, max: 10, ai: aiTimes });
    for (let k = 0; k < times; k++) info.extraMana = (info.extraMana || '') + (k ? mk : geckoKick(pid, mk));
    info.kicked = times;
  }
  // Strive, Fireball, Phyrexian Purge: more to pay for each target, so how many comes first
  delete c.targetCap;
  const per = (f.oracle || "").match(/(?:This spell|~) costs ((?:\{[^}]+\})+|\d+ life) more to cast for each target( beyond the first)?/i);
  if (per) {
    const free1 = !!per[2], life = /life$/.test(per[1]) ? +per[1].split(' ')[0] : 0;
    const { legal, good, scores } = manyTargets(pid, c, spellText({ ...c, face: fIdx }) || '');
    const canPay = (k) => (life ? s.players[pid].life > life * k + 5 : payCost((env.free ? '' : (env.costOverride !== undefined ? env.costOverride : opt.cost || f.manaCost || '')) + (info.extraMana || '') + per[1].repeat(free1 ? k - 1 : k), manaSources(pid, { spell: c })));
    let want = 1;
    if (isAI(pid)) {
      if (scores && !env.free) {
        // Fireball: the split of X and targets that takes down the most
        const spare = manaSources(pid, { spell: c }).reduce((a, x) => a + (x.amount || 1), 0) - 1;
        let top = -1;
        for (let k = 1; k <= Math.min(legal, 10) && spare - (k - 1) >= k; k++) { const share = Math.floor((spare - (k - 1)) / k), dies = scores.filter((x) => x.toughness <= share).slice(0, k); if (dies.length < k && k > 1) continue; const v = dies.reduce((a, x) => a + x.value, 0); if (v > top) { top = v; want = k; } }
      } else while (want < Math.min(good, 20) && canPay(want + 1)) want++;
    } else if (legal > 1) want = await ch.chooseNumber({ prompt: `${label}: how many targets? (${per[1]} more for each ${free1 ? 'after the first' : 'one'})`, min: 1, max: Math.min(legal, 20), ai: 1 });
    c.targetCap = Math.max(1, want || 1);
    const times = free1 ? c.targetCap - 1 : c.targetCap;
    if (life) info.targetLife = life * times; else info.extraMana = (info.extraMana || '') + per[1].repeat(times);
    if (info.targetLife && s.players[pid].life < info.targetLife) throw new Cancelled();
  }
  // Splice onto Arcane / onto instant or sorcery: reveal it from your hand, pay its splice cost, and this spell does its text too (the card stays in hand)
  const hostLine = f.typeLine || d.typeLine || '';
  if (/\b(?:Instant|Sorcery)\b/.test(hostLine)) for (const h of cardsIn(pid, 'hand')) {
    const sp = h.iid !== c.iid && ((DB[h.def].faces[0] || {}).oracle || '').match(/(?:^|\n)Splice onto (Arcane|instant or sorcery)(?: ((?:\{[^}]+\})+)|\s*—\s*([^(\n]+?)\.?)\s*(?:\(|\n|$)/i);
    if (!sp || (/^arcane$/i.test(sp[1]) && !/\bArcane\b/.test(hostLine)) || (sp[3] && !altPayable(pid, c, sp[3]))) continue;
    if (!(await ch.confirm(label, `Splice ${cardName(h)} onto ${label} (${sp[2] || sp[3]})?`, sp[2] ? { cost: sp[2] } : { aiPick: () => cheapFor(pid, c, sp[3]) }))) continue;
    if (sp[2]) info.extraMana = (info.extraMana || '') + sp[2]; else if (!(await payOtherCost(pid, sp[3], c, env))) continue;
    (info.spliced = info.spliced || []).push({ def: h.def, iid: h.iid });
  }
  const bb0 = altCost(o, 'Buyback'), bb = bb0 && cheaper(bb0, kwCostChange(pid, 'buyback'));
  if (bb && !env.free && (await ch.confirm(label, `Pay buyback ${bb} to return ${label} to your hand?`, { cost: bb }))) {
    info.buyback = true;
    info.extraMana = (info.extraMana || '') + bb;
  }
  { // "Buyback—Sacrifice a land.", "Replicate—Pay {E}{E}{E}.", "Squad—{1}, Discard a card."
    const bo = !bb && kwPrice(o, 'Buyback');
    if (bo && bo.other && !env.free && altPayable(pid, c, bo.other) && (await ch.confirm(label, `Buyback: ${[bo.mana, bo.other].filter(Boolean).join(', ')}, to return ${label} to your hand?`, { aiPick: () => cheapFor(pid, c, bo.other) })) && (await payOtherCost(pid, bo.other, c, env))) { info.buyback = true; info.extraMana = (info.extraMana || '') + bo.mana; }
    for (const [kw, key] of [['Replicate', 'replicate'], ['Squad', 'squad']]) {
      const p = kwPrice(o, kw);
      if (!p || !p.other || env.free) continue;
      for (let k = 0; k < 20 && altPayable(pid, c, p.other); k++) {
        if (!(await ch.confirm(label, `${kw}: ${[p.mana, p.other].filter(Boolean).join(', ')}${k ? ' again' : ''}?`, { aiPick: () => !p.mana && cheapFor(pid, c, p.other) })) || !(await payOtherCost(pid, p.other, c, env))) break;
        info[key]++; info.extraMana = (info.extraMana || '') + p.mana;
      }
    }
  }
  const rep = altCost(o, 'Replicate');
  if (rep && !env.free) {
    info.replicate = await ch.chooseNumber({ prompt: `Replicate ${rep}: how many copies?`, min: 0, max: 8, ai: extraTimes(pid, c, f, info, rep, Math.max(0, opponents(pid).flatMap((o) => cardsIn(o, 'battlefield')).length - 1)) });
    for (let k = 0; k < info.replicate; k++) info.extraMana = (info.extraMana || '') + rep;
  }
  const sq = altCost(o, 'Squad');
  if (sq && !env.free) {
    info.squad = await ch.chooseNumber({ prompt: `Squad ${sq}: how many copies?`, min: 0, max: 6, ai: extraTimes(pid, c, f, info, sq, 6) });
    for (let k = 0; k < info.squad; k++) info.extraMana = (info.extraMana || '') + sq;
  }
  let off = altCost(o, 'Offspring');
  // Zinnia, Valley's Voice: "Creature spells you cast gain offspring {2} as you cast them."
  if (!off && /\bCreature\b/.test(((d.faces[fIdx] || d.faces[0]).typeLine || '')) && !opt.copy) {
    const gz = cardsIn(pid, 'battlefield').map((x) => (oracle(x).match(/Creature spells you cast gain offspring (\{[^.]+?\}) as you cast them/i) || [])[1]).find(Boolean);
    if (gz) off = gz;
  }
  if (off && !env.free && (await ch.confirm(label, `Pay offspring ${off}?`, { cost: off }))) {
    info.offspring = true;
    info.extraMana = (info.extraMana || '') + off;
  }
  const gift = o.match(/(?:^|\n)Gift an? ([^\n(]+)/i);
  if (gift) info.gift = await ch.confirm(label, `Promise the gift (${gift[1].trim()}) to your opponent?`, { gift: true, text: o });
  if (info.gift) queueEvent({ type: 'giftGiven', pid }); // Jolly Gerbils: "Whenever you give a gift"
  if (/(?:^|\n)Bargain\b/.test(o)) {
    const pool = cardsIn(pid, 'battlefield').filter((x) => isType(x, 'Artifact') || isType(x, 'Enchantment') || x.token);
    if (pool.length && (await ch.confirm(label, 'Bargain: sacrifice an artifact, enchantment, or token?', { bargain: true }))) {
      const [pick] = await ch.pickCards({ prompt: 'Bargain: choose what to sacrifice', cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'sacrifice', src: c, aiScore: (x) => -cardValue(x) + (x.token ? 3 : 0) });
      if (pick) {
        sacrifice(pick);
        info.bargained = true;
      }
    }
  }
  // Teamwork N: "you may tap any number of creatures you control with total power N or more"
  const tw = o.match(/(?:^|\n)Teamwork (\d+)/i);
  if (tw && !env.free) {
    const need = +tw[1];
    const pool = cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && !x.tapped && !(s.combat && s.combat.attackers && s.combat.attackers.includes(x.iid)));
    const total = pool.reduce((a, x) => a + Math.max(0, power(x)), 0);
    const aiOk = () => {
      // the AI taps creatures that aren't going to do anything else this turn (not during its own pre-combat main phase)
      return !(s.active === pid && s.step === 'main1');
    };
    if (total >= need && (isAI(pid) ? aiOk() : await ch.confirm(label, `Teamwork ${need}: tap creatures with total power ${need} or more for the bonus?`, {}))) {
      const picks = await ch.pickCards({
        prompt: `Teamwork ${need}: tap creatures with total power ${need} or more`, cards: pool.map((x) => x.iid), min: 1, max: pool.length, purpose: 'tap', src: c,
        validate: (ids) => (ids.reduce((a, i) => a + Math.max(0, power(card(i))), 0) >= need ? '' : `Pick total power ${need} or more.`),
        aiScore: (x) => power(x) - cardValue(x) / 3,
      });
      // the AI: just enough power
      let chosen = picks;
      if (isAI(pid)) {
        chosen = [];
        let sum = 0;
        for (const i of pool.slice().sort((a, b) => cardValue(a) - cardValue(b)).map((x) => x.iid)) { if (sum >= need) break; chosen.push(i); sum += Math.max(0, power(card(i))); }
      }
      if (chosen.reduce((a, i) => a + Math.max(0, power(card(i))), 0) >= need) {
        chosen.forEach((i) => tapPerm(card(i)));
        info.teamwork = true;
        queueEvent({ type: 'teamworked', iids: [...chosen], pid }); // Agent Maria Hill
        log(pid, `Teamwork: ${chosen.map((i) => nameTag(card(i))).join(', ')} tap${chosen.length === 1 ? 's' : ''}.`);
      }
    }
  }
  const cas = o.match(/(?:^|\n)Casualty (\d+|X)/i);
  if (cas) {
    const nn = cas[1] === 'X' ? 0 : +cas[1];
    const pool = cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && power(x) >= nn);
    if (pool.length && (await ch.confirm(label, `Casualty ${cas[1]}: sacrifice a creature with power ${nn} or greater to copy this spell?`, { casualty: true }))) {
      const [pick] = await ch.pickCards({ prompt: 'Casualty: choose a creature to sacrifice', cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'sacrifice', src: c, aiScore: (x) => -cardValue(x) });
      if (pick) {
        sacrifice(pick);
        info.casualty = true;
      }
    }
  }
  // Conspire: "As you cast this spell, you may tap two untapped creatures you control that share a color with it. When you do, copy it"
  // (each time it has conspire counts: Raiding Schemes, Wort)
  for (const _ of o.replace(/\([^)]*\)/g, '').match(/(?:^|\n|, )Conspire\b/gi) || []) {
    const cols = colorsOf(c), pool = cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && !x.tapped && !x.phasedOut && colorsOf(x).some((k) => cols.includes(k)));
    if (pool.length < 2 || !(await ch.confirm(label, 'Conspire: tap two creatures that share a color with this spell to copy it?', { conspire: true }))) break;
    const picks = await ch.pickCards({ prompt: 'Conspire: tap two creatures', cards: pool.map((x) => x.iid), min: 2, max: 2, purpose: 'tap', src: c, aiScore: (x) => -cardValue(x) });
    if (!picks || picks.length < 2) break;
    picks.slice(0, 2).forEach((i) => tapPerm(card(i)));
    info.conspired = (info.conspired || 0) + 1;
    log(pid, `Conspire: ${picks.slice(0, 2).map((i) => nameTag(card(i))).join(' and ')} tap.`);
  }
  // Plumb the Forbidden: "As an additional cost to cast this spell, you may sacrifice one or more creatures. When you do, copy this spell
  // for each creature sacrificed this way."
  if (/As an additional cost to cast (?:this spell|~), you may sacrifice one or more creatures\. When you do, copy (?:this spell|~) for each creature sacrificed this way/i.test(o) && !env.free) {
    info.plumb = true;
    const pool = cardsIn(pid, 'battlefield').filter(isCreature);
    // the AI feeds it tokens only
    const picks = pool.length ? await ch.pickCards({ prompt: `${label}: sacrifice any number of creatures (each one copies the spell)`, cards: pool.map((x) => x.iid), min: 0, max: pool.length, purpose: 'sacrifice', src: c, aiScore: (x) => (x.token ? 5 : -10) }) : [];
    const sacs = isAI(pid) ? picks.filter((i) => card(i) && card(i).token) : picks;
    for (const i of sacs) sacrifice(i);
    info.replicate += sacs.length;
    if (sacs.length) log(pid, `${pid === 'p' ? 'You sacrifice' : 'The AI sacrifices'} ${sacs.length} creature${sacs.length === 1 ? '' : 's'} to copy ${label} ${sacs.length} time${sacs.length === 1 ? '' : 's'}.`);
  }
  s.costInfo = null;
  // --- additional costs printed as "As an additional cost to cast this spell, …"
  const addl = info.plumb ? null : o.replace(/\([^)]*\)/g, '').match(/As an additional cost to cast (?:this spell|~), ([^.]+)\./i); // not reminder text (Teamwork)
  const wbm = addl && addl[1].match(/^(you may )?waterbend \{(\d+|X)\}$/i);
  if (wbm) {
    // waterbend: extra generic mana that your untapped artifacts and creatures can help pay
    let n = wbm[2] === 'X' ? (env.x !== undefined ? env.x : await ch.chooseNumber({ prompt: `${label}: waterbend X — choose X`, min: 0, max: 20, ai: 2 })) : +wbm[2];
    let go = true;
    if (wbm[1]) go = await ch.confirm(label, `Waterbend {${n}} as an additional cost? (Tap artifacts and creatures to help pay.)`, {});
    if (go) {
      info.extraGeneric += n;
      info.waterbend = n;
      info.additionalPaid = true;
      if (wbm[2] === 'X') info.waterbendX = n;
    }
  } else if (addl && /^pay x life$/i.test(addl[1])) {
    // Toxic Deluge, Fire Covenant: choose X, then pay that much life
    const life = s.players[pid].life;
    const o0 = (DB[c.def].faces[0].oracle || '').toLowerCase();
    const foes = cardsIn(pid, 'battlefield').length ? Object.values(s.cards).filter((x) => x.zone === 'battlefield' && isCreature(x)) : [];
    let aiX = 0;
    const cap = Math.max(0, life - 8);
    if (/-x\/-x/.test(o0)) {
      let best = 0;
      for (const x of foes) {
        const X = toughness(x);
        if (X > cap) continue;
        const v = foes.filter((y) => toughness(y) <= X).reduce((a, y) => a + (y.controller === pid ? -1 : 1) * (1 + cardValue(y)), 0) - X * 0.3;
        if (v > best) { best = v; aiX = X; }
      }
    } else {
      const tgts = foes.filter((y) => y.controller !== pid).sort((a, b) => cardValue(b) - cardValue(a));
      for (const y of tgts) if (aiX + toughness(y) <= cap) aiX += toughness(y);
    }
    const X = await ch.chooseNumber({ prompt: `${label}: choose X (you pay X life)`, min: 0, max: Math.max(0, life), ai: aiX });
    if (X) payLife(pid, X);
    info.lifeX = X;
    info.additionalPaid = true;
  } else if (addl && /^(.+?) or pay ((?:\{[^}]+\})+)$/i.test(addl[1])) {
    // "blight 2 or pay {1}": either one
    const om = addl[1].match(/^(.+?) or pay ((?:\{[^}]+\})+)$/i);
    const canOther = !/^blight/i.test(om[1]) || cardsIn(pid, 'battlefield').some(isCreature);
    const k = canOther ? await ch.choose({ prompt: `${label}: additional cost`, options: [{ label: om[1].replace(/^\w/, (x) => x.toUpperCase()) }, { label: `Pay ${om[2]}` }], aiPick: () => (cardsIn(pid, 'battlefield').some((x) => isCreature(x) && x.token) ? 0 : 1) }) : 1;
    if (k === 0) {
      if (!(await payOtherCost(pid, om[1], c, env))) throw new Cancelled();
    } else info.extraMana = (info.extraMana || '') + om[2];
    info.additionalPaid = true;
  } else if (addl && !/^you may/i.test(addl[1])) {
    if (!(await payOtherCost(pid, addl[1], c, env))) throw new Cancelled();
    info.additionalPaid = true;
  } else if (addl && /^you may/i.test(addl[1])) {
    if (await ch.confirm(label, `Additional cost: ${addl[1].replace(/^you may /i, '')}?`, {})) info.additionalPaid = await payOtherCost(pid, addl[1].replace(/^you may /i, ''), c, env);
  }
  // --- alternative-cost extras
  if (opt.other) {
    const was = opt.mode === 'escape' ? new Set(cardsIn(pid, 'exile').map((x) => x.iid)) : null;
    if (!(await payOtherCost(pid, opt.other, c, env))) throw new Cancelled();
    if (was) for (const x of cardsIn(pid, 'exile')) if (!was.has(x.iid)) x.exiledWith = c.iid; // Skyway Robber
  }
  if (opt.mustTeam && !info.teamwork) throw new Cancelled();
  if (opt.offer) { // "Goblin offering"
    const v = card(opt.offer);
    if (!v || v.zone !== 'battlefield' || v.controller !== pid) throw new Cancelled();
    log(pid, `${pid === 'p' ? 'You sacrifice' : `${seatName(pid)} sacrifices`} ${nameTag(v)} to cast ${nameTag(c)}.`);
    sacrifice(opt.offer);
  }
  if (opt.mode === 'jumpstart') {
    if (!(await payOtherCost(pid, 'discard a card', c, env))) throw new Cancelled();
  }
  if (opt.mode === 'retrace') {
    if (!(await payOtherCost(pid, 'discard a land card', c, env))) throw new Cancelled();
  }
  if (opt.mode === 'emerge') {
    const pool = cardsIn(pid, 'battlefield').filter(isCreature);
    const [pick] = pool.length ? await ch.pickCards({ prompt: 'Emerge: sacrifice a creature (its mana value reduces the cost)', cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'sacrifice', src: c, aiScore: (x) => DB[x.def].cmc - cardValue(x) / 2 }) : [];
    if (!pick) throw new Cancelled();
    info.extraGeneric -= DB[card(pick).def].cmc;
    sacrifice(pick);
  }
  if (opt.mode === 'sneak') {
    const pick = await returnAttacker(pid, ch, c, 'Sneak', opt.aiPick);
    if (!pick) throw new Cancelled();
    info.strikes = attackedBy(pick);
    move(pick, 'hand');
  }
  if (opt.mode === 'webslinging') {
    const pool = cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && x.tapped);
    const [pick] = await ch.pickCards({ prompt: 'Web-slinging: return a tapped creature you control to your hand', cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'bounce', src: c, aiScore: (x) => -cardValue(x) });
    if (!pick) throw new Cancelled();
    move(pick, 'hand');
  }
  if (opt.mode === 'harmonize') {
    const pool = cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && !x.tapped);
    if (pool.length && (await ch.confirm(label, 'Harmonize: tap a creature to reduce the cost by its power?', {}))) {
      const [pick] = await ch.pickCards({ prompt: 'Tap a creature', cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'tap', src: c, aiScore: power });
      if (pick) {
        info.extraGeneric -= power(card(pick));
        card(pick).tapped = true;
      }
    }
  }
  // --- X and paying
  let costStr = (env.costOverride !== undefined ? env.costOverride : opt.cost || '') + (info.extraMana || '');
  if (env.free || opt.free) costStr = (info.extraMana || '');
  // Defiler of Vigor & co.: "As an additional cost to cast green permanent spells, you may pay 2 life. Those spells cost {G} less to cast
  // if you paid life this way."
  if (!env.free && !opt.free && isPermanentCard({ faces: [f] })) {
    for (const df of cardsIn(pid, 'battlefield')) {
      const dm = oracle(df).match(/As an additional cost to cast (white|blue|black|red|green) permanent spells, you may pay (\d+) life\. Those spells cost \{([WUBRG])\} less to cast if you paid life this way/i);
      if (!dm || !(d.colors || []).includes(dm[3]) || !costStr.includes(`{${dm[3]}}`)) continue;
      const life = +dm[2];
      if (s.players[pid].life <= life) continue;
      // the AI only pays life when it needs the discount to cast the spell
      const yes = isAI(pid) ? s.players[pid].life >= 12 && !payCost(costStr, manaSources(pid, { spell: c }), { self: c.iid, extraGeneric: genericAdjust(pid, c, opt) }) : await ch.confirm(cardName(df), `Pay ${life} life so ${label} costs {${dm[3]}} less?`, {});
      if (!yes) continue;
      payLife(pid, life, false);
      costStr = costStr.replace(`{${dm[3]}}`, '');
      log(pid, `${pid === 'p' ? 'You pay' : 'The AI pays'} ${life} life (${nameTag(df)}): ${label} costs {${dm[3]}} less.`);
    }
  }
  const eff = env.free || opt.free ? { generic: 0 } : effectiveCost(pid, c, opt);
  // what a rarer cost left behind: its X, and "costs {2} less to cast for each card exiled this way"
  if (s.costInfo && s.costInfo.iid === c.iid) {
    const ci = s.costInfo;
    if (ci.x !== undefined) info.lifeX = ci.x;
    const less = o.match(/costs? \{(\d+)\} less to cast for each (?:\w+ )?(?:card|permanent|creature|counter|artifact) (?:exiled|sacrificed|tapped|removed) this way/i);
    if (less && ci.count) info.extraGeneric -= +less[1] * ci.count;
  }
  for (const cl of selfCosts(o.replace(/\([^)]*\)/g, ''))) if ((info.bargained && cl.cond === "it's bargained") || (info.evidence && cl.cond === 'evidence was collected')) info.extraGeneric -= cl.n;
  const sc_ = card(c.iid) || c;
  if (opt.aimCost) sc_.aimAt = { at: opt.aimCost.at }; else if (opt.notAim) sc_.aimAt = { not: opt.notAim }; else delete sc_.aimAt;
  const extraGeneric = eff.generic + info.extraGeneric;
  const pay = await env.pay(pid, costStr, label, {
    extraGeneric, convoke: hasKw(c, 'convoke') || ((s.convokeNext || {})[pid] === s.turn), improvise: hasKw(c, 'improvise') || ((s.improviseNext || {})[pid] === s.turn), delve: hasKw(c, 'delve'), self: c.iid, waterbend: info.waterbend || 0,
    xFixed: info.lifeX !== undefined ? info.lifeX : env.x, xText: /\{X\}/.test(costStr) ? spellText({ ...c, face: fIdx }) : undefined, xOnly: xOnlyOf(o),
  });
  if (!pay) throw new Cancelled();
  if (opt.xMax !== undefined && (pay.x || 0) > opt.xMax) { log(pid, `X has to be ${opt.xMax} or less to cast ${label} now.`); throw new Cancelled(); }
  // Carnelian Orb of Dragonkind: "If that mana is spent on a Dragon creature spell, it gains haste until end of turn."
  // Path of Ancestry: "When that mana is spent to cast a creature spell that shares a creature type with your commander, scry 1."
  {
    const payers = (pay && pay.payers || []).map((i) => card(i)).filter(Boolean);
    for (const m of payers) {
      const hm = oracle(m).match(/If that mana is spent on an? ([A-Z][\w-]+) creature spell, it gains haste until end of turn/);
      if (hm && /Creature/.test(DB[c.def].faces[fIdx].typeLine || '') && hasSubtype({ ...c, zone: 'stack' }, hm[1])) c.hasteOnEnter = true;
      if (/When that mana is spent to cast a creature spell that shares a creature type with your commander, scry 1/i.test(oracle(m)) && /Creature/.test(DB[c.def].faces[fIdx].typeLine || '')) {
        const cmdTypes = Object.values(G.s.cards).filter((x) => x.isCommander && x.owner === pid).flatMap((x) => ((DB[x.def].faces[0].typeLine || '').split('—')[1] || '').trim().split(/\s+/)).filter(Boolean);
        if (cmdTypes.some((t) => hasSubtype({ ...c, zone: 'stack' }, t))) {
          const did = await resolveEffects('Scry 1.', m, ctxFor(pid, env));
          log(pid, `${nameTag(m)}: ${did.join('; ') || 'scry 1'}.`);
        }
      }
    }
  }
  // Desecrate Reality (adamant): colorless mana from sources that only make {C}
  c.colorlessSpent = (pay.payers || []).filter((i) => !String(i).startsWith('pool:') && card(i) && /Add \{C\}/.test(oracle(card(i))) && !/Add \{[WUBRG]\}|any color/i.test(oracle(card(i)))).reduce((a, i) => a + ((oracle(card(i)).match(/Add ((?:\{C\})+)/) || ['', '{C}'])[1].length / 3), 0);
  // Unlucky Witness: "you may play one of those cards"
  useOneOf(c);
  // Xander's Pact: pay life equal to its mana value instead
  if (c.lifeOnCast && opt.mode === 'hideaway') { const lv = DB[c.def].cmc || 0; payLife(pid, lv, false); log(pid, `${pid === 'p' ? 'You pay' : 'The AI pays'} ${lv} life for ${nameTag(c)}.`); c.lifeOnCast = null; }
  // what paid for it, for "if mana from a Treasure / three or more mana from creatures / no mana was spent to cast it"
  {
    const payers = (pay && pay.payers) || [];
    c.paidBy = payers.filter((i) => !String(i).startsWith('pool:'));
    const kindOf = (i) => (String(i).startsWith('pool:') ? null : card(i));
    // (manaBy: who the mana came from; manaSpent, below, is just how much)
    const subs = (t) => payers.filter((i) => { const x = kindOf(i); return x && hasSubtype(x, t); }).length;
    c.manaBy = {
      total: payers.length,
      cave: subs('Cave'), desert: subs('Desert'),
      snow: payers.filter((i) => { const x = kindOf(i); return x && /\bSnow\b/.test(typeLine(x)); }).length,
      creature: payers.filter((i) => { const x = kindOf(i); return x && isCreature(x); }).length,
      treasure: payers.filter((i) => { const x = kindOf(i); return x && hasSubtype(x, 'Treasure'); }).length,
    };
    c.artifactManaSpent = payers.filter((i) => { const x = kindOf(i); return x && isType(x, 'Artifact'); }).length;
    // mana that an artifact put into the pool earlier (tapping Sol Ring first, then casting)
    const poolUsed = ((pay && pay.special) || []).filter((x) => x.kind === 'pool').length;
    const fromArt = Math.min(poolUsed, (s.artPool && s.artPool[pid]) || 0);
    if (fromArt) { c.artifactManaSpent += fromArt; s.artPool[pid] -= fromArt; }
  }
  // Forger's Foundry: "When you spend this mana to cast an instant or sorcery spell with mana value 3 or less, you may exile that spell … as it resolves"
  if (!opt.copy && /\b(?:Instant|Sorcery)\b/.test((d.faces[fIdx] || d.faces[0]).typeLine || '') && (DB[c.def].cmc || 0) <= 3) {
    const fdy = ((pay && pay.payers) || []).map((i) => (String(i).startsWith('pool:') ? null : card(i))).find((x) => x && /When you spend this mana to cast an instant or sorcery spell with mana value 3 or less, you may exile that spell/i.test(oracle(x)));
    if (fdy && env.choosers[pid] && (await env.choosers[pid].confirm(cardName(fdy), `Exile ${cardName(c)} with ${cardName(fdy)} as it resolves?`, { foundry: true }))) {
      s.exileOnResolve = { ...(s.exileOnResolve || {}), [c.iid]: true };
      s.linkOnExile = { ...(s.linkOnExile || {}), [c.iid]: fdy.iid };
    }
  }
  applyPayment(pid, pay, c.iid);
  if (!opt.copy) for (const t of extraPayments(c, null, (d.faces[fIdx] || d.faces[0]).manaCost)) await payOtherCost(pid, t, c, env); // Drought: a Swamp for each black symbol (after they've been tapped for mana)
  if (info.targetLife) { payLife(pid, info.targetLife, false); log(pid, `${pid === 'p' ? 'You pay' : seatName(pid) + ' pays'} ${info.targetLife} life for ${nameTag(c)}.`); } // Phyrexian Purge
  if (opt.payLife) { payLife(pid, opt.payLife, false); log(pid, `${pid === 'p' ? 'You pay' : seatName(pid) + ' pays'} ${opt.payLife} life for ${nameTag(c)}.`); } // Bolas's Citadel
  // Expend: the total mana spent on spells this turn
  { const sp = (pay.payers || []).length + (pay.special || []).filter((x) => x.kind !== 'delve').length; if (sp && s.ts && s.ts[pid] && !opt.copy) { const b0 = s.ts[pid].expended || 0; s.ts[pid].expended = b0 + sp; for (let k = b0 + 1; k <= b0 + sp; k++) queueEvent({ type: 'expend', pid, n: k }); } }
  // Ancient Cellarspawn / Alex Wilder: what was paid, and when
  c.castTurn = s.turn;
  if (!opt.copy) s.lastCast = { turn: s.turn, colors: [...(DB[c.def].colors || [])] }; // Mana Maze
  if (offTime) c.offTimeTurn = s.turn; else delete c.offTimeTurn; // Necromancy, Ward of Lights: sacrificed at cleanup
  if (s.nukaRad && s.nukaRad[pid] >= s.turn && !opt.copy) { s.players[pid].counters.rad = (s.players[pid].counters.rad || 0) + 2; log(pid, `${pid === 'p' ? 'You get' : seatName(pid) + ' gets'} two rad counters (Nuka-Nuke Launcher).`); }
  if (s.flashNext && s.flashNext[pid] === s.turn && !opt.copy) delete s.flashNext[pid];
  if (s.lifeCostNext && s.lifeCostNext[pid] === s.turn && !opt.copy) delete s.lifeCostNext[pid]; // Marshland Bloodcaster: only the next spell
  if (s.freeNext && s.freeNext[pid] && s.freeNext[pid].turn === s.turn && !opt.copy && matchesAny(c, s.freeNext[pid].filter)) delete s.freeNext[pid]; // World War Hulk: only the next matching spell
  if (opt.mode === 'faceDown' && s.faceDownDiscount && s.faceDownDiscount[pid] && !opt.copy) delete s.faceDownDiscount[pid]; // Panoptic Projektor
  if (s.flashNextType && s.flashNextType[pid] && s.flashNextType[pid].turn === s.turn && !opt.copy && ((d.faces[fIdx] || d.faces[0]).typeLine || '').includes(s.flashNextType[pid].type)) {
    if (s.flashNextType[pid].savage) { c.enterExtra = { ...(c.enterExtra || {}), plus: ((c.enterExtra || {}).plus || 0) + 1 }; s.uncounterable = [...(s.uncounterable || []), c.iid]; }
    delete s.flashNextType[pid];
  }
  if (s.avalanche && s.avalanche[pid] === s.turn && !opt.copy) {
    delete s.avalanche[pid];
    const k = DB[c.def].cmc || 0;
    const pool = cardsIn(pid, 'battlefield').filter(isCreature);
    if (k && pool.length) {
      const [t] = await env.choosers[pid].pickCards({ prompt: `Ride the Avalanche: put ${k} +1/+1 counters on up to one creature`, cards: pool.map((x) => x.iid), min: 0, max: 1, purpose: 'counters', src: c, aiScore: (x) => cardValue(x) });
      if (t) { addCounters(card(t), '+1/+1', k); log(pid, `Ride the Avalanche: ${k} +1/+1 counters on ${nameTag(card(t))}.`); }
    }
  }
  if (s.affinityNext && s.affinityNext[pid] === s.turn && !isCreature(c)) delete s.affinityNext[pid];
  if (s.affinityNextAny && s.affinityNextAny[pid] === s.turn && !opt.copy) delete s.affinityNextAny[pid];
  if (s.convokeNext && s.convokeNext[pid] === s.turn && !opt.copy) delete s.convokeNext[pid];
  if (s.improviseNext && s.improviseNext[pid] === s.turn && !opt.copy) delete s.improviseNext[pid]; // Archway of Innovation
  if (s.nextSpellLess && s.nextSpellLess[pid] && !opt.copy && (!s.nextSpellLess[pid].isOnly || /\b(?:Instant|Sorcery)\b/.test(DB[c.def].faces[c.face || 0].typeLine || ''))) delete s.nextSpellLess[pid];
  for (const x of s.noCounter || []) if (x.next && !x.iid && x.pid === pid && x.turn === s.turn && !opt.copy) x.iid = c.iid; // Mistrise Village
  if (s.undauntedNext && s.undauntedNext[pid] && !opt.copy) {
    const slot = undauntedSlot(s.undauntedNext[pid], (DB[c.def].faces[opt.face || 0] || DB[c.def].faces[0]).typeLine || DB[c.def].typeLine || '');
    if (slot) s.undauntedNext[pid] = { ...s.undauntedNext[pid], [slot]: false };
  }
  // Opal Palace: "If you spend this mana to cast your commander, it enters with a number of additional +1/+1 counters on it
  // equal to the number of times it's been cast from the command zone this game."
  // Summon: Fenrir: "When you next cast a creature spell this turn, that creature enters with an additional +1/+1 counter on it."
  if (s.nextCreatureCounter && s.nextCreatureCounter[pid] === s.turn && !opt.copy && /\bCreature\b/.test(((DB[c.def].faces[fIdx] || DB[c.def].faces[0]).typeLine || '').split('—')[0])) {
    delete s.nextCreatureCounter[pid];
    c.enterExtra = { ...(c.enterExtra || {}), plus: ((c.enterExtra || {}).plus || 0) + 1 };
  }
  if (fromZone === 'command' && c.isCommander && !env.free && !opt.free) {
    const opalText = /If you spend this mana to cast your commander, it enters with a number of additional \+1\/\+1 counters/i;
    const viaAuto = (pay.filtersOn || []).some((i) => card(i) && opalText.test(oracle(card(i))));
    const viaPool = !!(s.opalPool && s.opalPool[pid] > 0) && (pay.special || []).some((x) => x.kind === 'pool');
    if (viaAuto || viaPool) {
      const n = (s.players[pid].tax[c.iid] || 0) + 1; // counting this cast
      c.enterExtra = { ...(c.enterExtra || {}), plus: ((c.enterExtra || {}).plus || 0) + n };
      log(pid, `Opal Palace: ${nameTag(c)} will enter with ${n} additional +1/+1 counter${n === 1 ? '' : 's'}.`);
    }
    if (viaPool) s.opalPool[pid] = 0;
    // Study Hall: "When you spend this mana to cast your commander, scry X, where X is the number of times it's been cast from the command zone this game."
    const studyText = /When you spend this mana to cast your commander, scry X/i;
    const byPool = !!(s.studyPool && s.studyPool[pid] > 0) && (pay.special || []).some((x) => x.kind === 'pool');
    if (byPool || (pay.filtersOn || []).some((i) => card(i) && studyText.test(oracle(card(i))))) {
      if (byPool) s.studyPool[pid] = 0;
      const n = (s.players[pid].tax[c.iid] || 0) + 1;
      log(pid, `Study Hall: scry ${n}.`);
      await resolveEffects(`Scry ${n}.`, c, ctxFor(pid, env));
    }
  }
  c.manaSpent = env.free || opt.free ? 0 : ((pay.payers || []).length + (pay.special || []).filter((x) => x.kind === 'pool' || x.kind === 'convoke').length);
  if (opt.removeCounters) removeCountersAmong(pid, opt.removeCounters, c);
  c.convokedBy = (pay.special || []).filter((x) => x.kind === 'convoke').map((x) => x.iid); // Lethal Scheme: "each creature that convoked it"
  if (c.lockeGroup) for (const x of Object.values(s.cards)) if (x.lockeGroup === c.lockeGroup) delete x.mayCastFromGy;
  if (c.ianSrc && opt.mode === 'impulse') s.ianUsed = { ...(s.ianUsed || {}), [pid + ':' + c.ianSrc]: s.turn };
  info.x = env.x !== undefined ? env.x : pay.x || 0;
  if (info.waterbendX !== undefined) info.x = info.waterbendX;
  if (info.lifeX !== undefined) info.x = info.lifeX;
  if (info.waterbend) noteBend(pid, 'waterbend');
  // --- the spell is on the stack
  if (fromZone === 'command' && c.isCommander) s.players[pid].tax[c.iid] = (s.players[pid].tax[c.iid] || 0) + 1;
  const ts = s.ts[pid];
  ts.spells++;
  s.players[pid].castGame = (s.players[pid].castGame || 0) + 1; // Once Upon a Time
  { const g = s.players[pid].castNamesGame || (s.players[pid].castNamesGame = {}), nm = cardName(c); g[nm] = (g[nm] || 0) + 1; } // Approach of the Second Sun
  if (info.kicked) ts.kickedTurn = (ts.kickedTurn || 0) + 1; // Vine Gecko
  ts.castSpells = [...(ts.castSpells || []), { mv: d.cmc || 0, colors: colorsOf(c), tl: (d.faces[fIdx] || d.faces[0]).typeLine || d.typeLine || '' }]; // Rootha: "greatest mana value among instant and sorcery spells you've cast this turn"
  ts.castIids = [...(ts.castIids || []), iid]; // "your first instant or sorcery spell each turn"
  if (fromZone === 'hand') ts.spellsFromHand = (ts.spellsFromHand || 0) + 1; // Jem Lightfoote
  else if (!opt.copy) ts.spellsNotHand = (ts.spellsNotHand || 0) + 1; // The Twelfth Doctor: "the first spell you cast from anywhere other than your hand"
  if (!/Creature/.test(f.typeLine)) ts.noncreatureSpells++;
  if (opt.mode === 'warp') s.ts.warped = true;
  if (opt.mode === 'faceDown') ts.faceDownCast = (ts.faceDownCast || 0) + 1;
  if (opt.mode === 'coram') s.coramSpell = { ...(s.coramSpell || {}), [pid]: s.turn };
  if (opt.permit && typeof opt.permit === 'object') {
    const p = opt.permit;
    if (!p.self) useGrave(p);
    c.enterRider = { tapped: !!p.enterTapped, plus: p.enterPlus || 0, finality: !!p.finality, gains: p.gains || '' };
    if (p.exileAfter) s.exileOnResolve = { ...(s.exileOnResolve || {}), [c.iid]: true };
  } else delete c.enterRider;
  if (opt.permitSrc && opt.mode !== 'gyPermit') s.handPermit = { ...(s.handPermit || {}), [opt.permitSrc]: s.turn };
  if (opt.after && opt.linkSrc) queueEvent({ type: 'runText', iid: opt.linkSrc, pid, text: opt.after, why: 'a card was played' }); // Share the Spoils
  if (opt.finality) c.enterFinality = true; else delete c.enterFinality; // Intrepid Paleontologist
  if (info.kickedWith) c.kickedWith = info.kickedWith; else delete c.kickedWith;
  Object.assign(c, { castMode: opt.mode === 'normal' ? null : opt.mode, kicked: info.kicked, xPaid: info.x, castFrom: fromZone, castFace: fIdx, bargained: !!info.bargained });
  if (fromZone === 'library' && !opt.copy) {
    await fourthDoctorUsed(pid, c);
    // a spell cast from the library is on the stack, not in the library: Ponder cast off the top mustn't look at itself
    // (the card keeps zone 'library' until it resolves; only the library list stops holding it)
    const lz = s.players[c.owner].zones.library;
    if (lz.includes(iid)) s.players[c.owner].zones.library = lz.filter((i) => i !== iid);
  }
  // modes are chosen as the spell is cast (escalate, spree and friends did it above, because they change the cost)
  if (opt.mode !== 'faceDown' && !isPermanentCard({ faces: [f] })) {
    const stext = spellText({ ...c, face: fIdx });
    if (!info.modes) info.modes = await pickModes(stext, { ...c, face: fIdx }, ctxFor(pid, env, { kicked: info.kicked, x: info.x, gift: info.gift, bargained: info.bargained, teamwork: !!info.teamwork, additionalPaid: info.additionalPaid, castFrom: fromZone, castMode: opt.mode }));
    info.dilemma = info.modes ? info.modes.length : mustChooseMode(stext) ? 1 : 0;
  }
  c.modesPicked = info.modes && info.modes.length ? info.modes : null;
  c.spentFrom = env.free || opt.free ? {} : G.s.lastPayFrom || {};
  c.spentColors = env.free || opt.free ? {} : spentByColor(f.manaCost || '', G.s.lastPayOptions || [], f.oracle);
  c.colorsSpent = env.free || opt.free ? 0 : colorsSpentBy(f.manaCost || '', G.s.lastPayOptions || []);
  const tag = `${pid === 'p' ? 'You cast' : 'AI casts'} ${opt.mode === 'faceDown' ? 'a card face down' : nameTag({ ...c, face: fIdx })}${fromZone === 'hand' && c.owner !== pid ? (c.owner === 'p' ? ' from your hand' : " from the AI's hand") : fromZone === 'command' ? ' from the command zone' : fromZone === 'graveyard' ? ' from the graveyard' : fromZone === 'exile' ? ' from exile' : ''}${opt.mode && !/^(normal|faceDown|back|adventure|impulse|gyPermit|coram|freecast)$/.test(opt.mode) ? ` (${opt.mode === 'altcost' ? 'alternative cost' : opt.mode === 'handPermit' ? `free, ${card(opt.permitSrc) ? cardName(card(opt.permitSrc)) : 'permission'}` : opt.mode})` : ''}${info.kicked ? ' (kicked)' : ''}${info.x ? ` (X = ${info.x})` : ''}.`;
  log(pid, tag);
  const stackSlot = pid === 'p' && s.stack ? 'pstack' : pid === 'p' ? 'pstack' : 'stack';
  // a spell cast while another is still waiting in this slot (Sunbird's Invocation casting a card while the spell that
  // triggered it is on the stack): put the outer one back when this one is done, or its response window loses track of it
  const outerSlot = s[stackSlot] && s[stackSlot].iid !== iid && !s[stackSlot].ability ? s[stackSlot] : null;
  s[stackSlot] = { iid, by: pid, face: fIdx, ...(info.modes ? { modes: info.modes } : {}) };
  if (info.dilemma) fire({ type: 'dilemma', pid, n: info.dilemma });
  fire({ type: 'castSelf', iid, controller: pid });
  fire({ type: 'cast', iid, def: c.def, controller: pid });
  env.render();
  await settle();
  await resolveDilemmasNow();
  await resolveCastSelfNow(iid); // nested cast (inside a resolving trigger): its own cast triggers still go first
  if (G.s !== s) return false;
  // a cast trigger moved the spell off the stack (Lady Loki: "exile it")
  const leftStack = () => !opt.copy && card(iid) && card(iid).zone !== fromZone && !(fromZone === 'hand' && card(iid).zone === 'stack');
  if (leftStack()) {
    s[stackSlot] = outerSlot;
    log(pid, `${nameTag(c)} left the stack.`);
    env.render();
    return true;
  }
  // storm / gravestorm / replicate / casualty copies, cascade
  // Storm, Force of Nature: "the next instant or sorcery spell you cast this turn has storm"
  const nextStorm = !opt.copy && s.nextStorm && s.nextStorm.pid === pid && s.nextStorm.turn === s.turn && /\b(?:Instant|Sorcery)\b/.test(DB[c.def].typeLine || '');
  if (nextStorm) delete s.nextStorm;
  let copies = (hasKw(c, 'storm') || nextStorm ? ts.spells - 1 + seats().filter((k) => k !== pid).reduce((a, k) => a + ((s.ts[k] || {}).spells || 0), 0) : 0) + info.replicate + (info.conspired || 0) + (info.casualty ? 1 : 0);
  // Finale of Promise: "If X is 10 or more, copy each of those spells twice."
  if (s.copyCast && s.copyCast[iid] && !opt.copy) {
    copies += s.copyCast[iid];
    log(pid, `${nameTag(c)} is copied ${s.copyCast[iid] === 2 ? 'twice' : s.copyCast[iid] + ' times'}.`);
    delete s.copyCast[iid];
  }
  // Way of the Cryomancer: "When you next cast an instant or sorcery spell this turn, copy that spell."
  // Jace Reawakened −6: copy every spell this turn
  if (s.copyAll && s.copyAll.pid === pid && s.copyAll.turn === s.turn && !opt.copy) {
    copies += 1;
    log(pid, `${nameTag(c)} is copied.`);
  }
  if (s.copyNext && s.copyNext.length && !opt.copy) {
    const tl = (d.faces[fIdx] || d.faces[0]).typeLine || d.typeLine;
    const k = s.copyNext.findIndex((e) => e.pid === pid && e.turn === s.turn && new RegExp(e.types.join('|'), 'i').test(tl));
    if (k >= 0) {
      copies += s.copyNext[k].n || 1;
      if (s.copyNext[k].notLegendary) info.copyNotLegendary = true;
      s.copyNext.splice(k, 1);
      log(pid, `${nameTag(c)} is copied.`);
    }
  }
  let cascades = (oracle({ ...c, face: fIdx }).replace(/\([^)]*\)/g, '').match(/(?:^|\n|, )cascade\b/gi) || []).length;
  // Smoldering Stagecoach: "the next instant spell and the next sorcery spell you cast this turn each have cascade"
  if (s.cascadeNext && !opt.copy) { const tl0 = (d.faces[fIdx] || d.faces[0]).typeLine || d.typeLine || ''; const k = s.cascadeNext.findIndex((e) => e.pid === pid && e.turn === s.turn && new RegExp('\\b' + e.type + '\\b').test(tl0)); if (k >= 0) { cascades++; s.cascadeNext.splice(k, 1); log(pid, `${nameTag(c)} has cascade.`); } }
  // Rain of Riches: "The first spell you cast each turn that mana from a Treasure was spent to cast has cascade."
  if (!opt.copy) {
    const usedTreasure = s.treasureSpent && s.treasureSpent.pid === pid && s.treasureSpent.turn === s.turn;
    c.treasureSpent = !!usedTreasure; // Vazi
    s.treasureSpent = null;
    if (usedTreasure && !ts.rainCascade) {
      const rains = cardsIn(pid, 'battlefield').filter((x) => /The first spell you cast each turn that mana from a Treasure was spent to cast has cascade/i.test(oracle(x)));
      if (rains.length) {
        ts.rainCascade = true;
        cascades += rains.length;
        log(pid, `${nameTag(rains[0])}: ${nameTag(c)} has cascade (Treasure mana was spent on it).`);
      }
    }
  }
  if (!opt.copy && fromZone === 'hand' && s.players[pid].cascadeTurn === s.turn) cascades++; // Yidris
  // Zhulodok, Void Gorger: "Colorless spells you cast from your hand with mana value 7 or greater have "Cascade, cascade.""
  if (!opt.copy && fromZone === 'hand' && (DB[c.def].cmc || 0) >= 7 && !((d.faces[fIdx] || d.faces[0]).colors || d.colors || []).length) {
    for (const z of cardsIn(pid, 'battlefield').filter((x) => /Colorless spells you cast from your hand with mana value 7 or greater have "Cascade, cascade\."/i.test(oracle(x)))) {
      cascades += 2;
      log(pid, `${nameTag(z)}: ${nameTag(c)} has cascade, cascade.`);
    }
  }
  // --- responses
  let countered = false;
  // Jace, Unraveler of Secrets emblem: "Whenever an opponent casts their first spell each turn, counter that spell."
  if (!opt.copy && ts.spells === 1 && !cantBeCountered(c) && (opponents(pid).flatMap((o) => s.players[o].emblems || []).some((e) => /Whenever an opponent casts their first spell each turn, counter that spell/i.test(e)))) {
    log(opp(pid), `The emblem counters ${nameTag(c)} (first spell this turn).`);
    s[stackSlot] = s[stackSlot] || {};
    s[stackSlot].countered = true;
    countered = true;
  }
  // Shadow the Hedgehog, Chaos Control: "Each spell you cast has split second if mana from an artifact was spent to cast it."
  const chaosControl = !opt.copy && c.artifactManaSpent > 0 && s.players[pid].zones.battlefield.some((i) => s.cards[i] && /Each spell you cast has split second if mana from an artifact was spent to cast it/.test(oracle(s.cards[i])));
  if (chaosControl) log(pid, `${nameTag(c)} has split second (mana from an artifact was spent).`);
  const splitSecond = hasKw(c, 'split second') || chaosControl;
  if (!countered && !splitSecond && !cantBeCountered(c)) {
    if (isAI(pid) && env.respond && !aiSlaved()) {
      // announce the targets so you can see them while deciding whether to respond
      const ch0 = env.choosers[pid];
      if (ch0 && !isPermanentCard({ faces: [d.faces[fIdx] || d.faces[0]] })) {
        ch0.plan = null;
        const tg = await predictTargets(pid, c, fIdx, { ...env.choosers, ...Object.fromEntries(seats().filter((k) => k !== pid).map((k) => [k, ch0])) }, info.x || 0).catch(() => []);
        if (tg.length) {
          ch0.plan = tg.slice();
          if (s[stackSlot]) s[stackSlot].targets = tg;
          env.render();
        }
      }
      const verdict = await env.respond(iid);
      if (G.s !== s) return false;
      countered = verdict === 'counter' || !!(s.stack && s.stack.countered);
    } else if (pid === 'p' && env.aiCounter && !aiSlaved()) {
      countered = await env.aiCounter(c);
    }
    // pods: the other AI seats may counter an AI's spell too
    if (!countered && isAI(pid) && multiplayer() && env.aiCounter && G.s === s && !aiSlaved()) countered = await env.aiCounter(c);
  }
  // a cast trigger countered it while it waited (Boromir, Swindler's Scheme, Mana Tithe-style effects)
  if (!countered && s[stackSlot] && s[stackSlot].iid === iid && s[stackSlot].countered) countered = true;
  if (leftStack()) {
    s[stackSlot] = outerSlot;
    log(pid, `${nameTag(c)} left the stack.`);
    env.render();
    return true;
  }
  // Commandeer: someone else gained control of this spell
  if (s[stackSlot] && s[stackSlot].stolenBy) { const nb = s[stackSlot].stolenBy; log(nb, `${nameTag(c)} now resolves for ${nb === 'p' ? 'you' : seatName(nb)}.`); pid = nb; c.controller = nb; }
  const redirectBy = s[stackSlot] && s[stackSlot].redirectBy;
  // Guile: "If a spell or ability you control would counter a spell, instead exile that spell and you may play that card without paying its mana cost."
  { const st = s[stackSlot], g = st && st.countered && st.counteredBy && cardsIn(st.counteredBy, 'battlefield').find((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)If a spell or ability you control would counter a spell, instead exile that spell and you may play that card/.test(DB[x.def].faces[0].oracle || '')); if (g) { st.exileCountered = true; st.guile = st.counteredBy; } }
  const guile = s[stackSlot] && s[stackSlot].guile;
  const exileCountered = s[stackSlot] && s[stackSlot].exileCountered;
  const stealCast = s[stackSlot] && s[stackSlot].stealCast;
  const bounced = s[stackSlot] && s[stackSlot].bounced;
  const topLib = s[stackSlot] && s[stackSlot].topLibCountered; // Memory Lapse
  const counteredByEffect = !!(s[stackSlot] && s[stackSlot].countered);
  s[stackSlot] = outerSlot;
  if (counteredByEffect) countered = true;
  // countered by an effect while another spell took the stack slot (a spell cast in response, then resolved)
  let counteredEarlier = false; // already logged by the counterspell that did it (Spell Swindle cast in response)
  if (s.counteredIids && s.counteredIids.includes(iid)) { countered = true; counteredEarlier = true; s.counteredIids = s.counteredIids.filter((x) => x !== iid); }
  if (countered) {
    queueEvent({ type: 'spellCountered', iid, owner: pid, controller: pid }); // Multani's Presence
    if (isAI(pid) && !counteredByEffect && !counteredEarlier) log(opp(pid), `You counter ${nameTag(c)}.`);
    if (exileCountered && s.suspendOnCounter && s.suspendOnCounter[iid]) {
      // Delay: suspended with three time counters
      const k = s.suspendOnCounter[iid];
      delete s.suspendOnCounter[iid];
      move(iid, 'exile', { fromStack: true });
      const cc = card(iid);
      if (cc) { cc.counters = { ...(cc.counters || {}), time: k }; cc.suspended = true; }
      log(pid, `${nameTag(c)} is exiled with ${k} time counters (suspend).`);
    } else
    if (s.stealOnCounter && s.stealOnCounter[iid]) { // Desertion
      const to = s.stealOnCounter[iid];
      delete s.stealOnCounter[iid];
      toBattlefield(iid, to);
      log(to, `${nameTag(card(iid))} enters under ${to === 'p' ? 'your' : seatName(to) + "'s"} control.`);
    } else
    if (s.libOnCounter && s.libOnCounter[iid]) { // Hinder, Spell Crumple, Neera, Press the Enemy
      const to = s.libOnCounter[iid];
      delete s.libOnCounter[iid];
      if (to === 'hand') move(iid, 'hand', { fromStack: true }); else move(iid, 'library', { fromStack: true, to });
      log(pid, `${nameTag(c)} goes ${to === 'hand' ? "to its owner's hand" : `on the ${to} of its owner's library`}.`);
    } else
    if (s.exileOnCounter && s.exileOnCounter[iid]) { delete s.exileOnCounter[iid]; move(iid, 'exile', { fromStack: true }); } else // Possibility Storm
    if (topLib && !exileCountered) { move(iid, 'library', { fromStack: true, ...(topLib === 'bottom' ? { to: 'bottom' } : {}) }); log(pid, `${nameTag(c)} goes on ${topLib === 'bottom' ? 'the bottom' : 'top'} of its owner's library.`); } else
    move(iid, bounced ? 'hand' : exileCountered || exileInstead(iid) || /^(flashback|escape|jumpstart|disturb)$/.test(opt.mode) ? 'exile' : 'graveyard', { fromStack: true });
    suspendExiled(iid);
    // Aven Interrupter: the exiled spell becomes plotted
    if (s.plotOnExile && s.plotOnExile[iid] && card(iid) && card(iid).zone === 'exile') { Object.assign(card(iid), { plotted: true, plottedTurn: s.turn }); delete s.plotOnExile[iid]; }
    env.render();
    if (guile && card(iid) && card(iid).zone === 'exile' && (await env.choosers[guile].confirm(cardName(c), `Guile: cast ${cardName(c)} without paying its mana cost?`, {}))) await castFree(guile, iid, env);
    // Transcendent Dragon: "then you may cast it without paying its mana cost"
    if (stealCast && card(iid) && card(iid).zone === 'exile') {
      const yes = isAI(stealCast) || (await env.choosers.p.confirm(cardName(c), `Cast ${cardName(c)} without paying its mana cost?`, {}));
      if (yes) await castFree(stealCast, iid, env);
    }
    return true;
  }
  // cascade: exile until a nonland card with lesser mana value, cast it free
  for (; cascades > 0; cascades--) await cascade(pid, DB[c.def].cmc, env);
  { const rp = kwNum(c, 'ripple'); if (rp) await ripple(pid, c, rp, env); }
  for (let k = 0; k < copies; k++) await resolveCopy(pid, c, fIdx, info, env);
  // Demonstrate: "When you cast this spell, you may copy it. If you do, choose an opponent to also copy it."
  if (!opt.copy && /(?:^|\n)Demonstrate\b/.test(oracle({ ...c, face: fIdx }))) {
    const opps = opponents(pid).filter(inGame);
    const yes = opps.length && (await ch.confirm(cardName(c), `Demonstrate: copy ${cardName(c)}? If you do, you choose an opponent who also copies it.`, { aiPick: () => true }));
    if (yes) {
      await resolveCopy(pid, c, fIdx, info, env);
      const k = opps.length === 1 ? 0 : await ch.choose({ prompt: `Demonstrate: which opponent also copies ${cardName(c)}?`, options: opps.map((o) => ({ label: seatName(o) })), aiPick: () => opps.reduce((b, o, i) => (s.players[o].life < s.players[opps[b]].life ? i : b), 0) });
      const o = opps[k < 0 ? 0 : k];
      log(pid, `Demonstrate: ${pid === 'p' ? 'you' : seatName(pid)} and ${seatName(o)} each copy ${nameTag(c)}.`);
      await resolveCopy(o, { ...c, controller: o }, fIdx, info, env);
    }
  }
  // --- resolve
  // while it resolves, the spell isn't in its old zone as far as effects can see ("put two cards from your hand…")
  s.resolving = [...(s.resolving || []), iid];
  try {
    // once it resolves, the spell can't be taken back: card pickers offer "Choose none", not "Cancel spell"
    T.inTrigger = (T.inTrigger || 0) + 1;
    try {
      // Deflecting Swat: another player chooses this spell's targets
      await resolveSpell(pid, c, opt, info, redirectBy && redirectBy !== pid ? { ...env, choosers: { ...env.choosers, [pid]: env.choosers[redirectBy] } } : env);
    } finally {
      T.inTrigger--;
    }
  } finally {
    s.resolving = (s.resolving || []).filter((x) => x !== iid);
    if (env.choosers[pid] && env.choosers[pid].plan) env.choosers[pid].plan = null;
  }
  stateBased();
  env.render();
  if (G.s === s) await settle();
  return true;
}

const cantBeCountered = (c) => uncounterable(c);

function altCost_(text, name) {
  return altCost(text, name);
}

async function resolveCopy(pid, c, fIdx, info, env) {
  const d = DB[c.def];
  const f = d.faces[fIdx] || d.faces[0];
  if (isPermanentCard({ faces: [f] })) {
    const [tok] = createToken(c.def, pid, 1);
    card(tok).face = fIdx;
    if (info.copyNotLegendary) card(tok).notLegendary = true; // The Clone Saga
    log(pid, `A copy of ${nameTag(c)} enters as a token.`);
    return;
  }
  // a copy's "Exile ~." (Healing Technique, the Techniques) refers to the copy, which just ceases to exist — never the original card
  const ctext = spellText({ ...c, face: fIdx }).replace(/(^|\n|\. )Exile ~\.?(?=\n|$)/g, '$1').trim();
  const did = await resolveEffects(ctext, { ...c, face: fIdx }, ctxFor(pid, env, { kicked: info.kicked, x: info.x, modes: info.modes, noDilemma: true }));
  log(pid, `Copy of ${nameTag(c)}: ${did.join('; ') || 'resolves'}.`);
}

// Ripple 4: "you may reveal the top four cards of your library. You may cast spells with the same name as this spell from among them for free." (Thrumming Stone)
async function ripple(pid, c, n, env) {
  const nm = DB[c.def].name, top = zoneOf(pid, 'library').slice(-n).reverse();
  if (!top.length || !(await env.choosers[pid].confirm(cardName(c), `Ripple ${n}: reveal the top ${top.length} card${top.length === 1 ? '' : 's'} of your library?`, {}))) return;
  log(pid, `Ripple reveals ${top.map((i) => nameTag(card(i))).join(', ')}.`);
  for (const i of top) move(i, 'exile');
  for (const i of top) if (card(i) && card(i).zone === 'exile' && DB[card(i).def].name === nm && (await env.choosers[pid].confirm(nm, `Ripple: cast ${nm} without paying its mana cost?`, {}))) await castFree(pid, i, env);
  for (const i of top) if (card(i) && card(i).zone === 'exile') move(i, 'library', { to: 'bottom' });
}
// Vine Gecko: "The first kicked spell you cast each turn costs {1} less to cast."
function geckoKick(pid, cost) {
  const s = G.s, n = cardsIn(pid, 'battlefield').filter((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)The first kicked spell you cast each turn costs \{1\} less to cast/.test(oracle(x))).length;
  if (!n || (s.ts[pid].kickedTurn || 0) > 0) return cost;
  return cost.replace(/\{(\d+)\}/, (m, d) => (+d > n ? `{${+d - n}}` : ''));
}
async function cascade(pid, mv, env) {
  const lib = zoneOf(pid, 'library');
  const exiled = [];
  let hit = null;
  while (lib.length) {
    const iid = lib[lib.length - 1];
    const x = card(iid);
    move(iid, 'exile');
    if (!isLand(x) && DB[x.def].cmc < mv) {
      hit = x;
      break;
    }
    exiled.push(iid);
  }
  if (hit) {
    log(pid, `Cascade reveals ${nameTag(hit)}.`);
    const yes = await env.choosers[pid].confirm(cardName(hit), `Cascade: cast ${cardName(hit)} without paying its mana cost?`, {});
    if (yes) await castFree(pid, hit.iid, env);
    else exiled.push(hit.iid);
  }
  exiled.sort(() => Math.random() - 0.5).forEach((i) => card(i) && card(i).zone === 'exile' && move(i, 'library', { to: 'bottom' }));
}

export async function castFree(pid, iid, env, extra = {}) {
  const c = card(iid);
  if (!c) return false;
  const d = DB[c.def];
  if (extra.copy) {
    // a copy of the card (cipher, "copy the exiled card"): resolve it without moving the card
    const did = await resolveEffects(spellText(c), c, ctxFor(pid, env));
    log(pid, `Copy of ${nameTag(c)}: ${did.join('; ') || 'resolves'}.`);
    return true;
  }
  let fIdx = 0;
  if (d.faces.length > 1 && (d.layout === 'adventure' || d.layout === 'split' || d.layout === 'modal_dfc') && !isLandFace(d.faces[1])) {
    fIdx = await env.choosers[pid].choose({ prompt: `Cast which half of ${d.name}?`, options: d.faces.map((x) => ({ label: x.name })), aiPick: () => 0 });
  }
  if (isLandFace(d.faces[fIdx])) return false;
  try {
    return await castSpell(pid, iid, { mode: extra.mode || 'free', face: fIdx, cost: extra.cost || '', free: !extra.cost, ...(extra.payLife ? { payLife: extra.payLife } : {}) }, { ...env, free: !extra.cost, costOverride: extra.cost });
  } catch (e) {
    if (e instanceof Cancelled) return false;
    throw e;
  }
}

function ctxFor(pid, env, extra = {}) {
  return {
    me: pid, choosers: env.choosers, castFree: (p, i) => castFree(p, i, env), stackTarget: spellAcross(pid),
    ...extra,
  };
}

async function resolveSpell(pid, c, opt, info, env) {
  const s = G.s;
  const d = DB[c.def];
  const fIdx = opt.face || 0;
  const f = d.faces[fIdx] || d.faces[0];
  const ch = env.choosers[pid];
  const ctx = ctxFor(pid, env, {
    kicked: info.kicked, x: info.x, modes: info.modes, noDilemma: !!info.dilemma, entwined: info.entwined, gift: info.gift, bargained: info.bargained, teamwork: !!info.teamwork,
    additionalPaid: info.additionalPaid, castFrom: c.castFrom, castMode: opt.mode,
  });
  // the gift goes to the opponent first
  if (info.gift) {
    const gm = (oracle({ ...c, face: fIdx }).match(/Gift an? ([^\n(]+)/i) || [])[1] || '';
    const o2 = opp(pid);
    if (/card/i.test(gm)) draw(o2, 1, true);
    else if (/Food/i.test(gm)) createToken(genericTokenDef(0, 0, 'Food'), o2, 1);
    else if (/Treasure/i.test(gm)) createToken(genericTokenDef(0, 0, 'Treasure'), o2, 1);
    else if (/Fish/i.test(gm)) createToken(genericTokenDef(1, 1, 'Fish', ['U']), o2, 1, { tapped: /tapped/i.test(gm) });
    else if (/Octopus/i.test(gm)) createToken(genericTokenDef(8, 8, 'Octopus', ['U']), o2, 1);
    else if (/extra turn/i.test(gm)) s.extraTurns[o2]++;
    log(pid, `The gift (${esc(gm.trim())}) goes to ${seatName(o2)}.`);
  }
  const permanent = isPermanentCard({ faces: [f] }) && opt.mode !== 'adventure' && opt.mode !== 'fuse' && opt.mode !== 'omen';
  if (permanent) {
    c.face = fIdx;
    if (opt.mode === 'faceDown') {
      toBattlefield(c.iid, pid, { faceDown: true, ...(env.pos || {}) });
      c.morph = (oracle({ ...c, faceDown: false }).match(/(?:^|\n)(Morph|Megamorph|Disguise)(?: ((?:\{[^}]+\})+)|—)/) || []).slice(1);
      if (/Disguise/.test(c.morph[0] || '')) c.wardTwo = true;
      return;
    }
    if (opt.mode === 'mutate') {
      const pool = cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && !hasSubtype(x, 'Human') && x.owner === pid);
      const pick = await ch.target({ forced: true, prompt: 'Mutate onto which creature?', candidates: pool.map((x) => x.iid), harm: false, src: c });
      const host = pick && pick.iid ? card(pick.iid) : null;
      if (host) {
        const onTop = await ch.choose({ prompt: `Put ${cardName(c)} on top or underneath?`, options: [{ label: 'On top (its name, P/T and types)' }, { label: 'Underneath (keep the host)' }], aiPick: () => (power(c) + toughness(c) > power(host) + toughness(host) ? 0 : 1) });
        mergeMutate(c, host, onTop === 0, pid);
        log(pid, `${nameTag(c)} mutates ${onTop === 0 ? 'onto' : 'under'} ${nameTag(host)}.`);
        queueEvent({ type: 'mutates', iid: onTop === 0 ? c.iid : host.iid, controller: pid });
        return;
      }
    }
    if (opt.mode === 'bestow') {
      const pool = seats().flatMap((k) => cardsIn(k, 'battlefield')).filter(isCreature);
      if (pool.length) {
        c.bestowed = true; // enters as an Aura: no creature "enters" triggers, no 0/0 death
        toBattlefield(c.iid, pid, env.pos || {});
        await attachAura(c, pid, ch, { bestow: true });
        if (c.attachedTo) queueEvent({ type: 'becomesTarget', iid: c.attachedTo, bySpell: true, controller: pid, spell: c.iid, tlog: [{ iid: c.attachedTo }] });
        if (!c.attachedTo) delete c.bestowed; // no legal creature to enchant: it's a creature after all
        return;
      }
    }
    if (hasSubtype({ ...c, face: fIdx }, 'Aura') && !/^Enchant (?:player|opponent)/m.test(oracle(c))) {
      const did = await attachAura(c, pid, ch);
      if (c.attachedTo) queueEvent({ type: 'becomesTarget', iid: c.attachedTo, bySpell: true, controller: pid, spell: c.iid, tlog: [{ iid: c.attachedTo }] }); // an Aura spell targets what it will enchant (heroic)
      if (did.length && /^is countered/.test(did[0])) {
        log(pid, `${nameTag(c)} ${did[0]}.`);
        move(c.iid, 'graveyard');
        return;
      }
      if (!did.length && /^Enchant /m.test(oracle(c))) {
        log(pid, `${nameTag(c)} has nothing to enchant and goes to the graveyard.`);
        move(c.iid, 'graveyard');
        return;
      }
      toBattlefield(c.iid, pid, env.pos || {});
      if (did.length) log(pid, `${nameTag(c)} ${did.join('; ')}.`);
      return;
    }
    if (opt.mode === 'prototype') c.proto = { ...opt.proto, def: c.def };
    if (opt.mode === 'impending') c.impending = true;
    // Clone & co.: choose what it copies before it enters
    const preName = cardName(c);
    const copied = await enterAsCopy(pid, c, env.choosers);
    c.copyDone = !!copied;
    toBattlefield(c.iid, pid, { ...(env.pos || {}), ...(await giveAway(c, pid, env)) });
    c.copyDone = true;
    // haste from how it was cast: Thundermane Dragon (from the top of the library), Carnelian Orb's mana
    if (card(c.iid) && isCreature(c) && (c.hasteOnEnter || (c.castFrom === 'library' && topAccess(pid).haste))) c.eotGrants = [...(c.eotGrants || []), 'haste'];
    delete c.hasteOnEnter;
    if (c.enterFinality && card(c.iid) && c.zone === 'battlefield') addCounters(c, 'finality', 1);
    if (c.enterRider && card(c.iid) && c.zone === 'battlefield') ridersOn(c, c.enterRider);
    delete c.enterRider;
    delete c.enterFinality;
    // "enters with N additional +1/+1 counters" set while it was on the stack (Opal Palace, Ezuri-style)
    if (!copied && card(c.iid) && card(c.iid).enterExtra) {
      const x = card(c.iid);
      if (x.enterExtra.plus && isCreature(x)) addCounters(x, '+1/+1', x.enterExtra.plus, { silent: true });
      delete x.enterExtra;
    }
    if (copied && card(c.iid)) {
      const x = card(c.iid);
      if (x.enterExtra && x.enterExtra.plus) addCounters(x, '+1/+1', x.enterExtra.plus, { silent: true });
      if (x.enterExtra && x.enterExtra.loyalty) x.counters.loyalty = (x.counters.loyalty || 0) + x.enterExtra.loyalty;
      delete x.enterExtra;
      log(pid, `${preName} enters as a copy of ${nameTag(copied)}.`);
      // a copy of an Aura (Copy Enchantment, Estrid's Invocation copying Rancor): attach it to something
      const ad = await attachLooseAuras([x.iid], pid, env.choosers);
      if (ad.length) log(pid, ad.join('; ') + '.');
    }
    // Curses and other "Enchant player" Auras sit on the battlefield and remember whom they enchant
    const ep = hasSubtype(c, 'Aura') && oracle(c).match(/^Enchant (player|opponent)/m);
    if (ep) {
      c.enchantedPlayer = opp(pid);
      if (pid === 'p' && (ep[1] === 'player' || opponents(pid).length > 1)) {
        const others = opponents(pid);
        const opts = others.map((o) => ({ label: multiplayer() ? seatName(o) : 'The AI' }));
        if (ep[1] === 'player') opts.push({ label: 'Yourself' });
        const k = await env.choosers[pid].choose({ prompt: `${cardName(c)}: enchant which player?`, options: opts, aiPick: () => 0 });
        c.enchantedPlayer = k >= others.length ? 'p' : others[k] || others[0];
      }
      log(pid, `${nameTag(c)} enchants ${seatName(c.enchantedPlayer)}.`);
    }
    if (opt.mode === 'impending') addCounters(c, 'time', opt.impending, { silent: true });
    if (opt.mode === 'sneak' && card(c.iid) && card(c.iid).zone === 'battlefield') { card(c.iid).tapped = true; joinStrike(c.iid, info.strikes); }
    if (opt.mode === 'dash') {
      c.grants = [...(c.grants || []), 'haste'];
      c.endOfTurn = 'hand';
    }
    if (opt.mode === 'blitz') {
      c.grants = [...(c.grants || []), 'haste'];
      c.endOfTurn = 'sacrifice';
      c.castMode = 'blitz';
    }
    if (opt.mode === 'warp') c.endOfTurn = 'warp';
    if (opt.mode === 'escape') {
      c.escaped = true;
      const em = oracle(c).match(/escapes with (a|an|one|two|three|four|five|\d+) \+1\/\+1 counters?/i);
      if (em) addCounters(c, '+1/+1', { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 }[em[1].toLowerCase()] || +em[1]);
      { const q = oracle(c).match(/escapes with ["“]([^"”]+)["”]/i); if (q) c.extraText = ((c.extraText || '') + '\n' + q[1]).trim(); } // Skyway Robber
      if (/escapes? with haste|it gains haste/i.test(oracle(c))) c.grants = [...(c.grants || []), 'haste'];
    }
    if (info.squad) c.squadCount = info.squad;
    if (info.offspring) c.offspringPaid = true;
    if (opt.mode === 'evoke') c.castMode = 'evoke';
    return;
  }
  // --- instants and sorceries (and adventures, fused halves)
  let text = '';
  if (opt.mode === 'fuse') text = spellText({ ...c, face: 0 }) + '\n' + spellText({ ...c, face: 1 });
  else text = spellText({ ...c, face: fIdx });
  if (opt.mode === 'overload') text = text.replace(/\btarget\b/gi, 'each').replace(/\beach (creature|permanent|artifact|enchantment|nonland permanent)(?! you)/gi, 'each $1').replace(/each ([a-z ]+?) you don't control/gi, "each $1 your opponents control");
  if (opt.mode === 'awaken') {
    // awaken: a land you control becomes a 0/0 Elemental with haste and N +1/+1 counters
    const lands = cardsIn(pid, 'battlefield').filter(isLand);
    const pick = lands.length ? await ch.target({ forced: true, prompt: `Awaken ${opt.awaken}: choose a land you control`, candidates: lands.map((x) => x.iid), harm: false, src: c }) : null;
    if (pick && pick.iid) {
      const l = card(pick.iid);
      l.animated = { p: 0, t: 0, types: 'Elemental', until: 'forever' };
      l.grants = [...(l.grants || []), 'haste'];
      addCounters(l, '+1/+1', opt.awaken);
      log(pid, `${nameTag(l)} awakens.`);
    }
  }
  const zoneBefore = card(c.iid) ? card(c.iid).zone : c.zone; // it stays where it was cast from until it's done
  const did = await resolveEffects(text, { ...c, face: fIdx }, ctx);
  // Throes of Chaos: a spell that's only keywords (cascade, retrace) has nothing left to do as it resolves
  const onlyKw = !did.length && !did.handled && !String(spellText({ ...c, face: fIdx }) || '').trim();
  log(pid, onlyKw ? `${nameTag({ ...c, face: fIdx })} resolves.` : did.length ? `${nameTag({ ...c, face: fIdx })} resolves: ${did.join('; ')}.` : did.handled || did.skipped ? `${nameTag({ ...c, face: fIdx })} resolves, but it does nothing.` : `${nameTag({ ...c, face: fIdx })} resolves — its effect isn't automated, apply it by hand.`);
  // the spliced cards' text, in order, as part of this spell
  for (const h of info.spliced || []) {
    if (G.s !== s) return;
    const part = { ...c, def: h.def, face: 0, castMode: null }, words = String(spellText(part) || '').split('\n').filter((l) => !/^Splice onto\b/i.test(l)).join('\n'), got = await resolveEffects(words, part, ctx);
    log(pid, `${nameTag(part)} (spliced)${got.length ? `: ${got.join('; ')}` : ' does nothing'}.`);
  }
  // Bill Potts: "Whenever you cast an instant or sorcery spell that targets only Bill Potts …, copy that spell"
  {
    const picked = did.picked || [];
    const bill = picked.length && /\b(?:Instant|Sorcery)\b/.test(d.faces[fIdx].typeLine || '') && !opt.copy
      ? cardsIn(pid, 'battlefield').find((x) => !x.phasedOut && x.billTurn !== s.turn && /spell that targets only ~ or activate an ability that targets only ~, copy that spell or ability/i.test(stripName(oracle(x), x)) && picked.every((i) => i === x.iid))
      : null;
    if (bill && G.s === s) {
      bill.billTurn = s.turn;
      const keep = (ch2) => ({ ...ch2, target: async (req) => ((req.candidates || []).some((x) => (x.iid || x) === bill.iid) ? { iid: bill.iid } : ch2.target(req)) });
      const did2 = await resolveEffects(text, { ...c, face: fIdx }, { ...ctx, choosers: Object.fromEntries(Object.entries(ctx.choosers || env.choosers).map(([k, v]) => [k, k === pid ? keep(v) : v])) });
      log(pid, `${nameTag(bill)} copies ${nameTag({ ...c, face: fIdx })}${did2.length ? ': ' + did2.join('; ') : ''}.`);
    }
  }
  if (G.s !== s || !card(c.iid)) return;
  // where it goes now
  const o = oracle({ ...c, face: fIdx });
  if (opt.mode === 'adventure' && !/\bOmen\b/.test((d.faces[fIdx] || {}).typeLine || '')) {
    move(c.iid, 'exile');
    c.onAdventure = true;
  } else if (opt.mode === 'omen' || /\bOmen\b/.test((d.faces[fIdx] || {}).typeLine || '')) {
    move(c.iid, 'library');
    shuffle(c.owner);
  } else if (info.buyback) move(c.iid, 'hand');
  else if (s.handOnResolve && s.handOnResolve[c.iid]) { delete s.handOnResolve[c.iid]; move(c.iid, 'hand'); } // Unexpected Results
  else if (s.bottomOnResolve && s.bottomOnResolve[c.iid]) { delete s.bottomOnResolve[c.iid]; move(c.iid, 'library', { to: 'bottom' }); } // Spell Crumple
  else if (!c.copyCard && s.bounceOnResolve && s.bounceOnResolve[c.iid]) { delete s.bounceOnResolve[c.iid]; move(c.iid, 'hand'); log(pid, `${nameTag(c)} returns to its owner's hand.`); } // the Pulses
  else if (!c.copyCard && c.castFrom === 'hand' && s.players[pid].handBackTurn === s.turn) { delete s.players[pid].handBackTurn; move(c.iid, 'hand'); log(pid, `${nameTag(c)} goes back to its owner's hand.`); } // Soulfire Grand Master
  else if (s.suspendOnResolve && s.suspendOnResolve[c.iid] && !c.copyCard) {
    // Gandalf of the Secret Fire: exiled with time counters, and it gains suspend
    const k = s.suspendOnResolve[c.iid];
    delete s.suspendOnResolve[c.iid];
    move(c.iid, 'exile');
    c.counters = { ...(c.counters || {}), time: k };
    c.suspended = true;
    log(pid, `${nameTag(c)} is exiled with ${k} time counters (suspend).`);
  } else if (s.returnToHandOnResolve && s.returnToHandOnResolve[c.iid]) { delete s.returnToHandOnResolve[c.iid]; move(c.iid, 'hand'); // Haunting Imitation
  } else if (/^(flashback|escape|jumpstart|disturb|aftermath|harmonize)$/.test(opt.mode) || exileInstead(c.iid)) { move(c.iid, 'exile'); exiledAsItResolved(c.iid); } // "If that spell would be put into your graveyard, exile it instead"
  else if (/^Paradigm\b/m.test(o) && !c.copyCard) {
    // Paradigm: exile it; from now on, at the beginning of each of your first main phases you may cast a copy of it for free
    move(c.iid, 'exile');
    s.paradigm = s.paradigm || {};
    s.paradigm[pid] = s.paradigm[pid] || [];
    if (!s.paradigm[pid].some((x) => DB[x.def].name === DB[c.def].name)) { s.paradigm[pid].push({ def: c.def, iid: c.iid }); log(pid, `${nameTag(c)} is exiled (Paradigm): a free copy is offered each first main phase.`); }
  }
  else if (/\bRebound\b/.test(o) && c.castFrom === 'hand') {
    move(c.iid, 'exile');
    c.rebound = true;
    s.delayed.push({ at: 'upkeep', kind: 'rebound', iid: c.iid, pid, turnOf: pid, after: s.turn });
  } else if (/\bCipher\b/.test(o)) {
    const pool = cardsIn(pid, 'battlefield').filter(isCreature);
    const pick = pool.length ? await ch.target({ prompt: 'Cipher: encode this spell on a creature you control', candidates: pool.map((x) => x.iid), harm: false, src: c, optional: true }) : null;
    move(c.iid, 'exile');
    if (pick && pick.iid) {
      c.encodedOn = pick.iid;
      log(pid, `${nameTag(c)} is encoded on ${nameTag(card(pick.iid))}.`);
    }
  } else if (/^Shuffle ~ into its owner's library/m.test(o)) {
    move(c.iid, 'library');
    shuffle(c.owner);
  } else if (/Exile (?:~|this spell) with (\w+) time counters on it/i.test(stripName(o, c))) {
    // Rousing Refrain: "Exile Rousing Refrain with three time counters on it." — it's suspended again
    const k = { one: 1, two: 2, three: 3, four: 4, five: 5 }[(stripName(o, c).match(/Exile (?:~|this spell) with (\w+) time counters/i) || [])[1].toLowerCase()] || 3;
    move(c.iid, 'exile');
    const cc = card(c.iid);
    if (cc) {
      cc.suspended = true;
      cc.counters = { ...(cc.counters || {}), time: k };
      log(pid, `${nameTag(cc)} is exiled with ${k} time counters (suspended).`);
    }
  } else if (!c.copyCard && card(c.iid).zone !== zoneBefore && ['library', 'hand', 'exile', 'battlefield'].includes(card(c.iid).zone)) { /* its own text already put it there (Approach of the Second Sun) */ }
  else move(c.iid, 'graveyard');
  // haunt on an instant or sorcery (Cry of Contrition): it's exiled haunting a creature, and does its text again when that creature dies
  const hm = !c.copyCard && !opt.copy && card(c.iid) && card(c.iid).zone === 'graveyard' && /(?:^|\n)Haunt\b/.test(o) && stripName(o, c).match(/(?:^|\n)When the creature ~ haunts dies, ([^\n]+)/i);
  if (hm) { const got = await resolveEffects(`haunt target creature: ${hm[1]}`, card(c.iid), ctx); if (got.length) log(pid, `${nameTag(c)} ${got.join('; ')}.`); }
}

function mergeMutate(c, host, onTop, pid) {
  const state = { tapped: host.tapped, counters: host.counters, damage: host.damage, sick: host.sick, x: host.x, y: host.y, attacking: host.attacking, auraBuffs: host.auraBuffs, grants: host.grants };
  if (onTop) {
    const under = [host.iid, ...(host.merged || [])];
    host.merged = [];
    // swap the battlefield slot to the new top card
    const arr = G.s.players[host.controller].zones.battlefield;
    arr[arr.indexOf(host.iid)] = c.iid;
    const fromArr = G.s.players[c.owner].zones[c.zone];
    if (fromArr && fromArr.indexOf(c.iid) >= 0) fromArr.splice(fromArr.indexOf(c.iid), 1);
    host.zone = 'merged';
    Object.assign(c, state, { zone: 'battlefield', controller: pid, merged: under, enteredTurn: host.enteredTurn });
    for (const a of Object.values(G.s.cards)) if (a.attachedTo === host.iid) a.attachedTo = c.iid;
  } else {
    const fromArr = G.s.players[c.owner].zones[c.zone];
    if (fromArr && fromArr.indexOf(c.iid) >= 0) fromArr.splice(fromArr.indexOf(c.iid), 1);
    c.zone = 'merged';
    host.merged = [...(host.merged || []), c.iid];
  }
}

// "Sacrifice a creature", "Discard a card", "Pay 3 life", "Exile three other cards from your graveyard", "Tap an untapped creature you control"…
// The rarer wordings of a non-mana cost. Returns true (paid), false (can't or won't) or undefined (not one of these).
// What was paid is kept in G.s.costInfo for the spell: {iid, x, count, picks, chosen, power}.
const NUM = { a: 1, an: 1, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NUMRE = 'a|an|one|two|three|four|five|six|seven|eight|nine|ten';
async function oddCost(pid, t, src, env) {
  const ch = env.choosers[pid], s = G.s, ai = isAI(pid), nm = cardName(src);
  const note = (o) => { const old = s.costInfo && s.costInfo.iid === src.iid ? s.costInfo : {}; s.costInfo = { ...old, iid: src.iid, turn: s.turn, ...o }; return true; };
  {
    let r;
    if ((r = t.match(/^pay ((?:\{[^}]+\})+) before that (?:[a-z]+ )?step$/))) return !!(await T.payMana(pid, r[1].toUpperCase(), nm));
    if ((r = t.match(/^pay \{(\d+|[wubrg])\} for each (?:([+-]\d+\/[+-]\d+|[a-z]+) counter on (?:~|it)|(other )?([a-z]+) you control)$/))) {
      const live = card(src.iid) || src;
      const k = r[2] ? (live.counters || {})[r[2]] || 0 : cardsIn(pid, 'battlefield').filter((x) => (!r[3] || x.iid !== src.iid) && matchesFilter(x, r[4])).length;
      const c1 = /\d/.test(r[1]) ? `{${+r[1] * k}}` : `{${r[1].toUpperCase()}}`.repeat(k);
      return !k || !!(await T.payMana(pid, c1, nm));
    }
    if ((r = t.match(/^pay \{(\d+)\} or (\d+) life$/))) {
      if (await T.payMana(pid, `{${r[1]}}`, nm)) return true;
      if (s.players[pid].life <= +r[2]) return false;
      changeLife(pid, -r[2], false); return true;
    }
    if (/^sacrifices? that (?:artifact|creature|land|enchantment|permanent)$/.test(t)) {
      const h = card((card(src.iid) || src).attachedTo) || (env.it && card(env.it.iid));
      if (!h || h.zone !== 'battlefield' || h.controller !== pid) return false;
      sacrifice(h.iid); return true;
    }
    if (/^sacrifices a nonland permanent of (?:your|their) choice or discards a card$/.test(t)) return payOtherCost(pid, 'sacrifice a nonland permanent or discard a card', src, env);
    if (/^put a card from your hand on top of your library$/.test(t)) {
      const h = cardsIn(pid, 'hand'); if (!h.length) return false;
      const [i] = await ch.pickCards({ prompt: 'Put a card on top of your library', cards: h.map((x) => x.iid), min: 1, max: 1, forced: true, purpose: 'top', src, aiScore: (x) => (x.faces ? 0 : -1) });
      if (!i) return false; move(i, 'library', { to: 'top' }); return true;
    }
  }
  const others = (z) => cardsIn(pid, z).filter((x) => x.iid !== src.iid);
  // "artifacts, creatures, and/or lands", "red or green", "non-Lair land", "enchantment, instant, or sorcery"
  const fits = (x, what) => {
    const w = what.trim().replace(/ cards?$/, '');
    if (!w || /^(?:cards?|permanents?)$/.test(w)) return true;
    let q;
    if ((q = w.match(/^non-?(land|creature|artifact|enchantment|[a-z]+)\b ?(.*)$/)) && !/ or |,/.test(w)) return !matchesFilter(x, q[1]) && fits(x, q[2] || '');
    if (/ or |, |and\/or /.test(w)) {
      const ks = w.split(/,? (?:and\/or|or) |, /).filter(Boolean);
      const noun = /^(?:white|blue|black|red|green)$/.test(ks[ks.length - 1]) ? '' : ks[ks.length - 1].split(' ').slice(1).join(' ');
      return ks.some((k) => fits(x, k.replace(/s$/, '')) && (!noun || true));
    }
    const def = DB[x.def], one = w.replace(/s$/, '');
    if (/^(?:white|blue|black|red|green)$/.test(w)) return (x.zone === 'battlefield' ? colorsOf(x) : def.colors || []).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[w]);
    return matchesFilter(x, w) || matchesFilter(x, one) || (x.zone !== 'battlefield' && new RegExp(`\\b${one}\\b`, 'i').test((def.faces[0] && def.faces[0].typeLine) || def.typeLine || ''));
  };
  const pick = (pool, min, max, prompt, purpose, aiScore = (x) => -cardValue(x)) => (pool.length ? ch.pickCards({ prompt: `${nm}: ${prompt}`, cards: pool.map((x) => x.iid), min, max: Math.min(max, pool.length), forced: min > 0, purpose, src, aiScore }) : []);
  const powerOf = (x) => (x.zone === 'battlefield' ? power(x) : +DB[x.def].faces[0].power || 0);
  const sacAll = (ids) => { s.lastSacCost = { pid, turn: s.turn, iids: ids.slice(), power: ids.map((i) => (card(i) && isCreature(card(i)) ? power(card(i)) : 0)), mv: ids.map((i) => (card(i) ? DB[card(i).def].cmc || 0 : 0)) }; note({ count: ids.length }); for (const i of ids) sacrifice(i); };
  const chooseX = async (max, prompt, aiX = 1) => (max < 1 ? 0 : ai ? Math.min(max, aiX) : ch.chooseNumber({ prompt: `${nm}: ${prompt}`, min: 0, max, ai: Math.min(max, aiX) }));
  let m;
  // "{1}{U}" next to another cost ("Flashback—{1}{U}, Pay 3 life")
  if (/^(?:pay )?(?:\{[^}]+\})+$/.test(t) && !/\{e\}|\{x\}/.test(t)) { const pay = env.pay && (await env.pay(pid, t.replace(/^pay /, '').toUpperCase(), nm, {})); if (!pay) return false; if (pay.payers || pay.x !== undefined) applyPayment(pid, pay); return true; }
  if ((m = t.match(new RegExp(`^pay (${NUMRE}) \\{c\\}$`)))) { const pay = await env.pay(pid, '{C}'.repeat(NUM[m[1]]), nm, {}); if (!pay) return false; if (pay.payers) applyPayment(pid, pay); return true; }
  if (/^pay its mana cost$/.test(t)) { const c = DB[src.def].faces[src.face || 0].manaCost || '{0}'; const pay = await env.pay(pid, c, nm, {}); if (!pay) return false; if (pay.payers) applyPayment(pid, pay); return true; }
  if ((m = t.match(/^waterbend \{(\d+)\}$/))) { const pay = await env.pay(pid, `{${m[1]}}`, nm, { waterbend: +m[1], self: src.iid }); if (!pay) return false; if (pay.payers) applyPayment(pid, pay); return note({ bent: true }); }
  if ((m = t.match(/^pay (.+?) any number of times$/))) {
    const costs = m[1].split(/ and\/or /).map((x) => x.toUpperCase()), times = {};
    for (const c of costs) for (let i = 0; i < 20; i++) { if (!(await ch.confirm(nm, `Pay an additional ${c}?`, { aiPick: () => false }))) break; const pay = await env.pay(pid, c, nm, {}); if (!pay) break; if (pay.payers) applyPayment(pid, pay); times[c.toLowerCase()] = (times[c.toLowerCase()] || 0) + 1; }
    return note({ times });
  }
  if ((m = t.match(/^pay life equal to (?:~|[a-z' ]+?)'s power$/)) || (m = t.match(/^pay (\d+) life for each card in your hand$/))) { const k = m[1] ? +m[1] * others('hand').length : Math.max(0, power(src)); if (s.players[pid].life < k) return false; if (k) payLife(pid, k); return true; }
  if ((m = t.match(new RegExp(`^get (${NUMRE}) poison counters$`)))) { s.players[pid].counters.poison = (s.players[pid].counters.poison || 0) + NUM[m[1]]; return true; }
  if ((m = t.match(new RegExp(`^mill (${NUMRE}) cards?$`)))) { for (const i of libTop(pid, NUM[m[1]]).slice()) move(i, 'graveyard'); return true; }
  // a choice of three: "sacrifice a creature, discard a card, or pay 4 life"
  if ((m = t.match(/^((?:sacrifice|discard|pay|exile) [^,]+), ((?:sacrifice|discard|pay|exile) [^,]+), or ((?:sacrifice|discard|pay|exile) [^,]+)$/))) {
    const can = (o) => (/^sacrifice an? (.+)$/.test(o) ? others('battlefield').some((x) => fits(x, o.replace(/^sacrifice an? /, ''))) : /^discard/.test(o) ? others('hand').length > 0 : true);
    const os = [m[1], m[2], m[3]].filter(can);
    const lifeAt = os.findIndex((o) => /life/.test(o));
    const k = os.length > 1 ? await ch.choose({ prompt: `${nm}: pay which cost?`, options: os.map((o) => ({ label: o[0].toUpperCase() + o.slice(1) })), aiPick: () => (lifeAt >= 0 && s.players[pid].life > 15 ? lifeAt : 0) }) : 0;
    return payOtherCost(pid, os[k] || os[0], src, env);
  }
  // "remove a counter from ~ or pay {3}", "forage or pay {B}", "behold an Elf or pay {2}"
  if ((m = t.match(/^(?:pay (\{.+?\}) or (.+)|(.+?) or pay ((?:\{[^}]+\})+))$/)) && !/ or .* or /.test(t)) {
    const mana = m[1] || m[4], oth = m[2] || m[3];
    if (/^(?:forage|behold|remove a counter)/.test(oth)) { const k = await ch.choose({ prompt: `${nm}: pay which cost?`, options: [{ label: oth[0].toUpperCase() + oth.slice(1) }, { label: `Pay ${mana.toUpperCase()}` }], aiPick: () => 0 }); if (k !== 1 && (await payOtherCost(pid, oth, src, env))) return true; return payOtherCost(pid, `pay ${mana}`, src, env); }
  }
  if (/^remove a counter from ~$/.test(t)) { const k = Object.keys(src.counters || {}).find((x) => src.counters[x] > 0); if (!k) return false; addCounters(src, k, -1); return true; }
  if ((m = t.match(new RegExp(`^remove (${NUMRE}) ([+-]\\d+/[+-]\\d+|[a-z]+) counters? from it$`)))) { const k = NUM[m[1]]; if (((src.counters || {})[m[2]] || 0) < k) return false; addCounters(src, m[2], -k); return true; }
  // blight X
  if (/^blight x(?:\. x can't .+)?$/.test(t)) {
    const pool = cardsIn(pid, 'battlefield').filter(isCreature); if (!pool.length) return false;
    const hi = Math.max(...pool.map(toughness)); const X = await chooseX(hi, 'blight X — choose X', Math.min(hi, 3)); if (!X) return note({ x: 0 });
    const [c] = await pick(pool, 1, 1, `put ${X} -1/-1 counters on which creature?`, 'blight', (x) => (toughness(x) > X ? 5 : 0) - cardValue(x)); if (!c) return false;
    addCounters(card(c), '-1/-1', X, { by: pid }); return note({ x: X });
  }
  if ((m = t.match(/^put (?:a|an) (-\d+\/-\d+) counter on a creature you control$/))) { const [c] = await pick(cardsIn(pid, 'battlefield').filter(isCreature), 1, 1, `put a ${m[1]} counter on which creature?`, 'blight', (x) => (toughness(x) > 1 ? 5 : 0) - cardValue(x)); if (!c) return false; addCounters(card(c), m[1], 1); return true; }
  // sacrifice …
  if ((m = t.match(/^sacrifice any number of (.+?)(?: with total power (\d+) or greater)?$/))) {
    const need = +(m[2] || 0), pool = others('battlefield').filter((x) => fits(x, m[1]));
    if (need) { if (pool.reduce((a, x) => a + Math.max(0, power(x)), 0) < need) return false; let ids; if (ai) { ids = []; let tot = 0; for (const x of pool.slice().sort((a, b) => cardValue(a) / Math.max(1, power(a)) - cardValue(b) / Math.max(1, power(b)))) { if (tot >= need) break; if (power(x) > 0) { ids.push(x.iid); tot += power(x); } } if (ids.reduce((a, i) => a + cardValue(card(i)), 0) > cardValue(src) + 2) return false; } else ids = await pick(pool, 0, pool.length, `sacrifice ${m[1]} with total power ${need} or greater`, 'sacrifice'); if (ids.reduce((a, i) => a + Math.max(0, power(card(i))), 0) < need) return false; sacAll(ids); return true; }
    const ids = await pick(pool, 0, pool.length, `sacrifice any number of ${m[1]}`, 'sacrifice', (x) => (x.token && cardValue(x) < 1.6 ? 1 : -5)); sacAll(ai ? ids.filter((i) => card(i).token) : ids); return true;
  }
  if ((m = t.match(/^sacrifice all (.+?)(?: you control)?$/))) { sacAll(cardsIn(pid, 'battlefield').filter((x) => fits(x, m[1])).map((x) => x.iid)); return true; }
  if ((m = t.match(/^sacrifice half the (.+?) you control, rounded (up|down)$/))) { const pool = others('battlefield').filter((x) => fits(x, m[1])), k = Math[m[2] === 'up' ? 'ceil' : 'floor'](pool.length / 2); const ids = await pick(pool, k, k, `sacrifice ${k} ${m[1]}`, 'sacrifice'); if (ids.length < k) return false; sacAll(ids); return true; }
  if ((m = t.match(/^sacrifice x (.+)$/))) { const pool = others('battlefield').filter((x) => fits(x, m[1])); const X = env.x !== undefined ? env.x : await chooseX(pool.length, `sacrifice X ${m[1]} — choose X`, Math.min(2, Math.floor(pool.length / 2))); if (pool.length < X) return false; const ids = await pick(pool, X, X, `sacrifice ${X} ${m[1]}`, 'sacrifice'); sacAll(ids); return note({ x: X }); }
  if ((m = t.match(/^sacrifice (four|five|six|seven|eight|nine|ten) (.+)$/))) { const k = NUM[m[1]], pool = others('battlefield').filter((x) => fits(x, m[2])); if (pool.length < k) return false; const ids = await pick(pool, k, k, t, 'sacrifice'); if (ids.length < k) return false; sacAll(ids); return true; }
  // discard …
  if ((m = t.match(/^discard x (?:(.+?) )?cards( at random)?$/))) {
    const pool = others('hand').filter((x) => !m[1] || fits(x, m[1])); const X = env.x !== undefined ? env.x : await chooseX(pool.length, `discard X cards — choose X`, Math.min(2, pool.length)); if (pool.length < X) return false;
    const ids = m[2] ? pool.slice().sort(() => Math.random() - 0.5).slice(0, X).map((x) => x.iid) : await pick(pool, X, X, `discard ${X} cards`, 'discard'); if (ids.length < X) return false; for (const i of ids) discardCard(i); return note({ x: X });
  }
  if ((m = t.match(/^discard an? (.+?) card and another card$/))) { const a = others('hand').filter((x) => fits(x, m[1])); if (!a.length || others('hand').length < 2) return false; const [i] = await pick(a, 1, 1, `discard a ${m[1]} card`, 'discard'); if (!i) return false; const [j] = await pick(others('hand').filter((x) => x.iid !== i), 1, 1, 'and another card', 'discard'); if (!j) return false; discardCard(i); discardCard(j); return true; }
  if ((m = t.match(/^discard an? (.+?) card$/)) && !/^(?:land|creature|nonland|instant or sorcery)$/.test(m[1])) { const [i] = await pick(others('hand').filter((x) => fits(x, m[1])), 1, 1, `discard a ${m[1]} card`, 'discard'); if (!i) return false; discardCard(i); return true; }
  // tap …
  if ((m = t.match(new RegExp(`^tap (${NUMRE}|any number of) untapped (.+?) you control$`))) && (m[1] === 'any number of' || /and\/or/.test(m[2]))) { const any = m[1] === 'any number of', pool = others('battlefield').filter((x) => !x.tapped && fits(x, m[2])), k = any ? 0 : NUM[m[1]]; if (pool.length < k) return false; const ids = await pick(pool, k, any ? pool.length : k, t, 'tap', (x) => (any ? (x.sick || s.step === 'main2' ? 1 : -1) : -cardValue(x))); if (ids.length < k) return false; for (const i of ids) tapPerm(card(i)); return note({ count: ids.length }); }
  // counters
  if ((m = t.match(/^remove (any number of|x) ([+-]\d+\/[+-]\d+|[a-z]+) counters from among (.+?) you control$/))) {
    const pool = cardsIn(pid, 'battlefield').filter((x) => fits(x, m[3]) && ((x.counters || {})[m[2]] || 0) > 0), tot = pool.reduce((a, x) => a + x.counters[m[2]], 0);
    let X = env.x !== undefined && m[1] === 'x' ? env.x : await chooseX(tot, `remove how many ${m[2]} counters (${tot} available)?`, m[1] === 'x' ? Math.min(3, tot) : 0); if (X > tot) return false; const done = X;
    for (const x of pool.sort((a, b) => cardValue(a) - cardValue(b))) { if (!X) break; const k = Math.min(X, x.counters[m[2]]); addCounters(x, m[2], -k); X -= k; }
    return note(m[1] === 'x' ? { x: done } : { count: done });
  }
  // exile …
  if ((m = t.match(/^exile any number of (.+?) cards from your (hand|graveyard)$/))) { const pool = others(m[2]).filter((x) => fits(x, m[1])); const gy = m[2] === 'graveyard'; const ids = await pick(pool, 0, pool.length, `exile any number of ${m[1]} cards`, 'exile', (x) => (gy ? 1 : -1 - cardValue(x))); for (const i of ids) { move(i, 'exile'); card(i).exiledWithSrc = src.iid; } return note({ count: ids.length }); }
  if ((m = t.match(/^exile (two|three|four|five) (.+?) cards from your hand$/))) { const k = NUM[m[1]], pool = others('hand').filter((x) => fits(x, m[2])); if (pool.length < k) return false; const ids = await pick(pool, k, k, t, 'exileHand'); if (ids.length < k) return false; for (const i of ids) move(i, 'exile'); return true; }
  if ((m = t.match(/^exile an? (.+?) card with mana value x from your hand$/))) { const [i] = await pick(others('hand').filter((x) => fits(x, m[1]) && (env.x === undefined || (DB[x.def].cmc || 0) === env.x)), 1, 1, `exile a ${m[1]} card (X is its mana value)`, 'exileHand', (x) => (DB[x.def].cmc || 0) - cardValue(x) / 2); if (!i) return false; move(i, 'exile'); return note({ x: DB[card(i).def].cmc || 0 }); }
  if ((m = t.match(/^exile the top (?:(three|two) )?(.+?) cards? of your graveyard$/))) { const k = m[1] ? NUM[m[1]] : 1; const ids = cardsIn(pid, 'graveyard').filter((x) => x.iid !== src.iid && fits(x, m[2])).map((x) => x.iid).slice(-k); if (ids.length < k) return false; for (const i of ids) move(i, 'exile'); return true; }
  if ((m = t.match(/^exile x (?:(.+?) )?cards from your graveyard$/))) { const pool = others('graveyard').filter((x) => !m[1] || fits(x, m[1])); const X = env.x !== undefined ? env.x : await chooseX(pool.length, `exile X cards — choose X`, Math.min(5, pool.length)); if (pool.length < X) return false; const ids = await pick(pool, X, X, `exile ${X} cards`, 'exileGy', (x) => (isLand(x) ? 3 : -(DB[x.def].cmc || 0))); if (ids.length < X) return false; for (const i of ids) move(i, 'exile'); return note({ x: X }); }
  if ((m = t.match(/^exile an? (instant or sorcery) card from your graveyard$/))) { const [i] = await pick(others('graveyard').filter((x) => fits(x, m[1])), 1, 1, t, 'exileGy', (x) => DB[x.def].cmc || 0); if (!i) return false; move(i, 'exile'); return note({ x: DB[card(i).def].cmc || 0, chosen: i }); }
  if (/^put a card an opponent owns from exile into that player's graveyard$/.test(t)) { const [i] = await pick(Object.values(s.cards).filter((x) => x.zone === 'exile' && x.owner !== pid && !x.faceDown), 1, 1, t, 'exile'); if (!i) return false; move(i, 'graveyard'); return true; }
  // behold / reveal / choose
  if ((m = t.match(new RegExp(`^(?:choose a creature type and )?behold (${NUMRE}) (.+?)( and exile it)?$`)))) {
    const k = NUM[m[1]], many = k > 1; let ty = m[2];
    if (/of that type/.test(ty)) { const cnt = {}; for (const x of [...others('hand'), ...others('battlefield')]) for (const y of (((DB[x.def].faces[0].typeLine || '').split('—')[1] || '').trim().split(/\s+/))) if (y && /Creature/.test(DB[x.def].faces[0].typeLine)) cnt[y] = (cnt[y] || 0) + 1; const opts = Object.keys(cnt).filter((y) => cnt[y] >= k).sort((a, z) => cnt[z] - cnt[a]).slice(0, 12); if (!opts.length) return false; const q = opts.length > 1 ? await ch.choose({ prompt: `${nm}: choose a creature type`, options: opts.map((label) => ({ label })), aiPick: () => 0 }) : 0; ty = opts[q] || opts[0]; note({ type: ty }); }
    const pool = [...others('battlefield'), ...others('hand')].filter((x) => fits(x, many ? ty.replace(/s$/, '') : ty)); if (pool.length < k) return false;
    const ids = await pick(pool, k, k, `behold ${m[1]} ${ty}`, m[3] ? 'exile' : 'behold', (x) => (m[3] ? -cardValue(x) : powerOf(x))); if (ids.length < k) return false;
    if (m[3]) { move(ids[0], 'exile'); card(ids[0]).exiledWithSrc = src.iid; } log(pid, `${pid === 'p' ? 'You behold' : `${seatName(pid)} beholds`} ${ids.map((i) => nameTag(card(i))).join(', ')}.`);
    return note({ chosen: ids[0], power: powerOf(card(ids[0])), beheld: true });
  }
  if ((m = t.match(/^(?:reveal an? (.+?) card from your hand or choose an? (.+?) you control|choose an? (.+?) you control or reveal an? (.+?) card from your hand|choose an? (creature) you control or a warped creature card you own in exile)$/))) {
    const a = m[1] || m[4] || 'creature', b_ = m[2] || m[3] || m[5]; const pool = [...cardsIn(pid, 'battlefield').filter((x) => fits(x, b_)), ...(m[5] ? cardsIn(pid, 'exile').filter((x) => x.warped) : others('hand').filter((x) => fits(x, a)))];
    const [i] = await pick(pool, 1, 1, t, 'behold', powerOf); if (!i) return false; if (card(i).zone === 'hand') log(pid, `${pid === 'p' ? 'You reveal' : `${seatName(pid)} reveals`} ${nameTag(card(i))}.`); return note({ chosen: i, power: powerOf(card(i)), beheld: true });
  }
  if ((m = t.match(/^reveal an? (.+?) card in your hand$/))) return others('hand').some((x) => fits(x, m[1]));
  // return …
  if ((m = t.match(/^return (another|an?) (.+?) (?:you control )?to its owner's hand$/)) && (m[1] === 'another' || /non-/.test(m[2]) || !/you control/.test(t))) { const pool = (/you control/.test(t) ? cardsIn(pid, 'battlefield') : seats().flatMap((q) => cardsIn(q, 'battlefield'))).filter((x) => (m[1] !== 'another' || x.iid !== src.iid) && fits(x, m[2].replace(/^non-(\w+) land$/, 'land')) && !(/^non-lair/.test(m[2]) && hasSubtype(x, 'Lair'))); const [i] = await pick(pool, 1, 1, t, 'bounce', (x) => (x.controller === pid ? -cardValue(x) : cardValue(x))); if (!i) return false; move(i, 'hand'); return true; }
  if ((m = t.match(/^return an? (.+?) card from your graveyard to your hand$/))) { const [i] = await pick(others('graveyard').filter((x) => (/^basic land$/.test(m[1]) ? /Basic Land/.test(DB[x.def].typeLine || '') : fits(x, m[1]))), 1, 1, t, 'gyToHand', cardValue); if (!i) return false; move(i, 'hand'); return true; }
  if ((m = t.match(new RegExp(`^put (${NUMRE}) cards? from your graveyard on the bottom of your library$`)))) { const k = NUM[m[1]], pool = others('graveyard'); if (pool.length < k) return false; const ids = await pick(pool, k, k, t, 'bottom'); if (ids.length < k) return false; for (const i of ids) move(i, 'library', { to: 'bottom' }); return true; }
  if ((m = t.match(/^choose a number between (\d+) and (\d+)$/))) { const X = ai ? +m[2] : await ch.chooseNumber({ prompt: `${nm}: ${t}`, min: +m[1], max: +m[2], ai: +m[2] }); return note({ x: X }); }
  if (/^choose a creature type$/.test(t)) { const cnt = {}; for (const x of seats().flatMap((q) => cardsIn(q, 'battlefield')).filter(isCreature)) for (const y of (typeLine(x).split('—')[1] || '').trim().split(/\s+/)) if (y) cnt[y] = (cnt[y] || 0) + 1; const ty = ai || !ch.chooseType ? Object.keys(cnt).sort((a, z) => cnt[z] - cnt[a])[0] || 'Human' : await ch.chooseType({ prompt: `${nm}: choose a creature type` }); src.chosenType = ty; return note({ type: ty }); }
  if (/^attacked this turn$/.test(t)) return !!((s.ts[pid] || {}).attacked);
  if (/^pay \{1\} for each card in your hand$/.test(t)) { const k = others('hand').length; if (!k) return true; const pay = await env.pay(pid, `{${k}}`, nm, {}); if (!pay) return false; if (pay.payers) applyPayment(pid, pay); return true; }
  if ((m = t.match(/^have target opponent draw (\w+) cards$/))) { const os = opponents(pid).filter(inGame); if (!os.length) return false; const i = os.length > 1 ? await ch.choose({ prompt: `${nm}: which opponent draws ${m[1]} cards?`, options: os.map((o) => ({ label: seatName(o) })), aiPick: () => 0 }) : 0; draw(os[i] || os[0], NUM[m[1]] || 1); return true; }
  if ((m = t.match(/^(?:have|has) ~ deal (\d+) damage to (?:them|you)$/))) { changeLife(pid, -m[1]); return true; }
  if ((m = t.match(/^(discards? .+?) or (sacrifices? .+?)(?: of (?:your|their) choice)?(?:\. repeat this process once)?$/)) && /s$|s /.test(m[1].split(' ')[0] + ' ')) { const a = m[1].replace(/^discards/, 'discard'), z = m[2].replace(/^sacrifices/, 'sacrifice'); const canD = others('hand').length >= (NUM[(a.match(/ (\w+) cards?/) || [])[1]] || 1), pool = cardsIn(pid, 'battlefield').filter((x) => fits(x, z.replace(/^sacrifice an? /, ''))); const os = [...(canD ? [a] : []), ...(pool.length ? [z] : [])]; if (!os.length) return false; const k = os.length > 1 ? await ch.choose({ prompt: `${nm}: which?`, options: os.map((o) => ({ label: o[0].toUpperCase() + o.slice(1) })), aiPick: () => (pool.some((x) => cardValue(x) < 2) ? 1 : 0) }) : 0; if (os[k] === z) { const ids = await pick(pool, 1, 1, z, 'sacrifice'); if (!ids.length) return false; sacAll(ids); return true; } return payOtherCost(pid, a, src, env); }
  if (/^collect evidence x, where x is .+$/.test(t)) return note({ evidenceLater: true });
  if ((m = t.match(/^exile any number of other cards from your graveyard with four or more card types among them$/))) {
    const TY = /Artifact|Battle|Creature|Enchantment|Instant|Kindred|Land|Planeswalker|Sorcery/g, ty = (x) => (DB[x.def].typeLine || '').split('—')[0].match(TY) || [];
    const pool = others('graveyard'); if (new Set(pool.flatMap(ty)).size < 4) return false;
    let ids; if (ai) { ids = []; const have = new Set(); for (const x of pool.slice().sort((a, z) => ty(z).length - ty(a).length)) { if (have.size >= 4) break; if (ty(x).some((k) => !have.has(k))) { ids.push(x.iid); ty(x).forEach((k) => have.add(k)); } } } else ids = await pick(pool, 1, pool.length, 'exile cards with four or more card types among them', 'exileGy');
    if (new Set(ids.flatMap((i) => ty(card(i)))).size < 4) return false; for (const i of ids) move(i, 'exile'); return true;
  }
  if (/^pay an amount of \{e\} equal to its mana value$/.test(t)) { const e0 = env.it && env.it.iid ? card(env.it.iid) : src, k = DB[e0.def].cmc || 0; if (s.players[pid].counters.energy < k) return false; s.players[pid].counters.energy -= k; return true; }
  return undefined;
}

export async function payOtherCost(pid, text, src, env) {
  // Angel of Jubilation, Yasharn: "Players can't pay life or sacrifice creatures to cast spells or activate abilities."
  if (/\bpay\b[^,]*\blife\b/i.test(text) && !/ or /i.test(text) && costBan('life', null, false, pid)) { log(pid, costBan('life', null, false, pid)); return false; }
  if (/\bsacrific/i.test(text)) {
    if (/^sacrifice (?:~|this )/i.test(text.trim()) && costBan('sacrifice', src)) { log(pid, costBan('sacrifice', src)); return false; }
    const ch0 = env.choosers[pid];
    if (ch0 && !ch0.noSac && cardsIn(pid, 'battlefield').some((x) => costBan('sacrifice', x))) {
      const ch1 = Object.create(ch0, { noSac: { value: true } });
      ch1.pickCards = async (q) => {
        if (q.purpose !== 'sacrifice') return ch0.pickCards(q);
        const cards = q.cards.filter((i) => !costBan('sacrifice', card(i)));
        if (cards.length < Math.max(1, q.min || 0)) { log(pid, costBan('sacrifice', card(q.cards.find((i) => !cards.includes(i))))); throw new Cancelled(); }
        return ch0.pickCards({ ...q, cards });
      };
      env = { ...env, choosers: { ...env.choosers, [pid]: ch1 } };
    }
  }
  const t = text.toLowerCase().replace(/\.$/, '');
  const ch = env.choosers[pid];
  if (/^discard a card that shares a color with that spell$/.test(t)) { // Dream Halls
    const cols = DB[src.def].colors || [], pool = cardsIn(pid, 'hand').filter((x) => x.iid !== src.iid && (DB[x.def].colors || []).some((k) => cols.includes(k)));
    const [i] = pool.length ? await ch.pickCards({ prompt: 'Discard a card that shares a color with that spell', cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'discard', src, aiScore: (x) => -(DB[x.def].cmc || 0) }) : [];
    if (!i) return false;
    discardCard(i);
    return true;
  }
  { const odd = await oddCost(pid, t, src, env); if (odd !== undefined) return odd; }
  const parts = t.split(/, and |, | and (?=sacrifice|discard|pay|exile|tap|return|remove|collect|forage|reveal)/);
  for (const p of parts) {
    let m;
    if (parts.length > 1) { const odd = await oddCost(pid, p, src, env); if (odd === false) return false; if (odd) continue; }
    // Invigorate: "have an opponent gain 3 life"
    if ((m = p.match(/^have an opponent gain (\d+) life$/))) {
      const opps = opponents(pid).filter(inGame);
      if (!opps.length) return false;
      const i = opps.length === 1 ? 0 : await ch.choose({ prompt: `Which opponent gains ${m[1]} life?`, options: opps.map((o) => ({ label: seatName(o) })), aiPick: () => opps.reduce((b, o, k) => (G.s.players[o].life < G.s.players[opps[b]].life ? k : b), 0) });
      changeLife(opps[i < 0 ? 0 : i], +m[1], false);
      log(pid, `${opps[i < 0 ? 0 : i] === 'p' ? 'You gain' : seatName(opps[i < 0 ? 0 : i]) + ' gains'} ${m[1]} life (alternative cost).`);
      continue;
    }
    // Demand Answers: "sacrifice an artifact or discard a card" — either one
    if ((m = p.match(/^((?:sacrifice|discard|exile|tap|return|pay|reveal|blight) .+?) or ((?:sacrifice|discard|exile|tap|return|pay|reveal|blight) .+)$/))) {
      const opts = [m[1], m[2]];
      const can = (o) => {
        let q;
        if ((q = o.match(/^sacrifice (a|an|one|another) (.+)$/))) return cardsIn(pid, 'battlefield').some((x) => (q[1] !== 'another' || x.iid !== src.iid) && matchesFilter(x, q[2]));
        if ((q = o.match(/^discard (?:a|an|one) ?(.*?)\s*cards?$/))) return cardsIn(pid, 'hand').some((x) => x.iid !== src.iid && (!q[1] || matchesFilter(x, q[1])));
        return true;
      };
      const ok = opts.filter(can);
      if (!ok.length) return false;
      let pick = ok[0];
      if (ok.length > 1) {
        // the AI gives up a token or cheap artifact before a card from hand
        const aiPick = () => {
          const sacK = opts.findIndex((o) => /^sacrifice/.test(o));
          if (sacK >= 0) {
            const f = opts[sacK].replace(/^sacrifice (?:a|an|one|another) /, '');
            if (cardsIn(pid, 'battlefield').some((x) => x.iid !== src.iid && matchesFilter(x, f) && (x.token || cardValue(x) < 2))) return sacK;
            return 1 - sacK;
          }
          return 0;
        };
        const k = await ch.choose({ prompt: `${cardName(src)}: additional cost`, options: opts.map((o) => ({ label: o.replace(/^\w/, (x) => x.toUpperCase()) })), aiPick });
        pick = opts[k] || ok[0];
      }
      if (!(await payOtherCost(pid, pick, src, env))) return false;
      continue;
    }
    // blight N: put N -1/-1 counters on a creature you control
    if ((m = p.match(/^blight (\d+)$/))) {
      const pool = cardsIn(pid, 'battlefield').filter(isCreature);
      if (!pool.length) return false;
      const [pick] = await ch.pickCards({ prompt: `Blight ${m[1]}: put ${m[1]} -1/-1 counter${+m[1] > 1 ? 's' : ''} on a creature you control`, cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'blight', src, aiScore: (x) => (x.token ? 5 : 0) + toughness(x) - cardValue(x) / 3 });
      if (!pick) return false;
      addCounters(card(pick), '-1/-1', +m[1], { by: pid });
      log(pid, `${pid === 'p' ? 'You blight' : 'The AI blights'} ${m[1]} (${nameTag(card(pick))}).`);
      continue;
    }
    if ((m = p.match(/^sacrifice (a|an|one|two|three|another|\d+|x) (.+)$/))) {
      const k = { a: 1, an: 1, one: 1, two: 2, three: 3, another: 1 }[m[1]] || +m[1] || 1;
      // "sacrifice a creature" can be the card itself (Viscera Seer); "another" or "two other creatures" can't
      const notSelf = m[1] === 'another' || /^other /.test(m[2]), what = m[2].replace(/^other /, '').replace(/s$/, '');
      const pool = cardsIn(pid, 'battlefield').filter((x) => (!notSelf || x.iid !== src.iid) && matchesFilter(x, what));
      if (pool.length < k) return false;
      const picks = await ch.pickCards({ prompt: `Sacrifice ${k === 1 ? (notSelf ? 'another' : 'a') : k} ${m[2]}`, cards: pool.map((x) => x.iid), min: k, max: k, purpose: 'sacrifice', src, aiScore: (x) => -cardValue(x) + (x.token ? 3 : 0) - (x.iid === src.iid ? 50 : 0) });
      if (picks.length < k) return false;
      // remember what was sacrificed for the cost (Altar of Dementia: "the sacrificed creature's power")
      G.s.lastSacCost = { pid, turn: G.s.turn, iids: picks.slice(), power: picks.map((i) => (card(i) && isCreature(card(i)) ? power(card(i)) : 0)), mv: picks.map((i) => (card(i) ? DB[card(i).def].cmc || 0 : 0)), modified: picks.some((i) => card(i) && isModified(card(i))) };
      picks.forEach((i) => sacrifice(i));
      continue;
    }
    // Balduvian Horde: "discard a card at random"
    if ((m = p.match(/^discard (a|an|one|two|three|\d+) cards? at random$/))) {
      const hand = cardsIn(pid, 'hand').filter((x) => x.iid !== src.iid);
      const k = { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1]] || +m[1];
      if (hand.length < k) return false;
      hand.sort(() => Math.random() - 0.5).slice(0, k).forEach((x) => discardCard(x.iid));
      continue;
    }
    // Wormfang Drake: "exile a creature you control other than ~"
    if ((m = p.match(/^exile (a|an|one|another) (.+?) you control( other than ~)?$/))) {
      const pool = cardsIn(pid, 'battlefield').filter((x) => (!m[3] && m[1] !== 'another' ? true : x.iid !== src.iid) && matchesFilter(x, m[2]));
      if (!pool.length) return false;
      const [pick] = await ch.pickCards({ prompt: `Exile ${m[1]} ${m[2]} you control`, cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'exile', src, aiScore: (x) => -cardValue(x) });
      if (!pick) return false;
      move(pick, 'exile');
      G.s.costInfo = { iid: src.iid, turn: G.s.turn, chosen: pick };
      continue;
    }
    if ((m = p.match(/^discard (a|an|one|two|three|\d+|your hand) ?(land |creature |nonland |instant or sorcery )?(?:cards?)?$/))) {
      const hand = cardsIn(pid, 'hand').filter((x) => x.iid !== src.iid && (!m[2] || matchesFilter(x, m[2].trim())));
      const k = m[1] === 'your hand' ? hand.length : { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1]] || +m[1];
      if (hand.length < k) return false;
      const picks = k === hand.length && m[1] === 'your hand' ? hand.map((x) => x.iid) : await ch.pickCards({ prompt: `Discard ${k === 1 ? 'a' : k} ${m[2] || ''}card${k > 1 ? 's' : ''}`, cards: hand.map((x) => x.iid), min: k, max: k, purpose: 'discard', src, aiScore: (x) => (isLand(x) ? 3 : -DB[x.def].cmc) });
      if (picks.length < k) return false;
      picks.forEach((i) => discardCard(i));
      continue;
    }
    if ((m = p.match(/^pay (\d+) life$/))) {
      if (G.s.players[pid].life < +m[1]) return false;
      payLife(pid, +m[1]);
      continue;
    }
    // War Room: "Pay life equal to the number of colors in your commanders' color identity"
    if (/^pay life equal to the number of colors in your commanders?'? color identity$/.test(p)) {
      const k = identityColors(pid);
      if (G.s.players[pid].life < k) return false;
      if (k) payLife(pid, k);
      continue;
    }
    if ((m = p.match(/^pay ((?:\{[^}]+\})+)$/))) {
      const pay = await env.pay(pid, m[1], cardName(src), {});
      if (!pay) return false;
      applyPayment(pid, pay);
      continue;
    }
    if ((m = p.match(/^pay (\{e\}(?:\{e\})*|(\w+) \{e\})$/))) {
      const k = m[2] ? ({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[m[2]] || +m[2] || 1) : (p.match(/\{e\}/g) || []).length;
      if (G.s.players[pid].counters.energy < k) return false;
      G.s.players[pid].counters.energy -= k;
      if (G.s.ts && G.s.ts[pid]) G.s.ts[pid].energyPaid = (G.s.ts[pid].energyPaid || 0) + k;
      continue;
    }
    if ((m = p.replace('and/or', 'or').replace(/^exile another /, 'exile one other ').match(/^exile (a|an|one|two|three|four|five|six|seven|eight|\d+|x) (?:other )?(?:((?!other\b)[a-z]+(?: or [a-z]+)?) )?cards? from your graveyard$/))) {
      const k = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 }[m[1]] || +m[1] || 0;
      const pool = cardsIn(pid, 'graveyard').filter((x) => x.iid !== src.iid && (!m[2] || m[2] === 'other' || matchesFilter(x, m[2])));
      if (pool.length < k) return false;
      const picks = await ch.pickCards({ prompt: `Exile ${k} card${k > 1 ? 's' : ''} from your graveyard`, cards: pool.map((x) => x.iid), min: k, max: k, purpose: 'exileGy', src, aiScore: (x) => (isLand(x) ? 3 : -DB[x.def].cmc) });
      if (picks.length < k) return false;
      picks.forEach((i) => move(i, 'exile'));
      if (k === 1) G.s.costInfo = { iid: src.iid, turn: G.s.turn, chosen: picks[0], power: +DB[card(picks[0]).def].faces[0].power || 0 };
      continue;
    }
    if ((m = p.match(/^collect evidence (\d+)$/))) {
      const need = +m[1];
      const pool = cardsIn(pid, 'graveyard').filter((x) => x.iid !== src.iid);
      if (pool.reduce((a, x) => a + DB[x.def].cmc, 0) < need) return false;
      const picks = await ch.pickCards({ prompt: `Collect evidence ${need}: exile cards with total mana value ${need}+`, cards: pool.map((x) => x.iid), min: 1, max: pool.length, purpose: 'evidence', src, aiScore: (x) => DB[x.def].cmc });
      let total = 0;
      const used = [];
      for (const i of picks) {
        if (total >= need) break;
        total += DB[card(i).def].cmc;
        used.push(i);
      }
      if (total < need) return false;
      used.forEach((i) => move(i, 'exile'));
      queueEvent({ type: 'evidence', pid, n: need });
      continue;
    }
    if (/^forage$/.test(p)) {
      const food = cardsIn(pid, 'battlefield').find((x) => hasSubtype(x, 'Food'));
      if (food) sacrifice(food.iid);
      else {
        const gy = cardsIn(pid, 'graveyard').filter((x) => x.iid !== src.iid);
        if (gy.length < 3) return false;
        const picks = await ch.pickCards({ prompt: 'Forage: exile three cards from your graveyard', cards: gy.map((x) => x.iid), min: 3, max: 3, purpose: 'exileGy', src, aiScore: (x) => -DB[x.def].cmc });
        picks.forEach((i) => move(i, 'exile'));
      }
      queueEvent({ type: 'foraged', pid });
      continue;
    }
    if ((m = p.match(/^tap (a|an|one|two|three|four|five|six|\d+) untapped ([a-z\/ ]+?)s? you control(?: with ([a-z ]+))?( other than ~)?(?: you control)?$/))) {
      const k = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }[m[1]] || +m[1];
      const kinds = m[2].replace(/^other /, '').split(/ and\/or | or /).map((q) => q.replace(/s$/, ''));
      const pool = cardsIn(pid, 'battlefield').filter((x) => !x.tapped && ((!/\bother\b/.test(m[2]) && !m[4]) || x.iid !== src.iid) && kinds.some((q) => matchesFilter(x, q)) && (!m[3] || hasKw(x, m[3])));
      if (pool.length < k) return false;
      const picks = await ch.pickCards({ prompt: `Tap ${k} untapped ${m[2]}`, cards: pool.map((x) => x.iid), min: k, max: k, purpose: 'tap', src, aiScore: (x) => -cardValue(x) });
      picks.forEach((i) => tapPerm(card(i)));
      G.s.costInfo = { iid: src.iid, turn: G.s.turn, chosen: picks[0], count: picks.length, power: isCreature(card(picks[0])) ? power(card(picks[0])) : 0 };
      continue;
    }
    // Force of Will & co.: "exile a blue card from your hand"
    if ((m = p.match(/^exile (a|an) ([a-z ]+?) card from your hand$/))) {
      const pool = cardsIn(pid, 'hand').filter((x) => x.iid !== src.iid && matchesFilter(x, m[2]));
      if (!pool.length) return false;
      const [pick] = await ch.pickCards({ prompt: `Exile a ${m[2]} card from your hand`, cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'exileHand', src, aiScore: (x) => -cardValue(x) });
      if (!pick) return false;
      move(pick, 'exile');
      G.s.costInfo = { iid: src.iid, turn: G.s.turn, chosen: pick };
      continue;
    }
    if ((m = p.match(/^return (two|three|four|five|x) ([a-z ]+?)s you control to their owner's hand$/))) {
      const k = { two: 2, three: 3, four: 4, five: 5 }[m[1]] || (env && env.x) || 0;
      const pool = cardsIn(pid, 'battlefield').filter((x) => (!/^other /.test(m[2]) || x.iid !== src.iid) && matchesFilter(x, m[2].replace(/^other /, '')));
      if (pool.length < k) return false;
      const picks = await ch.pickCards({ prompt: `Return ${m[1]} ${m[2]}s you control to hand`, cards: pool.map((x) => x.iid), min: k, max: k, purpose: 'bounce', src, aiScore: (x) => -cardValue(x) - (x.iid === src.iid ? 50 : 0) });
      for (const i of picks) move(i, 'hand');
      continue;
    }
    if ((m = p.match(/^return (a|an) ([a-z ]+?) you control(?: other than (\S+))? to its owner's hand$/))) {
      const pool = cardsIn(pid, 'battlefield').filter((x) => (!m[3] || x.iid !== src.iid) && matchesFilter(x, m[2]) && !(m[3] && cardName(x).toLowerCase().startsWith(m[3])));
      if (!pool.length) return false;
      const [pick] = await ch.pickCards({ prompt: `Return a ${m[2]} you control to its owner's hand`, cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'bounce', src, aiScore: (x) => -cardValue(x) - (x.iid === src.iid ? 50 : 0) });
      move(pick, 'hand');
      continue;
    }
    if ((m = p.match(/^reveal (a|an) ([a-z ]+?) card from your hand$/))) {
      const pool = cardsIn(pid, 'hand').filter((x) => x.iid !== src.iid && matchesFilter(x, m[2]));
      if (!pool.length) return false;
      const [pick] = pool.length > 1 ? await ch.pickCards({ prompt: `Reveal ${m[1]} ${m[2]} card from your hand`, cards: pool.map((x) => x.iid), min: 1, max: 1, purpose: 'behold', src, aiScore: (x) => DB[x.def].cmc || 0 }) : [pool[0].iid];
      if (!pick) return false;
      log(pid, `${pid === 'p' ? 'You reveal' : `${seatName(pid)} reveals`} ${nameTag(card(pick))}.`);
      G.s.costInfo = { iid: src.iid, turn: G.s.turn, chosen: pick, power: +DB[card(pick).def].faces[0].power || 0, beheld: true };
      continue;
    }
    // Sage of Hours: "Remove all +1/+1 counters from this creature" (any number, even none)
    if ((m = p.match(/^remove all ([+-]\d+\/[+-]\d+|[a-z]+) counters from (?:~|this creature|this permanent|this artifact)$/))) {
      const k = (src.counters || {})[m[1]] || 0;
      if (k) addCounters(src, m[1], -k);
      G.s.lastCostRemoved = { iid: src.iid, kind: m[1], n: k, turn: G.s.turn };
      continue;
    }
    if ((m = p.match(/^remove (a|an|one|two|three|\d+|x) ([+-]\d+\/[+-]\d+|[a-z]+) counters? from (?:~|a creature you control|among permanents you control)$/))) {
      const k = { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1]] || +m[1] || 0;
      const tgt = /^~$/.test(p.split(' from ')[1]) ? src : cardsIn(pid, 'battlefield').find((x) => (x.counters || {})[m[2]] >= k);
      if (!tgt || ((tgt.counters || {})[m[2]] || 0) < k) return false;
      tgt.counters[m[2]] -= k;
      continue;
    }
    if (/^exert ~$/.test(p)) {
      noteExert(src);
      continue;
    }
    if (/^put ~ from your graveyard on the bottom of your library$/.test(p)) { if (src.zone !== 'graveyard') return false; move(src.iid, 'library', { to: 'bottom' }); continue; }
    // Shuriken: the equipped creature's own ability unattaches the Equipment
    if ((m = p.match(/^unattach (.+)$/))) {
      const eq = cardsIn(pid, 'battlefield').find((x) => (/^~$/.test(m[1]) ? x.iid === src.iid : x.attachedTo === src.iid && cardName(x).toLowerCase() === m[1]));
      if (!eq || !eq.attachedTo) return false;
      const h = card(eq.attachedTo); if (h && h.auraBuffs) delete h.auraBuffs[eq.iid];
      eq.attachedTo = null; G.s.bfv = (G.s.bfv || 0) + 1;
      G.s.costInfo = { iid: src.iid, turn: G.s.turn, chosen: eq.iid };
      continue;
    }
    // unknown cost: let the player pay it by hand
    log(pid, `<i>Pay by hand: ${esc(p)}</i>`);
  }
  return true;
}

// "enters under the control of an opponent of your choice": which one (toBattlefield picks when nobody is asked)
async function giveAway(c, pid, env) {
  const foes = opponents(pid).filter(inGame);
  if (isAI(pid) || foes.length < 2 || !/\benters under the control of an opponent of your choice\./.test(oracle(c))) return {};
  const k = await env.choosers[pid].choose({ prompt: `${cardName(c)}: which opponent gets it?`, options: foes.map((p) => ({ label: seatName(p) })), aiPick: () => 0 });
  return { giveTo: foes[k] || foes[0] };
}
// ------------------------------------------------------------ lands
export function landOptions(pid, c) {
  const d = DB[c.def];
  const out = [];
  if (nameLandBanned(c) || landBan(pid, c)) return out; // Null Chamber, Worms of the Earth, Experimental Frenzy
  if (isLandFace(d.faces[0])) out.push({ face: 0, label: `Play ${d.faces[0].name}` });
  if ((d.layout === 'modal_dfc' || d.layout === 'transform') && d.faces[1] && isLandFace(d.faces[1]) && d.layout === 'modal_dfc') out.push({ face: 1, label: `Play ${d.faces[1].name}` });
  return out;
}
export function landsAllowed(pid) {
  if ((G.s.noLandTurn && G.s.noLandTurn[pid] === G.s.turn) || landBan(pid, null)) return 0; // Turf Wound, Aggressive Mining
  let k = 1 + (G.s.extraLandThisTurn || 0);
  for (const c of cardsIn(pid, 'battlefield')) {
    const o = oracle(c);
    if (/You may play an additional land on each of your turns/i.test(o)) k++;
    const m = o.match(/You may play (two|three) additional lands on each of your turns/i);
    if (m) k += m[1] === 'two' ? 2 : 3;
  }
  // Ghirapur Orrery, Rites of Flourishing, Exploration-for-all: "Each player may play an additional land on each of their turns."
  for (const c of allBattlefields()) if (!c.phasedOut && /Each player may play an additional land on each of their turns/i.test(oracle(c))) k++;
  return k;
}
function useOneOf(c) {
  if (!c || !c.playOneOf) return;
  for (const i of c.playOneOf.split(',')) if (i !== c.iid && card(i)) Object.assign(card(i), { mayPlay: null, mayPlayFree: null, playOneOf: null });
  c.playOneOf = null;
}
// what came with playing it from the graveyard: tapped, counters, 'it gains "When this permanent is put into a graveyard …"' (Serra Paragon)
function ridersOn(c, r) {
  if (r.tapped) c.tapped = true;
  if (r.plus) addCounters(c, '+1/+1', r.plus);
  if (r.finality) addCounters(c, 'finality', 1);
  if (/would leave the battlefield, exile it instead/.test(r.gains || '')) c.exileIfLeaves = true; // The Eighth Doctor
  else if (r.gains) c.extraText = `${c.extraText ? `${c.extraText}\n` : ''}${r.gains}`;
}
export function playLand(pid, iid, faceIdx = 0, pos = {}) {
  if (card(iid) && card(iid).zone === 'exile') useOneOf(card(iid)); // Unlucky Witness: one of those cards
  const c = card(iid);
  if (!c) return false;
  if (bottled(c)) return false;
  c.face = faceIdx;
  G.s.landsPlayed = (G.s.landsPlayed || 0) + 1;
  G.s.landPlayed = G.s.landsPlayed >= landsAllowed(pid);
  G.s.ts[pid].landsPlayed++;
  if (c.zone === 'library') fourthDoctorUsed(pid, c);
  if (c.zone === 'exile' || c.zone === 'graveyard') {
    const p = linkedPermits(pid, c).filter((x) => x.land).sort((a, b) => (a.once ? 1 : 0) - (b.once ? 1 : 0))[0];
    if (p && !(c.zone === 'graveyard' && gyLandsOk(pid))) { if (p.once) usePermit(p.src, G.s.turn); if (p.after) queueEvent({ type: 'runText', iid: p.src, pid, text: p.after, why: 'a card was played' }); }
  }
  G.s.lastLandPlay = { iid, from: c.zone, pid }; // Ghost-Spider: "whenever you play a land from exile"
  const grave = c.zone === 'graveyard' && !gyLandsOk(pid) ? gravePermits(pid, c).filter((p) => p.land).sort((a, b) => (a.once || a.ptype ? 1 : 0) - (b.once || b.ptype ? 1 : 0))[0] : null;
  if (grave) useGrave(grave);
  const tapIt = c.zone === 'exile' && c.playTapped; // Lightstall Inquisitor: "Each land played this way enters tapped."
  toBattlefield(iid, pid, pos);
  if (grave && grave.gains && card(iid)) ridersOn(card(iid), { gains: grave.gains });
  if (tapIt && card(iid)) { card(iid).tapped = true; delete card(iid).playTapped; }
  // Vesuva: "You may have ~ enter tapped as a copy of any land on the battlefield."
  if (card(iid)) card(iid).copyDone = true;
  if (/You may have [^.\n]+ enter(?: tapped)? as a copy of/i.test(DB[c.def].faces[0].oracle || '') && T.choosers)
    enterAsCopy(pid, card(iid), T.choosers).then((model) => {
      if (model && card(iid)) {
        log(pid, `${nameTag(card(iid))} becomes a copy of ${nameTag(model)}.`);
        if (T.render) T.render();
      }
    });
  log(pid, `${pid === 'p' ? 'You play' : 'AI plays'} ${nameTag(c)}${G.s.lastLandPlay.from === 'graveyard' ? ' from the graveyard' : G.s.lastLandPlay.from === 'exile' ? ' from exile' : ''}${c.owner !== pid ? (c.owner === 'p' ? ' from your hand' : " from the AI's hand") : ''}${c.tapped ? ' (tapped)' : ''}.`);
  return true;
}

// ------------------------------------------------------------ abilities from hand / graveyard
// The AI's activated abilities use the stack too: you get a chance to respond (and see what it's aimed at).
// Mana abilities don't use the stack, so they never stop here.
async function announceAbility(pid, c, text, env) {
  const s = G.s;
  if (!isAI(pid) || !env.respond || !G.settings.pauseOnAiSpells || s.stack || s.pstack || aiSlaved()) return false;
  if (/^add\b/i.test(String(text || '').trim())) return false;
  const ch0 = env.choosers[pid];
  if (ch0) ch0.plan = null;
  const tg = await predictTargets(pid, c, c.face || 0, { ...env.choosers, ...Object.fromEntries(seats().filter((k) => k !== pid).map((k) => [k, ch0])) }, 0, text).catch(() => []);
  if (ch0 && tg.length) ch0.plan = tg.slice();
  s.stack = { iid: c.iid, by: pid, face: c.face || 0, ability: text, targets: tg, src: { ...c } }; // src: a Food token is gone the moment it's sacrificed
  env.render();
  let countered = false;
  try {
    await env.respond(c.iid);
    countered = !!(G.s === s && s.stack && s.stack.countered);
  } finally {
    if (G.s === s) s.stack = null;
  }
  if (countered) log(opp(pid), `The ability of ${nameTag(c)} is countered.`);
  return countered;
}

// One loyalty ability a turn; Oath of Teferi makes it two; each The Chain Veil activation adds one more.
export function loyaltyAllowed(pid) {
  const s = G.s;
  const all = cardsIn(pid, 'battlefield').map(oracle).join('\n');
  let allowed = /(?:^|\n)You may activate (?:the )?loyalty abilities of [^.]+ twice each turn/i.test(all) ? 2 : 1; // Oath of Teferi (not Kaito's conditional line)
  if (s.loyalTwice && s.loyalTwice[pid] === s.turn) allowed = Math.max(allowed, 2); // Urza Assembles the Titans
  if (s.chainVeil && s.chainVeil.pid === pid && s.chainVeil.turn === s.turn) allowed += s.chainVeil.n;
  return allowed;
}
// Teferi's Talent / Teferi, Temporal Archmage emblem, Jace's Machinations: loyalty abilities on any player's turn
export function instantLoyalty(c) {
  const pl = G.s.players[c.controller];
  if ((pl.emblems || []).some((e) => /activate loyalty abilities of planeswalkers you control on any player's turn/i.test(e))) return true;
  if (cardsIn(c.controller, 'battlefield').some((x) => /(?:^|\n)You may activate (?:the )?loyalty abilities of planeswalkers you control on any player's turn/i.test(oracle(x)))) return true;
  { const m = oracle(c).match(/(?:^|\n)You may activate (?:the )?loyalty abilities of ([^.\n]+?) on any player's turn/i); if (m && DB[c.def].name.split(/,| /)[0].toLowerCase() === m[1].split(/,| /)[0].replace('~', DB[c.def].name.split(/,| /)[0]).toLowerCase()) return true; } // Teferi, Master of Time
  if (c.enteredTurn === G.s.turn && /(?:^|\n)As long as [^,\n]+ entered this turn, you may activate (?:her|his|its|their) loyalty abilities any time you could cast an instant/i.test(oracle(c))) return true; // The Wandering Emperor
  const il = G.s.instantLoyalty;
  return !!(il && il.pid === c.controller && il.turn === G.s.turn && (!il.subtype || hasSubtype(c, il.subtype)));
}
export function loyaltyUsesLeft(c) {
  const s = G.s;
  const used = c.loyaltyUses && c.loyaltyUses.turn === s.turn ? c.loyaltyUses.n : c.usedLoyaltyTurn === s.turn ? 1 : 0;
  return Math.max(0, loyaltyAllowed(c.controller) + (c.loyaltyTwiceTurn === s.turn ? 1 : 0) - used); // Kaito, Dancing Shadow
}

// Ninjutsu and sneak: your attackers nobody blocked, once blocks are in and before damage
export function unblockedAttackers(pid) {
  const cb = G.s.combat;
  if (!cb || !cb.blocksDone) return [];
  return cb.attackers.filter((a) => card(a) && card(a).zone === 'battlefield' && card(a).controller === pid && !card(a).phasedOut && !((cb.blocks || {})[a] || []).length && !(cb.wasBlocked || {})[a]);
}
async function returnAttacker(pid, ch, src, word, aiPick) {
  const pool = unblockedAttackers(pid);
  if (aiPick && pool.includes(aiPick)) return aiPick;
  const [pick] = pool.length ? await ch.pickCards({ prompt: `${word}: return an unblocked attacker to your hand`, cards: pool, min: 1, max: 1, purpose: 'ninjutsu', src, aiScore: (x) => -cardValue(x) }) : [];
  return pick;
}
const attackedBy = (iid) => ((G.s.combat || {}).targets || {})[iid] || null;
// … and the newcomer attacks whoever the returned creature was attacking
function joinStrike(iid, target) {
  const cb = G.s.combat, c = card(iid);
  if (!cb || !c || c.zone !== 'battlefield' || !isCreature(c)) return;
  if (!cb.attackers.includes(iid)) cb.attackers.push(iid);
  c.attacking = true;
  cb.targets = cb.targets || {};
  if (target) cb.targets[iid] = target; else joinAttack(iid);
}

export async function useZoneAbility(pid, iid, ab, env) {
  const c = card(iid);
  const ch = env.choosers[pid];
  const s = G.s;
  { const why = c && activateBan(pid, c, ab); if (why) return env.say ? env.say(why) : false; } // Ashes of the Abhorrent, City of Solitude
  const payM = async (cost) => {
    if (ab.other && ab.kind !== 'cycling' && !(altPayable(pid, c, ab.other) && (await payOtherCost(pid, ab.other, c, env)))) return false; // "Eternalize—{2}{W}{W}, Discard a card."
    if (!cost) return true;
    const p = await env.pay(pid, cost, cardName(c), { ability: true });
    if (!p) return false;
    applyPayment(pid, p);
    return p;
  };
  switch (ab.kind) {
    case 'gyAbility':
      return activateAbility(pid, c, ab.ab, env);
    case 'cycling': {
      if (ab.other && !(await payOtherCost(pid, ab.other, c, env))) return false;
      const cp = await payM(ab.mana);
      if (!cp) return false;
      discardCard(iid);
      queueEvent({ type: 'cycle', iid, pid, x: (cp && cp.x) || 0 });
      if (ab.type) {
        const typ = ab.type;
        const lib = zoneOf(pid, 'library').map(card).filter((x) => (typ === 'land' ? isLand(x) : typ === 'basic land' || typ === 'basiclanding' ? /Basic/.test(DB[x.def].typeLine) : new RegExp(typ, 'i').test(DB[x.def].typeLine)));
        const [pick] = await ch.pickCards({ prompt: `${ab.label}: search for a ${typ} card`, cards: lib.map((x) => x.iid), min: 0, max: 1, purpose: 'tutor', src: c, aiScore: () => 0 });
        shuffle(pid);
        if (pick) move(pick, 'hand');
        log(pid, `${seatNameCap(pid)} ${typ}cycle${isAI(pid) ? 's' : ''} ${nameTag(c)}${pick ? ' and find' + (isAI(pid) ? 's' : '') + ' a card' : ''}.`);
      } else if (!isLand(c) && cardsIn(pid, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && DB[x.def].name === 'Unpredictable Cyclone')) {
        log(pid, `${pid === 'p' ? 'You cycle' : `${seatNameCap(pid)} cycles`} ${nameTag(c)}.`);
        const did = await resolveEffects('Unpredictable Cyclone for the cycled card.', c, ctxFor(pid, env));
        log(pid, `Unpredictable Cyclone: ${did.join('; ')}.`);
      } else {
        draw(pid, 1, true);
        log(pid, `${pid === 'p' ? 'You cycle' : 'The AI cycles'} ${nameTag(c)}.`);
      }
      return true;
    }
    case 'channel':
    case 'forecast': {
      if (ab.kind === 'forecast' && !(s.step === 'upkeep' && s.active === pid)) return false;
      if (!(await payM(ab.mana))) return false;
      if (ab.kind === 'channel') discardCard(iid);
      if (!ab.text) { log(pid, `${nameTag(c)} is discarded.`); return true; } // Circling Vultures
      const did = await resolveEffects(ab.text, c, { me: pid, choosers: env.choosers, castFree: (p, i) => castFree(p, i, env) });
      log(pid, `${ab.label} — ${nameTag(c)}: ${did.join('; ') || (did.handled || did.skipped ? 'nothing happens' : 'apply by hand')}.`);
      return true;
    }
    case 'transmute': {
      if (!(await payM(ab.mana))) return false;
      const mv = DB[c.def].cmc;
      discardCard(iid);
      const lib = zoneOf(pid, 'library').map(card).filter((x) => DB[x.def].cmc === mv);
      const [pick] = await ch.pickCards({ prompt: `Transmute: search for a card with mana value ${mv}`, cards: lib.map((x) => x.iid), min: 0, max: 1, purpose: 'tutor', src: c, aiScore: () => 0 });
      shuffle(pid);
      if (pick) move(pick, 'hand');
      log(pid, `Transmute ${nameTag(c)}.`);
      return true;
    }
    case 'reinforce': {
      const pool = seats().flatMap((k) => cardsIn(k, 'battlefield')).filter(isCreature);
      if (!pool.length || !(await payM(ab.mana))) return false;
      discardCard(iid);
      const pick = await ch.target({ forced: true, prompt: `Reinforce ${ab.n}`, candidates: pool.map((x) => x.iid), harm: false, src: c });
      if (pick && pick.iid) addCounters(card(pick.iid), '+1/+1', ab.n);
      return true;
    }
    case 'ninjutsu': {
      if (!unblockedAttackers(pid).length) return env.say ? env.say('Ninjutsu needs one of your attackers to be unblocked: use it after blocks, before damage.') : false;
      const pick = await returnAttacker(pid, ch, c, 'Ninjutsu', ab.aiPick);
      if (!pick || !(await payM(ab.mana))) return false;
      const target = attackedBy(pick), was = nameTag(card(pick)), from = c.zone;
      move(pick, 'hand');
      toBattlefield(iid, pid, { tapped: true });
      joinStrike(iid, target);
      log(pid, `Ninjutsu: ${nameTag(card(iid))} ${from === 'command' ? 'comes from the command zone and ' : ''}takes the place of ${was}, which goes back to hand.`);
      queueEvent({ type: 'ninjutsu', controller: pid, iid }); // Satoru Umezawa
      return true;
    }
    case 'foretell': {
      if (s.active !== pid) return false;
      { // Ranar: "The first card you foretell each turn costs {0} to foretell."
        const n = s.foretells && s.foretells.turn === s.turn ? s.foretells.n : {};
        const free = !n[pid] && cardsIn(pid, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)The first card you foretell each turn costs \{0\} to foretell/i.test(oracle(x)));
        if (!free && !(await payM('{2}'))) return false;
        s.foretells = { turn: s.turn, n: { ...n, [pid]: (n[pid] || 0) + 1 } };
      }
      move(iid, 'exile', { faceDown: true });
      Object.assign(card(iid), { foretold: true, foretoldTurn: s.turn, faceDownOwnerSees: true });
      log(pid, `${pid === 'p' ? 'You foretell' : 'The AI foretells'} a card.`);
      queueEvent({ type: 'foretold', pid, iid }); // Dream Devourer
      return true;
    }
    case 'plot': {
      if (!(await payM(ab.mana))) return false;
      move(iid, 'exile');
      Object.assign(card(iid), { plotted: true, plottedTurn: s.turn });
      log(pid, `${pid === 'p' ? 'You plot' : 'The AI plots'} ${nameTag(c)}.`);
      return true;
    }
    case 'suspend': {
      if (!(await payM(ab.mana))) return false;
      move(iid, 'exile');
      card(iid).suspended = true;
      addCounters(card(iid), 'time', ab.n, { silent: true });
      log(pid, `${pid === 'p' ? 'You suspend' : 'The AI suspends'} ${nameTag(c)} with ${ab.n} time counters.`);
      return true;
    }
    case 'unearth': {
      if (!(await payM(ab.mana))) return false;
      toBattlefield(iid, pid);
      Object.assign(card(iid), { exileIfLeaves: true, endOfTurn: 'exile' });
      card(iid).grants = [...(card(iid).grants || []), 'haste'];
      log(pid, `Unearth: ${nameTag(c)} returns with haste.`);
      return true;
    }
    case 'embalm':
    case 'eternalize': {
      if (!(await payM(ab.mana))) return false;
      move(iid, 'exile');
      const [tok] = createToken(c.def, pid, 1);
      if (ab.kind === 'eternalize') card(tok).setPT = { p: 4, t: 4 };
      card(tok).addTypes = 'Zombie';
      queueEvent({ type: 'embalmed', pid });
      log(pid, `${ab.kind === 'embalm' ? 'Embalm' : 'Eternalize'}: a token copy of ${nameTag(c)}.`);
      return true;
    }
    case 'scavenge': {
      const pool = seats().flatMap((k) => cardsIn(k, 'battlefield')).filter(isCreature);
      if (!pool.length || !(await payM(ab.mana))) return false;
      const k = power({ ...c, zone: 'graveyard' });
      move(iid, 'exile');
      const pick = await ch.target({ forced: true, prompt: `Scavenge: put ${k} +1/+1 counters on a creature`, candidates: pool.map((x) => x.iid), harm: false, src: c });
      if (pick && pick.iid) addCounters(card(pick.iid), '+1/+1', k);
      return true;
    }
    case 'encore': {
      if (!(await payM(ab.mana))) return false;
      move(iid, 'exile');
      // "For each opponent, create a token copy that attacks that opponent this turn if able. The tokens gain haste.
      //  Sacrifice them at the beginning of the next end step."
      const foes = opponents(pid).filter((o) => !s.players[o].lost);
      for (const o of foes) {
        const [tok] = createToken(c.def, pid, 1);
        if (!card(tok)) continue;
        Object.assign(card(tok), { endOfTurn: 'sacrifice', mustAttackTurn: s.turn, mustAttackPlayer: o });
        card(tok).grants = [...(card(tok).grants || []), 'haste'];
      }
      log(pid, `Encore: ${foes.length} hasty token cop${foes.length === 1 ? 'y' : 'ies'} of ${nameTag(c)}, each attacking a different opponent this turn.`);
      return true;
    }
    case 'dredge': {
      s.players[pid].dredge = { iid, n: ab.n };
      log(pid, `${nameTag(c)} will be dredged instead of the next draw.`);
      return true;
    }
  }
  return false;
}

// ------------------------------------------------------------ abilities on permanents
export async function activateAbility(pid, c, ab, env) {
  const s = G.s;
  const ch = env.choosers[pid];
  const name = cardName(c);
  // Tezzeret, Betrayer of Flesh: "The first activated ability of an artifact you activate each turn costs {2} less to activate."
  const artLess = () => {
    if (!c || c.zone !== 'battlefield' || !isType(c, 'Artifact') || ab.kind === 'mana' || ab.kind === 'loyalty') return 0;
    const ts0 = (s.ts && s.ts[pid]) || {};
    if (ts0.firstArtAbility) return 0;
    return cardsIn(pid, 'battlefield').reduce((a, x) => { const mm = oracle(x).match(/The first activated ability of an artifact you activate each turn costs \{(\d+)\} less to activate/i); return a + (mm ? +mm[1] : 0); }, 0);
  };
  // Professor Hojo: "The first activated ability you activate during your turn that targets a creature you control costs {2} less to activate."
  const hojo = () => {
    if (!c || s.active !== pid || ab.kind === 'mana' || ab.kind === 'loyalty') return 0;
    const t = String(ab.text || ''), own = ab.kind === 'equip' || /\btarget (?:[a-z]+ )*creatures? you control\b/i.test(t) || /(?:^|\. |, )(?:Untap |Regenerate )?(?:another )?target creature (?:gets \+|gains |can't be blocked|has )|(?:Untap|Regenerate) (?:another )?target creature\b/i.test(t) && !/an opponent controls/i.test(t);
    const ts0 = (s.ts && s.ts[pid]) || {};
    if (!own || ts0.ownAimed) return 0;
    return cardsIn(pid, 'battlefield').filter((x) => !x.phasedOut && !abilitiesGone(x)).reduce((a, x) => { const mm = oracle(x).match(/The first activated ability you activate during your turn that targets a creature you control costs \{(\d+)\} less to activate/i); if (mm) ts0.ownAimed = true; return a + (mm ? +mm[1] : 0); }, 0);
  };
  const payM = async (cost, opts = {}) => {
    cost = reducedAbilityCost(pid, c, ab, cost, opts.equipTarget);
    const less = artLess() + hojo();
    if (less && cost) {
      let left = less;
      cost = cost.replace(/\{(\d+)\}/, (mm, d) => { const k = Math.max(0, +d - left); left -= +d - k; return k ? `{${k}}` : ''; });
    }
    if (c && c.zone === 'battlefield' && isType(c, 'Artifact') && ab.kind !== 'mana' && ab.kind !== 'loyalty') { s.ts = s.ts || {}; s.ts[pid] = s.ts[pid] || {}; s.ts[pid].firstArtAbility = true; }
    if (cost) cost = cost.replace(/\{0\}/g, ''); // "equip {0}"
    if (!cost) return { payers: [], x: 0 };
    const p = await env.pay(pid, cost, name, { ability: true, xOnly: xOnlyOf(ab.text), ...opts });
    if (!p) return null;
    applyPayment(pid, p);
    return p;
  };
  // Dollhouse of Horrors, Osgir, Jhoira of the Ghitu: "the exiled card" is the one exiled to pay for this
  const exiledCard = / exiled card\b/i.test(ab.text || '') && /\bexile\b/i.test(ab.costText || ab.raw || '') ? new Set(Object.values(s.cards).filter((x) => x.zone === 'exile').map((x) => x.iid)) : null;
  const exiledNow = () => { const x = exiledCard && Object.values(s.cards).find((y) => y.zone === 'exile' && !exiledCard.has(y.iid) && y.iid !== (c && c.iid)); return x ? { it: { iid: x.iid }, them_: [x.iid] } : {}; };
  let tappedForCost = null; // Cryptic Gateway: "each creature tapped this way"
  const ctx = (extra = {}) => ({ me: pid, choosers: env.choosers, castFree: (p, i) => castFree(p, i, env), stackTarget: spellAcross(pid), ...(tappedForCost ? { tappedThisWay: tappedForCost } : {}), ...exiledNow(), ...extra });
  if (c && c.noAbilitiesTurn === s.turn && ab.kind !== 'mana') return env.say("That permanent's activated abilities can't be activated this turn.");
  if (c && G.s.noAbilTurn && G.s.noAbilTurn[c.controller] === G.s.turn && ab.kind !== 'mana') return env.say("You can't activate abilities this turn."); // Abeyance
  if (c && c.noActUntil > G.s.turn && ab.kind !== 'mana') return env.say(`${cardName(c)}'s abilities can't be activated right now.`);
  if (c && G.s.noLoyaltyTurn && G.s.noLoyaltyTurn[c.controller] === G.s.turn && ab.kind === 'loyalty') return env.say("You can't use planeswalkers this turn."); // Revel in Silence
  { const why = c && (activateBan(pid, c, ab) || (ab.payLife && costBan('life', null, ab.kind === 'mana', pid)) || (ab.sac && costBan('sacrifice', c, ab.kind === 'mana'))); if (why) return env.say(why); } // Stony Silence, Arrest, Angel of Jubilation
  if (c && /\bsearch your library\b/i.test(ab.text || '') && isAI(pid)) { const sb = searchBan(pid); if (sb && !sb.pay) return env.say(sb.why); } // the AI doesn't crack a fetch land for nothing
  { const lk = c && nameLockedAbility(c, ab); if (lk) return env.say(`${cardName(c)}'s activated abilities can't be activated (${cardName(lk)} named it).`); }
  if (s.noAbilities && (s.noAbilities.pids || [s.noAbilities.pid]).includes(pid) && s.noAbilities.turn === s.turn && ab.kind !== 'mana') {
    return env.say(`${pid === 'p' ? "You" : 'The AI'} can't activate abilities this turn.`);
  }
  if (c && c.zone === 'battlefield' && ab.kind !== 'mana') {
    const more = extraPayments(c, ab, ab.mana);
    if (more.length) { const why = extraShort(pid, more); if (why) return env.say(why); if (ab.kind !== 'ability') for (const t of more) if (!(await payOtherCost(pid, t, c, env))) return false; }
  }
  switch (ab.kind) {
    case 'prepared': {
      // cast a copy of its spell (the card's other half): pay its cost, at that spell's speed; the creature is no longer prepared
      const f1 = DB[c.def].faces[1];
      if (!c.prepared || !f1) return env.say(`${name} isn't prepared.`);
      if (!ab.instant && !(s.active === pid && (s.step === 'main1' || s.step === 'main2') && !s.stack && !s.pstack)) return env.say(`${f1.name} can only be cast at sorcery speed.`);
      const paid = await payM(ab.mana);
      if (!paid) return false;
      c.prepared = false;
      const ts = s.ts[pid];
      ts.spells++;
      ts.castSpells = [...(ts.castSpells || []), { mv: DB[c.def].cmc || 0, tl: f1.typeLine || '' }];
      ts.castIids = [...(ts.castIids || []), c.iid];
      ts.spellsNotHand = (ts.spellsNotHand || 0) + 1;
      if (!/Creature/.test(f1.typeLine || '')) ts.noncreatureSpells++;
      log(pid, `${pid === 'p' ? 'You cast' : 'AI casts'} a copy of ${esc(f1.name)} (${nameTag(c)} is no longer prepared).`);
      // the copy goes on the stack like any spell: the other player gets a chance to respond (and counter it)
      const slot = pid === 'p' ? 'pstack' : 'stack';
      s[slot] = { iid: c.iid, by: pid, face: 1, copyFace: 1 };
      queueEvent({ type: 'cast', iid: c.iid, def: c.def, controller: pid, from: 'battlefield', copyFace: 1 });
      if (env.render) env.render();
      await settle();
      const spellSrc = { ...c, face: 1 };
      let countered = false;
      if (isAI(pid) && env.respond && !aiSlaved()) {
        const verdict = await env.respond(c.iid);
        countered = verdict === 'counter';
      } else if (pid === 'p' && env.aiCounter && !aiSlaved()) countered = await env.aiCounter(spellSrc);
      countered = countered || !!(s[slot] && s[slot].countered);
      s[slot] = null;
      if (env.render) env.render();
      if (countered) {
        log(pid, `The copy of ${esc(f1.name)} is countered.`);
        return true;
      }
      const did = await resolveEffects(spellText(spellSrc), spellSrc, ctx({ x: paid.x || 0 }));
      log(pid, `Copy of ${esc(f1.name)}: ${did.join('; ') || 'resolves'}.`);
      return true;
    }
    case 'unlock': {
      // Rooms: pay a locked door's mana cost as a sorcery to unlock it — a special action, it doesn't use the stack
      if (!(s.active === pid && (s.step === 'main1' || s.step === 'main2') && !s.stack && !s.pstack)) return env.say('You can unlock a door only as a sorcery.');
      if (!c.unlocked || c.unlocked[ab.door]) return env.say('That door is already unlocked.');
      const paid = await payM(ab.mana);
      if (!paid) return false;
      c.unlocked = c.unlocked.map((u, k) => u || k === ab.door);
      log(pid, `${pid === 'p' ? 'You unlock' : 'AI unlocks'} ${esc(DB[c.def].faces[ab.door].name)}${c.unlocked.every(Boolean) ? ` — ${nameTag(c)} is fully unlocked` : ''}.`);
      queueEvent({ type: 'unlock', iid: c.iid, door: ab.door, controller: pid });
      return true;
    }
    case 'loyalty': {
      // sorcery speed unless something lets you activate them at instant speed
      if (!instantLoyalty(c) && !(s.active === pid && (s.step === 'main1' || s.step === 'main2') && !s.stack && !s.pstack && !(s.combat && s.combat.attackers && s.combat.attackers.length))) {
        return env.say(s.active !== pid ? 'Loyalty abilities can only be activated on your own turn.' : 'Loyalty abilities can only be activated in your main phase with nothing on the stack.');
      }
      {
        // one loyalty ability per turn; Oath of Teferi makes it two, The Chain Veil adds one more
        const allowed = loyaltyAllowed(pid);
        if (loyaltyUsesLeft(c) <= 0) return env.say(allowed > 1 ? `${name} has already used ${allowed} loyalty abilities this turn.` : 'Only one loyalty ability per turn.');
      }
      let cost = ab.cost;
      let x = 0;
      if (ab.x) {
        x = await ch.chooseNumber({ prompt: `Choose X for ${ab.label}`, min: 0, max: c.counters.loyalty || 0, ai: Math.min(c.counters.loyalty || 0, 3) });
        cost = ab.label.startsWith('+') ? x : -x;
      }
      if ((c.counters.loyalty || 0) + cost < 0) return env.say(`${name} doesn't have enough loyalty.`);
      {
        const req = (ab.raw || ab.text || '').match(/Activate only if there are ([\w-]+) or more loyalty counters among ([\w~]+?)s? you control/i);
        if (req) {
          if (req[2] === '~') req[2] = name.split(/[ ,]/)[0];
          const need = { 'twenty-five': 25, twenty: 20, ten: 10 }[req[1].toLowerCase()] || +req[1] || 0;
          const have = cardsIn(pid, 'battlefield').filter((x) => isType(x, 'Planeswalker') && hasSubtype(x, req[2])).reduce((a, x) => a + (x.counters.loyalty || 0), 0);
          if (have < need) return env.say(`Needs ${need} loyalty among your ${req[2]}s (you have ${have}).`);
        }
      }
      { const tax = loyaltyTax(pid); if (tax && !(await payM(`{${tax}}`))) return false; } // Eidolon of Obstruction
      // a + ability puts loyalty counters on it: Lae'zel-style "put that many plus one" applies
      const gained = cost > 0 ? cost + (repl('counterPlusOneAll', c.controller) || 0) : cost;
      c.counters.loyalty = (c.counters.loyalty || 0) + gained;
      if (gained !== cost) log(pid, `${nameTag(c)} gets ${gained} loyalty instead of ${cost}.`);
      c.loyaltyUses = { turn: s.turn, n: (c.loyaltyUses && c.loyaltyUses.turn === s.turn ? c.loyaltyUses.n : 0) + 1 };
      c.usedLoyaltyTurn = s.turn;
      if (s.ts[pid]) s.ts[pid].loyaltyActivated = (s.ts[pid].loyaltyActivated || 0) + 1;
      log(pid, `${nameTag(c)} uses ${ab.label}.`);
      // "whenever you activate a loyalty ability" (Way of the Paradox / Mind Sculptor) and "whenever you put loyalty counters on a planeswalker"
      queueEvent({ type: 'loyaltyActivated', iid: c.iid, controller: pid, cost });
      if (cost > 0) queueEvent({ type: 'counterPut', iid: c.iid, kind: 'loyalty', n: gained, controller: c.controller });
      await settle();
      const copiers = abilityCopiers(pid, c);
      // Leori, Sparktouched Hunter: copy abilities of planeswalkers of the chosen type this turn
      { const lo = (s.leori || {})[pid]; if (lo && lo.turn === s.turn && (typeLine(c).split('—')[1] || '').includes(lo.type)) copiers.push('Leori'); }
      // Repeated Reverberation: "…or activate a loyalty ability this turn, copy that spell or ability twice"
      { const k = (s.copyNext || []).findIndex((e) => e.pid === pid && e.turn === s.turn && e.loyalty); if (k >= 0) { for (let i = 0; i < (s.copyNext[k].n || 1); i++) copiers.push('Repeated Reverberation'); s.copyNext.splice(k, 1); } }
      const modes = await pickModes(ab.text, c, ctx({ x })), picked = modes ? { modes, noDilemma: true } : {};
      if (modes && modes.length) await T.dilemmaNow(pid, modes.length);
      if (await announceAbility(pid, c, ab.text, env)) return true;
      let did;
      try {
        did = await resolveEffects(ab.text, c, ctx({ x, ...picked }));
      } finally {
        if (env.choosers[pid] && env.choosers[pid].plan) env.choosers[pid].plan = null;
      }
      log(pid, `${nameTag(c)}: ${did.join('; ') || (did.handled || did.skipped || /up to (?:one|two|three|x) /i.test(ab.text) ? 'nothing happens' : '<i>' + esc(ab.text.slice(0, 90)) + '</i> — apply by hand')}.`);
      await copyAbility(pid, ab.text, c, ctx({ x, ...picked, noDilemma: true }), copiers); // loyalty abilities aren't mana abilities either
      return true;
    }
    case 'equip':
    case 'reconfigure':
    case 'fortify': {
      const pool = cardsIn(pid, 'battlefield').filter((x) => (ab.kind === 'fortify' ? isLand(x) : isCreature(x)) && x.iid !== c.iid && x.iid !== c.attachedTo && (!ab.filter || matchesFilter(x, ab.filter)) && !attachBan(c, x));
      if (ab.kind === 'reconfigure' && c.attachedTo) {
        if (!(await payM(ab.mana))) return false;
        c.attachedTo = null; s.bfv = (s.bfv || 0) + 1;
        log(pid, `${nameTag(c)} unattaches and is a creature again.`);
        return true;
      }
      if (!pool.length) return env.say(`No ${ab.kind === 'fortify' ? 'land' : 'creature'} to attach to.`);
      const pick = await ch.target({ prompt: `Attach ${name} to which ${ab.kind === 'fortify' ? 'land' : 'creature'}?`, candidates: pool.map((x) => x.iid), harm: false, src: c });
      if (!pick || !pick.iid) throw new Cancelled();
      if (ab.kind === 'equip' && freeFirstEquip(pid)) log(pid, `${seatNameCap(pid)} pay${isAI(pid) ? 's' : ''} {0} rather than the equip cost (first equip ability this turn).`);
      else if (!(await payM(ab.mana, ab.kind === 'equip' ? { equipTarget: card(pick.iid), equip: true } : {}))) throw new Cancelled();
      if (ab.kind === 'equip') { s.ts = s.ts || {}; s.ts[pid] = s.ts[pid] || {}; s.ts[pid].equipActivated = (s.ts[pid].equipActivated || 0) + 1; }
      attachTo(c, card(pick.iid));
      if (ab.kind === 'reconfigure') c.reconfigured = true;
      log(pid, `${seatNameCap(pid)} ${ab.kind === 'equip' ? 'equip' : 'attach'}${isAI(pid) ? 's' : ''} ${nameTag(c)} to ${nameTag(card(pick.iid))}.`);
      return true;
    }
    case 'crew':
    case 'saddle':
    case 'station': {
      const pool = cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && !x.tapped && x.iid !== c.iid && (ab.kind !== 'saddle' || !x.attacking));
      if (!pool.length) return env.say('No untapped creatures.');
      const need = ab.n || 0;
      // Heart of Kiran: "You may remove a loyalty counter from a planeswalker you control rather than pay ~'s crew cost." (an AI does it when its creatures can't)
      if (ab.kind === 'crew' && /You may remove a loyalty counter from a planeswalker you control rather than pay (?:~|Heart of Kiran)'s crew cost/i.test(oracle(c))) {
        const pws = cardsIn(pid, 'battlefield').filter((x) => isType(x, 'Planeswalker') && (x.counters || {}).loyalty > 0), short = pool.reduce((a, x) => a + Math.max(0, crewPow(x)), 0) < need;
        if (pws.length && (await ch.confirm(name, 'Remove a loyalty counter from a planeswalker instead of tapping creatures to crew?', { aiPick: () => short && pws.some((x) => x.counters.loyalty > 2) }))) {
          const [w] = pws.length > 1 ? await ch.pickCards({ prompt: 'Remove a loyalty counter from which planeswalker?', cards: pws.map((x) => x.iid), min: 1, max: 1, forced: true, purpose: 'cost', src: c, aiScore: (x) => x.counters.loyalty }) : [pws[0].iid];
          card(w).counters.loyalty--;
          c.crewedTurn = s.turn; s.bfv = (s.bfv || 0) + 1;
          log(pid, `${nameTag(c)} is crewed with a loyalty counter from ${nameTag(card(w))}.`);
          stateBased();
          return true;
        }
      }
      // the AI taps as little as it can: creatures that can't attack well this turn first, and only up to the power it needs
      const aiPicks = () => {
        const order = [...pool].sort((x, y) => {
          const bad = (z) => (z.sick && !hasKw(z, 'haste') ? 0 : 1);
          return bad(x) - bad(y) || cardValue(x) - cardValue(y) || crewPow(y) - crewPow(x);
        });
        const out = [];
        let sum = 0;
        // station: every creature that can't attack this turn anyway (each one is its own station activation); else the best one
        if (ab.kind === 'station') {
          const idle = order.filter((z) => z.sick && !hasKw(z, 'haste') && crewPow(z) > 0);
          return idle.length ? idle.map((z) => z.iid) : order.length ? [order.sort((x, y) => crewPow(y) - crewPow(x))[0].iid] : [];
        }
        for (const z of order) {
          if (sum >= need) break;
          out.push(z.iid);
          sum += Math.max(0, crewPow(z));
        }
        // drop any creature that isn't actually needed
        for (const i of [...out].reverse()) {
          const rest = sum - Math.max(0, crewPow(card(i)));
          if (rest >= need && out.length > 1) {
            out.splice(out.indexOf(i), 1);
            sum = rest;
          }
        }
        return out;
      };
      const picks = isAI(pid) ? aiPicks() : await ch.pickCards({
        // station any number of creatures at once: each one is a separate station activation (charge counters equal to its power)
        prompt: ab.kind === 'station' ? `Station: tap any number of creatures — ${name} gets charge counters equal to their total power` : `${ab.kind === 'crew' ? 'Crew' : 'Saddle'} ${need}: tap creatures with total power ${need} or more`,
        cards: pool.map((x) => x.iid), min: 1, max: pool.length, purpose: 'crew', src: c, aiScore: (x) => crewPow(x) - cardValue(x) / 2,
        summary: (ids) => {
          const sum = ids.reduce((a, i) => a + Math.max(0, crewPow(card(i))), 0);
          if (ab.kind !== 'station') return `Total power: ${sum} of ${need}.`;
          const now = (c.counters || {}).charge || 0;
          return ids.length ? `+${sum} charge (${now} → ${now + sum}).` : `${name} has ${now} charge counters.`;
        },
      });
      const total = picks.reduce((a, i) => a + Math.max(0, crewPow(card(i))), 0);
      if (ab.kind !== 'station' && total < need) return env.say(`Not enough power (${total}/${need}).`);
      picks.forEach((i) => tapPerm(card(i)));
      // the ability goes on the stack; triggers from paying its cost (Kilo: "Whenever Kilo becomes tapped") go above it and resolve first
      await settle();
      if (G.s !== s) return true;
      if (ab.kind === 'crew') { c.crewedTurn = s.turn; c.crewedBy = { turn: s.turn, ids: [...((c.crewedBy && c.crewedBy.turn === s.turn && c.crewedBy.ids) || []), ...picks] }; }
      else if (ab.kind === 'saddle') { c.saddledTurn = s.turn; c.saddledBy = { turn: s.turn, ids: [...((c.saddledBy && c.saddledBy.turn === s.turn && c.saddledBy.ids) || []), ...picks] }; }
      else {
        addCounters(c, 'charge', total);
        const thresholds = [...(face(c).oracle || '').matchAll(/^STATION (\d+)\+/gm)].map((m) => +m[1]);
        const max = thresholds.length ? Math.max(...thresholds) : 99;
        if ((c.counters.charge || 0) >= max && /\d+\/\d+/.test((face(c).oracle || '').split(/STATION \d+\+/).pop())) c.stationCreature = true;
      }
      log(pid, `${nameTag(c)} is ${ab.kind === 'crew' ? 'crewed' : ab.kind === 'saddle' ? 'saddled' : 'stationed (+' + total + ' charge)'}.`);
      if (ab.kind !== 'station') { queueEvent({ type: 'crewed', iid: c.iid, by: [...picks], saddle: ab.kind === 'saddle', controller: pid }); await settle(); }
      return true;
    }
    case 'craft': {
      // Craft: exile this and the materials (other permanents you control and/or cards in your graveyard), return it transformed
      if (c.zone !== 'battlefield') return false;
      const hasAbility = (x) => /(?:^|\n)[^"\n]*\{[^}]+\}[^"\n]*:/.test(oracle({ ...x, zone: 'battlefield' }));
      const fits = (x) => {
        let f = ab.filter.replace(/ with (?:an? )?activated abilit(?:y|ie)/, '').trim();
        if (/with (?:an? )?activated abilit/.test(ab.filter) && !hasAbility(x)) return false;
        if (/^nonland$/.test(f)) return !isLand({ ...x, zone: 'battlefield' });
        if (/^(?:permanent|card)$/.test(f)) return true;
        return matchesFilter({ ...x }, f);
      };
      const pool = [...cardsIn(pid, 'battlefield').filter((x) => x.iid !== c.iid), ...cardsIn(pid, 'graveyard')].filter(fits);
      if (pool.length < ab.min) return env.say(`${name} needs ${ab.min} ${ab.filter}${ab.min > 1 ? 's' : ''} to craft with.`);
      const picks = await ch.pickCards({ prompt: `Craft ${name}: choose ${ab.more ? ab.min + ' or more' : ab.min} to exile`, cards: pool.map((x) => x.iid), min: ab.min, max: ab.more ? pool.length : ab.min, purpose: 'craft', src: c,
        aiScore: (x) => (x.zone === 'graveyard' ? 5 : 0) - cardValue(x) });
      if (!picks || picks.length < ab.min) return false;
      if (!(await payM(ab.mana))) return false;
      const used = picks.map((i) => ({ def: card(i).def, face: card(i).face || 0 }));
      G.s.craftExileNow = true; // Market Gnome: "exiled from the battlefield while you're activating a craft ability"
      for (const i of picks) move(i, 'exile');
      G.s.craftExileNow = false;
      move(c.iid, 'exile');
      toBattlefield(c.iid, c.owner);
      if (DB[c.def].faces.length > 1) c.face = 1;
      c.craftedFrom = used;
      log(pid, `${nameTag(c)} is crafted from ${picks.map((i) => nameTag(card(i))).join(', ')}.`);
      queueEvent({ type: 'transformed', iid: c.iid, controller: c.controller });
      return true;
    }
    case 'levelup': {
      if (!(await payM(ab.mana))) return false;
      addCounters(c, 'level', 1);
      log(pid, `${nameTag(c)} levels up (level ${c.counters.level}).`);
      return true;
    }
    case 'classlevel': {
      if (!(await payM(ab.mana))) return false;
      c.classLevel = ab.level;
      log(pid, `${nameTag(c)} becomes level ${ab.level}.`);
      queueEvent({ type: 'classLevel', iid: c.iid, level: ab.level, controller: pid });
      return true;
    }
  }
  // generic activated ability
  if (ab.tap && (c.tapped || (!ab.ignoreSick && tapSick(c)))) return env.say(`${name} can't tap right now.`);
  if (ab.untap && !c.tapped) return env.say(`${name} must be tapped.`);
  if (/Only your opponents may activate this ability/i.test(ab.raw || ab.text || '') && pid === c.controller) return env.say('Only your opponents may activate that ability.'); // Oft-Nabbed Goat
  if (ab.sorcery && !(s.active === pid && (s.step === 'main1' || s.step === 'main2'))) return env.say('Activate only as a sorcery.');
  // "Activate only if you control a legendary creature." (Rivendell, Inventors' Fair, Cephalid Coliseum, Barad-dûr …)
for (const cond of activationConds(ab.raw || ab.text)) if (evalCond(cond.replace(/\bthis (?:creature|land|artifact|enchantment|permanent)\b/gi, '~'), { me: pid, src: c, choosers: env.choosers }) === false) return env.say(`Activate only if ${cond.replace(/~/g, name)}.`);
  { const when = activationTiming(ab.raw || ab.text, pid); if (when) return env.say(when); }
  c.usedAbilities = c.usedAbilities || {};
  if (usedUp(c, ab)) return env.say('Already used.');
  if (ab.word === 'power-up' && s.noPowerUp && s.turn > s.noPowerUp.after && s.turn <= s.noPowerUp.after + 1) return env.say("Power-up abilities can't be activated this turn.");
  // "Activate no more than twice each turn."
  if (ab.maxPerTurn && c.usedCounts && c.usedCounts[ab.raw] && c.usedCounts[ab.raw].turn === s.turn && c.usedCounts[ab.raw].n >= ab.maxPerTurn) return env.say(`Already used ${ab.maxPerTurn} times this turn.`);
  const lifeCost = ab.payLife === 'identity' ? identityColors(pid) : +ab.payLife || 0;
  if (ab.payLife && s.players[pid].life < lifeCost) return env.say('Not enough life.');
  if (ab.payEnergy && s.players[pid].counters.energy < ab.payEnergy) return env.say('Not enough energy.');
  const rxPool = ab.removeXFrom ? cardsIn(pid, 'battlefield').filter((y) => matchesFilter(y, ab.removeXFrom[1].toLowerCase()) && Object.values(y.counters || {}).some((v) => v > 0)) : [];
  if (ab.removeXFrom && !rxPool.length && !/\{X\}/.test(ab.mana)) return env.say('No permanent with counters to remove.');
  const r1Pool = ab.removeOneFrom ? cardsIn(pid, 'battlefield').filter((y) => matchesFilter(y, ab.removeOneFrom[1].toLowerCase()) && Object.values(y.counters || {}).some((v) => v > 0)) : [];
  if (ab.removeOneFrom && !r1Pool.length) return env.say('No permanent with a counter to remove.');
  if (ab.removeAmong && amongPiles(pid, ab.removeAmong).total < amongK(ab.removeAmong)) return env.say('Not enough counters.');
  if (ab.removeCounters) {
    const k = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[ab.removeCounters[1].toLowerCase()] || +ab.removeCounters[1] || 0;
    const have = ab.removeCounters[2] ? (c.counters || {})[ab.removeCounters[2].toLowerCase()] || 0 : Object.values(c.counters || {}).reduce((a, v) => a + (v > 0 ? v : 0), 0);
    if (have < k) return env.say('Not enough counters.');
  }
  // Cryptbreaker: "Tap three untapped Zombies you control" — check there are enough before paying anything
  const W_ = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
  const tapK = ab.tapOther ? W_[ab.tapOther[1].toLowerCase()] || +ab.tapOther[1] || 1 : 0;
  if (ab.tapOther) {
    const what = ab.tapOther[2].toLowerCase().replace(/ you control$/, '');
    const other = /^other /.test(what) || /^another$/i.test(ab.tapOther[1]);
    const avail = cardsIn(pid, 'battlefield').filter((x) => !x.tapped && (!other || x.iid !== c.iid) && (!ab.tap || x.iid !== c.iid) && matchesFilter(x, what.replace(/^other /, '').replace(/s$/, '')));
    if (avail.length < tapK) return env.say(`You need ${tapK} untapped ${what}.`);
  }
  let x = 0;
  // Soul Foundry: "{X}, {T}: Create a token that's a copy of the exiled card. X is the mana value of that card." — X is fixed
  let fixedX = null;
  if (/\{X\}/.test(ab.mana) && /X is the mana value of (?:that card|the exiled card)/i.test(ab.text || '')) {
    const ex = Object.values(s.cards).find((y) => y.zone === 'exile' && (y.exiledWith === c.iid || y.exiledBy === c.iid || y.exiledLinked === c.iid));
    if (!ex) return env.say(`${name} has no exiled card.`);
    fixedX = DB[ex.def].cmc || 0;
  }
  if (fixedX !== null) {
    const cost = ab.mana.replace(/\{X\}/, fixedX ? `{${fixedX}}` : '');
    if (cost) {
      const p = await env.pay(pid, cost, name, { ability: true, exclude: ab.tap ? [c.iid] : [] });
      if (!p) return false;
      applyPayment(pid, p);
    }
    x = fixedX;
  } else if (/\{X\}/.test(ab.mana)) {
    const p = await env.pay(pid, ab.mana, name, { ability: true, xOnly: xOnlyOf(ab.text), exclude: ab.tap ? [c.iid] : [], waterbend: /Waterbend/i.test(ab.costText || '') ? +((ab.costText.match(/Waterbend \{(\d+)\}/i) || [])[1] || 0) : 0, self: ab.tap ? c.iid : undefined, xText: ab.text });
    if (!p) return false;
    applyPayment(pid, p);
    x = p.x || 0;
  } else if (ab.mana && reducedAbilityCost(pid, c, ab, ab.mana)) {
    const wbN = /Waterbend/i.test(ab.costText || '') ? +((ab.costText.match(/Waterbend \{(\d+)\}/i) || [])[1] || 0) : 0;
    const p = await env.pay(pid, reducedAbilityCost(pid, c, ab, ab.mana), name, { ability: true, exclude: ab.tap ? [c.iid] : [], ...(wbN ? { waterbend: wbN, self: ab.tap ? c.iid : undefined } : {}) });
    if (!p) return false;
    applyPayment(pid, p);
  }
  if (/Waterbend/i.test(ab.costText || '')) noteBend(pid, 'waterbend');
  // Clay Golem: "{6}, Roll a d8: Monstrosity X, where X is the result." — the roll is part of the cost
  { const rm = (ab.costText || '').match(/Roll an? d(\d+)/i); if (rm) { const sides = +rm[1]; const r = 1 + Math.floor(Math.random() * sides); queueEvent({ type: 'dieRolled', pid, sides, result: r }); log(pid, `${nameTag(c)}: ${pid === 'p' ? 'you roll' : seatName(pid) + ' rolls'} a d${sides}: ${r}.`); x = r; } }
  // other costs
  if (c.zone === 'battlefield') for (const t of extraPayments(c, ab, ab.mana)) if (!(await payOtherCost(pid, t, c, env))) throw new Cancelled(); // Drought, Brutal Suppression
  if (ab.tapOther) {
    const before = cardsIn(pid, 'battlefield').filter((x) => !x.tapped).map((x) => x.iid);
    if (!(await payOtherCost(pid, `tap ${tapK} untapped ${/^another$/i.test(ab.tapOther[1]) ? 'other ' : ''}${ab.tapOther[2].toLowerCase().replace(/ you control$/, '')} you control`, c, env))) throw new Cancelled();
    tappedForCost = before.filter((i) => card(i) && card(i).tapped);
  }
  // tapped before anything is sacrificed: the card may sacrifice itself (Scavenger Grounds: "{T}, Sacrifice a Desert")
  if (ab.tap) {
    tapPerm(c);
    tappedHook(c);
  }
  if (ab.untap) c.tapped = false;
  if (ab.sacOther) {
    const k = { a: 1, an: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[ab.sacOther[1].toLowerCase()] || +ab.sacOther[1] || 1;
    if (!(await payOtherCost(pid, `sacrifice ${k === 1 ? (/^another$/i.test(ab.sacOther[1]) ? 'another' : 'a') : k} ${ab.sacOther[2]}`, c, env))) throw new Cancelled();
  }
  if (ab.discardN && !(await payOtherCost(pid, `discard ${ab.discardN} card`, c, env))) throw new Cancelled();
  if (ab.exileFromGy && !(await payOtherCost(pid, ab.exileFromGy[0].toLowerCase(), c, env))) throw new Cancelled();
  if (ab.collectEvidence && !(await payOtherCost(pid, `collect evidence ${ab.collectEvidence}`, c, env))) throw new Cancelled();
  if (ab.forage && !(await payOtherCost(pid, 'forage', c, env))) throw new Cancelled();
  for (const oc of ab.otherCosts || []) {
    const own = await abilityCost(pid, oc, c, env, x);
    if (own !== undefined && own !== false) { if (typeof own === 'number') x = own; continue; }
    if (own === false || !(await payOtherCost(pid, oc.toLowerCase(), c, env))) { env.say && env.say(`Can't pay: ${oc.replace(/~/g, name)}.`); throw new Cancelled(); }
    if (s.costInfo && s.costInfo.iid === c.iid && s.costInfo.x) x = s.costInfo.x; // "Sacrifice X Treasures", "Remove any number of storage counters"
  }
  if (ab.payLife && lifeCost) payLife(pid, lifeCost);
  if (ab.payEnergy) { s.players[pid].counters.energy -= ab.payEnergy; if (s.ts && s.ts[pid]) s.ts[pid].energyPaid = (s.ts[pid].energyPaid || 0) + ab.payEnergy; }
  if (ab.removeAmong) {
    // Iron Spider: "Remove two +1/+1 counters from among artifacts you control" — take from non-creatures and the biggest piles first
    let left = amongK(ab.removeAmong);
    const took = [];
    for (const pl of amongPiles(pid, ab.removeAmong).piles) {
      if (!left) break;
      const t = Math.min(left, pl.v);
      pl.x.counters[pl.k] -= t;
      if (!pl.x.counters[pl.k]) delete pl.x.counters[pl.k];
      left -= t;
      took.push(`${t} ${pl.k} from ${nameTag(pl.x)}`);
    }
    if (took.length) log(pid, `${nameTag(c)}: removes ${took.join(', ')}.`);
  }
  if (ab.removeAll) {
    const kind = ab.removeAll[1].toLowerCase();
    const k = (c.counters || {})[kind] || 0;
    if (k) addCounters(c, kind, -k);
    G.s.lastCostRemoved = { iid: c.iid, kind, n: k, turn: G.s.turn };
    log(pid, `${nameTag(c)}: removes ${k} ${kind} counter${k === 1 ? '' : 's'}.`);
  }
  if (ab.removeCounters) {
    const k = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[ab.removeCounters[1].toLowerCase()] || +ab.removeCounters[1] || 0;
    if (ab.removeCounters[2]) c.counters[ab.removeCounters[2].toLowerCase()] -= k;
    else {
      // any kind of counter: take from the most plentiful first
      let left = k;
      while (left > 0) {
        const [kind] = Object.entries(c.counters || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0] || [];
        if (!kind) break;
        c.counters[kind]--;
        if (!c.counters[kind]) delete c.counters[kind];
        left--;
      }
    }
  }
  if (ab.tapXUntapped) {
    const kind = ab.tapXUntapped[1];
    const pool = cardsIn(pid, 'battlefield').filter((y) => !y.tapped && y.iid !== c.iid && (hasSubtype(y, kind) || new RegExp(`\\b${kind}\\b`, 'i').test(DB[y.def].typeLine || '')));
    const picks = pool.length ? await ch.pickCards({ prompt: `${name}: tap any number of untapped ${kind}s (X)`, cards: pool.map((y) => y.iid), min: 0, max: pool.length, purpose: 'tapCost', src: c, aiScore: () => 1 }) : [];
    for (const i of picks) tapPerm(card(i));
    x = picks.length;
    log(pid, `${nameTag(c)}: taps ${x} ${kind}${x === 1 ? '' : 's'} (X = ${x}).`);
  }
  if (ab.removeOneFrom) {
    // Scholar of New Horizons: "Remove a counter from a permanent you control" — any permanent, any kind (a lore counter rewinds a Saga)
    const [pick] = await ch.pickCards({ prompt: `${name}: remove a counter from which permanent?`, cards: r1Pool.map((y) => y.iid), min: 1, max: 1, purpose: 'removeCounters', src: c, aiScore: (y) => (hasSubtype(y, 'Saga') ? 3 : 0) + ((y.counters || {})['-1/-1'] ? 4 : 0) - ((y.counters || {})['+1/+1'] ? 1 : 0) });
    const t = pick && card(pick);
    if (!t) throw new Cancelled();
    const kinds = Object.keys(t.counters || {}).filter((k) => t.counters[k] > 0);
    const ki = kinds.length === 1 ? 0 : await ch.choose({ prompt: `Remove which counter from ${cardName(t)}?`, options: kinds.map((k) => ({ label: `${k} (${t.counters[k]})` })), aiPick: () => Math.max(0, kinds.indexOf(kinds.includes('-1/-1') ? '-1/-1' : kinds.includes('lore') ? 'lore' : kinds[0])) });
    const kind = kinds[ki];
    t.counters[kind]--;
    if (!t.counters[kind] && kind !== 'lore') delete t.counters[kind];
    log(pid, `${nameTag(c)}: removes a ${kind} counter from ${nameTag(t)}.`);
  }
  if (ab.removeXFrom && rxPool.length) {
    // Moxite Refinery: "Remove X counters from an artifact or creature you control" — X is the number removed
    const tot = (y) => Object.values(y.counters || {}).reduce((a2, v) => a2 + (v > 0 ? v : 0), 0);
    const [pick] = await ch.pickCards({ prompt: `${name}: remove counters from which permanent?`, cards: rxPool.map((y) => y.iid), min: 1, max: 1, purpose: 'removeCounters', src: c, aiScore: (y) => tot(y) - (isCreature(y) ? 2 : 0) });
    const t = pick && card(pick);
    if (!t) throw new Cancelled();
    const n = await ch.chooseNumber({ prompt: `Remove how many counters from ${cardName(t)}? (X)`, min: 0, max: tot(t), ai: tot(t) });
    let left = n;
    while (left > 0) {
      const [kind] = Object.entries(t.counters || {}).filter(([, v]) => v > 0).sort((a2, b) => b[1] - a2[1])[0] || [];
      if (!kind) break;
      t.counters[kind]--;
      if (!t.counters[kind]) delete t.counters[kind];
      left--;
    }
    x = n - left;
    log(pid, `${nameTag(c)}: removes ${x} counter${x === 1 ? '' : 's'} from ${nameTag(t)}.`);
  }
  if (ab.putCounters) {
    const k = { a: 1, an: 1, one: 1, two: 2, three: 3 }[ab.putCounters[1].toLowerCase()] || +ab.putCounters[1] || 1;
    addCounters(c, ab.putCounters[2].toLowerCase(), k, { by: pid });
  }
  if (ab.exert) noteExert(c);
  (c.usedAbilities = c.usedAbilities || {})[ab.raw] = ab.exhaust || ab.ever ? 'ever' : s.turn;
  if (ab.ever) (c.usedTimes = c.usedTimes || {})[ab.raw] = (c.usedTimes[ab.raw] || 0) + 1;
  if (s.ts && s.ts[pid]) { if (ab.exhaust) s.ts[pid].exhausted = true; if (ab.word === 'power-up') s.ts[pid].powerUps = (s.ts[pid].powerUps || 0) + 1; }
  if (ab.maxPerTurn) { c.usedCounts = c.usedCounts || {}; const u = c.usedCounts[ab.raw]; c.usedCounts[ab.raw] = { turn: s.turn, n: u && u.turn === s.turn ? u.n + 1 : 1 }; }
  log(pid, `${pid === 'p' ? 'You activate' : 'AI activates'} ${nameTag(c)}: <i>${esc(ab.costText.replace(/~/g, name.split(',')[0]))}</i>.`);
  const srcSnap = c;
  // a mana ability that isn't a plain "{T}: Add …" (Ronin, Shadow Stalker: "Pay 2 life: Add two mana of any one color. Spend this
  // mana only to …"): rule 605.1a — no target, adds mana. It doesn't use the stack, so nobody can respond and it can't be copied.
  const manaAb = /^Add\b[^.]*\bmana\b|^Add (?:\{[^}]+\})+/i.test(ab.text.trim()) && !/\btarget\b/i.test(ab.text) && !ab.loyalty;
  if (manaAb) {
    if (ab.sac) sacrifice(c.iid);
    const did0 = await resolveEffects(ab.text.replace(/Activate only (?:as a sorcery|once each turn|during your upkeep)[^.]*\.?/gi, '').trim(), srcSnap, ctx({ x }));
    log(pid, `${nameTag(srcSnap)}: ${did0.join('; ') || 'adds mana'}.`);
    await settle();
    return true;
  }
  queueEvent({ type: 'activated', iid: c.iid, controller: pid, def: c.def, powerUp: ab.word === 'power-up', exhaust: !!ab.exhaust, label: ab.word || (String(ab.raw || '').match(/^(Boast|Outlast|Exhaust)\b/i) || [])[1] }); // Harsh Mentor, Avalanche of Sector 7, Marvel Boy
  if (ab.sac) sacrifice(c.iid);
  if (ab.returnToHand) move(c.iid, 'hand');
  if (ab.exileSelf && c.zone !== 'exile') move(c.iid, 'exile');
  // The ability is on the stack now. Anything triggered by paying its costs or by activating it (a creature tapped or
  // sacrificed for the cost, "whenever you activate an ability") goes on the stack above it, so it resolves first.
  await settle();
  if (G.s !== s) return true;
  const copiers = abilityCopiers(pid, c);
  const abText = ab.text.replace(/Activate only (?:as a sorcery|once each turn|during your upkeep)[^.]*\.?/gi, '').trim();
  // its modes are chosen now, before anyone can respond
  const modes = await pickModes(abText, srcSnap, ctx({ x }));
  if (modes && modes.length) await T.dilemmaNow(pid, modes.length);
  if (G.s !== s) return true;
  s.lastAbility = { text: abText, src: srcSnap, pid, x, modes };
  const picked = modes ? { modes, noDilemma: true } : {};
  if (await announceAbility(pid, srcSnap, abText, env)) return true;
  if (env.render) env.render(); // show the costs as paid (the source tapped, mana spent) while the ability resolves
  // copies made while it's on the stack (Rings of Brighthearth, Kurkesh, Lithoform Engine…) resolve first
  const extra = await activationCopies(pid, srcSnap, ab, abText, lifeCost);
  for (let k = 0; k < extra; k++) {
    const again = await resolveEffects(abText, srcSnap, ctx({ x, ...picked, noDilemma: true }));
    log(pid, `Copy of ${nameTag(srcSnap)}'s ability: ${again.join('; ') || 'resolves'}.`);
  }
  let did;
  try {
    did = await resolveEffects(abText, srcSnap, ctx({ x, ...picked }));
  } finally {
    if (env.choosers[pid] && env.choosers[pid].plan) env.choosers[pid].plan = null;
  }
  log(pid, did.length ? `${nameTag(srcSnap)}: ${did.join('; ')}.` : did.handled || did.skipped ? `${nameTag(srcSnap)}: nothing happens.` : `Apply “${esc(ab.text.slice(0, 90))}” by hand.`);
  await copyAbility(pid, ab.text.replace(/Activate only (?:as a sorcery|once each turn|during your upkeep)[^.]*\.?/gi, '').trim(), srcSnap, ctx({ x, ...picked, noDilemma: true }), copiers);
  return true;
}

// "Whenever you activate an ability…, copy that ability": Rings of Brighthearth (pay {2}), Kurkesh (an artifact's; pay {R}),
// Verrak (life was paid; pay it again), Ashnod the Uncaring (something was sacrificed), Ertha Jo (it targets a creature or
// player) — plus tools that copy "target activated or triggered ability you control" (Lithoform Engine, Adric…).
async function activationCopies(pid, src, ab, text, lifePaid) {
  let n = 0;
  const ai = isAI(pid);
  const worth = /\b(?:draws?|create|destroy|exile|deals?|return|gain control|search|put [^.]* onto the battlefield|counters?|scry|untap)\b/i.test(text) && !/\b(?:you lose|discard)\b/i.test(text);
  const ask = (who, body) => (ai ? Promise.resolve(worth) : T.confirm(cardName(who), body));
  for (const x of cardsIn(pid, 'battlefield')) {
    if (x.phasedOut) continue;
    const o = oracle(x).replace(/"[^"]*"/g, '');
    let m;
    if ((m = o.match(/Whenever you activate an ability(?: of an? (artifact|creature|artifact or creature))?, if it isn't a mana ability, you may pay ((?:\{[^}]+\})+)\. If you do, copy that ability/i))) {
      if (m[1] && !m[1].split(' or ').some((k) => (k === 'creature' ? isCreature(src) : isType(src, 'Artifact')))) continue;
      if (!(await ask(x, `${cardName(x)}: pay ${m[2]} to copy ${cardName(src)}'s ability?\n${text}`))) continue;
      if (!T.payMana || !(await T.payMana(pid, m[2], cardName(x)))) continue;
      log(pid, `${nameTag(x)} copies ${nameTag(src)}'s ability.`);
      n++;
    } else if ((m = o.match(/Whenever an ability of equipped creature is activated, if it isn't a mana ability, you may pay ((?:\{[^}]+\})+)\. If you do, copy that ability/i))) {
      // Battlemage's Bracers
      if (x.attachedTo !== src.iid) continue;
      if (!(await ask(x, `${cardName(x)}: pay ${m[1]} to copy ${cardName(src)}'s ability?\n${text}`))) continue;
      if (!T.payMana || !(await T.payMana(pid, m[1], cardName(x)))) continue;
      log(pid, `${nameTag(x)} copies ${nameTag(src)}'s ability.`);
      n++;
    } else if (/Whenever you activate an ability that isn't a mana ability, if life was paid to activate it, you may pay that much life again\. If you do, copy that ability/i.test(o)) {
      if (!lifePaid || G.s.players[pid].life <= lifePaid || (ai && G.s.players[pid].life - lifePaid < 15)) continue;
      if (!(await ask(x, `${cardName(x)}: pay ${lifePaid} life again to copy ${cardName(src)}'s ability?`))) continue;
      payLife(pid, lifePaid, false);
      log(pid, `${nameTag(x)} copies ${nameTag(src)}'s ability (${lifePaid} life).`);
      n++;
    } else if (/Whenever you activate an ability of an artifact or creature that isn't a mana ability, if one or more permanents were sacrificed to activate it, you may copy that ability/i.test(o)) {
      if (!(ab.sac || ab.sacOther) || !(isCreature(src) || isType(src, 'Artifact'))) continue;
      if (!(await ask(x, `${cardName(x)}: copy ${cardName(src)}'s ability?`))) continue;
      log(pid, `${nameTag(x)} copies ${nameTag(src)}'s ability.`);
      n++;
    } else if (/Whenever you activate an ability that targets a creature or player, copy that ability/i.test(o)) {
      if (!/\btarget (?:creature|player|opponent)\b|\bany target\b/i.test(text)) continue;
      log(pid, `${nameTag(x)} copies ${nameTag(src)}'s ability.`);
      n++;
    }
  }
  if (T.copyAbilityWith) n += await T.copyAbilityWith(src, pid, text, 'activated');
  return n;
}
// Locus of Enlightenment, Rowan Kenrith's emblem: "Whenever you activate an ability that isn't a mana ability, copy it."
function abilityCopiers(pid, c) {
  const RE = /Whenever you activate an ability that isn't a mana ability, copy it/i;
  // Illusionist's Bracers: "Whenever an ability of equipped creature is activated, if it isn't a mana ability, copy that ability."
  const bracers = c && G.s ? Object.values(G.s.cards).filter((x) => x.zone === 'battlefield' && x.attachedTo === c.iid && /Whenever an ability of equipped creature is activated, if it isn't a mana ability, copy that ability/i.test(oracle(x))).map((x) => nameTag(x)) : [];
  return [
    ...bracers,
    ...cardsIn(pid, 'battlefield').filter((x) => RE.test(oracle(x).replace(/"[^"]*"/g, ''))).map((x) => nameTag(x)), // not Rowan's quoted emblem text
    ...(G.s.players[pid].emblems || []).filter((e) => RE.test(e)).map(() => 'The emblem'),
  ];
}
// copiers are counted when the ability is activated (an emblem it creates doesn't copy it)
async function copyAbility(pid, text, src, cx, copiers) {
  for (const who of copiers) {
    const again = await resolveEffects(text, src, cx);
    log(pid, `${who} copies the ability${again.length ? ': ' + again.join('; ') : ''}.`);
  }
}

// Turn a face-down permanent face up (special action) — morph/megamorph/disguise/manifest.
export async function turnFaceUp(pid, c, env) {
  const real = { ...c, faceDown: false };
  const m = (oracle(real).match(/(?:^|\n)(Morph|Megamorph|Disguise)(?: ((?:\{[^}]+\})+)|—([^\n(]+))/) || []);
  let cost = m[2];
  if (m[3]) { // "Morph—Reveal a black card in your hand."
    if (!altPayable(pid, real, m[3].trim().replace(/\.$/, '')) || !(await payOtherCost(pid, m[3].trim(), c, env))) return false;
    cost = '{0}';
  }
  if (!cost && c.manifested && /Creature/.test(DB[c.def].faces[0].typeLine)) cost = DB[c.def].faces[0].manaCost;
  if (!cost) return env.say("This card can't be turned face up that way.");
  if (m[2] && m[1] !== 'Disguise') cost = cheaper(cost, kwCostChange(pid, 'morph')); // Exiled Doomsayer
  const p = await env.pay(pid, cost, cardName(real), { turnUp: true });
  if (!p) return false;
  applyPayment(pid, p);
  c.faceDown = false;
  c.turnedUpTurn = G.s.turn;
  delete c.wardTwo;
  if (m[1] === 'Megamorph') addCounters(c, '+1/+1', 1);
  log(pid, `${nameTag(c)} is turned face up.`);
  queueEvent({ type: 'turnedFaceUp', iid: c.iid, controller: pid });
  return true;
}

// Companion: pay {3} to put it into your hand (sorcery speed).
export async function companionToHand(pid, c, env) {
  const s = G.s;
  if (!(s.active === pid && (s.step === 'main1' || s.step === 'main2'))) return env.say('Only at sorcery speed.');
  const p = await env.pay(pid, '{3}', 'Companion', {});
  if (!p) return false;
  applyPayment(pid, p);
  move(c.iid, 'hand');
  log(pid, `${pid === 'p' ? 'You put' : 'The AI puts'} companion ${nameTag(c)} into hand.`);
  return true;
}

export { cascade, resolveSpell, costOf, etbText, altCost_ as altCost, mergeMutate, spellFilterOk, millCards, libTop, makeCard, typeLine, parseCost, kwNum, toughness };

// Number of colors in a player's commanders' color identity (War Room, Command Beacon-style costs)
export function identityColors(pid) {
  const cols = new Set();
  for (const c of Object.values(G.s.cards)) if (c.isCommander && c.owner === pid) for (const x of (DB[c.def].ci && DB[c.def].ci.length ? DB[c.def].ci : DB[c.def].colors) || []) cols.add(x);
  return cols.size;
}
function who_(pid) {
  return seatNameCap(pid);
}

// The rarer costs of activated abilities, word for word. Returns undefined (not one of these), false (can't be paid),
// true (paid) or a number (paid, and this is X).
async function abilityCost(pid, text, src, env, x = 0) {
  const t = text.toLowerCase().replace(/\.$/, '').trim(), s = G.s, ch = env.choosers[pid], nm = cardName(src);
  const W = { a: 1, an: 1, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, thirteen: 13, fifteen: 15, fifty: 50 };
  const N = (w) => W[w] || +w || 0;
  const bf = () => cardsIn(pid, 'battlefield').filter((c) => !c.phasedOut);
  const tag = (l) => l.map((i) => nameTag(card(i))).join(', ');
  const note = (o) => { s.costInfo = { ...(s.costInfo && s.costInfo.iid === src.iid ? s.costInfo : {}), iid: src.iid, turn: s.turn, ...o }; };
  const worth = (c) => (DB[c.def].cmc || 0) + (c.zone === 'battlefield' && isCreature(c) ? power(c) : 0);
  const pick = async (pool, min, max, prompt, purpose = 'cost') => {
    if (pool.length < min) return null;
    const ids = await ch.pickCards({ prompt: `${nm}: ${prompt}`, cards: pool.map((c) => c.iid), min, max: Math.min(max, pool.length), forced: min > 0, purpose, src, aiScore: (c) => -worth(c) - (c.iid === src.iid ? 50 : 0) });
    return ids.length < min ? null : ids;
  };
  const singular = (w) => w.replace(/\bmerfolk\b/, 'merfolk').replace(/ies\b/, 'y').replace(/\belves\b/, 'elf').replace(/\bhalves\b/, 'half').replace(/([a-z])s$/, '$1');
  const fits = (c, w) => { w = singular(w.trim().replace(/(^| )cards?$/, '').trim()); if (!w || /^(?:card|permanent)$/.test(w)) return true; let q; if ((q = w.match(/^legendary (.+)$/))) return /Legendary/.test(c.zone === 'battlefield' ? typeLine(c) : DB[c.def].typeLine || '') && fits(c, q[1]); if ((q = w.match(/^(white|blue|black|red|green) (.+)$/))) return (c.zone === 'battlefield' ? colorsOf(c) : DB[c.def].colors || []).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[q[1]]) && fits(c, q[2]); if ((q = w.match(/^non-?(white|blue|black|red|green)$/))) return !(DB[c.def].colors || []).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[q[1]]); if ((q = w.match(/^non-([a-z]+) (.+)$/))) return !hasSubtype(c, q[1][0].toUpperCase() + q[1].slice(1)) && fits(c, q[2]); if ((q = w.match(/^(.+) named (.+)$/))) return fits(c, q[1]) && cardName(c).toLowerCase() === (q[2] === '~' ? nm.toLowerCase() : q[2]); if (/, | or | and\/or /.test(w)) return w.split(/, (?:and\/or |or )?| and\/or | or /).some((k) => k && fits(c, k)); if (c.zone === 'battlefield') return matchesFilter(c, w); return new RegExp(`\\b${w}\\b`, 'i').test(DB[c.def].typeLine || ''); };
  const drop = (c, kind, k) => { addCounters(c, kind, -k); };
  let m;
  // "Remove three quest counters from ~ and sacrifice it"
  if ((m = t.match(/^(remove .+? from ~) and (sacrifice it|exile it|return it to its owner's hand)$/)) || (m = t.match(/^(remove .+?) and (sacrifice ~)$/))) {
    const r = await abilityCost(pid, m[1], src, env, x);
    const ok = r === undefined ? await payOtherCost(pid, m[1], src, env) : r;
    if (ok === false || ok === undefined) return false;
    if (/sacrifice/.test(m[2])) sacrifice(src.iid); else move(src.iid, /exile/.test(m[2]) ? 'exile' : 'hand');
    return ok;
  }
  // counters on this permanent
  if ((m = t.match(/^remove (any number of|one or more|x|\w+) ([+-]\d+\/[+-]\d+|[a-z]+) counters? from ~$/))) {
    const have = (src.counters || {})[m[2]] || 0;
    if (/any|more|^x$/.test(m[1])) {
      if (/more/.test(m[1]) && !have) return false;
      const k = m[1] === 'x' && x ? x : await ch.chooseNumber({ prompt: `${nm}: remove how many ${m[2]} counters?`, min: /more/.test(m[1]) ? 1 : 0, max: have, ai: have });
      if (k > have) return false;
      if (k) drop(src, m[2], k);
      s.lastCostRemoved = { iid: src.iid, kind: m[2], n: k, turn: s.turn }; note({ x: k, count: k });
      return k;
    }
    const k = N(m[1]);
    if (have < k) return false;
    drop(src, m[2], k); s.lastCostRemoved = { iid: src.iid, kind: m[2], n: k, turn: s.turn };
    return true;
  }
  // counters among permanents
  if ((m = t.match(/^remove (any number of|one or more|x|\w+) (?:([+-]\d+\/[+-]\d+|[a-z]+) )?counters? from (among )?(?:an? |another )?(.+?) you control(?: or suspended card you own)?$/)) && !/ or an? /.test(m[2] || '')) {
    const other = / other |from another/.test(t), what = m[4].replace(/^other /, ''), kind = m[2] && m[2] !== 'a' ? m[2] : null;
    const tot = (c) => (kind ? (c.counters || {})[kind] || 0 : Object.entries(c.counters || {}).reduce((a, [, v]) => a + (v > 0 ? v : 0), 0));
    const pool = bf().filter((c) => (!other || c.iid !== src.iid) && fits(c, what) && tot(c) > 0);
    const sum = pool.reduce((a, c) => a + tot(c), 0);
    let k = /any|more/.test(m[1]) ? await ch.chooseNumber({ prompt: `${nm}: remove how many counters?`, min: /more/.test(m[1]) ? 1 : 0, max: sum, ai: Math.min(sum, 3) }) : m[1] === 'x' ? x || sum : N(m[1]);
    if (sum < k || (/more/.test(m[1]) && !sum)) return false;
    const n0 = k;
    while (k > 0) {
      const left = pool.filter((c) => tot(c) > 0);
      const ids = left.length > 1 ? await pick(left, 1, 1, `remove a counter (${k} left)`, 'removeCounters') : [left[0].iid];
      if (!ids) return false;
      const c = card(ids[0]), kk = kind || Object.keys(c.counters).filter((y) => c.counters[y] > 0).sort((a, b) => (b === '-1/-1') - (a === '-1/-1'))[0];
      const take = m[3] ? Math.min(k, (c.counters || {})[kk] || 1) : 1;
      drop(c, kk, take); k -= take;
    }
    note({ x: n0, count: n0 });
    return /any|more|^x$/.test(m[1]) ? n0 : true;
  }
  if ((m = t.match(/^remove an? ([+-]1\/[+-]1) counter or an? ([a-z]+) counter from a permanent you control$/))) { const ks = [m[1], m[2]], ids = await pick(bf().filter((c) => ks.some((k) => (c.counters || {})[k] > 0)), 1, 1, 'remove a counter', 'removeCounters'); if (!ids) return false; const c = card(ids[0]); drop(c, ks.find((k) => c.counters[k] > 0), 1); return true; }
  // sacrifice several different things
  if ((m = t.match(/^sacrifice all lands you control$/))) { for (const c of bf().filter(isLand)) sacrifice(c.iid); return true; }
  if ((m = t.match(/^sacrifice (?:up to (\w+) permanents|~ and any number of (other .+|creatures you control)|one or more (.+))$/))) {
    const selfToo = m[1] || (m[3] && !/^other /.test(m[3]));
    const what = m[1] ? 'permanent' : (m[2] || m[3]).replace(/^other /, '').replace(/ you control$/, '');
    const ids = await pick(bf().filter((c) => (selfToo || c.iid !== src.iid) && fits(c, what)), m[3] ? 1 : 0, m[1] ? N(m[1]) : 99, `sacrifice ${m[1] ? 'up to ' + m[1] : 'any number of'} ${what}s`, 'sacrifice');
    if (!ids) return false;
    s.lastSacCost = { pid, turn: s.turn, iids: ids.slice() };
    note({ count: ids.length, x: ids.length }); for (const i of ids) sacrifice(i);
    if (m[2]) sacrifice(src.iid);
    return ids.length;
  }
  if ((m = t.match(/^sacrifice (an?|\w+) (?:aura|equipment) attached to ~$/))) { const kind = /aura/.test(t) ? 'Aura' : 'Equipment'; const ids = await pick(bf().filter((c) => c.attachedTo === src.iid && hasSubtype(c, kind)), 1, 1, `sacrifice an ${kind} attached to it`, 'sacrifice'); if (!ids) return false; sacrifice(ids[0]); return true; }
  if (/^(?:sacrifice|tap) enchanted (?:creature|land|permanent)$/.test(t)) { const h = card(src.attachedTo); if (!h || (/^tap/.test(t) ? h.tapped : h.controller !== pid)) return false; if (/^tap/.test(t)) tapPerm(h); else { s.lastSacCost = { pid, turn: s.turn, iids: [h.iid] }; sacrifice(h.iid); } return true; }
  if ((m = t.match(/^(sacrifice|exile) (.+)$/)) && (/ and |, a/.test(m[2])) && !/graveyard|hand|library/.test(t)) {
    const parts = m[2].split(/, and |, (?=a )| and (?!\/or)/).map((q) => q.trim()).filter(Boolean), take = [];
    for (const q of parts) {
      if (q === '~') { take.push(src.iid); continue; }
      const z = q.match(/^(an?|another|two|three|four|six|thirteen) (?:other )?(.+?)(?: you control)?$/) || [null, 'a', q.replace(/ you control$/, '')];
      if (/^artifacts you control named eye of vecna and hand of vecna$/.test(q)) return undefined;
      const k = N(z[1]) || 1, ids = await pick(bf().filter((c) => (c.iid !== src.iid || !(parts.includes('~') || /^another |^\w+ other /.test(q))) && !take.includes(c.iid) && fits(c, z[2])), k, k, `${m[1]} ${q}`, m[1]);
      if (!ids) return false;
      take.push(...ids);
    }
    s.lastSacCost = { pid, turn: s.turn, iids: take.filter((i) => i !== src.iid) };
    for (const i of take) if (m[1] === 'sacrifice') sacrifice(i); else move(i, 'exile');
    return true;
  }
  if ((m = t.match(/^sacrifice (\w+) creatures named ~$/))) { const k = N(m[1]), ids = await pick(bf().filter((c) => fits(c, 'creature named ~')), k, k, `sacrifice ${m[1]}`, 'sacrifice'); if (!ids) return false; for (const i of ids) sacrifice(i); return true; }
  // tapping and untapping
  if ((m = t.match(/^tap (\w+) (other )?untapped (.+?) you control$/)) || (m = t.match(/^tap (\w+) (other )?untapped (.+)$/))) { const k = N(m[1]), ids = await pick(bf().filter((c) => !c.tapped && (c.iid !== src.iid || !(m[2] || m[1] === 'another')) && fits(c, m[3])), k, k, `tap ${m[1]} ${m[3]}`, 'tapCost'); if (!ids) return false; for (const i of ids) tapPerm(card(i)); return true; }
  if ((m = t.match(/^untap (an?|\w+) tapped (.+?) you control$/))) { const k = N(m[1]), ids = await pick(bf().filter((c) => c.tapped && fits(c, m[2])), k, k, `untap ${m[1]} ${m[2]}`, 'untap'); if (!ids) return false; for (const i of ids) card(i).tapped = false; queueEvent({ type: 'untapped', ids, pid }); return true; }
  if ((m = t.match(/^tap any number of untapped creatures you control other than ~ with total power (\d+) or greater$/))) { const pool = bf().filter((c) => isCreature(c) && !c.tapped && c.iid !== src.iid); if (pool.reduce((a, c) => a + Math.max(0, power(c)), 0) < +m[1]) return false; let ids = await pick(pool, 1, 99, `tap creatures with total power ${m[1]} or more`, 'tapCost') || []; if (ids.reduce((a, i) => a + power(card(i)), 0) < +m[1]) { ids = []; let a = 0; for (const c of pool.sort((q, r) => power(r) - power(q))) { if (a >= +m[1]) break; ids.push(c.iid); a += power(c); } } for (const i of ids) tapPerm(card(i)); return true; }
  if (/^unattach ~$/.test(t)) { if (!src.attachedTo) return false; const h = card(src.attachedTo); if (h && h.auraBuffs) delete h.auraBuffs[src.iid]; src.attachedTo = null; s.bfv = (s.bfv || 0) + 1; return true; }
  if ((m = t.match(/^return (an?|\w+) (tapped |unblocked attacking )?(.+?) you control to (?:its|their) owner's hand$/)) && m[2]) { const ids = await pick(bf().filter((c) => fits(c, m[3]) && (/tapped/.test(m[2]) ? c.tapped : c.attacking && !((s.combat || {}).blocks || {})[c.iid])), 1, 1, `return a ${m[2]}${m[3]}`, 'bounce'); if (!ids) return false; move(ids[0], 'hand'); return true; }
  if (/^exile a face-down permanent you control face up$/.test(t)) { const ids = await pick(bf().filter((c) => c.faceDown), 1, 1, 'exile a face-down permanent', 'exile'); if (!ids) return false; card(ids[0]).faceDown = false; move(ids[0], 'exile'); note({ chosen: ids[0] }); return true; }
  if ((m = t.match(/^exile one or more other artifacts you control with total mana value x$/))) { const pool = bf().filter((c) => c.iid !== src.iid && isType(c, 'Artifact')); const ids = await pick(pool, 1, 99, 'exile one or more artifacts (X is their total mana value)', 'exile'); if (!ids) return false; const k = ids.reduce((a, i) => a + (card(i).token ? 0 : DB[card(i).def].cmc || 0), 0); for (const i of ids) move(i, 'exile'); note({ x: k }); return k; }
  if (/^exile two cards from your graveyard and ~$/.test(t)) { const ids = await pick(cardsIn(pid, 'graveyard'), 2, 2, 'exile two cards from your graveyard', 'exile'); if (!ids) return false; for (const i of ids) move(i, 'exile'); move(src.iid, 'exile'); return true; }
  if (/^exile ~ and artifacts you control named eye of vecna and hand of vecna$/.test(t)) { const l = ['Eye of Vecna', 'Hand of Vecna'].map((q) => bf().find((c) => cardName(c) === q)); if (l.some((c) => !c)) return false; for (const c of [src, ...l]) move(c.iid, 'exile'); return true; }
  // graveyard, hand and library
  const gy = () => cardsIn(pid, 'graveyard').filter((c) => c.iid !== src.iid);
  if ((m = t.match(/^exile the top (creature )?card of your graveyard$/))) { const l = cardsIn(pid, 'graveyard'), c = m[1] ? l.filter((y) => /Creature/.test(DB[y.def].typeLine || '')).pop() : l[l.length - 1]; if (!c) return false; move(c.iid, 'exile'); note({ chosen: c.iid }); return true; }
  if ((m = t.match(/^exile the top (?:(\w+) )?cards? of your library$/))) { const k = N(m[1]) || 1, ids = libTop(pid, k).slice(); if (ids.length < k) return false; for (const i of ids) move(i, 'exile'); note({ chosen: ids[0] }); return true; }
  if ((m = t.match(/^exile cards from your graveyard equal to the number of opponents you have$/))) { const k = opponents(pid).filter(inGame).length, ids = await pick(gy(), k, k, `exile ${k} cards from your graveyard`, 'exile'); if (!ids) return false; for (const i of ids) move(i, 'exile'); return true; }
  if ((m = t.match(/^exile (?:any number of|one or more) (.*?)cards from your graveyard(?: with (?:total mana value (\d+) or greater|(\w+) or more black mana symbols among their mana costs))?$/))) {
    const pool = gy().filter((c) => (/historic/.test(m[1]) ? /Artifact|Legendary|Saga/.test(DB[c.def].typeLine || '') : fits(c, `${m[1]}card`)));
    const val = (c) => (m[2] ? DB[c.def].cmc || 0 : (((DB[c.def].faces[0].manaCost || '').match(/\{[^}]*B[^}]*\}/g)) || []).length), need = +m[2] || N(m[3]) || 0;
    if (need && pool.reduce((a, c) => a + val(c), 0) < need) return false;
    let ids = await pick(pool, /one or more/.test(t) || need ? 1 : 0, 99, 'exile cards from your graveyard', 'exile');
    if (!ids) return false;
    if (need && ids.reduce((a, i) => a + val(card(i)), 0) < need) { ids = []; let a = 0; for (const c of pool.sort((q, r) => val(r) - val(q))) { if (a >= need) break; ids.push(c.iid); a += val(c); } }
    for (const i of ids) move(i, 'exile'); note({ count: ids.length, x: ids.length }); return ids.length;
  }
  if ((m = t.match(/^exile (an?|another|two) (.+?) cards? from (your graveyard|a graveyard|a single graveyard)$/)) || (m = t.match(/^exile (an?|another) (.+?) card with mana value (x) from your graveyard$/))) {
    const k = N(m[1]), own = m[3] === 'your graveyard' || m[3] === 'x';
    let pool = (own ? gy() : seats().flatMap((o) => cardsIn(o, 'graveyard'))).filter((c) => fits(c, m[2]) && (m[3] !== 'x' || !x || (DB[c.def].cmc || 0) === x));
    if (/single/.test(m[3])) { const o = seats().find((q) => pool.filter((c) => c.owner === q).length >= k); pool = pool.filter((c) => c.owner === o); }
    const ids = await pick(pool, k, k, `exile ${m[1]} ${m[2]} card`, 'exile'); if (!ids) return false;
    for (const i of ids) move(i, 'exile'); note({ chosen: ids[0], x: DB[card(ids[0]).def].cmc || 0 }); return m[3] === 'x' ? DB[card(ids[0]).def].cmc || 0 : true;
  }
  if ((m = t.match(/^exile ~ and two other cards named ~ from your graveyard$/))) { const l = gy().filter((c) => DB[c.def].name === DB[src.def].name).slice(0, 2); if (l.length < 2) return false; for (const c of l) move(c.iid, 'exile'); move(src.iid, 'exile'); return true; }
  if ((m = t.match(/^put (a|a creature|\w+) cards? (exiled with ~|an opponent owns from exile) into (?:its owner's|that player's) graveyard$/))) { const pool = Object.values(s.cards).filter((c) => c.zone === 'exile' && (/creature/.test(m[1]) ? /Creature/.test(DB[c.def].typeLine || '') : true) && (/with/.test(m[2]) ? [c.exiledWith, c.exiledBy, (c.exiledWithSrc || {}).iid, c.exiledLinked].includes(src.iid) : opponents(pid).includes(c.owner))); const ids = await pick(pool, 1, 1, 'put an exiled card into its owner\'s graveyard', 'cost'); if (!ids) return false; move(ids[0], 'graveyard'); note({ chosen: ids[0] }); return true; }
  const hand = () => cardsIn(pid, 'hand').filter((c) => c.iid !== src.iid);
  if ((m = t.match(/^discard (?:a|another) (.*?)card(?: named ~)?(?: with (mana value x|the same name as a legendary permanent you control))?$/)) && (m[1] || m[2] || /named/.test(t))) {
    const nms = bf().filter((c) => /Legendary/.test(typeLine(c))).map(cardName);
    const ids = await pick(hand().filter((c) => (/named ~/.test(t) ? DB[c.def].name === DB[src.def].name : fits(c, `${m[1]}card`)) && (!m[2] || (/x$/.test(m[2]) ? !x || (DB[c.def].cmc || 0) === x : nms.includes(DB[c.def].name)))), 1, 1, `discard a ${m[1]}card`, 'discard');
    if (!ids) return false; discardCard(ids[0]); note({ chosen: ids[0], x: DB[card(ids[0]).def].cmc || 0 }); return m[2] && /x$/.test(m[2]) ? DB[card(ids[0]).def].cmc || 0 : true;
  }
  if ((m = t.match(/^discard (two|three) (nonland )?cards with (the same name|different names)$/))) { const k = N(m[1]), l = hand().filter((c) => !m[2] || !/Land/.test(DB[c.def].typeLine || '')), nm1 = (c) => DB[c.def].name; let set; if (/same/.test(m[3])) { const n0 = l.map(nm1).find((q, i, a) => a.filter((z) => z === q).length >= k); set = n0 ? l.filter((c) => nm1(c) === n0).slice(0, k) : []; } else { set = l.filter((c, i) => l.findIndex((z) => nm1(z) === nm1(c)) === i).sort((a, b) => worth(a) - worth(b)).slice(0, k); } if (set.length < k) return false; for (const c of set) discardCard(c.iid); return true; }
  if (/^discard the last card you drew this turn$/.test(t)) { const c = hand().filter((y) => y.drawnTurn === s.turn).pop(); if (!c) return false; discardCard(c.iid); return true; }
  if (/^exile a card from your hand$/.test(t)) { const ids = await pick(hand(), 1, 1, 'exile a card from your hand', 'exile'); if (!ids) return false; move(ids[0], 'exile'); note({ chosen: ids[0] }); return true; }
  if ((m = t.match(/^reveal x (white|blue|black|red|green) cards from your hand$/))) { const ids = await pick(hand().filter((c) => fits(c, `${m[1]} card`)), 0, 99, `reveal any number of ${m[1]} cards (X)`, 'reveal'); if (!ids) return false; if (ids.length) log(pid, `${nameTag(src)}: reveals ${tag(ids)}.`); note({ x: ids.length }); return ids.length; }
  if (/^reveal two cards from your hand that share a color$/.test(t)) { const l = hand(); for (const a of l) for (const b of l) if (a.iid < b.iid && (DB[a.def].colors || []).some((k) => (DB[b.def].colors || []).includes(k))) { log(pid, `${nameTag(src)}: reveals ${nameTag(a)} and ${nameTag(b)}.`); return true; } return false; }
  if (/^reveal the creature type you chose$/.test(t)) { log(pid, `${nameTag(src)}: the chosen type was ${src.chosenType || 'nothing'}.`); return true; }
  if ((m = t.match(/^choose ([a-z ]+(?:, [a-z ]+)*,? or [a-z ]+)$/))) { const l = m[1].split(/, (?:or )?| or /).filter(Boolean); const i = await ch.choose({ prompt: `${nm}: choose`, options: l.map((q) => ({ label: q })), aiPick: () => 0 }); src.chosenKw = l[Math.max(0, i)]; return true; }
  if (/^exile an instant or sorcery spell you control$|^exile a spell you control$/.test(t)) { const st = s.stack && card(s.stack.iid); if (!st || (st.controller || st.owner) !== pid || (/instant/.test(t) && !/Instant|Sorcery/.test(DB[st.def].typeLine || ''))) return false; s.stack.countered = true; note({ chosen: st.iid, x: DB[st.def].cmc || 0 }); return true; }
  // life and mana
  const loseLife = (k) => { if (s.players[pid].life < k) return false; if (k) changeLife(pid, -k, false); return true; };
  if (/^pay x life$/.test(t)) { const k = x || 0; return loseLife(k) ? k : false; }
  if (/^pay half your life,? rounded up$/.test(t)) return loseLife(Math.ceil(s.players[pid].life / 2));
  if ((m = t.match(/^pay (\d+) life or \{(\d+)\}$/))) return (await T.payMana(pid, `{${m[2]}}`, nm)) ? true : loseLife(+m[1]);
  if ((m = t.match(/^pay (\d+) life for each ([a-z]+) counter on ~$/))) return loseLife(+m[1] * ((src.counters || {})[m[2]] || 0));
  if (/^pay enchanted creature's mana cost$/.test(t)) { const h = card(src.attachedTo), k = h && DB[h.def].faces[0].manaCost; return !h ? false : !k ? true : !!(await T.payMana(pid, k, nm)); }
  if (/^put ~ on the bottom of its owner's library$/.test(t)) { move(src.iid, 'library', { to: 'bottom' }); return true; }
  return undefined;
}
