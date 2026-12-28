// Triggered abilities. Game code queues events (state.queueEvent / fire); settle() finds every
// permanent whose rules text (or keyword) triggers on each event and resolves it.
import { DB } from './data.js';
import {
  abilitiesGone, isCreature, sculptors, SECTORS, SECTOR_SIGN, isLand, isType, oracle, face, hasKw, kwNum, power, toughness, cardValue, hasSubtype, payCost, typeLine, basePT,
} from './rules.js';
import {
  G, card, ghost, cardsIn, zoneOf, log, nameTag, eventQueue, queueEvent, stateBased, cardName, move, toBattlefield, addCounters, changeLife,
  createToken, genericTokenDef, sacrifice, opp, libTop, esc,
  withReadCache, payLife, discard as discardCard, draw as drawCards, ringLevel, enterCounterBonus,
} from './state.js';
import { tapPerm } from './state.js';
import { emblemObjects, tempTriggerObjects } from './statics.js';
import {
  resolveEffects, stripName, knownEffect, bindTriggerHooks, addMana, Cancelled, attachTo, matchesFilter, spellText, pumpEOT, subtypeWords, evalCond, activatedAbilities,
} from './effects.js';
import { kwList } from './statics.js';
import { runAsEnters, asName } from './asenters.js';
import { extraTriggers } from './twice.js';
import { grammarTriggers } from './triggergrammar.js';
// Intervening "if" (rule 603.4): "At the beginning of your end step, if you gained life this turn, …" doesn't trigger at all
// when the condition is false (it's checked again when it resolves)
function interveningIfFails(hit, ev) {
  const m = String(hit.trig.text || '').match(/^if ([^,]+?), /i);
  if (!m || /^(?:you do|you don't|you did|they do|they don't|that player does|that player doesn't|it does|you can't)$/i.test(m[1]) || /\bx\b/i.test(m[1])) return false;
  try {
    const src = hit.src;
    return evalCond(m[1], { me: hit.controller || src.controller, src, thatPlayer: hit.thatPlayer, it: hit.it || null, event: ev, kicked: src.kicked, bargained: src.bargained, did: [], unknown: [] }) === false;
  } catch (e) {
    return false;
  }
}
import { damagePlayer, damagePermanent } from './effects.js';
import { OLD_SETS } from './oldsets.js';
import { manaAbility, colorsOf, grantsOf, helpers } from './rules.js';
import { countPhrase } from './statics.js';
import { venture, takeInitiative } from './dungeon.js';
import { seats, opponents, isAI, isPlayer, multiplayer, livingSeats, inGame } from './state.js';
import { isGoaded, noteBend, noteExert } from './state.js';
import { seatName, shuffle } from './state.js';
import { triggerHushed } from './bans.js';
const onceKey0 = (c, k) => { const key = `${G.s.turn}:${G.s.step}:${G.s.evBatch || 0}`; c.batchKeys = c.batchKeys || {}; if (c.batchKeys[k] === key) return false; c.batchKeys[k] = key; return true; };
const tlOf = (def, face) => (DB[def] ? (DB[def].faces[face || 0] || DB[def].faces[0]).typeLine || '' : '');

// Filled in by ui.js: choosers for both players, a yes/no prompt, render, and casting hooks.
// The player an attacking creature is attacking (or who controls the planeswalker/battle it attacks).
// In 1v1 that's always the opponent.
function attackedPlayer(c) {
  if (!multiplayer()) return opp(c.controller);
  const t = G.s.combat && G.s.combat.targets && G.s.combat.targets[c.iid];
  if (t && isPlayer(t)) return t;
  const tc = t && card(t);
  return tc ? tc.protector || tc.controller : opp(c.controller);
}

export const T = {
  choosers: null,
  confirm: async () => true,
  render: () => {},
  castFree: null, // (pid, iid, opts) => Promise
  payMana: null, // (pid, cost, label) => Promise<boolean>
};
bindTriggerHooks(T);

export const fire = (ev) => queueEvent(ev);
function mvLimit(line) {
  const r = line.match(/spell with mana value from (\d+) to (\d+)/i);
  if (r) return { mvMin: +r[1], mvMax: +r[2] };
  const m = line.match(/spell with mana value (\d+) or (greater|more|less|fewer)/i);
  if (!m) return {};
  return /greater|more/i.test(m[2]) ? { mvMin: +m[1] } : { mvMax: +m[1] };
}

const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };

// ------------------------------------------------------------ parsing printed triggers
export function triggersOf(c, defOverride) {
  const d = DB[defOverride || c.def];
  if (!d) return [];
  const inst = defOverride ? { ...c, def: d.id } : c;
  const raw = oracle(inst) || (d.faces[c.face || 0] || d.faces[0]).oracle || '';
  const speed = G.s && c.controller ? G.s.players[c.controller].speed : 0;
  // the whole text → parse pipeline only depends on the text, which card it is (the name becomes ~), the zone kind,
  // harnessed and max speed: remember it per text (hundreds of identical tokens share one entry)
  const sub = cardName(inst) + '|' + (inst.nameOverride || '') + '|' + (c.zone === 'command' ? 1 : 0) + (c.harnessed ? 1 : 0) + (speed >= 4 ? 1 : 0);
  let byText = trigTextCache.get(raw);
  if (!byText) { if (trigTextCache.size > 5000) trigTextCache.clear(); trigTextCache.set(raw, (byText = new Map())); }
  let parsed = byText.get(sub);
  if (!parsed) { parsed = triggersFromText(raw, inst, c, speed); byText.set(sub, parsed); }
  const kw = keywordTriggers(c);
  return kw.length ? parsed.concat(kw) : parsed.slice();
}
const trigTextCache = new Map();
function triggersFromText(raw, inst, c, speed) {
  let text = stripName(raw, inst);
  // Evendo Brushrazer: the cards it exiles are playable on your turn once you've sacrificed a nontoken permanent
  if (/During your turn, as long as you've sacrificed a nontoken permanent this turn, you may play cards exiled with ~\./.test(text)) text = text.replace(/(Whenever you sacrifice a nontoken permanent, exile the top card of your library)\./, '$1. You may play cards exiled this way during your turn if you sacrificed a nontoken permanent this turn.');
  if (c.zone === 'command') text = text.split('\n').filter((l) => /^Eminence — /.test(l)).join('\n');
  text = text.replace(/(^|\n)Eminence — /g, '$1').replace(/, if ~ is in the command zone or on the battlefield,/gi, ',').replace(/(^|\n)As long as ~ is in the command zone or on the battlefield, /gi, '$1');
  // Infinity Stones: "∞ — …" abilities only work once the Stone is harnessed
  text = text.split('\n').filter((l) => !/^∞ — /.test(l) || c.harnessed).map((l) => l.replace(/^∞ — /, '')).join('\n');
  text = text.replace(/\bthis Siege\b/g, '~'); // Invasion of Ikoria: "When this Siege enters"
  text = text.replace(/\([^)]*\)/g, '').replace(/\n(?=•)/g, ' ¶');
  const pkey = text + '|' + (speed >= 4 ? 1 : 0);
  let parsed = trigParseCache.get(pkey);
  if (!parsed) {
    parsed = parseTriggerText(text, speed);
    if (trigParseCache.size > 5000) trigParseCache.clear();
    trigParseCache.set(pkey, parsed);
  }
  return parsed;
}
// helpers for the predicate triggers ('p:<event>')
const P = {
  tl: (ev) => { const d = DB[ev.def || (card(ev.iid) || {}).def]; return d ? ((d.faces[ev.face || 0] || d.faces[0]).typeLine || d.typeLine || '') : ''; },
  ntypes: (tl) => (tl.split('—')[0].match(/\b(?:Artifact|Creature|Enchantment|Instant|Sorcery|Land|Planeswalker|Battle|Kindred|Tribal)\b/g) || []).length,
  num: (w) => ({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 })[String(w).toLowerCase()] || +w || 0,
  defP: (ev) => { const t = ((G.s.combat || {}).targets || {})[ev.iid] || ev.defender; if (!t) return null; if (G.s.players[t]) return t; const x = card(t); return x ? x.controller : null; },
  defenders: (ev) => {
    const out = new Set();
    for (const a of (G.s.combat || {}).attackers || []) { const ac = card(a); if (!ac || ac.controller !== ev.controller) continue; const d = P.defP({ iid: a, defender: ev.defender }); if (d) out.add(d); }
    if (!out.size && ev.defender) { const d = G.s.players[ev.defender] ? ev.defender : (card(ev.defender) || {}).controller; if (d) out.add(d); }
    return [...out];
  },
  attachedTo: (iid) => Object.values(G.s.cards).filter((a) => a.attachedTo === iid && a.zone === 'battlefield'),
  wasModified: (ev) => Object.values(ev.counters || {}).some((v) => v > 0) || (ev.attached || []).some((a) => card(a) && card(a).controller === ev.controller && /Equipment|Aura/.test(typeLine(card(a)))),
  joinAttack: (iid, d) => { const t = card(iid); const cb = G.s.combat; if (!t) return; t.tapped = true; if (!cb) return; t.attacking = true; cb.attackers = [...(cb.attackers || []), iid]; cb.targets = { ...(cb.targets || {}), [iid]: d }; },
};
const trigParseCache = new Map();
// A trigger limited to a turn ("Whenever another creature dies during your turn, …") that no rule reads with those words in it:
// read it without them and keep the limit (turnClause / turnOk).
const readByParts = (line) => grammarTriggers(line, (event, effect, extra) => mkTrig(line, event, effect, extra));
function parseTriggerText(text, speed) {
  const out = parseTriggerLines(text, speed);
  for (const line of text.split('\n').map((l) => l.trim())) {
    // Voice of Resurgence: "Whenever an opponent casts a spell during your turn and when ~ dies, …"
    const two = line.match(/^Whenever [^,]* during (?:your|an opponent's|each opponent's) turn and (when ~ dies), (.+)$/i);
    if (two) { out.push(...parseTriggerLines(`W${two[1].slice(1)}, ${two[2]}`, speed)); continue; }
    if (!/^(?:[^"]{1,42} — )?(?:When|Whenever|At the beginning) /.test(line) || parseTriggerLines(line, speed).length) continue;
    // no rule for the whole sentence: read it by its parts (triggergrammar.js)
    const byParts = readByParts(line);
    if (byParts.length) { out.push(...byParts); continue; }
    const lim = turnClause(line, '');
    if (!lim.turnOf) continue;
    const bare = line.replace(/^([^,]*?) during (?:your turn|each of your turns|an opponent's turn|each opponent's turn|their turn|each of their turns)\b/i, '$1');
    const both = bare.match(/^Whenever you gain or lose life, (.+)$/i); // Moonstone Harbinger, Wax-Wane Witness
    const lines = both ? [`Whenever you gain life, ${both[1]}`, `Whenever you lose life, ${both[1]}`] : [bare];
    for (const l of lines) { const ts = parseTriggerLines(l, speed); for (const t of ts.length ? ts : readByParts(l)) out.push({ ...t, raw: line, ...lim }); }
  }
  return out;
}
// one parsed trigger: { event, text, … }
function mkTrig(line, event, effect, extra = {}) {
  let t = extra.fn ? '' : effect.trim().replace(/ ¶•/g, '\n•');
  // Adaptive Training Post: "if this artifact has fewer than three charge counters on it, put a charge counter on it" — "it" is the artifact
  t = t.replace(/^(if (?:this [a-z]+|~) has [^,]*counters? on it, put [^.]*?counters? on) it\b/i, '$1 ~');
  const oncePerTurn = /This ability triggers only once each turn\.?|Do this only once each turn\.?/i.test(t);
  t = t.replace(/\s*(?:This ability triggers|Do this) only once each turn\.?/i, '');
  // Bloodghast, Darklight Phoenix, Interceptor: abilities that work while the card is in its owner's graveyard
  const fromGy = !extra.self && !extra.attachedTo && /\b(?:return|put|exile) (?:~|this card) from your graveyard\b|\bif (?:~|this card) is in your graveyard\b/i.test(t) && !/return it to the battlefield tapped and attacking/i.test(t);
  return { event, text: t, optional: /^you may\b/i.test(t), raw: line, oncePerTurn, ...(/Do this only once each turn/i.test(effect) ? { doOnce: true } : {}), ...(fromGy ? { fromGy } : {}), ...turnClause(line, event), ...extra };
}
// one-off trigger wordings, by card
const tlFace = (def, f = 0) => { const d = DB[def] || {}; return ((d.faces || [])[f] || d).typeLine || d.typeLine || ''; };
const instSorc = (def) => /Instant|Sorcery/.test(tlFace(def));
function overnightLine(line, add) {
  let q;
  const mineOr = (re, fn) => { q = line.match(re); if (!q) return false; fn(q); return true; };
  // Bill Potts: copied as the spell resolves (cast.js)
  if (/^Whenever you cast an instant or sorcery spell that targets only ~ or activate an ability that targets only ~, copy that spell or ability\./i.test(line)) { add('inCast', ''); return true; }
  // Ertha Jo, Frontier Mentor: copied while the ability is on the stack (cast.js activationCopies)
  if (/^Whenever you activate an ability that targets a creature or player, copy that ability\./i.test(line)) { add('inCast', ''); return true; }
  return mineOr(/^Whenever you copy an? (instant or sorcery|instant|sorcery) spell, (.+)$/i, () => add('p:copySpell', q[2], { pred: (c, ev) => { const t = card(ev.iid); return ev.controller === c.controller && !!t && new RegExp(q[1].replace(' or ', '|'), 'i').test(tlFace(t.def, t.castFace || 0)) && { it: { iid: ev.iid } }; } }))
    // Pyromancer Ascension and co.: "while this enchantment has two or more quest counters on it"
    || mineOr(/^Whenever you cast an instant or sorcery spell while ~ has (one|two|three|four|five|\d+) or more ([a-z]+) counters on it, (.+)$/i, () => add('p:cast', q[3], { pred: (c, ev) => ev.controller === c.controller && instSorc(ev.def) && ((c.counters || {})[q[2].toLowerCase()] || 0) >= ({ one: 1, two: 2, three: 3, four: 4, five: 5 }[q[1].toLowerCase()] || +q[1]) && { it: { iid: ev.iid } } }))
    // The Temporal Anchor
    || mineOr(/^Whenever you choose to put one or more cards on the bottom of your library while scrying, (.+)$/i, () => add('p:scry', q[1], { pred: (c, ev) => ev.pid === c.controller && ev.toBottom > 0 && { amount: ev.toBottom, x: ev.toBottom } }))
    // Tombstone Stairwell
    || mineOr(/^At the beginning of each upkeep, if ~ is on the battlefield, (.+)$/i, () => add('upkeep', q[1], { whose: 'each' }))
    || mineOr(/^At the beginning of each end step and when ~ leaves the battlefield, (.+?)(?: They can't be regenerated\.)?$/i, () => { add('endStep', q[1], { whose: 'each' }); add('leaves', q[1], { self: true }); })
    // Prowl, Stoic Strategist: cards exiled with it
    || mineOr(/^Whenever a player plays a card exiled with ~, (.+)$/i, () => { const by = (c, ev) => { const t = card(ev.iid); return !!t && [t.playedFromSrc, t.exiledWithSrc, t.exiledWith, t.exiledBy].includes(c.iid) && { it: { iid: ev.iid }, thatPlayer: ev.controller }; }; add('p:cast', q[1], { pred: by }); add('p:landfall', q[1], { pred: by }); })
    // Spellweaver Helix
    || mineOr(/^Whenever a player casts a card, if it has the same name as one of the cards exiled with ~, (.+)$/i, () => add('p:cast', q[1], { pred: (c, ev) => { const nm = (DB[ev.def] || {}).name; const ex = Object.values(G.s.cards).filter((x) => x.zone === 'exile' && [x.exiledWithSrc, x.exiledWith, x.imprintedBy].includes(c.iid)); return ex.some((x) => DB[x.def].name === nm) && { it: { iid: ev.iid }, thatPlayer: ev.controller }; } }))
    // Eye of the Storm
    || mineOr(/^Whenever a player casts an instant or sorcery card, (.+)$/i, () => add('p:cast', q[1], { pred: (c, ev) => { const t = card(ev.iid); return instSorc(ev.def) && !!t && !t.copyCard && { it: { iid: ev.iid }, thatPlayer: ev.controller }; } }))
    // Firesong and Sunspeaker
    || mineOr(/^Whenever an? (white|blue|black|red|green) instant or sorcery spell causes you to gain life, (.+)$/i, () => add('p:lifeGained', q[2], { pred: (c, ev) => { const t = ev.src && card(ev.src); return ev.pid === c.controller && !!t && instSorc(t.def) && ((DB[t.def] || {}).colors || []).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[q[1].toLowerCase()]) && { amount: ev.amount }; } }))
    // Risky Move: its own control change brings the flip
    || mineOr(/^At the beginning of each player's upkeep, that player gains control of ~\.$/i, () => add('upkeep', 'that player gains control of ~.', { whose: 'each' }))
    || mineOr(/^When(?:ever)? you gain control of ~ from another player, (.+)$/i, () => add('p:controlLost', q[1], { pred: (c, ev) => ev.iid === c.iid && ev.to === c.controller }))
    // Cheering Crowd
    || mineOr(/^At the beginning of each player's first main phase, (.+)$/i, () => add('p:mainPhase', q[1], { pred: (c, ev) => ({ thatPlayer: ev.active }) }))
    // Thought Lash: handled where the cumulative upkeep isn't paid (game.js)
    || mineOr(/^When a player doesn't pay ~'s cumulative upkeep, /i, () => add('inCast', ''))
    // cards put into a library: Wan Shi Tong, Dutiful Knowledge Seeker
    || mineOr(/^Whenever one or more cards are put into (a|your) library from anywhere, (.+)$/i, () => add('p:toLibrary', q[2], { pred: (c, ev) => (q[1] === 'a' || ev.owner === c.controller) && onceKey0(c, 'tolib') }))
    // Risona
    || mineOr(/^Whenever combat damage is dealt to you, (.+)$/i, () => add('p:dealsDamage', q[1], { pred: (c, ev) => !!ev.combat && ev.player === c.controller && onceKey0(c, 'cd2me') && { amount: ev.amount } }))
    // Kaya, Spirits' Justice
    || mineOr(/^Whenever one or more creatures you control and\/or creature cards in your graveyard are put into exile, (.+)$/i, () => add('p:exiledBatch', q[1], { pred: (c, ev) => { const its = (ev.items || []).filter((x) => /Creature/.test(tlFace(x.def || (card(x.iid) || {}).def)) && ((x.from === 'battlefield' && (x.controller || x.ctl) === c.controller) || (x.from === 'graveyard' && x.owner === c.controller))); return its.length > 0 && { it: { iid: its[0].iid } }; } }))
    || mineOr(/^Whenever a permanent other than ~ is put into a graveyard from the battlefield, (.+)$/i, () => add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'graveyard' && ev.iid !== c.iid }))
    || mineOr(/^Whenever equipped creature mentors a creature, (.+)$/i, () => add('p:mentored', q[1], { pred: (c, ev) => c.attachedTo === ev.by && { it: { iid: ev.iid } } }))
    || mineOr(/^Whenever a Vehicle crewed by ~ this turn attacks, (.+)$/i, () => add('p:attacks', q[1], { pred: (c, ev) => { const v = card(ev.iid); return !!v && !!v.crewedBy && v.crewedBy.turn === G.s.turn && v.crewedBy.ids.includes(c.iid) && { it: { iid: v.iid } }; } }))
    || mineOr(/^Whenever you cast your (second|third|fourth) spell in a turn, (.+)$/i, () => add('p:cast', q[2], { pred: (c, ev) => ev.controller === c.controller && G.s.ts[c.controller].spells === { second: 2, third: 3, fourth: 4 }[q[1].toLowerCase()] && { it: { iid: ev.iid } } }))
    || mineOr(/^When the creature put onto the battlefield with ~ dies, (.+)$/i, () => add('p:dies', q[1], { pred: (c, ev) => { const t = card(ev.iid); return ((t && t.putBy === c.iid) || ev.putBy === c.iid) && { it: { iid: ev.iid } }; } }))
    || mineOr(/^When ~ leaves the battlefield, exile the creature put onto the battlefield with ~\.$/i, () => add('leaves', 'exile the creature put onto the battlefield with ~.', { self: true }))
    || mineOr(/^When ~ is put into exile from the battlefield, (.+)$/i, () => add('p:leaves', q[1], { selfGone: true, pred: (c, ev) => ev.iid === c.iid && ev.to === 'exile' }))
    || mineOr(/^Whenever an opponent attacks with one or more creatures, if ~ is tapped, (.+)$/i, () => add('p:youAttack', q[1], { pred: (c, ev) => ev.controller !== c.controller && c.tapped && { thatPlayer: ev.controller } }))
    || mineOr(/^When ~ leaves the battlefield, exile the token\.$/i, () => add('leaves', 'exile the token created with ~.', { self: true }))
    || mineOr(/^When the token leaves the battlefield, sacrifice ~\.$/i, () => add('p:leaves', 'sacrifice ~.', { pred: (c, ev) => { const t = card(ev.iid); return ((t && t.madeBy === c.iid) || (c.madeTokens || []).includes(ev.iid)); } }))
    || mineOr(/^Whenever three or more creatures you control with flying attack, (.+)$/i, () => add('p:youAttack', q[1], { pred: (c, ev) => ev.controller === c.controller && ((G.s.combat || {}).attackers || []).filter((i) => card(i) && hasKw(card(i), 'flying')).length >= 3 }))
    || mineOr(/^When ~ enters attached to a creature, each other nontoken creature you control becomes a copy of that creature\.$/i, () => add('enters', 'each other nontoken creature you control becomes a copy of enchanted creature.', { self: true }))
    || mineOr(/^Whenever you attack with at least two creatures that have first strike, double strike, vigilance, and\/or haste, (.+)$/i, () => add('p:youAttack', q[1], { pred: (c, ev) => ev.controller === c.controller && ((G.s.combat || {}).attackers || []).filter((i) => card(i) && ['first strike', 'double strike', 'vigilance', 'haste'].some((k) => hasKw(card(i), k))).length >= 2 }))
    || mineOr(/^When no creatures are on the battlefield, (.+)$/i, () => add('p:leaves', q[1], { pred: (c, ev) => ev.iid !== c.iid && !seats().some((p) => cardsIn(p, 'battlefield').some(isCreature)) }))
    || mineOr(/^When ~ is put into your hand from your graveyard, (.+)$/i, () => add('p:gyToHand', q[1], { own: true, selfGone: true, pred: (c, ev) => ev.iid === c.iid }))
    || mineOr(/^When(?:ever)? you remove the last ([a-z]+) counter from ~, (.+)$/i, () => add('p:counterRemoved', q[2], { pred: (c, ev) => ev.iid === c.iid && ev.kind === q[1].toLowerCase() && !((c.counters || {})[ev.kind] > 0) }))
    || mineOr(/^Whenever you pay ~'s cumulative upkeep, (.+)$/i, () => add('p:cumPaid', q[1], { pred: (c, ev) => ev.iid === c.iid && { x: ev.x, amount: ev.x } }))
    || mineOr(/^Whenever a permanent you control transforms or a permanent you control enters transformed, (.+)$/i, () => { add('p:transformed', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller; } }); add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && (t.face || 0) > 0 && /transform/.test(DB[t.def].layout || ''); } }); })
    || mineOr(/^At the beginning of your upkeep, put an? ([a-z]+) counter on each creature with an? \1 counter on it\.$/i, () => add('upkeep', `put a ${q[1]} counter on each creature with a ${q[1]} counter on it.`, { whose: 'your' }))
    || mineOr(/^Whenever a creature has (four|three|five|\d+) or more ([a-z]+) counters on it, (.+)$/i, () => add('p:counterPut', q[3], { pred: (c, ev) => { const t = card(ev.iid); return !!t && isCreature(t) && ((t.counters || {})[q[2].toLowerCase()] || 0) >= ({ three: 3, four: 4, five: 5 }[q[1].toLowerCase()] || +q[1]) && { it: { iid: t.iid } }; } }))
    || mineOr(/^Whenever a spell or ability you control causes one or more cards to be exiled from an opponent's library, (.+)$/i, () => add('p:exiledBatch', q[1], { pred: (c, ev) => { const its = (ev.items || []).filter((x) => x.from === 'library' && x.owner !== c.controller); return its.length > 0 && { them_: its.map((x) => x.iid), it: { iid: its[0].iid } }; } }))
    // haunt: the creature's own line fires when it enters and again when the creature it haunts dies
    || mineOr(/^When ~ enters or the creature it haunts dies, (.+)$/i, () => { add('enters', q[1], { self: true }); add('dies', `haunt target creature: ${q[1]}`, { self: true }); })
    || mineOr(/^When the creature ~ haunts dies, (.+)$/i, () => add('dies', `haunt target creature: ${q[1]}`, { self: true }))
    || mineOr(/^Whenever a player attacks with one or more creatures, (.+)$/i, () => add('p:youAttack', q[1], { pred: (c, ev) => ({ thatPlayer: ev.controller }) }))
    || mineOr(/^Whenever a creature you control exploits a non-([A-Z][a-z]+) creature, (.+)$/i, () => add('p:exploited', q[2], { pred: (c, ev) => { const e = card(ev.by || ev.exploiter || ev.iid), x = card(ev.sac || ev.victim || ev.other); return !!e && (e.controller === c.controller || ev.controller === c.controller) && (!x || !new RegExp('\\b' + q[1] + '\\b').test(tlFace(x.def))) && { it: { iid: (x || e).iid } }; } }))
    || mineOr(/^Whenever you discard one or more cards at random, select one or more targets at random, choose one or more modes at random, flip one or more coins, or roll one or more dice, (.+)$/i, () => { const by = (c, ev) => ev.pid === c.controller && onceKey0(c, 'rand'); for (const t of ['dieRolled', 'coinFlipWon', 'coinFlipLost', 'discardRandom']) add('p:' + t, q[1], { pred: by }); })
    || mineOr(/^Whenever an artifact an opponent controls becomes tapped or an opponent activates an artifact's ability without \{T\} in its activation cost, (.+)$/i, () => { add('p:tapped', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && isType(t, 'Artifact') && t.controller !== c.controller; } }); add('p:activated', q[1], { pred: (c, ev) => { const t = card(ev.iid); return ev.controller !== c.controller && !!t && isType(t, 'Artifact') && !t.tapped; } }); })
    || mineOr(/^Whenever all non-Wall creatures you control attack, (.+)$/i, () => add('p:youAttack', q[1], { pred: (c, ev) => ev.controller === c.controller && cardsIn(c.controller, 'battlefield').filter((x) => isCreature(x) && !hasSubtype(x, 'Wall')).every((x) => ((G.s.combat || {}).attackers || []).includes(x.iid)) }))
    || mineOr(/^When the last time counter is removed from ~ while it's exiled, (.+)$/i, () => add('castSelf', q[1], { self: true }))
    || mineOr(/^When ~'s echo cost is paid, (.+)$/i, () => add('p:echoPaid', q[1], { pred: (c, ev) => ev.iid === c.iid }))
    || mineOr(/^Whenever a spell or ability causes its controller to shuffle their library, (.+)$/i, () => add('p:shuffled', q[1], { pred: (c, ev) => ev.pid === (G.s.effectCtl || ev.pid) && { thatPlayer: ev.pid } }))
    || mineOr(/^When the chosen player draws a card with the chosen name, (.+)$/i, () => add('p:draw', q[1], { pred: (c, ev) => { const t = ev.iid && card(ev.iid); return ev.pid === (c.chosenPlayer || ev.pid) && !!t && !!c.chosenName && (DB[t.def] || {}).name === c.chosenName && { thatPlayer: ev.pid }; } }))
    || mineOr(/^Whenever equipped creature becomes blocked by one or more colorless creatures, (.+)$/i, () => add('p:blocked', q[1], { pred: (c, ev) => ev.iid === c.attachedTo && (ev.blockers || []).some((i) => card(i) && !((DB[card(i).def] || {}).colors || []).length) && { it: { iid: ev.iid } } }))
    || mineOr(/^Whenever ~ and another creature attack different players, (.+)$/i, () => add('p:youAttack', q[1], { pred: (c, ev) => { const t = (G.s.combat || {}).targets || {}; return ev.controller === c.controller && !!t[c.iid] && Object.entries(t).some(([i, d]) => i !== c.iid && d !== t[c.iid]); } }))
    || mineOr(/^Whenever a creature you control becomes the target of a backup ability, (.+)$/i, () => add('inCast', ''))
    || mineOr(/^When ~ has no \+1\/\+1 counters on it, sacrifice it\.$/i, () => add('p:counterRemoved', 'sacrifice ~.', { pred: (c, ev) => ev.iid === c.iid && !((c.counters || {})['+1/+1'] > 0) }))
    || mineOr(/^Whenever a creature (becomes blocked by|blocks) a creature with lesser power, (.+)$/i, () => add('p:blocks', q[2], { pred: (c, ev) => { const b = card(ev.iid), a = card(ev.attacker); if (!a || !b) return false; const by = /becomes/i.test(q[1]); return (by ? power(b) < power(a) : power(a) < power(b)) && { it: { iid: by ? b.iid : a.iid } }; } }))
    || mineOr(/^Whenever a permanent other than a basic land enters, (.+)$/i, () => add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && !/\bBasic\b/.test(typeLine(t)) && { it: { iid: t.iid } }; } }))
    || mineOr(/^Whenever an artifact becomes tapped or a player activates an artifact's ability without \{T\} in its activation cost, (.+)$/i, () => { add('p:tapped', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && isType(t, 'Artifact') && { it: { iid: t.iid }, thatPlayer: t.controller }; } }); add('p:activated', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && isType(t, 'Artifact') && !t.tapped && { it: { iid: t.iid }, thatPlayer: t.controller }; } }); })
    || mineOr(/^Whenever another creature becomes the target of an ability of a land you control named ([^,]+), (.+)$/i, () => add('p:becomesTarget', q[2], { pred: (c, ev) => { const s0 = G.s.lastAbility && card(G.s.lastAbility.src.iid); return ev.iid !== c.iid && !!s0 && (DB[s0.def] || {}).name === q[1] && s0.controller === c.controller && { it: { iid: ev.iid } }; } }))
    || mineOr(/^Whenever you discard an? ([A-Z][a-z]+) card or a card with ([a-z]+), (.+)$/, () => add('p:discard', q[3], { pred: (c, ev) => { const t = card(ev.iid); return ev.pid === c.controller && !!t && (new RegExp('\\b' + q[1] + '\\b').test((DB[t.def] || {}).typeLine || '') || new RegExp('(?:^|\\n)' + q[2], 'i').test(DB[t.def].faces[0].oracle || '')); } }))
    || mineOr(/^When(?:ever)? you play a card exiled with ~, (.+)$/i, () => { const by = (c, ev) => { const t = card(ev.iid); return ev.controller === c.controller && !!t && [t.playedFromSrc, t.exiledWithSrc, t.exiledWith, t.exiledBy].includes(c.iid); }; add('p:cast', q[1], { pred: by }); add('p:landfall', q[1], { pred: by }); })
    || mineOr(/^Whenever you activate an (eternalize) or (embalm) ability, (.+)$/i, () => add('p:embalmed', q[3], { pred: (c, ev) => ev.pid === c.controller }))
    || mineOr(/^Whenever enchanted artifact becomes tapped or a player activates an ability of enchanted artifact without \{T\} in its activation cost, (.+)$/i, () => { const hit = (c, ev) => { const t = card(ev.iid); return ev.iid === c.attachedTo && !!t && { it: { iid: t.iid }, thatPlayer: t.controller }; }; add('p:tapped', q[1], { pred: hit }); add('p:activated', q[1], { pred: (c, ev) => (card(ev.iid) && card(ev.iid).tapped ? false : hit(c, ev)) }); })
    || mineOr(/^When an opponent controls a creature with power (\d+) or greater, if ~ is an enchantment, (.+)$/i, () => { const t = (c) => !isCreature(c) && opponents(c.controller).some((o) => cardsIn(o, 'battlefield').some((x) => isCreature(x) && power(x) >= +q[1])); for (const e of ['enters', 'counterPut', 'attacks', 'upkeep']) add('p:' + e, q[2], { pred: (c) => t(c) }); })
    || mineOr(/^When ~ phases out or leaves the battlefield, (.+)$/i, () => { add('p:phasedOut', q[1], { pred: (c, ev) => ev.iid === c.iid }); add('leaves', q[1], { self: true }); })
    || mineOr(/^Whenever ~ and at least one other ([A-Z][a-z]+) attack, (.+)$/, () => add('p:youAttack', q[2], { pred: (c, ev) => { const at = (G.s.combat || {}).attackers || []; return ev.controller === c.controller && at.includes(c.iid) && at.some((i) => i !== c.iid && card(i) && hasSubtype(card(i), q[1])); } }))
    || mineOr(/^When you sacrifice ~ while casting a spell with emerge, (.+)$/i, () => add('p:sacrificed', q[1], { selfGone: true, pred: (c, ev) => ev.iid === c.iid && !!ev.emerge }))
    || mineOr(/^When an opponent plays a nonbasic land, if ~ is an enchantment, (.+)$/i, () => add('p:landfall', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && ev.controller !== c.controller && !/\bBasic\b/.test(typeLine(t)) && !!G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid && !isCreature(c); } }))
    || mineOr(/^Whenever one or more other nontoken permanents with a name originally printed in the (.+?) expansion are on the battlefield, their controllers sacrifice them\.?$/i, () => { const f = (c) => { const k = (OLD_SETS[q[1].toLowerCase()] || new Set()); return seats().flatMap((y) => cardsIn(y, 'battlefield')).some((x) => !x.token && x.iid !== c.iid && k.has(cardName(x))); }; for (const e of ['enters', 'upkeep']) add('p:' + e, `Their controllers sacrifice every ${q[1]} permanent.`, { pred: (c) => f(c) }); })
    || mineOr(/^Whenever you play a land, if ~ is a creature, (it becomes an enchantment)\.?$/i, () => add('p:landfall', q[1], { pred: (c, ev) => ev.controller === c.controller && isCreature(c) && !!G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid }))
    || mineOr(/^Whenever an opponent plays a land, if ~ is an enchantment, (.+)$/i, () => add('p:landfall', q[1], { pred: (c, ev) => ev.controller !== c.controller && !isCreature(c) && !!G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid }))
    || mineOr(/^At the beginning of your upkeep, (put a hunger counter on ~\. then destroy ~ .+)$/i, () => add('upkeep', q[1]))
    || mineOr(/^When you draw a card, (destroy ~)\.?$/i, () => add('p:draw', q[1], { pred: (c, ev) => ev.pid === c.controller }))
    || mineOr(/^Whenever two or more creatures your opponents control attack, ~ can't block this combat\.?$/i, () => add('p:youAttack', "~ can't block this turn.", { pred: (c, ev) => ev.controller !== c.controller && ((G.s.combat || {}).attackers || []).length >= 2 }))
    || mineOr(/^Whenever a creature blocks a (\w+) or (\w+) creature, the blocking creature gets \+(\d+)\/\+(\d+) until end of turn\.?$/i, () => add('p:blocks', `That creature gets +${q[3]}/+${q[4]} until end of turn.`, { pred: (c, ev) => { const b = (G.s.combat || {}).blocks || {}; const cw = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }; return Object.entries(b).some(([a, v]) => v.includes(ev.iid) && card(a) && colorsOf(card(a)).some((x) => x === cw[q[1].toLowerCase()] || x === cw[q[2].toLowerCase()])) && { it: { iid: ev.iid } }; } }))
    || mineOr(/^Whenever ~'s cumulative upkeep is paid, it gets \+1\/\+0 until end of turn for each \{B\} or \{R\} spent this way\.?$/i, () => add('p:cumPaid', '~ gets +X/+0 until end of turn.', { pred: (c, ev) => ev.iid === c.iid && { x: Math.min(ev.x || 0, cardsIn(c.controller, 'battlefield').filter((l) => l.tapped && ((manaAbility({ ...l, tapped: false }) || {}).colors || []).some((k) => k === 'B' || k === 'R')).length) } }))
    || mineOr(/^Whenever you play a card with the same name as one of the exiled cards, (.+)$/i, () => { const same = (c, ev) => { const t = card(ev.iid); return !!t && ev.controller === c.controller && Object.values(G.s.cards).some((x) => x.zone === 'exile' && (x.exiledBy === c.iid || (x.exiledWithSrc && x.exiledWithSrc.iid === c.iid) || x.exiledWithSrc === c.iid) && DB[x.def].name === DB[t.def].name) && { it: { iid: t.iid } }; }; add('p:cast', q[1], { pred: same }); add('p:landfall', q[1], { pred: (c, ev) => !!G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid && same(c, ev) }); })
    // Tyvar the Bellicose, Extraction Integrant, Cursed Wombat: abilities they give to your creatures
    || mineOr(/^Whenever a mana ability of ~ resolves, put a number of \+1\/\+1 counters on it equal to the amount of mana (?:~|this creature) produced\.(?: This ability triggers only once each turn\.?)?$/i, () => add('p:manaTapped', 'put X +1/+1 counters on ~. This ability triggers only once each turn.', { pred: (c, ev) => ev.iid === c.iid && isCreature(c) && { x: ev.amount || 1 } }))
    || mineOr(/^Whenever a creature blocks ~, that creature (gets [+-]\d+\/[+-]\d+ until end of turn)\.?$/i, () => add('p:blocks', `it ${q[1]}.`, { pred: (c, ev) => ev.attacker === c.iid && { it: { iid: ev.iid } } }))
    || mineOr(/^Whenever you open an Attraction, (.+)$/i, () => add('p:openAttraction', q[1], { pred: (c, ev) => ev.pid === c.controller }))
    || mineOr(/^Whenever you claim the prize of an Attraction, (.+)$/i, () => add('p:claimPrize', q[1], { pred: (c, ev) => ev.pid === c.controller }))
    || mineOr(/^Whenever you visit an Attraction, (.+)$/i, () => add('p:visitAttraction', q[1], { pred: (c, ev) => ev.pid === c.controller }))
    || mineOr(/^Whenever you roll to visit your Attractions, if you roll a 6, (.+)$/i, () => add('p:rollVisit', q[1], { pred: (c, ev) => ev.pid === c.owner && ev.result === 6 }))
    || mineOr(/^Whenever you place a sticker, (.+?)\. If it's an art sticker, instead (.+)$/i, () => { add('p:stickered', q[1], { pred: (c, ev) => ev.pid === c.controller && ev.kind !== 'art' }); add('p:stickered', q[2], { pred: (c, ev) => ev.pid === c.controller && ev.kind === 'art' }); })
    || mineOr(/^Whenever you put an? (ability|art|name) sticker on a creature, (.+)$/i, () => add('p:stickered', q[2], { pred: (c, ev) => ev.pid === (c.zone === 'battlefield' ? c.controller : c.owner) && ev.kind === q[1].toLowerCase() && !!card(ev.iid) && isCreature(card(ev.iid)) && { it: { iid: ev.iid } } }))
    || mineOr(/^Whenever you put a sticker on ~, (.+)$/i, () => add('p:stickered', q[1], { pred: (c, ev) => ev.iid === c.iid && ev.pid === c.controller }))
    || mineOr(/^When (?:~|Q) enters, (shuffle your library, then exile cards from the top of your library until you exile a nonland card\. That nonland card gains .+)$/i, () => add('enters', q[1], { self: true }))
    || mineOr(/^Whenever a spell or ability is put onto the stack, if it has a single target, reselect its target at random/i, () => add('inCast', '')) // Grip of Chaos: pickTargets
    || mineOr(/^Whenever a player chooses one or more targets, each player reveals the top card of their library\. /i, () => add('inCast', '')) // Psychic Battle: pickTargets
    || mineOr(/^Whenever you manifest dread, (.+)$/i, () => add('p:manifestDread', q[1], { pred: (c, ev) => ev.pid === c.controller && (ev.other ? { it: { iid: ev.other } } : false) }))
    // Strict Proctor: a tax on the trigger itself, charged as it resolves (settle)
    || mineOr(/^Whenever a permanent entering causes a triggered ability to trigger, counter that ability unless its controller pays \{2\}\.$/i, () => add('inCast', ''));
}
function parseTriggerLines(text, speed) {
  const out = [];
  for (let line of text.split('\n')) {
    line = line.trim();
    // Kozilek's Unsealing: "a creature spell with mana value 4, 5, or 6" -> a range (its commas would split the trigger)
    line = line.replace(/mana value (\d+), (\d+), or (\d+)/, (w, a, b, c) => `mana value from ${a} to ${c}`);
    if (/^Max speed — /i.test(line)) {
      if (speed < 4) continue;
      line = line.replace(/^Max speed — /i, '');
    }
    line = line.replace(/^[A-Z~\d][\p{L}0-9',.!?&\-:/ ~]{1,40} — (?=When|At|Whenever|As )/u, ''); // ability words: "Landfall — …", "Allons-y! — …"
    // "is put into a graveyard from the battlefield" said of a creature is "dies" (Boggart Shenanigans, Nether Traitor)
    line = line.replace(/^Whenever (another (?:[A-Z][\w-]+|creature|nontoken creature)) you control is put into (?:a|your) graveyard from the battlefield, /, 'Whenever $1 you control dies, ')
      .replace(/^Whenever another creature is put into your graveyard from the battlefield, /, 'Whenever another creature you own dies, ');
    if (/^"/.test(line)) continue;
    let m;
    const add = (event, effect, extra = {}) => {
      // "one or more other creatures you control": other than this card
      if (typeof extra.kind === 'string' && /^other /.test(extra.kind)) extra = { ...extra, kind: extra.kind.slice(6), other: true };
      out.push(mkTrig(line, event, effect, extra));
    };
    // Keranos, Rowen, Primitive Etchings, Kefnet, Eisenhorn: "Reveal the first card you draw each turn. Whenever you reveal a <kind> card this way, …"
    if ((m = line.match(/^(?:You may r|R)eveal the first card you draw (?:each turn|(on each of your turns))(?: as you draw it)?\. (?=Whenever you reveal)/i))) {
      const mine = !!m[1];
      for (const t of line.slice(m[0].length).split(/(?<=\.) (?=Whenever you reveal)/)) {
        const z = t.match(/^Whenever you reveal an? ([a-z ]+?) card this way, (.+)$/i);
        if (z) add('p:draw', z[2], { pred: (c, ev) => ev.pid === c.controller && ev.nth === 1 && (!mine || G.s.active === c.controller) && !!card(ev.iid) && matchesFilter(card(ev.iid), z[1]) && { it: { iid: ev.iid, def: card(ev.iid).def } } });
      }
      continue;
    }
    {
      let q;
      // Kiora, Thurid: "Whenever you cast a Kraken, Leviathan, Octopus, or Serpent spell from your hand" (three or more types)
      if ((q = line.match(/^Whenever you cast an? ((?:[A-Z]\w+, ){2,}(?:and\/)?or [A-Z]\w+)( creature)? spell( from your hand)?, (.+)$/))) {
        const ks = q[1].split(/,\s*(?:(?:and\/)?or\s+)?/).filter(Boolean), cr = !!q[2], fromHand = !!q[3];
        add('p:cast', q[4], { pred: (c, ev) => { const t = card(ev.iid); if (ev.controller !== c.controller || !t || (fromHand && ev.from && ev.from !== 'hand') || (fromHand && t.castFrom && t.castFrom !== 'hand')) return false; const tl = ((DB[ev.def] || {}).faces || [{}])[t.castFace || 0].typeLine || ''; return (!cr || /Creature/.test(tl)) && (ks.some((k) => new RegExp('\\b' + k + '\\b').test(tl)) || hasKw(t, 'changeling')) && { it: { iid: ev.iid } }; } });
        continue;
      }
      // Syr Konrad, the Grim
      if ((q = line.match(/^Whenever another creature dies, or a creature card is put into a graveyard from anywhere other than the battlefield, or a creature card leaves your graveyard, (.+)$/i))) {
        const isCr = (def) => /Creature/.test(((DB[def] || {}).faces || [{}])[0].typeLine || '');
        add('p:dies', q[1], { pred: (c, ev) => ev.iid !== c.iid });
        add('p:toGraveyard', q[1], { pred: (c, ev) => ev.from !== 'battlefield' && isCr(ev.def) });
        add('p:leftGraveyard', q[1], { pred: (c, ev) => ev.owner === c.controller && (ev.defs || [ev.def]).some(isCr) });
        continue;
      }
    }
    // Animate Dead: the leaves part is written inside the enters paragraph
    if (/^When ~ enters/.test(line) && /When ~ leaves the battlefield, that creature's controller sacrifices it\./.test(line)) add('leaves', "that creature's controller sacrifices it.", { self: true });
    // ---- scene-box sweep forms (checked first) ----
    {
      let q;
      if (overnightLine(line, add)) continue;
      // plural names: "Whenever Aang and Katara enter or attack", "Whenever Don & Raph attack", "attack or block"
      if ((q = line.match(/^Whenever ~ enter or attack, (.+)$/))) { add('enters', q[1], { self: true }); add('attacks', q[1], { self: true }); continue; }
      if ((q = line.match(/^Whenever ~ attack or block, (.+)$/))) { add('attacks', q[1], { self: true }); add('blocks', q[1], { self: true }); continue; }
      if ((q = line.match(/^Whenever ~ attack, (.+)$/))) { add('attacks', q[1], { self: true }); continue; }
      // Aragorn, Company Leader
      if ((q = line.match(/^Whenever you put one or more counters on ~, (.+)$/i))) { add('counterPut', q[1], { self: true, anyKindSelf: true }); continue; }
      // Invisible Woman, Sue Storm: "Whenever you put one or more +1/+1 counters on one or more other Heroes you control"
      if ((q = line.match(/^Whenever you put one or more ([+\-\d\/]+) counters on one or more other ([A-Z][\w-]+) you control, (.+)$/))) { add('counterPut', q[3], { anyKind: true, other: true, counterKindOnly: q[1], kindF: kindWords(q[2]), oncePerEvent: true }); continue; }
      // the follow-ups of a creature preventing damage to itself (rules.js selfPreventDamage): Sekki's Spirits, Khârn's control change,
      // Phyrexian Vindicator's reflected damage
      if (/^(?:[^—]{1,40} — )?If damage would be dealt to (?:~|this creature)[^.]*, prevent that damage/i.test(line)) {
        if (/create that many 1\/1 colorless Spirit creature tokens/.test(line)) add('p:selfPrevented', 'Create X 1/1 colorless Spirit creature tokens.', { pred: (c, ev) => ev.iid === c.iid && ev.kind === 'spirits' && { x: ev.amount } });
        if (/an opponent of your choice gains control of it/.test(line)) add('p:selfPrevented', 'An opponent of your choice gains control of ~.', { pred: (c, ev) => ev.iid === c.iid && ev.kind === 'kharn' && {} });
        if (/When damage is prevented this way, (?:~|this creature) deals that much damage to any other target/.test(line)) add('p:selfPrevented', '~ deals X damage to any other target.', { pred: (c, ev) => ev.iid === c.iid && ev.kind === 'reflect' && { x: ev.amount } });
        continue;
      }
      // Protean Hydra: "Whenever a +1/+1 counter is removed from this creature, put two +1/+1 counters on it at the beginning of the next end step."
      if (/^Whenever a \+1\/\+1 counter is removed from (?:~|this creature), put two \+1\/\+1 counters on it at the beginning of the next end step\.$/i.test(line)) {
        add('p:counterRemoved', 'Put X +1/+1 counters on ~ at the beginning of the next end step.', { pred: (c, ev) => ev.iid === c.iid && ev.kind === '+1/+1' && { x: 2 * ev.n } });
        continue;
      }
      // Hooded Blightfang: "Whenever a creature you control with deathtouch attacks, …"
      if ((q = line.match(/^Whenever a creature you control with (deathtouch|flying|lifelink|trample|menace|vigilance|first strike|double strike|haste|reach|defender|indestructible|hexproof|infect|wither) attacks, (.+)$/i))) { const kw = q[1].toLowerCase(); add('p:attacks', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && hasKw(t, kw) && { it: { iid: t.iid }, thatPlayer: ev.defender }; } }); continue; }
      // Hooded Blightfang: "Whenever a creature you control with deathtouch deals damage to a planeswalker, destroy that planeswalker."
      if ((q = line.match(/^Whenever a creature you control with (deathtouch|flying|lifelink|trample|menace|infect) deals damage to a planeswalker, (.+)$/i))) { const kw = q[1].toLowerCase(); add('p:dealsDamage', q[2], { pred: (c, ev) => { const t = card(ev.iid); const pw = ev.other && card(ev.other); return !!t && t.controller === c.controller && isCreature(t) && hasKw(t, kw) && !!pw && /Planeswalker/.test(tlOf(pw.def)) && { it: { iid: pw.iid } }; } }); continue; }
      // Barrow-Blade, Godsend: "Whenever equipped creature blocks or becomes blocked by a creature / one or more creatures, …"
      if ((q = line.match(/^Whenever equipped creature blocks or becomes blocked by (?:a creature|one or more creatures), (.+)$/i))) {
        add('p:blocks', q[1], { pred: (c, ev) => c.attachedTo && ev.iid === c.attachedTo && { it: { iid: ev.attacker }, them: [ev.attacker] } });
        add('p:blocked', q[1], { pred: (c, ev) => c.attachedTo && ev.iid === c.attachedTo && (ev.blockers || []).length > 0 && { it: { iid: ev.blockers[0] }, them: ev.blockers.slice() } });
        continue;
      }
      // Sword of the Meek: "Whenever a 1/1 creature you control enters, you may return this card from your graveyard to the battlefield, then attach it to that creature."
      if ((q = line.match(/^Whenever a (\d+)\/(\d+) creature you control enters, (.+)$/i))) { const [pp, tt] = [+q[1], +q[2]]; add('p:enters', q[3], { fromGy: /from your graveyard/i.test(q[3]), pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === (c.controller || c.owner) && isCreature(t) && power(t) === pp && toughness(t) === tt && { it: { iid: t.iid } }; } }); continue; }
      // Sharae of Numbing Depths: "Whenever you tap one or more untapped creatures your opponents control, draw a card. This ability triggers only once each turn."
      if ((q = line.match(/^Whenever you tap one or more untapped creatures your opponents control, (.+?)(?: This ability triggers only once each turn\.)?$/i))) { add('p:tapped', q[1], { pred: (c, ev) => { const t = card(ev.iid); if (!t || !isCreature(t) || ev.by !== c.controller || t.controller === c.controller) return false; if (/only once each turn/i.test(line)) { if (c.tapTrigTurn === G.s.turn) return false; c.tapTrigTurn = G.s.turn; } return { it: { iid: t.iid } }; } }); continue; }
      // Rocco, Street Chef: "Whenever a player plays a land from exile or casts a spell from exile, …"
      if ((q = line.match(/^Whenever a player plays a land from exile or casts a spell from exile, (.+)$/i))) {
        add('p:cast', q[1], { pred: (c, ev) => { const sp = card(ev.iid); return !!sp && sp.castFrom === 'exile' && { thatPlayer: ev.controller }; } });
        add('p:enters', q[1], { pred: (c, ev) => { const ll = G.s.lastLandPlay; return !!ll && ll.iid === ev.iid && ll.from === 'exile' && { thatPlayer: ll.pid }; } });
        continue;
      }
      // Primo, the Unbounded: "Whenever one or more creatures you control with base power 0 deal combat damage to a player, create a 0/0 … Fractal
      // creature token. Put a number of +1/+1 counters on it equal to the damage dealt."
      if ((q = line.match(/^Whenever one or more creatures you control with base power 0 deal combat damage to a player, (.+)$/i))) {
        add('p:combatDamageOnce', q[1], { pred: (c, ev) => { if (ev.controller !== c.controller) return false; const sum = (ev.sources || []).filter((x) => { const t = card(x.iid); return t && basePT(t).p === 0; }).reduce((a, x) => a + x.amount, 0); return sum > 0 && { thatPlayer: ev.player, amount: sum }; } });
        continue;
      }
      // Ketramose, the New Dawn: "Whenever one or more cards are put into exile from graveyards and/or the battlefield during your turn, …"
      if ((q = line.match(/^Whenever one or more cards are put into exile from graveyards and\/or the battlefield during your turn, (.+)$/i))) {
        add('p:exiledBatch', q[1], { pred: (c, ev) => G.s.active === c.controller && (ev.items || []).some((x) => x.from === 'graveyard' || x.from === 'battlefield') });
        continue;
      }
      // Botanical Brawler: "Whenever one or more +1/+1 counters are put on another permanent you control, if it's the first time +1/+1 counters
      // have been put on that permanent this turn, …"
      if ((q = line.match(/^Whenever one or more \+1\/\+1 counters are put on another permanent you control, if it's the first time \+1\/\+1 counters have been put on that permanent this turn, (.+)$/i))) {
        add('p:counterPut', q[1], { pred: (c, ev) => { const t = card(ev.iid); return ev.kind === '+1/+1' && ev.firstThisTurn && !!t && t.iid !== c.iid && t.controller === c.controller; } });
        continue;
      }
      // Zidane, Tantalus Thief: "Whenever an opponent gains control of a permanent from you, you create a Treasure token."
      if ((q = line.match(/^Whenever an opponent gains control of a permanent from you, (.+)$/i))) { add('p:controlLost', q[1], { pred: (c, ev) => ev.from === c.controller && opponents(c.controller).includes(ev.to) && { it: { iid: ev.iid } } }); continue; }
      // Curse of Hospitality: "Whenever a creature deals combat damage to enchanted player, …"
      if ((q = line.match(/^Whenever a creature deals combat damage to enchanted player, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => (ev.player === c.enchantedPlayer || ev.player === c.attachedTo) && { thatPlayer: ev.player, it: { iid: ev.iid } } }); continue; }
      // Azor's Elocutors: "Whenever a source deals damage to you, remove a filibuster counter from this creature."
      if ((q = line.match(/^Whenever a source deals damage to you, (.+)$/i))) { add('p:dealsDamage', q[1], { pred: (c, ev) => ev.player === c.controller && ev.amount > 0 }); continue; }
      // Solitary Sanctuary: "Whenever you tap an untapped creature an opponent controls, …" (each one)
      if ((q = line.match(/^Whenever you tap an untapped creature an opponent controls, (.+)$/i)) && !/you may pay/i.test(q[1])) { add('p:tapped', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && isCreature(t) && ev.by === c.controller && t.controller !== c.controller && { it: { iid: t.iid } }; } }); continue; }
      // Belbe, Corrupted Observer: "At the beginning of each postcombat main phase, the active player adds {C}{C} for each of your opponents who lost life this turn."
      if ((q = line.match(/^At the beginning of each postcombat main phase, (.+)$/i))) { add('main2', q[1], { whose: 'each' }); continue; }
      // Cemetery Gatekeeper: "Whenever a player plays a land or casts a spell, if it shares a card type with the exiled card, this creature deals 2 damage to that player."
      if ((q = line.match(/^Whenever a player plays a land or casts a spell, if it shares a card type with the exiled card, (.+)$/i))) {
        const TYPES = ['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Kindred', 'Land', 'Planeswalker', 'Sorcery'];
        const shares = (c, def) => { const ex = c.gatekeeperCard && card(c.gatekeeperCard); if (!ex) return false; const a = (DB[ex.def].faces[0].typeLine || '').split('—')[0]; const b = (DB[def].faces[0].typeLine || '').split('—')[0]; return TYPES.some((t) => a.includes(t) && b.includes(t)); };
        add('p:cast', q[1], { pred: (c, ev) => shares(c, ev.def) && { thatPlayer: ev.controller } });
        add('p:enters', q[1], { pred: (c, ev) => { const ll = G.s.lastLandPlay; return !!ll && ll.iid === ev.iid && shares(c, card(ev.iid).def) && { thatPlayer: ll.pid }; } });
        continue;
      }
      // Moonshadow: "Whenever one or more permanent cards are put into your graveyard from anywhere while this creature has a -1/-1 counter on it, …"
      if ((q = line.match(/^Whenever one or more permanent cards are put into your graveyard from anywhere while (?:~|this creature) has a -1\/-1 counter on it, (.+)$/i))) {
        add('p:toGraveyard', q[1], { pred: (c, ev) => { if (ev.owner !== c.controller || ev.token || !((c.counters || {})['-1/-1'] > 0)) return false; if (/\b(?:Instant|Sorcery)\b/.test(tlOf(ev.def))) return false; const k = `${G.s.turn}:${G.s.step}:${G.s.evBatch || 0}`; c.batchKeys = c.batchKeys || {}; if (c.batchKeys.moon === k) return false; c.batchKeys.moon = k; return true; } });
        continue;
      }
      // Sword of Kaldra: "Whenever equipped creature deals damage to a creature, exile that creature."
      if ((q = line.match(/^Whenever equipped creature deals damage to a creature, (exile that creature\..*)$/i))) { add('p:dealsDamage', q[1], { pred: (c, ev) => c.attachedTo && ev.iid === c.attachedTo && ev.other && card(ev.other) && isCreature(card(ev.other)) && { it: { iid: ev.other } } }); continue; }
      // Market Gnome: "When this creature is exiled from the battlefield while you're activating a craft ability, …"
      if ((q = line.match(/^When (?:~|this creature) is exiled from the battlefield while you're activating a craft ability, (.+)$/i))) { add('p:leaves', q[1], { selfGone: true, pred: (c, ev) => ev.iid === c.iid && ev.craft && ev.to === 'exile' }); continue; }
      // Norn's Inquisitor: "Whenever a permanent you control transforms into a Phyrexian, put a +1/+1 counter on it."
      if ((q = line.match(/^Whenever a permanent you control transforms into an? ([A-Z]\w+), (.+)$/i))) { const k = q[1]; add('p:transformed', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && hasSubtype(t, k) && { it: { iid: t.iid } }; } }); continue; }
      // Karplusan Minotaur
      if ((q = line.match(/^Whenever you (win|lose) a coin flip, (.+)$/i))) { const ty = q[1].toLowerCase() === 'win' ? 'coinFlipWon' : 'coinFlipLost'; add('p:' + ty, q[2], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      // Archfiend of Spite: "Whenever a source an opponent controls deals damage to this creature, that source's controller loses that much life unless they sacrifice that many permanents of their choice."
      if ((q = line.match(/^Whenever a source an opponent controls deals damage to (?:~|this creature), (.+)$/i))) { add('p:dealtDamage', q[1], { pred: (c, ev) => { if (ev.iid !== c.iid) return false; const so = ev.other && card(ev.other); const ctl = so && (so.controller || so.owner); return !!ctl && opponents(c.controller).includes(ctl) && { thatPlayer: ctl, amount: ev.amount, x: ev.amount }; } }); continue; }
      // Zagras: "Whenever a creature you control deals combat damage to a planeswalker, destroy that planeswalker."
      if ((q = line.match(/^Whenever a creature you control deals combat damage to a planeswalker, (.+)$/i))) { add('p:dealsDamage', q[1], { pred: (c, ev) => { const t = card(ev.iid); const pw = ev.other && card(ev.other); return ev.combat && !!t && t.controller === c.controller && !!pw && /Planeswalker/.test(tlOf(pw.def)) && { it: { iid: pw.iid } }; } }); continue; }
      // Phyrexian Negator: "Whenever this creature is dealt damage, sacrifice that many permanents."
      if ((q = line.match(/^Whenever (?:~|this creature) is dealt damage, (sacrifice that many permanents\.)$/i))) { add('p:dealtDamage', q[1], { pred: (c, ev) => ev.iid === c.iid && ev.amount > 0 && { amount: ev.amount, x: ev.amount } }); continue; }
      // Kusari-Gama: "Whenever equipped creature deals damage to a blocking creature, this Equipment deals that much damage to each other creature defending player controls."
      if ((q = line.match(/^Whenever equipped creature deals damage to a blocking creature, (.+)$/i))) { add('p:dealsDamage', q[1], { pred: (c, ev) => { const b = ev.other && card(ev.other); return c.attachedTo && ev.iid === c.attachedTo && !!b && !!b.blocking && { it: { iid: b.iid }, amount: ev.amount, x: ev.amount, thatPlayer: b.controller }; } }); continue; }
      // Chandra, Fire Artisan: "Whenever one or more loyalty counters are removed from Chandra, she deals that much damage to target opponent or planeswalker."
      if ((q = line.match(/^Whenever one or more loyalty counters are removed from ~, (.+)$/i))) { add('p:counterRemoved', q[1], { pred: (c, ev) => ev.iid === c.iid && ev.kind === 'loyalty' && { amount: ev.n, x: ev.n } }); continue; }
      // Tiana: "Whenever an Aura or Equipment you control is put into a graveyard from the battlefield, you may return that card to its owner's hand at the beginning of the next end step."
      if ((q = line.match(/^Whenever an Aura or Equipment you control is put into a graveyard from the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'graveyard' && ev.controller === c.controller && !ev.token && /\b(?:Aura|Equipment)\b/.test(tlOf(ev.def)) && { it: { iid: ev.iid } } }); continue; }
      // Black Vise: "As this artifact enters, choose an opponent." / "At the beginning of the chosen player's upkeep, …"
      if (/^As (?:~|this artifact|this creature|this enchantment) enters, choose an opponent\.$/i.test(line)) {
        add('enters', '', { self: true, fn: async (ctx, hit) => {
          const me = card(hit.src.iid);
          if (!me) return [];
          const ps = opponents(ctx.me).filter((p) => G.s.players[p] && !G.s.players[p].lost);
          if (!ps.length) return [];
          let pick;
          if (isAI(ctx.me)) pick = [...ps].sort((a2, b2) => cardsIn(b2, 'hand').length - cardsIn(a2, 'hand').length)[0];
          else { const a = await T.choosers[ctx.me].choose({ prompt: `${cardName(me)}: choose an opponent`, options: ps.map((p) => ({ label: seatName(p) })), aiPick: () => 0 }); pick = ps[a] || ps[0]; }
          me.chosenPlayers = [pick];
          me.chosenPlayer = pick; G.s.bfv = (G.s.bfv || 0) + 1;
          return [`chooses ${seatName(pick)}`];
        } });
        continue;
      }
      if ((q = line.match(/^At the beginning of the chosen player's upkeep, (.+)$/i))) { add('p:upkeep', q[1], { pred: (c, ev) => (c.chosenPlayers || [])[0] === (ev.pid || ev.active) && { thatPlayer: ev.pid || ev.active } }); continue; }
      // Vernal Bloom (rules.js manaAbility adds the mana)
      if (/^Whenever an? (?:Plains|Island|Swamp|Mountain|Forest) is tapped for mana, its controller adds an additional \{[WUBRG]\}\.$/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      // Fblthp, Impossibly Lost: "When one or more of your opponents are dealt combat damage during your turn, …"
      if ((q = line.match(/^When one or more of your opponents are dealt combat damage during your turn, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => G.s.active === c.controller && opponents(c.controller).includes(ev.player) && onceKey0(c, 'fblthp') }); continue; }
      // Martyr's Bond: "Whenever this enchantment or another nonland permanent you control is put into a graveyard from the battlefield, …"
      if ((q = line.match(/^Whenever (?:~|this enchantment) or another nonland permanent you control is put into a graveyard from the battlefield, (.+)$/i))) { add('p:leaves', q[1], { selfGone: true, pred: (c, ev) => ev.to === 'graveyard' && ev.controller === c.controller && !/\bLand\b/.test(tlOf(ev.def).split('—')[0]) && { it: { iid: ev.iid }, gone: ev.def } }); continue; }
      // Curse of Vengeance
      if ((q = line.match(/^Whenever enchanted player casts a spell, (.+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => ev.controller === (c.enchantedPlayer || c.attachedTo) }); continue; }
      if ((q = line.match(/^When enchanted player loses the game, (.+)$/i))) { add('p:playerLost', q[1], { pred: (c, ev) => ev.pid === (c.enchantedPlayer || c.attachedTo) }); continue; }
      // Essence Symbiote: "Whenever a creature you control mutates, put a +1/+1 counter on that creature and you gain 2 life."
      if ((q = line.match(/^Whenever a creature you control mutates, (.+)$/i))) { add('p:mutates', q[1], { pred: (c, ev) => ev.controller === c.controller && { it: { iid: ev.iid } } }); continue; }
      // Expedited Inheritance: "Whenever a creature is dealt damage, its controller may exile that many cards from the top of their library. …"
      if ((q = line.match(/^Whenever a creature is dealt damage, (its controller may exile that many cards from the top of their library\..+)$/i))) { add('p:dealtDamage', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && isCreature(t) && ev.amount > 0 && { thatPlayer: t.controller, amount: ev.amount, x: ev.amount }; } }); continue; }
      // Najeela, the Blade-Blossom: "Whenever a Warrior attacks, …" — any player's Warrior
      if ((q = line.match(/^Whenever a ([A-Z][a-z]+) attacks, (.+)$/)) && !/^(Creature|Player|Opponent)$/.test(q[1])) { add('attacks', q[2], { anyAttackerType: q[1] }); continue; }
      // Sarkhan's Unsealing: "Whenever you cast a creature spell with power 4, 5, or 6, this enchantment deals 4 damage to any target."
      if ((q = line.match(/^Whenever you cast a creature spell with power ((?:\d+, )+)or (\d+), (.+)$/i))) {
        const ps = [...q[1].split(/,\s*/).filter(Boolean), q[2]].map(Number);
        add('p:cast', q[3], { pred: (c, ev) => { if (ev.controller !== c.controller || !/\bCreature\b/.test(tlOf(ev.def))) return false; const sp = card(ev.iid); let pw; try { pw = sp ? power(sp) : null; } catch { pw = null; } if (pw == null || isNaN(pw)) pw = +(DB[ev.def].faces[0].power || 0); return ps.includes(pw) && { it: { iid: ev.iid } }; } });
        continue;
      }
      if ((q = line.match(/^When ~ enters? and whenever you cast a spell with power, toughness, or mana value (\d+), (.+)$/))) {
        const k = +q[1];
        add('enters', q[2], { self: true });
        add('p:cast', q[2], { pred: (c, ev) => { if (ev.controller !== c.controller) return false; const d = DB[ev.def]; const f = d && (d.faces[0] || {}); return !!d && ((d.cmc || 0) === k || +f.power === k || +f.toughness === k); } });
        continue;
      }
      // Aboleth Spawn: copied in settle() when the entering creature's own ability triggers
      if (/^Whenever a creature entering under an opponent's control causes a triggered ability of that creature to trigger, you may copy that ability/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      // ---- batch: counters, taps, leaves, foretell, proliferate
      const stepKey = () => `${G.s.turn}:${G.s.step}:${G.s.evBatch || 0}`;
      const onceKey = (c, k) => { const key = stepKey(); c.batchKeys = c.batchKeys || {}; if (c.batchKeys[k] === key) return false; c.batchKeys[k] = key; return true; };
      // excess damage (rules.js noteExcess): Magmatic Galleon, Fall of Cair Andros, Toralf, Aegar
      if ((q = line.match(/^Whenever (one or more creatures your opponents control are|a creature an opponent controls is|a creature or planeswalker an opponent controls is) dealt excess (noncombat )?damage, (.+)$/i))) {
        const many = /one or more/i.test(q[1]), pwToo = /planeswalker/i.test(q[1]), nonc = !!q[2];
        let eff = q[3];
        // Aegar: "if a Giant, Wizard, or spell you controlled dealt damage to it this turn, draw a card."
        const ag = eff.match(/^if a Giant, Wizard, or spell you controlled dealt damage to it this turn, (.+)$/i);
        if (ag) eff = ag[1];
        add('p:excessDamage', eff, { pred: (c, ev) => {
          const t = card(ev.iid);
          if (!t || (nonc && ev.combat) || !opponents(c.controller).includes(ev.controller)) return false;
          if (!(isCreature(t) || (pwToo && /Planeswalker/.test(tlOf(t.def))))) return false;
          if (ag) { const by = (t.dmgByTurn === G.s.turn ? t.dmgBy || [] : []).map(card).filter(Boolean); if (!by.some((x) => x.controller === c.controller && (hasSubtype(x, 'Giant') || hasSubtype(x, 'Wizard') || /\b(?:Instant|Sorcery)\b/.test(tlOf(x.def))))) return false; }
          if (many && !onceKey(c, 'excess')) return false;
          return { it: { iid: t.iid }, x: ev.amount, amount: ev.amount };
        } });
        continue;
      }
      // Animation Module, Wildwood Scourge
      if ((q = line.match(/^Whenever one or more \+1\/\+1 counters are put on (a permanent|a creature|another non-([A-Z]\w+) creature|another creature) you control, (.+)$/i))) {
        const what = q[1].toLowerCase(), excl = q[2];
        add('p:counterPut', q[3], { pred: (c, ev) => { const t = card(ev.iid); return ev.kind === '+1/+1' && ev.n > 0 && !!t && t.controller === c.controller && (what === 'a permanent' || isCreature(t)) && (!/another/.test(what) || t.iid !== c.iid) && (!excl || !hasSubtype(t, excl)) && onceKey(c, 'ctr' + ev.iid) && { it: { iid: t.iid }, amount: ev.n }; } });
        continue;
      }
      // Earth Kingdom General
      if ((q = line.match(/^Whenever you put one or more \+1\/\+1 counters on a creature, (.+?)(?: Do this only once each turn\.)?$/i))) {
        const once = /Do this only once each turn/i.test(line);
        add('p:counterPut', q[1].replace(/that much life/i, `${'X'} life`), { pred: (c, ev) => { const t = card(ev.iid); if (!(ev.kind === '+1/+1' && ev.n > 0 && t && isCreature(t) && (ev.by || t.controller) === c.controller)) return false; if (once) { if (c.onceTurn === G.s.turn) return false; c.onceTurn = G.s.turn; } return { amount: ev.n, x: ev.n, it: { iid: t.iid } }; } });
        continue;
      }
      // Aetherworks Marvel
      // Soulcatchers' Aerie, Pia's Revolution: "Whenever a Bird / nontoken artifact is put into your graveyard from the battlefield, …"
      if ((q = line.match(/^Whenever an? (nontoken )?([A-Z][\w-]+|artifact|creature|enchantment|land|permanent) is put into your graveyard from the battlefield, (.+)$/))) {
        const nt = !!q[1], k = q[2];
        add('p:leaves', q[3], { pred: (c, ev) => ev.to === 'graveyard' && ev.owner === c.controller && !(nt && ev.token) && ev.iid !== c.iid && (k === 'permanent' || new RegExp('\\b' + k + '\\b', 'i').test(tlOf(ev.def, ev.face))) && { it: { iid: ev.iid }, thatPlayer: ev.controller } });
        continue;
      }
      if ((q = line.match(/^Whenever a permanent you control is put into a graveyard, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'graveyard' && ev.controller === c.controller }); continue; }
      // Super Shredder
      if ((q = line.match(/^Whenever another permanent leaves the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.iid !== c.iid }); continue; }
      // Tezzeret's emblem, Kolaghan Forerunners-likes: "Whenever an artifact you control becomes tapped, …"
      if ((q = line.match(/^Whenever an? (artifact|land|permanent|creature or artifact) you control becomes tapped, (.+)$/i))) { const k = q[1].toLowerCase(); add('p:tapped', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && (k === 'permanent' || (k === 'artifact' ? isType(t, 'Artifact') : k === 'land' ? isLand(t) : isType(t, 'Artifact') || isCreature(t))) && { it: { iid: t.iid } }; } }); continue; }
      // Deeproot Pilgrimage, Quest for Renewal
      if ((q = line.match(/^Whenever (one or more|a) (nontoken )?([A-Z]\w+|creature)s? you control (?:become|becomes) tapped, (.+)$/i))) {
        const many = /one or more/i.test(q[1]), nontoken = !!q[2], kind = q[3];
        add('p:tapped', q[4], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && isCreature(t) && (kind.toLowerCase() === 'creature' || hasSubtype(t, kind)) && (!nontoken || !t.token) && (!many || onceKey(c, 'tap')); } });
        continue;
      }
      // Kheru Goldkeeper
      if ((q = line.match(/^Whenever one or more cards leave your graveyard during your turn, (.+)$/i))) { add('p:leftGraveyard', q[1], { pred: (c, ev) => ev.owner === c.controller && G.s.active === c.controller && onceKey(c, 'lgy') }); continue; }
      // Jenova
      if ((q = line.match(/^Whenever an? ([A-Z]\w+) you control dies during your turn, you draw cards equal to its power\.$/i))) { const k = q[1]; add('p:dies', 'draw X cards', { pred: (c, ev) => { const lk = { def: ev.def, face: ev.face }; return ev.controller === c.controller && G.s.active === c.controller && (hasSubtype(card(ev.iid) || lk, k)) && { x: Math.max(0, ev.power || 0), amount: Math.max(0, ev.power || 0) }; } }); continue; }
      // Fumulus
      if ((q = line.match(/^Whenever an? ((?:[A-Z]\w+, )+(?:or )?[A-Z]\w+) you control attacks, (.+)$/i))) { const ks = q[1].split(/,\s*(?:or\s+)?/).map((x) => x.replace(/^or /, '').trim()); add('p:attacks', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && ks.some((k) => hasSubtype(t, k)) && { thatPlayer: ev.defender, defender: ev.defender }; } }); continue; }
      // Infiltration Lens
      if ((q = line.match(/^Whenever equipped creature becomes blocked by a creature, (.+)$/i))) { add('p:blocked', q[1], { pred: (c, ev) => c.attachedTo === ev.iid }); continue; }
      // Neyith of the Dire Hunt
      if ((q = line.match(/^Whenever one or more creatures you control fight or become blocked, (.+)$/i))) {
        add('p:blocked', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && onceKey(c, 'nb'); } });
        add('p:fought', q[1], { pred: (c, ev) => ev.controller === c.controller && onceKey(c, 'nf') });
        continue;
      }
      // Dream Devourer
      if ((q = line.match(/^Whenever you foretell a card, (.+)$/i))) { add('p:foretold', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      // Ezuri, Stalker of Spheres
      if ((q = line.match(/^Whenever you proliferate, (.+)$/i))) { add('p:proliferated', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      // Manabarbs
      if ((q = line.match(/^Whenever a player taps a land for mana, ~ deals 1 damage to that player\.$/i))) { add('p:manaTapped', '~ deals 1 damage to that player', { pred: (c, ev) => !!ev.land && { thatPlayer: ev.pid } }); continue; }
      // Repercussion
      if ((q = line.match(/^Whenever a creature is dealt damage, ~ deals that much damage to that creature's controller\.$/i))) { add('p:dealtDamage', '~ deals X damage to that player', { pred: (c, ev) => { const t = card(ev.iid); return !!t && (ev.amount || 0) > 0 && { thatPlayer: ev.controller || t.controller, x: ev.amount, amount: ev.amount }; } }); continue; }
      // ---- batch B triggers
      // Raiyuu, Selfless Samurai, Heiko, Norika: "Whenever a Samurai or Warrior you control attacks alone, …"
      if ((q = line.match(/^Whenever an? ([A-Z]\w+) or ([A-Z]\w+) you control attacks alone, (.+)$/i))) { const a1 = q[1], a2 = q[2]; add('p:attacksAlone', q[3], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && (hasSubtype(t, a1) || hasSubtype(t, a2)) && { it: { iid: t.iid }, defender: ev.defender, thatPlayer: ev.defender }; } }); continue; }
      // Al Bhed Salvagers, Susurian Voidborn, Shadow the Hedgehog
      if ((q = line.match(/^Whenever ~ or another (creature or artifact|creature) you control(?: with (flash or haste))? dies, (.+)$/i))) {
        const ca = /artifact/i.test(q[1]), kw = q[2];
        add('p:dies', q[3], { pred: (c, ev) => { if (ev.controller !== c.controller) return false; const lk = card(ev.iid) || { def: ev.def, face: ev.face }; const tl = DB[ev.def] ? (DB[ev.def].faces[ev.face || 0] || DB[ev.def].faces[0]).typeLine || '' : ''; if (!(ev.type === 'dies' || /Creature/.test(tl) || (ca && /Artifact/.test(tl)))) return false; if (kw && !(hasKw(lk, 'flash') || hasKw(lk, 'haste') || /\b(?:Flash|Haste)\b/.test(oracle(lk) || ''))) return false; return { it: { iid: ev.iid, counters: ev.counters || {} } }; }, selfGone: true });
        add('p:leaves', q[3], { pred: (c, ev) => ca && ev.to === 'graveyard' && ev.controller === c.controller && DB[ev.def] && /Artifact/.test(DB[ev.def].faces[ev.face || 0].typeLine || '') && !(ev.creature !== undefined ? ev.creature : /Creature/.test(DB[ev.def].faces[ev.face || 0].typeLine || '')) });
        continue;
      }
      // Zahur, Glory's Past
      // Reyhan, Last of the Abzan: "Whenever a creature you control dies or is put into the command zone, if it had one or more +1/+1 counters on it, you may put that many +1/+1 counters on target creature."
      if ((q = line.match(/^Whenever a creature you control dies or is put into the command zone, if it had one or more \+1\/\+1 counters on it, (?:you may )?put that many \+1\/\+1 counters on target creature\.$/i))) { add('p:dies', 'put X +1/+1 counters on target creature.', { pred: (c, ev) => ev.controller === c.controller && ((ev.counters || {})['+1/+1'] || 0) > 0 && { x: ev.counters['+1/+1'] } }); continue; }
      // Elesh Norn (MOM): "Whenever a source an opponent controls deals damage to you or a permanent you control, that source's controller loses 2 life unless they pay {1}."
      if ((q = line.match(/^Whenever a source an opponent controls deals damage to you or a permanent you control, that source's controller (loses \d+ life unless they pay \{\d+\})\.$/i))) {
        const txt = 'that player ' + q[1] + '.';
        const srcCtl = (ev) => { const sc = card(ev.iid || ev.other); return sc ? sc.controller : null; };
        add('p:dealsDamagePlayer', txt, { pred: (c, ev) => ev.player === c.controller && srcCtl(ev) && srcCtl(ev) !== c.controller && { thatPlayer: srcCtl(ev) } });
        add('p:combatDamagePlayer', txt, { pred: (c, ev) => ev.player === c.controller && srcCtl(ev) && srcCtl(ev) !== c.controller && { thatPlayer: srcCtl(ev) } });
        add('p:dealtDamage', txt, { pred: (c, ev) => { const t = card(ev.iid), sc = ev.other && card(ev.other); return !!t && t.controller === c.controller && !!sc && sc.controller !== c.controller && { thatPlayer: sc.controller }; } });
        continue;
      }
      // Aang, Airbending Master: "Whenever one or more creatures you control leave the battlefield without dying, …"
      if ((q = line.match(/^Whenever one or more creatures you control leave the battlefield without dying, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.controller === c.controller && ev.to !== 'graveyard' && /\bCreature\b/.test(tlOf(ev.def, ev.face)) && onceKey(c, 'leaveNoDie') }); continue; }
      // Dawn-Blessed Pennant: "Whenever a permanent you control of the chosen type enters, …"
      if ((q = line.match(/^Whenever a permanent you control of the chosen type enters, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && !!c.chosenType && hasSubtype(t, c.chosenType); } }); continue; }
      // Suki, Courageous Rescuer: "Whenever another permanent you control leaves the battlefield during your turn, … This ability triggers only once each turn."
      if ((q = line.match(/^Whenever another permanent you control leaves the battlefield during your turn, (.+?)(?: This ability triggers only once each turn\.)?$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.iid !== c.iid && ev.controller === c.controller && G.s.active === c.controller }); continue; }
      // Archangel Avacyn: "When a non-Angel creature you control dies, …"
      if ((q = line.match(/^When(?:ever)? a non-([A-Z][\w-]+) creature you control dies, (.+)$/))) { const k = q[1]; add('p:dies', q[2], { pred: (c, ev) => ev.controller === c.controller && /\bCreature\b/.test(tlOf(ev.def, ev.face)) && !new RegExp('\\b' + k + '\\b').test(tlOf(ev.def, ev.face)) }); continue; }
      // The Blue Spirit: "Whenever a nontoken creature you control enters during combat, …"
      if ((q = line.match(/^Whenever a nontoken creature you control enters during combat, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => ev.controller === c.controller && !ev.token && ev.creature && !!G.s.combat }); continue; }
      if ((q = line.match(/^Whenever a nontoken creature you control dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => ev.controller === c.controller && !ev.token }); continue; }
      // Eladamri's Vineyard, Magus of the Vineyard
      if ((q = line.match(/^At the beginning of each player's (?:first|precombat) main phase, that player adds ((?:\{[WUBRGC]\})+)\.$/i))) { const sy = q[1]; add('p:mainPhase', `that player adds ${sy}`, { pred: (c, ev) => ({ thatPlayer: ev.active }) }); continue; }
      // Well of Ideas, Righteous Authority
      if ((q = line.match(/^At the beginning of each other player's draw step, that player draws an additional card\.$/i))) { add('p:drawStep', 'that player draws a card', { pred: (c, ev) => ev.active !== c.controller && { thatPlayer: ev.active } }); continue; }
      if ((q = line.match(/^At the beginning of the draw step of enchanted creature's controller, that player draws an additional card\.$/i))) { add('p:drawStep', 'that player draws a card', { pred: (c, ev) => { const h = c.attachedTo && card(c.attachedTo); return !!h && h.controller === ev.active && { thatPlayer: ev.active }; } }); continue; }
      // Syr Gwyn, Nahiri Forged in Fury
      if ((q = line.match(/^Whenever an equipped creature you control attacks, (.+)$/i))) { add('p:attacks', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && Object.values(G.s.cards).some((e) => e.zone === 'battlefield' && e.attachedTo === t.iid && /Equipment/.test(DB[e.def].typeLine || '')) && { it: { iid: t.iid } }; } }); continue; }
      // Okaun, Zndrsplt
      if ((q = line.match(/^Whenever a player wins a coin flip, (.+)$/i))) { add('p:coinFlipWon', q[1], { pred: () => true }); continue; }
      // Sarulf
      if ((q = line.match(/^Whenever a permanent an opponent controls is put into a graveyard from the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'graveyard' && opponents(c.controller).includes(ev.controller) }); continue; }
      // Quest for Pure Flame
      if ((q = line.match(/^Whenever a source you control deals damage to an opponent, (.+)$/i))) { add('p:dealsDamagePlayer', q[1], { pred: (c, ev) => { const sc = card(ev.iid); return !!sc && sc.controller === c.controller && opponents(c.controller).includes(ev.player); } }); continue; }
      // Burning Earth, Price of Glory
      if ((q = line.match(/^Whenever a player taps a nonbasic land for mana, ~ deals 1 damage to that player\.$/i))) { add('p:manaTapped', '~ deals 1 damage to that player', { pred: (c, ev) => !!ev.land && card(ev.iid) && !/\bBasic\b/.test(DB[card(ev.iid).def].typeLine || '') && { thatPlayer: ev.pid } }); continue; }
      if ((q = line.match(/^Whenever a player taps a land for mana, if it's not that player's turn, destroy that land\.$/i))) { add('p:manaTapped', 'destroy it', { pred: (c, ev) => !!ev.land && ev.pid !== G.s.active && { it: { iid: ev.iid } } }); continue; }
      // ---- batch F triggers
      if ((q = line.match(/^Whenever a creature an opponent controls becomes the target of a spell or ability you control, (gain control of that creature for as long as you control ~\.)$/i))) { add('p:becomesTarget', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && isCreature(t) && opponents(c.controller).includes(t.controller) && ev.controller === c.controller && { it: { iid: t.iid } }; } }); continue; } // Willbreaker
      // Ulvenwald Observer, Arnyn
      if ((q = line.match(/^Whenever a creature you control with (power|toughness|power or toughness) (\d+) or (greater|less) dies, (.+)$/i))) {
        const st = q[1].toLowerCase(), v = +q[2], gt = q[3].toLowerCase() === 'greater';
        const ok = (x) => (gt ? x >= v : x <= v);
        add('p:dies', q[4], { pred: (c, ev) => ev.controller === c.controller && /Creature/.test(tlOf(ev.def, ev.face)) && (st === 'power' ? ok(ev.power || 0) : st === 'toughness' ? ok(ev.toughness || 0) : ok(ev.power || 0) || ok(ev.toughness || 0)) });
        continue;
      }
      // Perimeter Captain
      if ((q = line.match(/^Whenever a creature you control with (defender|flying|reach) blocks, (.+)$/i))) { const kw = q[1].toLowerCase(); add('p:blocks', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && hasKw(t, kw); } }); continue; }
      // Lady Octopus, Tamiyo
      if ((q = line.match(/^Whenever you draw your first or second card each turn, (.+)$/i))) { add('p:draw', q[1], { pred: (c, ev) => ev.pid === c.controller && (ev.nth === 1 || ev.nth === 2) }); continue; }
      if ((q = line.match(/^When you draw your third card in a turn, (.+)$/i))) { add('p:draw', q[1], { pred: (c, ev) => ev.pid === c.controller && ev.nth === 3 }); continue; }
      // Rielle
if ((q = line.match(/^Whenever you discard one or more cards for the first time each turn, (.+)$/i))) { add('discard', q[1], { who: 'you', kind: '', batchOnce: true, firstDiscard: true }); continue; } // Rielle
      // Teysa, Opulent Oligarch
      if ((q = line.match(/^Whenever an? ([A-Z]\w+) you control is put into a graveyard from the battlefield, (.+)$/i))) { const k = q[1]; add('p:leaves', q[2], { pred: (c, ev) => ev.to === 'graveyard' && ev.controller === c.controller && new RegExp(`\\b${k}\\b`, 'i').test(tlOf(ev.def, ev.face)) && { it: { iid: ev.iid } } }); continue; }
      // Ringwraiths, Voidwing Hybrid (from the graveyard)
      if ((q = line.match(/^When the Ring tempts you, (return ~ from your graveyard to your hand\.)$/i))) { add('p:ringTempts', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      if ((q = line.match(/^When you proliferate, (return ~ from your graveyard to your hand\.)$/i))) { add('p:proliferated', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      // Anje, Maid of Dishonor; Saradoc
      // Satoru, the Infiltrator: "Whenever ~ and/or one or more other nontoken creatures you control enter, if none of them were cast or no mana was spent to cast them, …" (checked per creature)
      if ((q = line.match(/^Whenever ~ and\/or one or more other nontoken creatures you control enter, if none of them were cast or no mana was spent to cast them, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && !t.token && isCreature(t) && (!(t.castTurn === G.s.turn && t.castFrom) || t.manaSpent === 0) && onceKey(c, 'satoru'); } }); continue; }
      if ((q = line.match(/^Whenever ~ and\/or one or more other ([A-Z]\w+?)s you control enter, (.+)$/i))) { const k = q[1]; add('p:enters', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && (t.iid === c.iid || hasSubtype(t, k)) && onceKey(c, 'anje'); } }); continue; }
      if ((q = line.match(/^Whenever ~ or another nontoken creature you control with power (\d+) or less enters, (.+)$/i))) { const v = +q[1]; add('p:enters', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && isCreature(t) && (t.iid === c.iid || (!t.token && power(t) <= v)); } }); continue; }
      // The Ghoul, Gunslinger
      if ((q = line.match(/^Whenever ~ or another nontoken ([A-Z]\w+) or ([A-Z]\w+) you control dies, (.+)$/i))) { const a1 = q[1], a2 = q[2]; add('p:dies', q[3], { pred: (c, ev) => ev.controller === c.controller && !ev.token && (ev.iid === c.iid || new RegExp(`\\b(?:${a1}|${a2})\\b`).test(tlOf(ev.def, ev.face))), selfGone: true }); continue; }
      // Haliya, Kassandra, Necrogen Rotpriest
      if ((q = line.match(/^Whenever one or more creatures you control with \+1\/\+1 counters on them deal combat damage to a player, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && ((t.counters || {})['+1/+1'] || 0) > 0 && onceKey(c, 'hal'); } }); continue; }
      if ((q = line.match(/^Whenever a creature you control with a legendary Equipment attached to it deals combat damage to a player, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && Object.values(G.s.cards).some((e) => e.zone === 'battlefield' && e.attachedTo === t.iid && /Legendary/.test(DB[e.def].typeLine || '') && /Equipment/.test(DB[e.def].typeLine || '')); } }); continue; }
      if ((q = line.match(/^Whenever a creature you control with toxic deals combat damage to a player, that player gets an additional poison counter\.$/i))) { add('p:combatDamagePlayer', 'that player gets a poison counter', { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && hasKw(t, 'toxic') && { thatPlayer: ev.player }; } }); continue; }
      // Sonic the Hedgehog
      if ((q = line.match(/^Whenever a creature you control with flash or haste is dealt damage, (.+)$/i))) { add('p:dealtDamage', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && (hasKw(t, 'flash') || hasKw(t, 'haste')); } }); continue; }
      // Pawpatch Recruit, Surrak, Silverfur Partisan
      if ((q = line.match(/^Whenever a creature you control (?:or a creature spell you control )?becomes the target of a spell or ability an opponent controls, (.+)$/i))) { add('p:becomesTarget', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && isCreature(t) && opponents(c.controller).includes(ev.controller) && { it: { iid: t.iid }, that: t.iid }; } }); continue; }
      if ((q = line.match(/^Whenever an? ([A-Z]\w+) or ([A-Z]\w+) you control becomes the target of an instant or sorcery spell, (.+)$/i))) { const a1 = q[1], a2 = q[2]; add('p:becomesTarget', q[3], { pred: (c, ev) => { const t = card(ev.iid); const sp = ev.spell && card(ev.spell); return !!t && t.controller === c.controller && (hasSubtype(t, a1) || hasSubtype(t, a2)) && !!ev.bySpell && !!sp && /\b(?:Instant|Sorcery)\b/.test(DB[sp.def].typeLine || ''); } }); continue; }
      // Shay Cormac
      if ((q = line.match(/^Whenever a creature an opponent controls becomes the target of a spell or ability you control, (put a bounty counter on that creature\.)$/i))) { add('p:becomesTarget', 'put a bounty counter on it', { pred: (c, ev) => { const t = card(ev.iid); return !!t && isCreature(t) && opponents(c.controller).includes(t.controller) && ev.controller === c.controller && { it: { iid: t.iid } }; } }); continue; }
      // Ancient Cornucopia, Questing Druid, April O'Neil
      if ((q = line.match(/^Whenever you cast a spell that's one or more colors, you may gain 1 life for each of that spell's colors\. Do this only once each turn\.$/i))) { add('p:cast', 'you gain X life', { pred: (c, ev) => { if (ev.controller !== c.controller) return false; const k = ((DB[ev.def] || {}).colors || []).length; if (!k || c.onceTurn === G.s.turn) return false; c.onceTurn = G.s.turn; return { x: k, amount: k }; } }); continue; }
      if ((q = line.match(/^Whenever you cast a spell that's ((?:white|blue|black|red|green)(?:, (?:or )?(?:white|blue|black|red|green))*), (.+)$/i))) { const CC = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }; const cs = q[1].toLowerCase().split(/,\s*(?:or\s+)?/).map((w) => CC[w.trim()]).filter(Boolean); add('p:cast', q[2], { pred: (c, ev) => ev.controller === c.controller && ((DB[ev.def] || {}).colors || []).some((x) => cs.includes(x)) }); continue; }
      if ((q = line.match(/^Whenever a player casts an artifact, instant, or sorcery spell, (.+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => /\b(?:Artifact|Instant|Sorcery)\b/.test((DB[ev.def] || {}).typeLine || '') }); continue; }
      // Jon Irenicus
      if ((q = line.match(/^Whenever a creature you own but don't control attacks, (.+)$/i))) { add('p:attacks', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.owner === c.controller && t.controller !== c.controller; } }); continue; }
      // Mila
      if ((q = line.match(/^Whenever an opponent attacks one or more planeswalkers you control, (.+)$/i))) { add('p:attacks', q[1], { pred: (c, ev) => { const tg = card(ev.target); return !!tg && tg.controller === c.controller && isType(tg, 'Planeswalker') && onceKey(c, 'mila'); } }); continue; }
      // Argent Dais
      if ((q = line.match(/^Whenever two or more creatures attack, (.+)$/i))) { add('p:youAttack', q[1], { pred: () => Object.values(G.s.cards).filter((x) => x.zone === 'battlefield' && x.attacking).length >= 2 }); continue; }
      // Elrond
      if ((q = line.match(/^Whenever you activate an ability of a creature, (.+)$/i))) { add('p:activated', q[1], { pred: (c, ev) => ev.controller === c.controller && !!card(ev.iid) && isCreature(card(ev.iid)) }); continue; }
      // Standstill
      if ((q = line.match(/^When a player casts a spell, sacrifice ~\. If you do, each of that player's opponents draws three cards\.$/i))) { add('p:cast', "sacrifice ~. each of that player's opponents draws three cards.", { pred: (c, ev) => ({ thatPlayer: ev.controller }) }); continue; }
      // Flesh Reaver
      if ((q = line.match(/^Whenever ~ deals damage to a creature or opponent, ~ deals that much damage to you\.$/i))) { add('p:dealsDamage', '~ deals X damage to you', { pred: (c, ev) => ev.iid === c.iid && ev.other && isCreature(card(ev.other) || { def: null, grants: [] }) && (ev.amount || 0) > 0 && { x: ev.amount, amount: ev.amount } }); add('p:dealsDamagePlayer', '~ deals X damage to you', { pred: (c, ev) => ev.iid === c.iid && ev.player !== c.controller && (ev.amount || 0) > 0 && { x: ev.amount, amount: ev.amount } }); continue; }
      // Bristlebane Battler
      if ((q = line.match(/^Whenever another creature you control enters while ~ has a -1\/-1 counter on it, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.iid !== c.iid && t.controller === c.controller && isCreature(t) && ((c.counters || {})['-1/-1'] || 0) > 0; } }); continue; }
      // Michiko Konda
      if ((q = line.match(/^Whenever a source an opponent controls deals damage to you, (that player sacrifices a permanent of their choice\.)$/i))) { add('p:dealsDamagePlayer', q[1], { pred: (c, ev) => { const sc = card(ev.iid); return ev.player === c.controller && !!sc && opponents(c.controller).includes(sc.controller) && { thatPlayer: sc.controller }; } }); continue; }
      // Grievous Wound
      if ((q = line.match(/^Whenever enchanted player is dealt damage, they lose half their life, rounded up\.$/i))) { add('p:dealsDamagePlayer', 'that player loses half their life, rounded up', { pred: (c, ev) => ev.player === c.attachedTo && { thatPlayer: ev.player } }); continue; }
      // Eldrazi Repurposer
      if ((q = line.match(/^When you cast ~ and when ~ dies, (.+)$/i))) { add('castSelf', q[1], { self: true }); add('dies', q[1], { self: true }); continue; }
      // Thran Vigil, Dredger's Insight
      if ((q = line.match(/^Whenever one or more artifact and\/or creature cards leave your graveyard( during your turn)?, (.+)$/i))) { const mt = !!q[1]; add('p:leftGraveyard', q[2], { pred: (c, ev) => ev.owner === c.controller && (!mt || G.s.active === c.controller) && (ev.defs || []).some((d) => /\b(?:Artifact|Creature)\b/.test(tlOf(d))) && onceKey(c, 'lgy2') }); continue; }
      // Carth the Lion
      if ((q = line.match(/^Whenever ~ enters or a planeswalker you control dies, (.+)$/i))) { add('enters', q[1], { self: true }); add('p:dies', q[1], { pred: (c, ev) => ev.controller === c.controller && /Planeswalker/.test(tlOf(ev.def, ev.face)) }); continue; }
      // ---- batch E triggers
      const hasEq = (t) => Object.values(G.s.cards).some((e) => e.zone === 'battlefield' && e.attachedTo === t.iid && /Equipment/.test(DB[e.def].typeLine || ''));
      if ((q = line.match(/^Whenever equipped creature becomes blocked, it deals (\d+) damage to each creature blocking it\.$/i))) { add('p:blocked', `equipped creature deals ${q[1]} damage to each creature blocking it`, { pred: (c, ev) => c.attachedTo === ev.iid && { blockers: ev.blockers || [] } }); continue; } // Trailblazer's Torch
      if ((q = line.match(/^Whenever enchanted opponent draws a card, (.+)$/i))) { add('p:draw', q[1], { pred: (c, ev) => c.attachedTo === ev.pid }); continue; } // Psychic Possession
      if ((q = line.match(/^Whenever one or more ([A-Z]\w+) you control attack a player, (.+)$/i))) { const k = q[1].replace(/s$/, ''); add('p:attacks', q[2], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && (/^token$/i.test(k) ? !!t.token : /^creature$/i.test(k) ? isCreature(t) : hasSubtype(t, k)) && isPlayer(ev.target || ev.defender) && onceKey(c, 'atk'); } }); continue; } // Attuma
      if ((q = line.match(/^Whenever one or more noncreature, nonland permanents you control enter, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && !isCreature(t) && !isLand(t) && onceKey(c, 'ent'); } }); continue; } // Builder's Talent
      if ((q = line.match(/^Whenever equipped creature becomes tapped, (.+)$/i))) { add('p:tapped', q[1], { pred: (c, ev) => c.attachedTo === ev.iid }); continue; } // Hawkeye's Bow
      // Betrayal, Contaminated Ground, Spreading Algae, Psychic Venom: "Whenever enchanted land/creature becomes tapped, …"
      if ((q = line.match(/^When(?:ever)? enchanted (creature|land) becomes tapped, (.+)$/i))) { add('p:tapped', q[2], { pred: (c, ev) => { if (c.attachedTo !== ev.iid) return false; const t = card(ev.iid); return { it: { iid: ev.iid }, thatPlayer: t ? t.controller : undefined }; } }); continue; }
      if ((q = line.match(/^Whenever ~ or another artifact creature dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => DB[ev.def] && /Artifact/.test(DB[ev.def].faces[ev.face || 0].typeLine || '') && (ev.type === 'dies' || /Creature/.test(DB[ev.def].faces[ev.face || 0].typeLine || '')), selfGone: true }); continue; } // Dross Scorpion
      if ((q = line.match(/^Whenever a creature becomes the target of a spell or ability, destroy that creature\.$/i))) { add('p:becomesTarget', 'destroy it', { pred: (c, ev) => { const t = card(ev.iid); return !!t && isCreature(t) && { it: { iid: t.iid } }; } }); continue; } // Horobi
      if ((q = line.match(/^Whenever a land is tapped for mana, return it to its owner's hand\.$/i))) { add('p:manaTapped', "return it to its owner's hand", { pred: (c, ev) => !!ev.land && { it: { iid: ev.iid } } }); continue; } // Storm Cauldron
      if ((q = line.match(/^Whenever an opponent activates an ability that isn't a mana ability, (.+)$/i))) { add('p:activated', q[1], { pred: (c, ev) => opponents(c.controller).includes(ev.controller) && { thatPlayer: ev.controller } }); continue; } // Flamescroll Celebrant
      if ((q = line.match(/^Whenever you and\/or at least one permanent you control becomes the target of a spell or ability an opponent controls, (.+)$/i))) { add('p:becomesTarget', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && opponents(c.controller).includes(ev.controller) && onceKey(c, 'lt') && { thatPlayer: ev.controller }; } }); add('p:playerTargeted', q[1], { pred: (c, ev) => ev.pid === c.controller && opponents(c.controller).includes(ev.controller) && onceKey(c, 'lt') && { thatPlayer: ev.controller } }); continue; } // Leyline of Combustion
      if ((q = line.match(/^Whenever a legendary creature with counters on it dies, draw a card for each counter on it\. You lose 2 life\.$/i))) { add('p:dies', 'draw X cards. You lose 2 life.', { pred: (c, ev) => { const k = Object.values(ev.counters || {}).reduce((a, v) => a + Math.max(0, v), 0); return k > 0 && DB[ev.def] && /Legendary/.test(DB[ev.def].typeLine || '') && (ev.type === 'dies' || /Creature/.test(DB[ev.def].faces[ev.face || 0].typeLine || '')) && { x: k, amount: k }; } }); continue; } // Cleopatra
      // ---- batch D triggers
      if ((q = line.match(/^Whenever you draw a card, (each opponent mills (?:two|a|one|three) cards?\.)$/i))) { add('p:draw', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; } // Aether Syphon
      if ((q = line.match(/^Whenever a Sliver deals damage, its controller gains that much life\.$/i))) { add('p:dealsDamage', 'that player gains X life', { pred: (c, ev) => { const t = card(ev.iid); return !!t && hasSubtype(t, 'Sliver') && (ev.amount || 0) > 0 && { thatPlayer: t.controller, x: ev.amount, amount: ev.amount }; } }); add('p:dealsDamagePlayer', 'that player gains X life', { pred: (c, ev) => { const t = card(ev.iid); return !!t && hasSubtype(t, 'Sliver') && (ev.amount || 0) > 0 && { thatPlayer: t.controller, x: ev.amount, amount: ev.amount }; } }); continue; } // Essence Sliver
      if ((q = line.match(/^Whenever a creature without flying attacks you or a planeswalker you control, ~ deals 1 damage to that creature\.$/i))) { add('p:attacks', '~ deals 1 damage to that creature', { pred: (c, ev) => { const t = card(ev.iid); const tg = ev.target; const toMe = tg === c.controller || (card(tg) && card(tg).controller === c.controller); return !!t && toMe && !hasKw(t, 'flying') && { it: { iid: t.iid } }; } }); continue; } // Circle of Flame
      if ((q = line.match(/^Whenever a noncreature artifact is sacrificed or destroyed, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'graveyard' && DB[ev.def] && /Artifact/.test(DB[ev.def].faces[ev.face || 0].typeLine || '') && !(ev.creature !== undefined ? ev.creature : /Creature/.test(DB[ev.def].faces[ev.face || 0].typeLine || '')) }); continue; } // Jaws
      if ((q = line.match(/^Whenever your commander is put into the command zone from anywhere, (.+)$/i))) { add('p:toCommand', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; } // Myth Unbound
      if ((q = line.match(/^Whenever ~ or another snow permanent you control enters, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && t.controller === c.controller && /\bSnow\b/.test(DB[t.def].typeLine || ''); } }); continue; } // Marit Lage's Slumber
      if ((q = line.match(/^Whenever you roll a (\d+), (.+)$/i))) { const v = +q[1]; add('p:dieRolled', q[2], { pred: (c, ev) => ev.pid === c.controller && ev.result === v }); continue; } // Night Shift of the Living Dead
      // ---- batch C triggers
      if ((q = line.match(/^Whenever a creature attacks, ~ deals 1 damage to it\.$/i))) { add('p:attacks', '~ deals 1 damage to that creature', { pred: (c, ev) => ({ it: { iid: ev.iid }, that: ev.iid }) }); continue; } // Caltrops
      if ((q = line.match(/^Whenever a nonbasic land an opponent controls enters, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const t = card(ev.iid); return !!t && opponents(c.controller).includes(t.controller) && isLand(t) && !/\bBasic\b/.test(DB[t.def].typeLine || ''); } }); continue; } // Spectrum Sentinel
      if ((q = line.match(/^Whenever a creature dies or a creature card is put into a graveyard from a library, (.+)$/i))) { add('p:dies', q[1], { pred: () => true }); add('p:mill', q[1], { pred: (c, ev) => (ev.ids || []).some((i) => card(i) && /Creature/.test(DB[card(i).def].faces[0].typeLine || '')) }); continue; } // Dreadhound
      if ((q = line.match(/^Whenever enchanted player draws a card, (.+)$/i))) { add('p:draw', q[1], { pred: (c, ev) => c.attachedTo === ev.pid && { thatPlayer: ev.pid } }); continue; } // Curse of Fool's Wisdom
      if ((q = line.match(/^Whenever you gain life for the first time during each of your turns, (.+)$/i))) { add('p:lifeGained', q[1], { pred: (c, ev) => { if (ev.pid !== c.controller || G.s.active !== c.controller) return false; if (c.onceTurn === G.s.turn) return false; c.onceTurn = G.s.turn; return true; } }); continue; } // Cat Collector
      // Sewer Nemesis
      if (/^As ~ enters, choose a player\.$/i.test(line)) {
        add('enters', '', { self: true, fn: async (ctx, hit) => {
          const me = card(hit.src.iid);
          if (!me) return [];
          const ps = seats().filter((p) => G.s.players[p] && !G.s.players[p].lost);
          let pick;
          if (isAI(ctx.me)) pick = [...ps].sort((a2, b2) => cardsIn(b2, 'graveyard').length - cardsIn(a2, 'graveyard').length)[0];
          else { const a = await T.choosers[ctx.me].choose({ prompt: `${cardName(me)}: choose a player`, options: ps.map((p) => ({ label: seatName(p) })), aiPick: () => 0 }); pick = ps[a] || ps[0]; }
          me.chosenPlayers = [pick];
          me.chosenPlayer = pick; G.s.bfv = (G.s.bfv || 0) + 1;
          return [`chooses ${seatName(pick)}`];
        } });
        continue;
      }
      if ((q = line.match(/^Whenever the chosen player casts a spell, (.+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => (c.chosenPlayers || [])[0] === ev.controller && { thatPlayer: ev.controller } }); continue; }
      // Battle Mammoth
      if ((q = line.match(/^Whenever a permanent you control becomes the target of a spell or ability an opponent controls, (.+)$/i))) { add('p:becomesTarget', q[1], { pred: (c, ev) => { const t0 = card(ev.iid); return !!t0 && t0.controller === c.controller && ev.controller !== c.controller && { thatPlayer: ev.controller }; } }); continue; }
      // Dissipation Field
      if ((q = line.match(/^Whenever a permanent deals damage to you, (.+)$/i))) { add('p:dealsDamagePlayer', q[1], { pred: (c, ev) => ev.player === c.controller && !!card(ev.iid) && card(ev.iid).zone === 'battlefield' && { it: { iid: ev.iid } } }); continue; }
      // Firkraag: "if that creature had to attack this combat" (goaded)
      if ((q = line.match(/^Whenever a creature deals combat damage to one of your opponents, if that creature had to attack this combat, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => { const a = card(ev.iid); return !!a && opponents(c.controller).includes(ev.player) && isGoaded(a); } }); continue; }
      // Baeloth Barrityl
      if ((q = line.match(/^Whenever a goaded attacking or blocking creature dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => !!ev.wasGoaded && !!(ev.wasAttacking || ev.wasBlocking) }); continue; }
      // Sower of Discord
      if (/^As ~ enters, choose two players\.$/i.test(line)) {
        add('enters', '', { self: true, fn: async (ctx, hit) => {
          const me = card(hit.src.iid);
          if (!me) return [];
          const ps = seats().filter((p) => G.s.players[p] && !G.s.players[p].lost);
          let pick = [];
          if (isAI(ctx.me)) pick = [...opponents(ctx.me).filter((p) => ps.includes(p)), ctx.me].slice(0, 2);
          else { const a = await T.choosers[ctx.me].choose({ prompt: 'Choose the first player', options: ps.map((p) => ({ label: seatName(p) })), aiPick: () => 0 }); const rest = ps.filter((_, i) => i !== a); const b2 = await T.choosers[ctx.me].choose({ prompt: 'Choose the second player', options: rest.map((p) => ({ label: seatName(p) })), aiPick: () => 0 }); pick = [ps[a], rest[b2]]; }
          me.chosenPlayers = pick;
          return [`chooses ${pick.map((p) => seatName(p)).join(' and ')}`];
        } });
        continue;
      }
      if (/^Whenever damage is dealt to one of the chosen players, the other chosen player also loses that much life\.$/i.test(line)) {
        add('p:lifeLost', '', { pred: (c, ev) => ev.byDamage && ev.amount > 0 && (c.chosenPlayers || []).includes(ev.pid) && { thatPlayer: ev.pid, amount: ev.amount },
          fn: async (ctx, hit, ev) => { const o = (card(hit.src.iid).chosenPlayers || []).find((p) => p !== ev.pid); if (!o) return []; changeLife(o, -ev.amount); return [`${seatName(o)} loses ${ev.amount} life`]; } });
        continue;
      }
      // Hordewing Skaab: one trigger for the whole combat damage step, counting the opponents hit
      if ((q = line.match(/^Whenever one or more ([A-Z]\w+?)s you control deal combat damage to one or more of your opponents, (.+)$/))) {
        const sub = q[1];
        add('p:combatDamageAll', q[2], { pred: (c, ev) => { if (ev.controller !== c.controller) return false; const hit = Object.entries(ev.players || {}).filter(([v, srcs]) => opponents(c.controller).includes(v) && srcs.some((x) => card(x.iid) && hasSubtype(card(x.iid), sub))); return hit.length > 0 && { amount: hit.length }; } });
        continue;
      }
      // Danny Pink: "Whenever one or more counters are put on ~ for the first time each turn, draw a card."
      if ((q = line.match(/^Whenever one or more counters are put on ~ for the first time each turn, (.+)$/i))) { add('p:counterPut', q[1], { pred: (c, ev) => { if (ev.iid !== c.iid || !(ev.n > 0) || c.firstAnyCtr === G.s.turn) return false; c.firstAnyCtr = G.s.turn; return true; } }); continue; }
      // U.S.S. Enterprise-D: "Whenever one or more charge counters are put on ~ for the first time each turn, …"
      if ((q = line.match(/^Whenever one or more ([a-z+\/0-9-]+) counters are put on ~ for the first time each turn, (.+)$/i))) {
        const kind = q[1].toLowerCase();
        add('p:counterPut', q[2], { pred: (c, ev) => { if (ev.iid !== c.iid || ev.kind !== kind || !(ev.n > 0)) return false; const key = G.s.turn; if (c.firstCtrTurn === key) return false; c.firstCtrTurn = key; return true; } });
        continue;
      }
      // Coveted Jewel: "Whenever one or more creatures an opponent controls attack you and aren't blocked, that player draws three cards and gains control of ~. Untap it."
      if (/^Whenever one or more creatures an opponent controls attack you and aren't blocked, that player draws three cards and gains control of (?:~|this artifact)\. Untap it\.$/i.test(line)) {
        add('p:unblocked', '', { pred: (c, ev) => { const a = card(ev.iid); if (!a || ev.defender !== c.controller || a.controller === c.controller) return false; const key = G.s.turn + ':' + ((G.s.combatNo || {})[a.controller] || 0) + ':' + a.controller; if (c.jewelKey === key) return false; c.jewelKey = key; return { thatPlayer: a.controller }; },
          fn: async (ctx, hit) => { const me = card(hit.src.iid); const who = hit.thatPlayer; if (!me || me.zone !== 'battlefield' || !who) return []; drawCards(who, 3); move(me.iid, 'battlefield', { controller: who }); me.zone = 'battlefield'; me.tapped = false; return [`${nameTag(me)} goes to ${seatName(who)} (untapped)`]; } });
        continue;
      }
      // Mindblade Render: "Whenever your opponents are dealt combat damage, if any of that damage was dealt by a Warrior, ..."
      if ((q = line.match(/^Whenever your opponents are dealt combat damage, if any of that damage was dealt by an? ([A-Z]\w+), (.+)$/))) {
        const sub = q[1];
        add('p:combatDamageAll', q[2], { pred: (c, ev) => Object.entries(ev.players || {}).some(([v, srcs]) => opponents(c.controller).includes(v) && srcs.some((x) => x.amount > 0 && card(x.iid) && hasSubtype(card(x.iid), sub))) });
        continue;
      }
      // Glowing One
      if ((q = line.match(/^Whenever an opponent mills a nonland card, (.+)$/i))) { add('p:mill', q[1], { pred: (c, ev) => ev.pid !== c.controller && (ev.ids || []).some((i) => card(i) && !isLand(card(i))) && { thatPlayer: ev.pid } }); continue; } // Infesting Radroach
      if ((q = line.match(/^Whenever a player mills a nonland card, (.+)$/i))) { add('mill', q[1], { anyPlayer: true, kind: 'nonland', perCard: true }); continue; }
      // Lynde, Cheerful Tormentor
      if ((q = line.match(/^Whenever a Curse is put into your graveyard from the battlefield, (.+)$/i))) { add('dies', q[1], { kind: 'curse', anyPermanent: true, ownedByMe: true }); continue; }
      // Overencumbered
      if ((q = line.match(/^At the beginning of combat on enchanted opponent's turn, (.+)$/i))) { add('beginCombat', q[1], { whose: 'enchanted' }); continue; }
      // Parnesse (first ability: like ward, handled where targets are chosen)
      // Kira, the Glasskites, Unsettled Mariner: done while the target is being chosen (effects.js pickTargets)
      if (/^Whenever (?:~|this creature|you|you or a permanent you control) becomes? the target of a spell or ability(?: for the first time each turn| an opponent controls)?, counter that spell or ability(?: unless its controller pays \{\d+\})?\.$/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      if (/^Whenever you or a permanent you control becomes the target of a spell or ability an opponent controls, counter that spell or ability unless that player pays (\d+) life\.$/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      // Unbound Flourishing
      if ((q = line.match(/^Whenever you cast an instant or sorcery spell or activate an ability, if that spell's mana cost or that ability's activation cost contains \{X\}, (.+)$/i))) { add('cast', q[1], { spell: 'instant or sorcery', mine: true, hasX: true }); continue; }
      // Talion: "Whenever an opponent casts a spell with mana value, power, or toughness equal to the chosen number"
      if ((q = line.match(/^Whenever an opponent casts a spell with mana value, power, or toughness equal to the chosen number, (.+)$/i))) {
        add('p:cast', q[1], { pred: (c, ev) => { if (c.chosenNumber == null || !opponents(c.controller).includes(ev.controller)) return false; const d = DB[ev.def || (card(ev.iid) || {}).def]; if (!d) return false; const f0 = d.faces[ev.face || 0] || d.faces[0]; const k = c.chosenNumber; return ((d.cmc || 0) === k || +f0.power === k || +f0.toughness === k) && { thatPlayer: ev.controller }; } });
        continue;
      }
      if ((q = line.match(/^Whenever you cast a permanent spell with a mana cost that contains \{X\}, (.+)$/i))) { add('cast', q[1], { spell: 'permanent', mine: true, hasX: true }); continue; }
      // Storm, Queen of Wakanda
      if ((q = line.match(/^Whenever a creature with flying attacks you, (.+)$/i))) { add('attacks', q[1], { attacksMeFlying: true }); continue; }
      // The Fantasticar
      if ((q = line.match(/^Whenever you cast your fourth noncreature spell each turn, (.+)$/i))) { add('cast', q[1], { spell: 'noncreature', mine: true, nthNoncreature: 4 }); continue; }
      // Zurzoth
      if ((q = line.match(/^Whenever an opponent draws their first card each turn, (.+)$/i))) { add('draw', q[1], { who: 'an opponent', nthDraw: 1 }); continue; }
      // Mirrorwing Dragon
      // Feather, Radiant Arbiter: copies chosen as the spell picks its target (effects.js pickTargets)
      // Captain America, Living Legend: "Whenever a creature you control becomes tapped during your turn, if it's the first time that creature has become tapped this turn, untap it."
      if ((q = line.match(/^Whenever a creature you control becomes tapped during your turn, if it's the first time that creature has become tapped this turn, (.+)$/i))) {
        add('p:tapped', q[1], { pred: (c, ev) => { const x = card(ev.iid); if (!x || x.controller !== c.controller || G.s.active !== c.controller || !isCreature(x)) return false; if (x.capFirstTap === G.s.turn) return false; x.capFirstTap = G.s.turn; return { it: { iid: x.iid } }; } });
        continue;
      }
      // Baral, Chief of Compliance
      if ((q = line.match(/^Whenever a spell or ability you control counters a spell, (.+)$/i))) { add('p:counteredSpell', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      if (/^When you control no [^,]+, sacrifice (?:~|this [a-z]+)\.$/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; } // Dandân & co. (state.js stateBased)
      if (/^Whenever an ability of equipped creature is activated, if it isn't a mana ability, copy that ability\./i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; } // Illusionist's Bracers (cast.js abilityCopiers)
      if (/^Whenever you cast a noncreature spell that targets only ~, you may choose any number of other creatures that spell could target and pay \{2\} for each of those creatures\./i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      // Danitha, Sword of Hope
      if ((q = line.match(/^Whenever you cast an Equipment spell or a spell that targets a creature you control, (.+)$/i))) {
        add('p:cast', q[1], { pred: (c, ev) => ev.controller === c.controller && /\bEquipment\b/.test((DB[ev.def] || {}).typeLine || '') && c.aimTurn !== G.s.turn && !!(c.aimTurn = G.s.turn) });
        add('spellTargets', q[1], { caster: 'you cast', kindOfSpell: '', aims: targetWord('a creature you control', false), onceTurn: true });
        continue;
      }
      // Heroic, Repartee, Season of Growth, Frontline Heroism …: "Whenever you cast [an instant or sorcery] spell that targets …"
      if ((q = line.match(/^Whenever (you cast|a player casts|an opponent casts) (an?|another) (instant or sorcery |noncreature |aura )?spell (?:that targets|with) (only )?(.+?), (.+)$/i)) && !/^mana value|^(?:power|toughness|flash|convoke|cascade|\{|infect|flying|an adventure)|^one or more [a-z]+ mana symbols/i.test(q[5]) && !/ or activate an ability/i.test(q[5]) && !(/^~$/.test(q[5]) && /cop(?:y|ies) that spell for each other/i.test(q[6])) && targetWord(q[5], !!q[4])) {
        add('spellTargets', q[6].replace(/^if you control one or more other creatures that spell could target, choose one of those creatures\. Copy that spell\. The copy targets the chosen creature\.$/i, 'copy that spell. You may choose new targets for the copy.'), { caster: q[1].toLowerCase(), kindOfSpell: (q[3] || '').trim().toLowerCase(), aims: targetWord(q[5], !!q[4]), onceTurn: /triggers only once each turn/i.test(line) });
        continue;
      }
      // Mirrorwing Dragon / Zada: copied as the spell picks its target (effects.js pickTargets), not as a trigger
      if (/^Whenever (?:a player casts|you cast) an instant or sorcery spell that targets only ~, (?:that player copies|copy) that spell for each other creature (?:they|you) control that the spell could target\. Each copy targets a different one of those creatures\.$/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      if (false) { out.push({ event: 'becomesTarget', self: true, spellOnly: true, mirrorwing: true, raw: line, fn: async (ctx, hit, ev) => {
        const sp = ev && ev.spell && card(ev.spell);
        if (!sp || !/Instant|Sorcery/.test(DB[sp.def].faces[0].typeLine || '')) return [];
        // "targets only this creature": the spell chose no other target
        if ((ev.tlog || []).length !== 1) return [];
        const caster = ev.controller;
        const others = cardsIn(caster, 'battlefield').filter((c) => isCreature(c) && c.iid !== hit.src.iid);
        const did = [];
        for (const o of others) { const d = await resolveEffects(spellText(sp), { ...sp, controller: caster }, { me: caster, choosers: T.choosers, castFree: T.castFree, forcePick: o.iid, x: sp.xPaid || 0, forced: true, modes: sp.modesPicked || undefined, noDilemma: true }); did.push(`copy at ${nameTag(o)}${d.length ? ': ' + d.join('; ') : ''}`); }
        return did;
      } }); continue; }
      // Giggling Skitterspike
      if ((q = line.match(/^Whenever ~ attacks, blocks, or becomes the target of a spell, (.+)$/i))) { add('attacks', q[1], { self: true }); add('blocks', q[1], { self: true }); add('becomesTarget', q[1], { self: true, spellOnly: true }); continue; }
      // Trouble in Pairs
      if ((q = line.match(/^Whenever an opponent attacks you with two or more creatures, draws their second card each turn, or casts their second spell each turn, (.+)$/i))) { add('youAttack', q[1], { oppAttacksMe: 2 }); add('draw', q[1], { who: 'an opponent', nthDraw: 2 }); add('cast', q[1], { spell: '', theirs: true, second: true }); continue; }
      // Daredevil, Fearless Fighter
      if ((q = line.match(/^Whenever a source you control deals damage to you, (.+)$/i))) { add('dealsDamage', q[1], { anySourceMine: true, toSelf: true }); continue; }
      // Marvo, Deep Operative
      if ((q = line.match(/^Whenever you win a clash, (.+)$/i))) { add('clashWon', q[1], {}); continue; }
      // Turf War
      if ((q = line.match(/^Whenever a creature deals combat damage to a player, (if .+)$/i))) { add('combatDamagePlayer', q[1], { anyCreatureAny: true }); continue; }
      // Tetzin, Gnome Champion
      if ((q = line.match(/^Whenever ~ or another double-faced artifact you control enters, (.+)$/i))) { add('enters', q[1], { self: true }); add('enters', q[1], { mine: true, other: true, dfcArt: true }); continue; }
      // Avatar Aang
      if ((q = line.match(/^Whenever you waterbend, earthbend, firebend, or airbend, (.+)$/i))) { add('bend', q[1], {}); continue; }
      // Rohirrim Chargers
      if ((q = line.match(/^Whenever you exert a creature, (.+)$/i))) { add('exerted', q[1], {}); continue; }
      // Vivi's Persistence / Endless Ranks of HYDRA (from the graveyard too)
      if ((q = line.match(/^Whenever your commander enters or attacks, (.+)$/i))) { add('enters', q[1], { commander: 'own' }); add('attacks', q[1], { commander: 'own' }); continue; }
      // Squall, Gunblade Duelist
      // Party Dude
      if ((q = line.match(/^Whenever one or more of your opponents (?:is|are) attacked, (.+)$/i))) { add('p:youAttack', q[1], { pred: (c, ev) => { const foes = opponents(c.controller), t = (G.s.combat || {}).targets || {}; return foes.includes(ev.defender) || ((G.s.combat || {}).attackers || []).some((i) => foes.includes(t[i])); } }); continue; }
      if ((q = line.match(/^Whenever one or more creatures attack one of your opponents, if any of those creatures have power or toughness equal to the chosen number, (.+)$/i))) { add('youAttack', q[1], { chosenNumberAtk: true }); continue; }
      // Seifer, Balamb Rival
      if ((q = line.match(/^Whenever a creature attacking one of your opponents becomes blocked by (two|three) or more creatures, (.+)$/i))) { add('blocked', q[2], { attackingMyOpp: true, minBlockers: q[1] === 'two' ? 2 : 3 }); continue; }
      // Loki, God of Mischief
      if ((q = line.match(/^Whenever a player or permanent becomes the target of an ability you control, (.+)$/i))) { add('abilityTargets', q[1], {}); continue; }
      // Firebender Ascension: handled where attack triggers are gathered (matches)
      if ((q = line.match(/^Whenever a creature you control attacking causes a triggered ability of that creature to trigger, (.+)$/i))) { add('ascensionMarker', q[1], {}); continue; }

      // Satoru Umezawa: "Whenever you activate a ninjutsu ability, …"
      if ((q = line.match(/^Whenever you activate a ninjutsu ability, (.+?)(?: This ability triggers only once each turn\.)?$/i))) {
        add('p:ninjutsu', q[1], { pred: (c, ev) => ev.controller === c.controller, oncePerTurn: /only once each turn/i.test(line) });
        continue;
      }
      // Sigurd, Jarl of Ravensthorpe: "Whenever you put a lore counter on a Saga you control, …"
      if ((q = line.match(/^Whenever you put (?:a|one or more) lore counters? on a Saga you control, (.+)$/i))) {
        add('p:counterPut', q[1], { pred: (c, ev) => { const t = card(ev.iid); return ev.kind === 'lore' && ev.n > 0 && !!t && t.controller === c.controller && hasSubtype(t, 'Saga') && (ev.by || t.controller) === c.controller; } });
        continue;
      }
      if ((q = line.match(/^Whenever you put (?:a|one or more) counters? on (?:a|an|one or more) ([A-Z][\w-]+(?:, [A-Z][\w-]+)*,? or [A-Z][\w-]+|[^,]+?)(?: you control)?, (.+)$/))) { add('counterPut', q[2], { anyKind: true, kindF: kindWords(q[1]) }); continue; }
      // Abomination: "Whenever a Gamma or Villain you control deals combat damage to a player"
      if ((q = line.match(/^Whenever an? ([A-Z][\w-]+) or ([A-Z][\w-]+) you control deals combat damage to a player, (.+)$/))) { add('combatDamagePlayer', q[3], { anyOfMine: true, kind: `${q[1].toLowerCase()} or ${q[2].toLowerCase()}` }); continue; }
      // Aang, at the Crossroads
      if ((q = line.match(/^When(?:ever)? another creature you control leaves the battlefield, (.+)$/i))) { add('leaves', q[1], { mine: true, kind: 'creature' }); continue; }
      // Fangorn: "Whenever one or more Treefolk you control attack"
      // The Earth King: "Whenever one or more creatures you control with power 4 or greater attack, …" (that many = how many)
      if ((q = line.match(/^Whenever one or more creatures you control with power (\d+) or greater attack, (.+)$/i))) { add('youAttack', q[2], { powerAtLeast: +q[1] }); continue; }
      // Ob Nixilis, Captive Kingpin: "Whenever one or more opponents each lose exactly 1 life, …" (once for life lost at the same moment)
      if ((q = line.match(/^Whenever one or more opponents each lose exactly (\d+) life, (.+)$/i))) { const n = +q[1]; add('p:lifeLost', q[2], { pred: (c, ev) => {
        if (ev.pid === c.controller || ev.amount !== n || !opponents(c.controller).includes(ev.pid)) return false;
        const k = c.iid + '|' + (ev.tick || Math.random());
        if (G.s.onceTick && G.s.onceTick[k]) return false;
        G.s.onceTick = { [k]: true };
        return true;
      } }); continue; }
      if ((q = line.match(/^Whenever one or more ([A-Z][\w-]+) you control attack, (.+)$/))) { add('youAttack', q[2], { kindCount: q[1] }); continue; }
      // Fire Lord Azula
      if ((q = line.match(/^Whenever you cast a spell while ~ is attacking, (.+)$/i))) { add('cast', q[1], { spell: '', mine: true, whileAttacking: true }); continue; }
      // Mirkwood Bats
      if ((q = line.match(/^Whenever you create or sacrifice a token, (.+)$/i))) { add('tokensCreated', q[1]); add('sacrificed', q[1], { kind: 'token', who: 'you' }); continue; }
      // Necklace of Girion
      if ((q = line.match(/^Whenever you cast an? ([a-z]+) spell and whenever an? ([A-Z][a-z]+) you control enters, (.+)$/))) { add('cast', q[3], { spell: q[1], mine: true }); add('enters', q[3], { mine: true, kind: q[2].toLowerCase() }); continue; }
      // Noctis
      if ((q = line.match(/^Whenever a creature you control enters during combat, (.+)$/i))) { add('enters', q[1], { mine: true, kind: 'creature', duringCombat: true }); continue; }
      // Orcish Bowmasters
      if ((q = line.match(/^When ~ enters and whenever an opponent draws a card except the first one they draw in each of their draw steps, (.+)$/i))) { add('enters', q[1], { self: true }); add('draw', q[1], { who: 'an opponent', notFirstInDrawStep: true }); continue; }
      // Smaug the Impenetrable
      if ((q = line.match(/^Whenever ~ is dealt noncombat damage, (.+)$/i))) { add('dealtDamage', q[1], { self: true, noncombat: true }); continue; }
      // The Great Goblin: "Whenever another Goblin, Orc, or Army you control dies"
      if ((q = line.match(/^Whenever another ([A-Z][\w-]+(?:, [A-Z][\w-]+)*,? or [A-Z][\w-]+) you control dies, (.+)$/))) { add('dies', q[2], { other: true, mine: true, kind: kindWords(q[1]) }); continue; }
      // Witch-king of Angmar
      if ((q = line.match(/^Whenever one or more creatures deal combat damage to you, (.+)$/i))) { add('combatDamagedMe', q[1], {}); continue; }
      // Thor, Guardian of Midgard
      if ((q = line.match(/^Whenever a source you control deals noncombat damage to an opponent, (.+)$/i))) { add('dealsDamage', q[1], { anySourceMine: true, noncombat: true, toOpp: true }); continue; }
      // Edea
      // "Whenever an enchanted creature / equipped creature / outlaw / creature token dies", "… with flying / shadow / one or more counters on it dies", "another creature you own dies"
      if ((q = line.match(/^Whenever (an?|another) (enchanted creature|equipped creature|outlaw|creature token|creature)( you control| you own| an opponent controls)?( with (?:flying|shadow|one or more counters on it))? dies, (.+)$/i)) && (!/^creature$/i.test(q[2]) || q[4] || /own/i.test(q[3] || ''))) {
        const other = /another/i.test(q[1]), what = q[2].toLowerCase(), whose = (q[3] || '').trim().toLowerCase(), wth = (q[4] || '').trim().toLowerCase();
        add('p:dies', q[5], { pred: (c, ev) => {
          if (other && ev.iid === c.iid) return false;
          if (whose === 'you control' && ev.controller !== c.controller) return false;
          if (whose === 'you own' && ev.owner !== c.controller) return false;
          if (whose === 'an opponent controls' && !opponents(c.controller).includes(ev.controller)) return false;
          const dead = card(ev.iid) || { iid: ev.iid, def: ev.def, face: ev.face, owner: ev.owner, grants: [] };
          const was = { ...dead, zone: 'battlefield', counters: ev.counters || {}, controller: ev.controller, token: ev.token, ...(ev.granted ? { extraText: ev.granted } : {}) };
          if (what === 'creature token' && !ev.token) return false;
          if (what === 'outlaw' && !['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'].some((t) => hasSubtype(was, t))) return false;
          if (/^e/.test(what) && !(ev.attached || []).some((i) => card(i) && new RegExp(/^ench/.test(what) ? '\\bAura\\b' : '\\bEquipment\\b').test(tlOf(card(i).def, card(i).face)))) return false;
          if (/flying|shadow/.test(wth) && !hasKw(was, wth.replace('with ', ''))) return false;
          const n = Object.values(ev.counters || {}).reduce((a, v) => a + Math.max(0, v), 0);
          if (/counters/.test(wth) && !n) return false;
          return { it: { iid: ev.iid }, thatPlayer: ev.controller, ...(/counters/.test(wth) ? { amount: n } : {}) };
        } });
        continue;
      }
      if ((q = line.match(/^Whenever a creature you control but don't own dies, (.+)$/i))) { add('dies', q[1], { mine: true, kind: 'creature', notOwnedDies: true }); continue; }
      // Venerated Rotpriest: "Whenever a creature you control becomes the target of a spell"
      if ((q = line.match(/^Whenever a creature you control becomes the target of a spell, (.+)$/i))) { add('becomesTarget', q[1], { sub: 'Creature', spellOnly: true, anyCaster: true }); continue; }
      // Heaped Harvest: "When ~ enters and when you sacrifice it"
      if ((q = line.match(/^When ~ enters and when you sacrifice it, (.+)$/i))) { add('enters', q[1], { self: true }); add('p:sacrificed', q[1], { selfGone: true, pred: (c, ev) => ev.iid === c.iid }); continue; }
      // Zellix: "Whenever a player mills one or more creature cards"
      if ((q = line.match(/^Whenever a player mills one or more (creature|land|nonland|artifact) cards, (.+)$/i))) { add('mill', q[2], { kind: q[1].toLowerCase(), anyPlayer: true }); continue; }
      // Elrond: "Whenever a creature you control with a +1/+1 counter on it becomes the target of a spell or ability an opponent controls"
      if ((q = line.match(/^Whenever a creature you control with an? ([+\-\d\/a-z]+) counter on it becomes the target of a spell or ability an opponent controls, (.+)$/i))) { add('becomesTarget', q[2], { sub: 'Creature', withCounter: q[1], oppOnly: true }); continue; }
      // Éomer
      if ((q = line.match(/^Whenever one or more other attacking ([a-z]+ )?creatures you control die, (.+)$/i))) { add('dies', q[2], { other: true, mine: true, kind: (q[1] || '').trim() ? (q[1] || '').trim() + ' creature' : 'creature', attackingOnly: true }); continue; }
      // The Sensational She-Hulk
      if ((q = line.match(/^Whenever a creature you control is dealt damage, (.+)$/i))) { add('dealtDamage', q[1], { anyMineDealt: true }); continue; }
      // Rinoa
      if ((q = line.match(/^Whenever one or more attacking creatures you control die, (.+)$/i))) { add('dies', q[1], { mine: true, kind: 'creature', attackingOnly: true }); continue; }
    }
    // enters
    if ((m = line.match(/^When(?:ever)? ~ enters(?: the battlefield)? or leaves the battlefield, (.+)$/i))) {
      add('enters', m[1], { self: true });
      add('leaves', m[1], { self: true });
    } else if ((m = line.match(/^When(?:ever)? ~ enters(?: the battlefield)? and at the beginning of your upkeep, (.+)$/i))) {
      add('enters', m[1], { self: true });
      add('upkeep', m[1], { whose: 'your' });
    } else if ((m = line.match(/^When(?:ever)? ~ enters(?: the battlefield)? or is put into a graveyard from the battlefield, (.+)$/i))) {
      add('enters', m[1], { self: true });
      add('dies', m[1], { self: true, anyPermanent: true });
    } else if ((m = line.match(/^When(?:ever)? enchanted (?:creature|permanent) dies or is put into exile, (.+)$/i))) {
      add('dies', m[1], { attachedTo: true, orExile: true }); // Kaya's Ghostform
    } else if ((m = line.match(/^When(?:ever)? (?:enchanted|equipped) (?:creature|land) dies, (.+)$/i))) {
      add('dies', m[1], { attachedTo: true });
    } else if ((m = line.match(/^When(?:ever)? ~ is turned face up, (.+)$/i))) {
      add('turnedFaceUp', m[1], { self: true });
    } else if ((m = line.match(/^Whenever a source deals damage to ~, (.+)$/i))) {
      add('dealtDamage', m[1], { self: true }); // Phyrexian Obliterator
    } else if ((m = line.match(/^When(?:ever)? ~ is dealt damage, (.+)$/i))) {
      add('dealtDamage', m[1], { self: true });
    } else if ((m = line.match(/^When(?:ever)? (?:enchanted|equipped) creature is dealt damage, (.+)$/i))) {
      add('dealtDamage', m[1], { attachedTo: true });
    } else if ((m = line.match(/^Whenever ~ deals (\w+) or more damage, (.+)$/i))) {
      // Spinneret and Spiderling: "Whenever ~ deals 4 or more damage"
      add('dealsDamage', m[2], { self: true, minAmount: /^\d+$/.test(m[1]) ? +m[1] : { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 }[m[1].toLowerCase()] || 1 });
    } else if ((m = line.match(/^When(?:ever)? ~ deals damage(?: to a player| to an opponent)?, (.+)$/i)) && !/combat damage/i.test(line)) {
      add(/to a player|to an opponent/i.test(line) ? 'dealsDamagePlayer' : 'dealsDamage', m[1], { self: true, oppOnly: /to an opponent/i.test(line) });
    } else if ((m = line.match(/^Whenever (?:enchanted|equipped) creature deals damage, (.+)$/i))) {
      add('dealsDamage', m[1], { attachedTo: true });
    } else if ((m = line.match(/^Whenever (?:enchanted|equipped) creature deals damage to (a player|an opponent), (.+)$/i))) {
      // Curiosity, Ophidian Eye, Sigil of Sleep: any damage, combat or not
      add('dealsDamagePlayer', m[2], { attachedTo: true, oppOnly: /opponent/i.test(m[1]) });
    } else if ((m = line.match(/^Whenever ~ deals combat damage to a creature, (.+)$/i))) {
      add('combatDamageCreature', m[1], { self: true });
    } else if ((m = line.match(/^Whenever ~ and at least (one|two|three|\d+) other creatures? attack, (.+)$/i))) {
      add('attacks', m[2], { self: true, minAttackers: 1 + ({ one: 1, two: 2, three: 3 }[m[1].toLowerCase()] || +m[1]) });
    } else if ((m = line.match(/^Whenever one or more creatures you control with (counters on them|power (\d+) or greater) deal combat damage to a player, (.+)$/i))) {
      // Tidus, Yuna's Guardian / Tifa, Martial Artist
      add('combatDamageOnce', m[3], m[2] ? { minPower: +m[2] } : { withCounters: true });
    } else if ((m = line.match(/^At the beginning of (?:your second main phase|your postcombat main phase|each of your postcombat main phases|your second main phase each turn), (.+)$/i))) {
      add('main2', m[1], { whose: 'your' });
    } else if ((m = line.match(/^At the beginning of enchanted player's first upkeep each turn, (.+)$/i))) {
      // Paradox Haze: only the first upkeep step of the turn
      add('upkeep', m[1], { whose: 'enchanted', firstUpkeep: true });
    } else if ((m = line.match(/^At the beginning of each of enchanted player's postcombat main phases, (.+)$/i))) {
      // Shadow of the Second Sun
      add('main2', m[1], { whose: 'enchanted' });
    } else if ((m = line.match(/^At the beginning of (?:the upkeep of enchanted creature's controller|enchanted creature's controller's upkeep|enchanted player's upkeep), (.+)$/i))) {
      add('upkeep', m[1], { whose: 'enchanted' });
    } else if ((m = line.match(/^Whenever (?:a player|an opponent|you) cycles? (?:a|another) card, (.+)$/i))) {
      add('cycle', m[1], { anyPlayer: /a player/i.test(line), oppOnly: /an opponent/i.test(line) });
    }
    // ---- precon batch 3
    // Grafted Exoskeleton: handled when it moves (effects attachTo / state move)
    else if (/^Whenever ~ becomes unattached from a permanent, (?:sacrifice|destroy) that permanent|^When the chosen color isn't the most common color among nontoken permanents/i.test(line)) add('ruleMarker', 'rule marker noop', {});
    // Hammer of Nazahn: "Whenever ~ or another Equipment you control enters"
    // Arbaaz Mir: "Whenever ~ or another nontoken historic permanent you control enters"
    else if ((m = line.match(/^Whenever ~ or another (nontoken historic permanent|historic permanent) you control enters, (.+)$/i))) {
      add('enters', m[2], { self: true });
      add('enters', m[2], { other: true, mine: true, kind: m[1].toLowerCase() });
    }
    else if ((m = line.match(/^Whenever ~ or another (Equipment|Aura|artifact|enchantment) you control enters, (.+)$/i))) {
      add('enters', m[2], { self: true });
      add('enters', m[2], { other: true, mine: true, kind: m[1].toLowerCase() });
    }
    // Glimmer Lens: "Whenever equipped creature and at least one other creature attack"
    else if ((m = line.match(/^Whenever equipped creature and at least (one|two) other creatures? attack, (.+)$/i)))
      add('youAttack', m[2], { equippedPlus: m[1].toLowerCase() === 'two' ? 2 : 1 });
    // Holy Avenger, Living Lore: "Whenever equipped creature / ~ deals combat damage" (to anything)
    else if ((m = line.match(/^Whenever (~|equipped creature) deals combat damage, (.+)$/i))) {
      const o = m[1] === '~' ? { self: true } : { attachedTo: true };
      add('combatDamagePlayer', m[2], o);
      add('combatDamageCreature', m[2], o);
    }
    // Komainu Battle Armor, Millicent: "Whenever ~ or equipped creature deals combat damage to a player"
    else if ((m = line.match(/^Whenever ~ or equipped creature deals combat damage to a player, (.+)$/i))) {
      add('combatDamagePlayer', m[1], { self: true });
      add('combatDamagePlayer', m[1], { attachedTo: true });
    } else if ((m = line.match(/^Whenever ~ or another (nontoken )?([A-Z][\w-]+) you control dies or deals combat damage to a player, (.+)$/i))) {
      add('dies', m[3], { self: true });
      add('dies', m[3], { other: true, mine: true, nontoken: !!m[1], kind: m[2].toLowerCase() });
      add('combatDamagePlayer', m[3], { self: true });
      add('combatDamagePlayer', m[3], { anyOfMine: true, other: true, kind: m[2].toLowerCase() });
    }
    // Jedit Ojanen: "Whenever ~ or another legendary creature enters"
    else if ((m = line.match(/^Whenever ~ or another ((?:[\w-]+ )?creature) enters, (.+)$/i))) {
      add('enters', m[2], { self: true });
      add('enters', m[2], { other: true, kind: m[1].toLowerCase() });
    }
    // Nick Valentine: "Whenever ~ or another artifact creature you control dies"
    else if ((m = line.match(/^Whenever ~ or another ((?:[\w-]+ )?creature) you control dies, (.+)$/i))) {
      add('dies', m[2], { self: true });
      add('dies', m[2], { other: true, mine: true, kind: m[1].toLowerCase() });
    }
    // Kingpin: "Whenever you sacrifice ~ or another creature"
    else if ((m = line.match(/^Whenever you sacrifice ~ or another (creature|artifact|permanent), (.+)$/i)))
      add('sacrificed', m[2], { kind: m[1].toLowerCase(), who: 'you' });
    // Knights of the Black Rose: "Whenever an opponent becomes the monarch"
    else if ((m = line.match(/^Whenever an opponent becomes the monarch, (.+)$/i)))
      add('becameMonarch', m[1], { theirs: true });
    // Kothophed: "Whenever a permanent owned by another player is put into a graveyard from the battlefield"
    else if ((m = line.match(/^Whenever a (permanent|creature|artifact|land) owned by another player is put into a graveyard from the battlefield, (.+)$/i)))
      add('toGraveyard', m[2], { kind: m[1].toLowerCase(), fromBf: true, theirs: true });
    // Lorcan: "Whenever a creature card is put into an opponent's graveyard from anywhere"
    else if ((m = line.match(/^Whenever an? ((?:[a-z]+ )?card) is put into an opponent's graveyard from anywhere, (.+)$/i)))
      add('toGraveyard', m[2], { kind: m[1].toLowerCase().replace(/ card$/, '') || 'card', theirs: true });
    // MACH-1: "When ~ enters and whenever you gain life"
    else if ((m = line.match(/^When ~ enters and whenever you gain life, (.+)$/i))) {
      add('enters', m[1], { self: true });
      add('lifeGained', m[1], { who: 'you', oncePerTurn: /only once each turn/i.test(line) });
    }
    // MacCready: "Whenever a creature with power 4 or greater attacks you"
    else if ((m = line.match(/^Whenever a creature with power (\d+) or greater attacks you, (.+)$/i)))
      add('youAttack', m[2], { defend: true, minPowerAtk: +m[1] });
    // Nakia: "Whenever your commander enters"
    else if ((m = line.match(/^Whenever your commander enters, (.+)$/i)))
      add('enters', m[1], { commander: 'own' });
    // Maddening Hex: "Whenever enchanted player casts a noncreature spell"
    else if ((m = line.match(/^Whenever enchanted player casts (?:a|an) ([^,]*?)spell, (.+)$/i)))
      add('cast', m[2], { spell: m[1].toLowerCase().trim(), enchantedPlayer: true });
    // Midnight Clock: "When the twelfth hour counter is put on ~"
    else if ((m = line.match(/^When the (twelfth|eighth|ninth|fourth|second) ([a-z]+) counter is put on ~, (.+)$/i)))
      add('counterPut', m[3], { self: true, kind: m[2].toLowerCase(), nth: { second: 2, fourth: 4, eighth: 8, ninth: 9, twelfth: 12 }[m[1].toLowerCase()] });
    // ---- precon batch 2
    // Amulet of Vigor: "Whenever a permanent you control enters tapped, untap it."
    else if ((m = line.match(/^Whenever (?:a|another) (permanent|creature|land|artifact) you control enters tapped, (.+)$/i)))
      add('enters', m[2], { mine: true, kind: m[1].toLowerCase() === 'permanent' ? '' : m[1].toLowerCase(), enteredTapped: true });
    // Mystic Sanctuary & co.: "When ~ enters untapped"
    else if ((m = line.match(/^When ~ enters untapped, (.+)$/i)))
      add('enters', m[1], { self: true, untappedOnly: true });
    // Dark Depths: "When ~ has no ice counters on it"; Darksteel Reactor: "When ~ has twenty or more charge counters on it"
    else if ((m = line.match(/^When ~ has no ([a-z]+) counters on it, (.+)$/i)))
      add('stateCounters', m[2], { self: true, kind: m[1].toLowerCase(), cmp: 'none' });
    else if ((m = line.match(/^When ~ has (\w+) or more ([a-z+\/1-]+) counters on it, (.+)$/i)))
      add('stateCounters', m[3], { self: true, kind: m[2].toLowerCase(), cmp: 'atLeast', n: { ten: 10, twenty: 20, five: 5, seven: 7, three: 3, four: 4, six: 6, eight: 8, nine: 9, fifteen: 15 }[m[1].toLowerCase()] || +m[1] || 1 });
    // Custodi Lich: "Whenever you become the monarch"
    else if ((m = line.match(/^Whenever you become the monarch, (.+)$/i)))
      add('becameMonarch', m[1], {});
    // Captain Ripley Vance: "Whenever you cast your third spell each turn"
    else if ((m = line.match(/^Whenever you cast your (third|fourth|fifth) spell each turn, (.+)$/i)))
      add('cast', m[2], { spell: '', mine: true, nth: { third: 3, fourth: 4, fifth: 5 }[m[1].toLowerCase()] });
    // Alandra: "Whenever you draw your fifth card each turn"
    else if ((m = line.match(/^Whenever you draw your (second|third|fourth|fifth|sixth|seventh) card each turn, (.+)$/i)))
      add('draw', m[2], { who: 'you', nthDraw: { second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7 }[m[1].toLowerCase()] });
    // Bob, Bilbo's Ring: "Whenever ~ attacks alone", "Whenever equipped creature attacks alone"
    else if ((m = line.match(/^Whenever ~ attacks alone, (.+)$/i)))
      add('attacksAlone', m[1], { self: true });
    else if ((m = line.match(/^Whenever (?:equipped|enchanted) creature attacks alone, (.+)$/i)))
      add('attacksAlone', m[1], { attachedTo: true });
    // Ever-Watching Threshold: "Whenever an opponent attacks, if they attacked you and/or a planeswalker you control"
    else if ((m = line.match(/^Whenever an opponent attacks(?:, if they attacked you and\/or a planeswalker you control| you(?: and\/or planeswalkers you control)?)?, (.+)$/i)))
      add('youAttack', m[1], { defend: true });
    // Duelist's Heritage: "Whenever one or more creatures attack"
    else if ((m = line.match(/^Whenever one or more creatures attack, (.+)$/i)))
      add('youAttack', m[1], { anyAttacker: true });
    // Field of Souls: "Whenever a nontoken creature is put into your graveyard from the battlefield"
    else if ((m = line.match(/^Whenever a (nontoken )?creature is put into your graveyard from the battlefield, (.+)$/i)))
      add('dies', m[2], { mine: true, nontoken: !!m[1] });
    // Boomer Scrapper: "Whenever a token you control leaves the battlefield"
    else if ((m = line.match(/^Whenever a token you control leaves the battlefield, (.+)$/i)))
      add('leaves', m[1], { mine: true, kind: 'token' });
    // Cruel Celebrant, Azlask, Caldaia Guardian: "Whenever ~ or another creature or planeswalker / colorless creature / creature … with mana value 4 or greater … you control dies"
    else if ((m = line.match(/^Whenever ~ or another (creature or planeswalker|colorless creature|creature) you control( with mana value \d+ or greater)? dies, (.+)$/i))) {
      add('dies', m[3], { self: true });
      add('dies', m[3], { other: true, mine: true, kind: m[1].toLowerCase() === 'creature' ? (m[2] ? 'creature' + m[2] : '') : m[1].toLowerCase(), noncreatureToo: /planeswalker/i.test(m[1]) });
    }
    // Archon of Redemption, Campsite Cuisine: "Whenever ~ or another creature you control with flying enters", "~ or a legendary creature you control enters"
    else if ((m = line.match(/^Whenever ~ or (?:another|a|an) ((?:[\w-]+ )?creature) you control( with [a-z ]+?)? enters, (.+)$/i))) {
      add('enters', m[3], { self: true });
      // Gylwain: "~ or another nontoken creature you control enters" — tokens don't count
      const kd = (m[1] + (m[2] || '')).toLowerCase().trim();
      add('enters', m[3], { other: true, mine: true, kind: kd.replace(/^nontoken /, ''), nontoken: /^nontoken /.test(kd) });
    }
    // Fathom Mage: "Whenever a +1/+1 counter is put on ~"
    else if ((m = line.match(/^Whenever a (\+1\/\+1|[a-z]+) counter is put on ~, (.+)$/i)))
      add('counterPut', m[2], { self: true, kind: m[1].toLowerCase() });
    // Crypt Ghast, Mirari's Wake, Caged Sun: mana abilities handled when the mana is made (rules.js)
    else if (/^Whenever (?:you tap|a player taps) (?:a|an) [^,]*for mana, add /i.test(line) || /^Whenever a land's ability causes you to add/i.test(line)) add('ruleMarker', 'rule marker noop', {});
    // Frontier Siege (Khans): "At the beginning of each of your main phases, add {G}{G}."
    else if ((m = line.match(/^At the beginning of each of your main phases, (.+)$/i))) {
      add('mainPhase', m[1], { whose: 'your' });
      add('main2', m[1], { whose: 'your' });
    }
    else if ((m = line.match(/^When(?:ever)? ~ (?:enters?|enters? the battlefield)(?: or attacks| or dies| or deals combat damage to a player)?(?: under your control)?(?: from your graveyard| from exile)?, (.+)$/i))) {
      add('enters', m[1], { self: true });
      if (/or attacks/i.test(line)) add('attacks', m[1], { self: true });
      if (/or dies/i.test(line)) add('dies', m[1], { self: true });
      if (/or deals combat damage to a player/i.test(line)) add('combatDamagePlayer', m[1], { self: true }); // Tivit
    } else if ((m = line.match(/^When(?:ever)? ~ or another (nontoken )?(creature|artifact|enchantment|permanent|[A-Z]\w+) (?:you control )?enters(?: the battlefield)?(?: under your control)?, (.+)$/i))) {
      add('enters', m[3], { self: true });
      add('enters', m[3], { other: true, kind: m[2].toLowerCase(), mine: true, nontoken: !!m[1] });
    } else if ((m = line.match(/^When(?:ever)? (another|a|an|one or more other|one or more) (nontoken )?([A-Z][\w-]+s?, (?:[A-Z][\w-]+s?, )*(?:or|and\/or) )([A-Z][\w-]+)s? you control enters?(?: the battlefield)?, (.+)$/))) {
      add('enters', m[5], { other: /another|other/.test(m[1]), kind: kindWords(m[3] + m[4]), mine: true, nontoken: !!m[2], once: /one or more/.test(m[1]) });
    } else if ((m = line.match(/^Whenever (another|a|an) (nontoken )?((?:[\w-]+ ){0,2}?)(creature|[A-Z][\w-]+) you control enters or dies, (.+)$/i))) {
      // Daxos, Blessed by the Sun: "Whenever another creature you control enters or dies, you gain 1 life."
      const other = m[1].toLowerCase() === 'another';
      const sub = m[4].toLowerCase() === 'creature' ? '' : m[4].toLowerCase();
      add('enters', m[5], { other, kind: (m[3] + m[4]).toLowerCase().trim(), mine: true, nontoken: !!m[2] });
      add('dies', m[5], { other, mine: true, nontoken: !!m[2], kind: m[3].trim().toLowerCase() + sub });
    } else if ((m = line.match(/^When(?:ever)? (another|a|an|one or more other|one or more) (nontoken )?((?:[\w-]+ ){0,3}?)(creature|artifact|enchantment|land|permanent|planeswalker|token|[A-Z][\w-]+)s? (?:you control )?(with [^,]+? )?enters?(?: the battlefield)?( under your control| under an opponent's control)?, (.+)$/i))) {
      const theirs = /opponent/.test(m[6] || '');
      const mine = /under your control/.test(m[6] || '') || /you control/i.test(line.split(',')[0]);
      add('enters', m[7], { other: /another|other/.test(m[1]), kind: ((m[3] + m[4]).toLowerCase().trim() + (m[5] ? ' ' + m[5].trim() : '')).trim(), mine, theirs, nontoken: !!m[2], once: /one or more/.test(m[1]) });
    }
    // dies / leaves / graveyard
    else if ((m = line.match(/^When(?:ever)? ~ dies or is put into exile from the battlefield, (.+)$/i))) {
      add('dies', m[1], { self: true });
      add('leaves', m[1], { self: true, toZone: 'exile' });
    } else if ((m = line.match(/^When(?:ever)? ~ dies or is put into exile while its power is (\d+) or greater, (.+)$/i))) {
      // Syr Vondam, Sunstar Exemplar
      add('dies', m[2], { self: true, minPower: +m[1] });
      add('leaves', m[2], { self: true, toZone: 'exile', minPower: +m[1] });
    } else if ((m = line.match(/^Whenever (another|a) (nontoken )?creature you control dies or is put into exile, (.+)$/i))) {
      // Syr Vondam: "Whenever another creature you control dies or is put into exile"
      add('dies', m[3], { mine: true, other: m[1] === 'another', nontoken: !!m[2] });
      add('leaves', m[3], { mine: true, kind: 'creature', toZone: 'exile', nontoken: !!m[2] });
    } else if ((m = line.match(/^Whenever (another|an?|one or more) (nontoken )?creatures? you control (with|without) (flying|[a-z ]+?) dies?, (.+)$/i))) {
      // Luminous Broodmoth: "Whenever a creature you control without flying dies"
      add('dies', m[5], { mine: true, other: m[1] === 'another', nontoken: !!m[2], kind: `creature ${m[3].toLowerCase()} ${m[4].toLowerCase()}` });
    } else if ((m = line.match(/^Whenever (?:one or more )?(other )?creatures and\/or artifacts you control die, (.+)$/i))) {
      // G'raha Tia: artifacts going to the graveyard from the battlefield count too
      add('dies', m[2], { mine: true, other: !!m[1], kind: 'creature or artifact', noncreatureToo: true });
    } else if ((m = line.match(/^Whenever another player loses the game, (.+)$/i))) {
      add('playerLost', m[1], {}); // Sengir, the Dark Baron (in a two-player game the game is over by then)
    } else if ((m = line.match(/^When(?:ever)? ~ dies, (.+)$/i)) || (m = line.match(/^When ~ is put into (?:a|your) graveyard from the battlefield, (.+)$/i)))
      add('dies', m[1], { self: true });
    else if ((m = line.match(/^Whenever ~ or another (nontoken )?(creature|[A-Z][\w-]+) (you control )?dies, (.+)$/i))) {
      add('dies', m[4], { self: true });
      add('dies', m[4], { other: true, nontoken: !!m[1], mine: !!m[3], kind: m[2] === 'creature' ? '' : m[2].toLowerCase() });
    } else if ((m = line.match(/^Whenever (another|an|a|one or more) (nontoken )?((?:[\w-]+ ){0,2}?)(creature|creatures|[A-Z]\w+s?) (you control )?dies?, (.+)$/i)))
      add('dies', m[6], { mine: !!m[5], other: m[1] === 'another' || /^other /i.test(m[3]), nontoken: !!m[2], kind: [m[3].replace(/^other /i, '').trim().toLowerCase(), /^creatures?$/i.test(m[4]) ? '' : m[4].replace(/s$/, '').toLowerCase()].filter(Boolean).join(' '), noncreatureToo: /^(?:other )?creature or /i.test(m[3]) });
    else if ((m = line.match(/^Whenever (another|a|one or more) (nontoken )?creatures? (?:an opponent controls|your opponents control) dies?, (.+)$/i)))
      add('dies', m[3], { theirs: true, nontoken: !!m[2] });
    else if ((m = line.match(/^When(?:ever)? ~ leaves the battlefield, (.+)$/i)))
      add('leaves', m[1], { self: true });
    else if ((m = line.match(/^Whenever (?:a|another) creature token (you control )?leaves the battlefield, (.+)$/i)))
      add('leaves', m[2], { mine: !!m[1], anyController: !m[1], tokenOnly: true, kind: 'creature', other: true });
    else if ((m = line.match(/^Whenever (~ or )?(?:another|a) (nontoken )?(creature|permanent) you control leaves the battlefield(?: without dying)?, (.+)$/i))) {
      if (m[1]) add('leaves', m[4], { self: true });
      add('leaves', m[4], { mine: true, nontoken: !!m[2], kind: m[3].toLowerCase(), other: true });
    }
    else if ((m = line.match(/^Whenever (?:a|an|one or more) ([A-Za-z ]+?) cards? (?:is|are) put into your graveyard from anywhere( other than the battlefield)?, (.+)$/i)))
      add('toGraveyard', m[3], { kind: m[1].toLowerCase(), notFromBf: !!m[2], mine: true });
    else if ((m = line.match(/^Whenever (?:a|an|another) (land|creature|artifact|enchantment|permanent) you control is put into a graveyard from the battlefield, (.+)$/i)))
      add('toGraveyard', m[2], { kind: m[1].toLowerCase(), fromBf: true, mine: true, other: /^Whenever another/i.test(line) });
    // Viridian Revel: "Whenever an artifact is put into an opponent's graveyard from the battlefield"
    else if ((m = line.match(/^Whenever (?:a|an) (artifact|creature|enchantment|land|permanent) is put into an opponent's graveyard from the battlefield, (.+)$/i)))
      add('toGraveyard', m[2], { kind: m[1].toLowerCase(), fromBf: true, theirsGy: true });
    // Disciple of the Vault, Ygra: "Whenever an artifact / a Food is put into a graveyard from the battlefield" (anyone's)
    else if ((m = line.match(/^Whenever (?:a|an) (land|creature|artifact|enchantment|permanent|food|treasure|clue|equipment|vehicle) is put into a graveyard from the battlefield, (.+)$/i)))
      add('toGraveyard', m[2], { kind: m[1].toLowerCase(), fromBf: true });
    else if ((m = line.match(/^Whenever a creature you control that was turned face up this turn deals combat damage to a player, (.+)$/i)))
      add('combatDamagePlayer', m[1], { anyOfMine: true, faceUpTurn: true });
    else if ((m = line.match(/^Whenever an enchanted creature you control deals combat damage to a player, (.+)$/i)))
      add('combatDamagePlayer', m[1], { anyOfMine: true, enchanted: true });
    // Kishla Skimmer: "Whenever a card leaves your graveyard during your turn, draw a card. This ability triggers only once each turn."
    else if ((m = line.match(/^Whenever a card leaves your graveyard during your turn, (.+?)(?: This ability triggers only once each turn\.)?$/i)))
      add('leftGraveyard', m[1], { mine: true, myTurn: true, oncePerTurn: true });
    // Jolly Gerbils: "Whenever you give a gift"
    else if ((m = line.match(/^Whenever you give a gift, (.+)$/i)))
      add('giftGiven', m[1], { mine: true });
    else if ((m = line.match(/^Whenever one or more (?:other )?cards? leave your graveyard, (.+)$/i)))
      add('leftGraveyard', m[1], { mine: true }); // Advanced Reconstruction (level 2)
    // Cyan, Grim Reaper's Scythe: "Whenever one or more creature cards leave your graveyard"
    else if ((m = line.match(/^Whenever one or more (creature|artifact|land|nonland|permanent|instant and\/or sorcery) cards leave your graveyard, (.+)$/i)))
      add('leftGraveyard', m[2], { mine: true, kind: m[1].toLowerCase() });
    // Mirelurk Queen: "Whenever one or more nonland cards are milled"
    else if ((m = line.match(/^Whenever one or more (nonland |land |creature )?cards are milled, (.+)$/i)))
      add('mill', m[2], { kind: (m[1] || '').trim(), anyPlayer: true });
    // Darien, Sun Droplet: "Whenever you're dealt damage"
    else if ((m = line.match(/^Whenever you're dealt damage, (.+)$/i)))
      add('lifeLost', m[1], { who: 'you', byDamage: true });
    else if ((m = line.match(/^Whenever one or more (?:other )?cards? (?:are put into|leave) your graveyard(?: from anywhere)?, (.+)$/i)))
      add('putIntoGraveyard', m[1], { mine: true });
    // theft decks: Don Andres, Gonti, Brainstealer Dragon, Breeches, J. Jonah Jameson, Labyrinth Raptor
    else if ((m = line.match(/^Whenever you cast a (noncreature |creature |)spell you don't own, (.+)$/i)))
      add('cast', m[2], { spell: m[1].trim().toLowerCase(), mine: true, notOwned: true });
    else if ((m = line.match(/^Whenever a player casts a spell they don't own, (.+)$/i)))
      add('cast', m[1], { spell: '', notOwned: true });
    else if ((m = line.match(/^Whenever a (nonland )?permanent an opponent owns enters(?: the battlefield)? under your control, (.+)$/i)))
      add('enters', m[2], { mine: true, notOwned: true, kind: m[1] ? 'nonland' : '' });
    else if ((m = line.match(/^Whenever a creature deals combat damage to one of your opponents, (.+)$/i)))
      add('combatDamagePlayer', m[1], { anyCreatureToOpp: true });
    else if ((m = line.match(/^Whenever one or more ([A-Z][\w-]+)s you control deal (?:combat )?damage to (?:your opponents|an opponent|a player), (.+)$/)))
      add('combatDamageOnce', m[2], { kind: m[1].toLowerCase() });
    else if ((m = line.match(/^Whenever a creature you control with ([a-z ]+?) (attacks|becomes blocked), (.+)$/i)))
      add(m[2] === 'attacks' ? 'attacks' : 'blocked', m[3], { anyOfMine: true, kind: `creature with ${m[1].toLowerCase()}` });
    // Avengers: commander combat damage, plural names ("Falcon and Redwing deal"), Hercules, She-Hulk, Kindred Discovery…
    else if ((m = line.match(/^Whenever (your commander|a commander you control) deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/i)))
      add('combatDamagePlayer', m[2], /^your/i.test(m[1]) ? { commander: 'own' } : { anyOfMine: true, commander: true });
    else if (/^Whenever you attack with your commander, if (?:this card|~) is in your graveyard/i.test(line)) void 0; // handled in specialEvent (Jocasta)
    else if (/^Whenever a creature you control becomes tapped during your turn, if it's the first time/i.test(line)) void 0; // tappedHook (Captain America)
    else if ((m = line.match(/^Whenever one or more creatures deal combat damage to you while you're the monarch, (.+)$/i)))
      add('combatDamagedMe', m[1], { monarch: true });
    else if ((m = line.match(/^Whenever ~ is dealt damage for the first time each turn, (.+)$/i)))
      add('dealtDamage', m[1], { self: true, oncePerTurn: true });
    else if ((m = line.match(/^Whenever (another |)(?:an? )?([A-Z][\w-]+) you control becomes blocked, (.+)$/)))
      add('blocked', m[3], { anyOfMine: true, kind: m[2].toLowerCase(), ...(m[1] ? { other: true } : {}) });
    else if ((m = line.match(/^Whenever (?:a|an) ((?:[\w-]+ )*?)creature you control (?:of the chosen type )?enters or attacks, (.+)$/i))) {
      const kind = /of the chosen type/i.test(line) ? 'chosen type' : m[1].trim().toLowerCase();
      add('attacks', m[2], { anyOfMine: true, kind, chosenType: kind === 'chosen type' });
      add('enters', m[2], { mine: true, kind: kind === 'chosen type' ? '' : kind, chosenType: kind === 'chosen type' });
    }
    // Mazemind Tome: "When there are four or more page counters on ~, exile it. If you do, you gain 4 life."
    else if ((m = line.match(/^When there are (\w+) or more ([a-z+\/1-]+) counters on ~, (.+)$/i)))
      add('counterPut', m[3], { self: true, kind: m[2].toLowerCase(), nth: { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, ten: 10 }[m[1].toLowerCase()] || +m[1] || 4 });
    else if ((m = line.match(/^When the (tenth|fifth|third|sixth|seventh|twentieth) (\+1\/\+1|[a-z]+) counter is put on ~, (.+)$/i)))
      add('counterPut', m[3], { self: true, kind: m[2].toLowerCase(), nth: { third: 3, fifth: 5, sixth: 6, seventh: 7, tenth: 10, twentieth: 20 }[m[1].toLowerCase()] });
    else if ((m = line.match(/^Whenever you put one or more counters on another creature, (.+)$/i)))
      add('counterPut', m[1], { anyCreature: true, byMe: true, other: true, anyKind: true });
    // combat
    else if ((m = line.match(/^When(?:ever)? ~ deals? (?:combat )?damage to (?:a player|an opponent|one or more players|a player or planeswalker|a player or battle)[^,]*, (.+)$/i)))
      add('combatDamagePlayer', m[1], { self: true });
    // Setzer, Brood Sliver, Black Widow: "Whenever a Vehicle/Sliver you control deals combat damage to a player", "a creature you control with deathtouch"
    else if ((m = line.match(/^Whenever (?:a|an|another) ([A-Z][\w-]+) you control deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/)) || (m = line.match(/^Whenever (?:a|an|another) ([A-Z][\w-]+) deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/)))
      add('combatDamagePlayer', m[2], line.includes('you control') ? { anyOfMine: true, kind: m[1].toLowerCase() } : { anyCreatureAny: true, kind: m[1].toLowerCase() });
    else if ((m = line.match(/^Whenever (?:a|another) creature you control with (deathtouch|flying|trample|menace|lifelink|haste|first strike|double strike|vigilance|reach) deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/i)))
      add('combatDamagePlayer', m[2], { anyOfMine: true, kind: 'creature with ' + m[1].toLowerCase() });
    else if ((m = line.match(/^Whenever (?:a|another) creature you control with (?:a|one or more) (\+1\/\+1 )?counters? on it deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/i)))
      add('combatDamagePlayer', m[2], { anyOfMine: true, withCounter: m[1] ? '+1/+1' : 'any' });
    else if ((m = line.match(/^Whenever (?:a|an|another) ((?:[\w-]+ ){0,2}?)creature you control deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/i)))
      add('combatDamagePlayer', m[2], { anyOfMine: true, kind: m[1].trim() });
    else if ((m = line.match(/^Whenever equipped creature deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/i)) || (m = line.match(/^Whenever enchanted creature deals combat damage to (?:a player|an opponent)[^,]*, (.+)$/i)))
      add('combatDamagePlayer', m[1], { attachedTo: true });
    else if ((m = line.match(/^Whenever one or more (other )?((?:[\w-]+ )*?)(?:creatures|[A-Z][\w-]+s|(?:[A-Z][\w-]+s?, )*[A-Z][\w-]+s?,? (?:and\/or|or|and) [A-Z][\w-]+s)? ?you control deal combat damage to (?:a player|an opponent|one or more players)[^,]*, (.+)$/i)))
      add('combatDamageOnce', m[3], { kind: kindWords(line.match(/one or more (?:other )?(.+?) you control deal/i)[1]) });
    else if ((m = line.match(/^When(?:ever)? ~ (?:attacks or blocks|blocks or attacks)[^,]*, (.+)$/i))) {
      add('attacks', m[1], { self: true });
      add('blocks', m[1], { self: true });
    } else if ((m = line.match(/^Whenever ~ attacks or becomes the target of a spell(?: or ability)?(?: an opponent controls)?, (.+)$/i))) {
      // Goldspan Dragon
      add('attacks', m[1], { self: true });
      add('becomesTarget', m[1], { self: true, spellOnly: !/or ability/i.test(line), oppOnly: /an opponent controls/i.test(line) });
    } else if ((m = line.match(/^Whenever an? ([A-Z][a-z]+) you control becomes the target of a spell or ability an opponent controls, (.+)$/))) {
      // Thunderbreak Regent
      add('becomesTarget', m[2], { sub: m[1], oppOnly: true });
    } else if ((m = line.match(/^Whenever a goaded creature attacks, (.+)$/i))) {
      // Vengeful Ancestor
      add('attacks', m[1], { goadedAttacker: true });
    } else if ((m = line.match(/^Whenever ~ becomes the target of a spell(?: or ability)?(?: an opponent controls| you control)?(?: for the first time each turn)?, (.+)$/i))) {
      add('becomesTarget', m[1], { self: true, spellOnly: !/or ability/i.test(line), oppOnly: /an opponent controls/i.test(line), mineOnly: /you control,/i.test(line) });
    } else if ((m = line.match(/^Whenever ~ attacks while (you (?:don't )?control [^,]+), (.+)$/i)))
      // Pugnacious Hammerskull: "Whenever ~ attacks while you don't control another Dinosaur"
      add('attacks', `If ${m[1]}, ${m[2]}`, { self: true });
    else if ((m = line.match(/^When(?:ever)? ~ attacks(?: and isn't blocked)?(?: alone)?[^,]*, (.+)$/i)))
      add(/isn't blocked/i.test(line) ? 'unblocked' : /alone/i.test(line) ? 'attacksAlone' : 'attacks', m[1], { self: true });
    else if ((m = line.match(/^When(?:ever)? ~ blocks(?: or becomes blocked)?[^,]*, (.+)$/i))) {
      add('blocks', m[1], { self: true });
      if (/becomes blocked/i.test(line)) add('blocked', m[1], { self: true });
    } else if ((m = line.match(/^Whenever ~ becomes blocked(?: by a creature)?[^,]*, (.+)$/i)))
      add('blocked', m[1], { self: true });
    else if ((m = line.match(/^When(?:ever)? enchanted creature blocks, (.+)$/i))) add('p:blocks', m[1], { pred: (c, ev) => ev.iid === c.attachedTo && { it: { iid: ev.iid } } });
    else if ((m = line.match(/^When(?:ever)? equipped creature attacks, (.+)$/i)) || (m = line.match(/^When(?:ever)? enchanted creature attacks, (.+)$/i)))
      add('attacks', m[1], { attachedTo: true });
    else if ((m = line.match(/^Whenever (a|another) ((?:[\w-]+ ){0,2}?)creature you control (with [^,]+?) attacks, (.+)$/i)))
      // Duskana: "Whenever a creature you control with base power and toughness 2/2 attacks"
      add('attacks', m[4], { anyOfMine: true, kind: `${m[2].trim()} creature ${m[3]}`.trim(), other: m[1] === 'another' });
    // Karmic Justice
    else if ((m = line.match(/^Whenever a spell or ability an opponent controls destroys a (noncreature )?permanent you control, (.+)$/i))) {
      const nonc = !!m[1];
      add('p:destroyed', m[2], { pred: (c, ev) => ev.controller === c.controller && ev.by && ev.by !== c.controller && (!nonc || ev.noncreature) && { thatPlayer: ev.by } });
    }
    // The Millennium Calendar: "Whenever you untap one or more permanents during your untap step, put that many time counters on ~."
    else if ((m = line.match(/^Whenever you untap one or more permanents during your untap step, put that many (\w+) counters on (?:~|this \w+)\.?$/i))) {
      const kind = m[1].toLowerCase();
      add('p:untapped', `put X ${kind} counters on ~`, { pred: (c, ev) => ev.untapStep && ev.pid === c.controller && { x: ev.ids.length } });
    }
    else if ((m = line.match(/^Whenever (a|another) ((?:[\w-]+ ){0,2}?)creature you control attacks or blocks, (.+)$/i))) {
      // Doran, Besieged by Time
      add('attacks', m[3], { anyOfMine: true, kind: m[2].trim(), other: m[1] === 'another' });
      const kind = m[2].trim(), other = m[1] === 'another';
      add('p:blocks', m[3], { pred: (c, ev) => { const b = card(ev.iid); return !!b && b.controller === c.controller && isCreature(b) && (!other || b.iid !== c.iid) && (!kind || matchesFilter(b, kind)) && { it: { iid: b.iid } }; } });
    }
    else if ((m = line.match(/^Whenever (?:a|another) ((?:[\w-]+ ){0,2}?)creature you control attacks[^,]*, (.+)$/i)))
      add('attacks', m[2], { anyOfMine: true, kind: m[1].trim() });
    else if ((m = line.match(/^Whenever (a|an|another) ([A-Z][\w-]+) you control attacks[^,]*, (.+)$/)))
      add('attacks', m[3], { anyOfMine: true, kind: m[2].toLowerCase(), other: m[1] === 'another' });
    else if ((m = line.match(/^Whenever (your commander|a commander you control) attacks[^,]*, (.+)$/i)))
      add('attacks', m[2], /^your/i.test(m[1]) ? { commander: 'own' } : { anyOfMine: true, commander: true });
    else if ((m = line.match(/^Whenever a commander you control enters or attacks[^,]*, (.+)$/i))) {
      add('attacks', m[1], { anyOfMine: true, commander: true });
      add('enters', m[1], { other: true, mine: true, commander: true });
    }
    else if ((m = line.match(/^Whenever you attack enchanted player[^,]*, (.+)$/i)))
      add('youAttack', m[1], { enchanted: true });
    else if ((m = line.match(/^Whenever (?:a player|an opponent) attacks you(?: or a planeswalker you control)?[^,]*, (.+)$/i)))
      add('youAttack', m[1], { defend: true });
    else if (!/^Whenever you attack with one or more [A-Z][\w-]+s and whenever /.test(line) && (m = line.match(/^Whenever (?:you attack|one or more (?:other )?(?:[\w-]+ )*?(?:creatures|[A-Z][\w-]+s) you control attack)[^,]*, (.+)$/i)))
      {
      const km = line.match(/one or more (?:other )?(.+?) you control attack/i) || line.match(/with one or more (.+?)(?:,| with power)/i) || line.match(/attack with (?:two|three|four|five|\d+) or more (.+?)(?:,| with power)/i);
      const mn = line.match(/attack with (two|three|four|five|\d+) or more /i);
      // Love on the Battlefield: "Whenever you attack with exactly two creatures"
      const ex = line.match(/attack with exactly (one|two|three|four|\d+) /i);
      const W = { one: 1, two: 2, three: 3, four: 4, five: 5 };
      const tp = line.match(/with total power (\d+) or greater/i); // Ugin's Mastery
      add('youAttack', m[1], { kind: km ? kindWords(km[1]) : '', minCount: mn ? W[mn[1].toLowerCase()] || +mn[1] : 0, ...(ex ? { exactCount: W[ex[1].toLowerCase()] || +ex[1] } : {}), ...(tp ? { totalPower: +tp[1] } : {}) });
    }
    else if ((m = line.match(/^Whenever a creature you control attacks alone, (.+)$/i)))
      add('attacksAlone', m[1], { anyOfMine: true });
    else if ((m = line.match(/^Whenever a creature (?:attacks you|an opponent controls attacks)[^,]*, (.+)$/i)))
      add('attacks', m[1], { theirAttacker: true });
    // turn steps
    else if ((m = line.match(/^At the beginning of (your|each|each opponent's|each player's) upkeep, (.+)$/i)))
      add('upkeep', m[2], { whose: m[1].toLowerCase().replace("each player's", 'each') });
    else if ((m = line.match(/^At the beginning of (your|each|each player's|each opponent's) draw step, (.+)$/i)))
      add('drawStep', m[2], { whose: m[1].toLowerCase().replace("each player's", 'each') });
    else if ((m = line.match(/^At the beginning of (?:combat on your turn|each combat|combat on each opponent's turn|combat on each player's turn), (.+)$/i)))
      add('beginCombat', m[1], { whose: /each combat|each player's/i.test(line) ? 'each' : /each opponent's/i.test(line) ? "each opponent's" : 'your' });
    else if ((m = line.match(/^At the beginning of (your|each|each opponent's|each player's) end step, (.+)$/i)) || (m = line.match(/^At the beginning of (the|the next) end step, (.+)$/i)))
      add('endStep', m[2], { whose: /^the/i.test(m[1]) || /each player's/i.test(m[1]) ? 'each' : m[1].toLowerCase() });
    else if ((m = line.match(/^At the beginning of your (?:precombat |first )?main phase, (.+)$/i)))
      add('mainPhase', m[1], { whose: 'your' });
    else if ((m = line.match(/^At end of combat, (.+)$/i)))
      add('endCombat', m[1], { whose: 'your' });
    // Cursed Mirror: "As ~ enters, you may have it become a copy of any creature on the battlefield until end of turn, except it has haste."
    else if ((m = line.match(/^As ~ enters(?: the battlefield)?, you may have it become a copy of any creature on the battlefield( until end of turn)?(?:, except (.+?))?\.?$/i)))
      add('enters', `you may have ~ become a copy of target creature${m[1] || ''}${m[2] ? ', except ' + m[2] : ''}`, { self: true });
    // spells
    else if ((m = line.match(/^When you cast this spell, (.+)$/i)) || (m = line.match(/^When you cast ~, (.+)$/i)))
      add('castSelf', m[1], { self: true });
    else if ((m = line.match(/^Whenever you cast or copy (?:an|a) ([^,]*?)spell, (.+)$/i)))
      add('cast', m[2], { spell: m[1].toLowerCase().trim(), mine: true });
    else if ((m = line.match(/^Whenever you cast a spell that shares a creature type with (?:this creature|~), (.+)$/i)))
      add('cast', m[1], { spell: '', mine: true, sharesType: true });
    else if ((m = line.match(/^Whenever you cast (?:a|an|another|your first|your second) ([^,]*?)spell(?: each turn| during [^,]+| from [^,]+| with [^,]+| that [^,]+| this turn)?, (.+)$/i)))
      add('cast', m[2], { spell: (m[1].toLowerCase().trim() + ((line.match(/spell with (power \d+ or (?:greater|less))/i) || [])[1] ? ' ' + line.match(/spell with (power \d+ or (?:greater|less))/i)[1] : '')).trim(), mine: true, first: /(?<!other than )your first/i.test(line), second: /your second/i.test(line), notSelf: /another/i.test(line), from: (line.match(/spell from (your hand|your graveyard|exile|anywhere other than your hand)/i) || [])[1],
        ...mvLimit(line) });
    else if ((m = line.match(/^Whenever you cast an? ((?:Aura|Equipment|Vehicle|historic|[A-Z]\w+)(?:(?:,|, or| or) (?:Aura|Equipment|Vehicle|[A-Z]\w+))*)(?: spell)?, (.+)$/)))
      add('cast', m[2], { spell: m[1].toLowerCase(), mine: true });
    else if ((m = line.match(/^Whenever you cast your (first|second) ((?:[A-Za-z]+, )+or [A-Za-z]+) spell each turn, (.+)$/i)))
      add('cast', m[3], { spell: m[2].toLowerCase(), mine: true, first: /first/i.test(m[1]), second: /second/i.test(m[1]) });
    // Puppet Master, String Puller
    else if ((m = line.match(/^Whenever one or more goaded creatures deal combat damage to (?:one of your opponents|an opponent), (.+)$/i)))
      add('goadedDamage', m[1]);
    // Up the Beanstalk: "When ~ enters and whenever you cast a spell with mana value 5 or greater, draw a card."
    else if ((m = line.match(/^When ~ enters and whenever you cast (?:a|an) ([^,]*?)spell(?: with [^,]+)?, (.+)$/i))) {
      add('enters', m[2], { self: true });
      add('cast', m[2], { spell: m[1].toLowerCase().trim(), mine: true, ...mvLimit(line) });
    }
    // Quilled Greatwurm: "Whenever a creature you control deals combat damage during your turn, put that many +1/+1 counters on it."
    else if ((m = line.match(/^Whenever a creature you control deals combat damage during your turn, (.+)$/i)))
      add('anyCombatDamage', m[1], { yourTurn: true });
    // Dirtcowl Wurm
    else if ((m = line.match(/^Whenever an opponent plays a land, (.+)$/i)))
      add('landfall', m[1], { theirs: true, played: true });
    // Horn of Greed: "Whenever a player plays a land, that player draws a card."
    else if ((m = line.match(/^Whenever a player plays a land, (.+)$/i)))
      add('landfall', m[1], { anyPlayer: true, played: true });
    // Dreamtide Whale: "Whenever a player casts their second spell each turn, proliferate."
    else if ((m = line.match(/^Whenever a player casts their second spell (?:each turn|during their turn), (.+)$/i)))
      add('cast', m[1], { spell: '', second: true });
    else if ((m = line.match(/^When(?:ever)? an opponent casts their second spell each turn, (.+)$/i)))
      add('cast', m[1], { spell: '', theirs: true, second: true });
    // Chancellor of the Annex
    else if ((m = line.match(/^Whenever an opponent casts their first spell of the game, (.+)$/i)))
      add('p:cast', m[1], { pred: (c, ev) => opponents(c.controller).includes(ev.controller) && (G.s.castGame || {})[ev.controller] === 1 && { it: { iid: ev.iid }, thatPlayer: ev.controller } });
    else if ((m = line.match(/^When(?:ever)? an opponent casts (?:a|an|their first) ([^,]*?)spell[^,]*, (.+)$/i)))
      add('cast', m[2], { spell: m[1].toLowerCase().trim(), theirs: true, first: /their first/i.test(line) });
    // Pain Distributor: "Whenever a player casts their first spell each turn"
    else if ((m = line.match(/^Whenever a player casts their first ([^,]*?)spell each turn, (.+)$/i)))
      add('cast', m[2], { spell: m[1].toLowerCase().trim(), first: true });
    else if ((m = line.match(/^Whenever a player casts (?:a|an) ([^,]*?)spell[^,]*, (.+)$/i)))
      add('cast', m[2], { spell: m[1].toLowerCase().trim() });
    // cards and life
    else if ((m = line.match(/^Whenever (you|an opponent|a player) draws? (?:a|your second|their second) card[^,]*, (.+)$/i)))
      add('draw', m[2], { who: m[1].toLowerCase(), second: /second/i.test(line) });
    else if ((m = line.match(/^Whenever (you|an opponent|a player) discards? (?:a|an|one or more) ((?:[a-z]+,? )*?)cards?, (.+)$/i)))
      // Hashaton: "Whenever you discard a creature card"; Bone Miser: "a noncreature, nonland card"
      add('discard', m[3], { who: m[1].toLowerCase(), kind: m[2].replace(/,/g, '').trim(), ...(/discards? one or more/i.test(line) ? { batchOnce: true } : {}) });
    // Archfiend of Ifnir, Drake Haven: cycling a card discards it, so this is one trigger for either
    else if ((m = line.match(/^Whenever you cycle or discard (?:a|another) card, (.+)$/i))) add('discard', m[1], { who: 'you', kind: '', notItself: /discard another/i.test(line) });
    else if ((m = line.match(/^Whenever you cycle (?:a|another) card, (.+)$/i)) || (m = line.match(/^When you cycle ~, (.+)$/i)))
      add('cycle', m[1], { self: /When you cycle ~/i.test(line) });
    else if ((m = line.match(/^Whenever you get (one|two|three|four|five|\d+) or more \{E\}\s*(?:\([^)]*\))?\s*( during your turn)?\s*, (.+)$/i)) || (m = line.match(/^Whenever you get (\{E\})\s*(?:\([^)]*\))?\s*( during your turn)?\s*, (.+)$/i)))
      // Territorial Gorger, Aether Revolt, Brotherhood Scribe: "Whenever you get one or more {E}"
      add('energyGained', m[3], { min: { one: 1, two: 2, three: 3, four: 4, five: 5 }[m[1].toLowerCase()] || +m[1] || 1, yourTurn: !!m[2] });
    else if ((m = line.match(/^Whenever (you|an opponent) gains? life( for the first time each turn)?, (.+)$/i)))
      add('lifeGained', m[3], { who: m[1].toLowerCase(), ...(m[2] ? { oncePerTurn: true } : {}) });
    else if ((m = line.match(/^Whenever (you|an opponent|a player) loses? life(?: during your turn)?, (.+)$/i)))
      add('lifeLost', m[2], { who: m[1].toLowerCase() });
    else if ((m = line.match(/^When you unlock door (\d), (.+)$/i)))
      add('unlock', m[2], { self: true, door: +m[1] - 1 });
    else if ((m = line.match(/^Whenever you (?:fully )?unlock a (?:door|Room)[^,]*, (.+)$/i)))
      add('unlock', m[1], { anyRoom: true, fully: /fully/i.test(line) });
    else if ((m = line.match(/^Whenever (?:one or more|a) (land |creature |nonland |permanent )?cards? (?:are|is) put into your graveyard from your library, (.+)$/i)) || (m = line.match(/^Whenever you mill (?:one or more|a) (land |creature |nonland )?cards?, (.+)$/i)))
      // Hedge Shredder: "Whenever one or more land cards are put into your graveyard from your library, put them onto the battlefield tapped."
      add('mill', m[2], { kind: (m[1] || '').trim(), fromLib: true, perCard: /^Whenever an? /i.test(line) });
    else if ((m = line.match(/^Whenever one or more cards are put into exile from your library and\/or your graveyard, (.+)$/i)))
      add('exiledBatch', m[1], { fromZones: ['library', 'graveyard'], mineOnly: true });
    else if ((m = line.match(/^Whenever one or more (?:other )?permanents phase out and whenever one or more (other )?cards are put into exile from anywhere, (.+)$/i)))
      add('exiledBatch', m[2], { other: !!m[1] });
    else if ((m = line.match(/^Whenever one or more (other )?cards are put into exile(?: from anywhere)?, (.+)$/i)))
      add('exiledBatch', m[2], { other: !!m[1] });
    else if (/^The first spell you cast from anywhere other than your hand each turn has demonstrate\b/i.test(line))
      add('cast', 'Demonstrate.', { spell: '', mine: true, from: 'anywhere other than your hand', firstNotHand: true });
    else if ((m = line.match(/^Whenever you copy a spell, (.+)$/i)))
      add('copySpell', m[1], {});
    else if ((m = line.match(/^Whenever (you play a land|a land you control enters from anywhere other than your hand) or (?:you )?cast a spell from anywhere other than your hand, (.+)$/i))) {
      // Shadow of the Goblin, The Lost and the Damned
      add('landfall', m[2], /^you play/i.test(m[1]) ? { playedFrom: 'notHand' } : { enteredFrom: 'notHand' });
      add('cast', m[2], { spell: '', mine: true, from: 'anywhere other than your hand' });
    } else if ((m = line.match(/^Whenever you play a land from exile or cast a spell from exile, (.+)$/i)) || (m = line.match(/^Whenever you play a card from exile, (.+)$/i))) {
      // Ghost-Spider
      add('landfall', m[1], { playedFrom: 'exile' });
      add('cast', m[1], { spell: '', mine: true, from: 'exile' });
    } else if ((m = line.match(/^When(?:ever)? you play another land, (.+)$/i))) {
      add('landfall', m[1], { playedFrom: 'any', otherLand: true }); // City of Traitors
    } else if ((m = line.match(/^Whenever you play a land from (exile|your graveyard), (.+)$/i)))
      add('landfall', m[2], { playedFrom: m[1].toLowerCase() === 'exile' ? 'exile' : 'graveyard' });
    else if ((m = line.match(/^Whenever a land (?:you control enters|enters(?: the battlefield)? under your control)[^,]*, (.+)$/i)))
      add('landfall', m[1]);
    else if ((m = line.match(/^Whenever an? ([A-Z][\w-]+) token you control with power (\d+) or greater attacks, (.+)$/i)))
      add('attacks', m[3], { anyOfMine: true, kind: `${m[1].toLowerCase()} token with power ${m[2]} or greater` });
    else if ((m = line.match(/^Whenever you activate an ability that isn't a mana ability, copy it/i))) void 0; // handled when the ability resolves
    else if ((m = line.match(/^Whenever you activate a loyalty ability(?: of a [A-Za-z]+ planeswalker| of a planeswalker)?, (.+)$/i)))
      add('loyaltyActivated', m[1]);
    else if ((m = line.match(/^Whenever you put one or more loyalty counters on a planeswalker(?: you control)?, (.+)$/i)))
      add('counterPut', m[1], { anyOfMine: true, kind: 'loyalty' });
    // -1/-1 counter matters (Lorwyn Eclipsed blight): Auntie Ool, Wickersmith's Tools, Hapatra, Flourishing Defenses
    else if ((m = line.match(/^Whenever one or more -1\/-1 counters are put on (?:a|another) creature( you control| an opponent controls)?, (.+)$/i)))
      add('counterPut', m[2], { kind: '-1/-1', anyCreature: true, mine: /you control/i.test(m[1] || ''), theirs: /opponent controls/i.test(m[1] || '') });
    else if ((m = line.match(/^Whenever an? -1\/-1 counter is put on (?:a|another) creature( you control| an opponent controls)?, (.+)$/i)))
      add('counterPut', m[2], { kind: '-1/-1', anyCreature: true, perCounter: true, mine: /you control/i.test(m[1] || ''), theirs: /opponent controls/i.test(m[1] || '') });
    else if ((m = line.match(/^Whenever you put one or more -1\/-1 counters on (?:a|another) creature(?: you don't control)?, (.+)$/i)))
      add('counterPut', m[1], { kind: '-1/-1', anyCreature: true, byMe: true });
    else if ((m = line.match(/^Whenever an? creature (an opponent controls |you control |your opponents control )?with an? ((?:-1\/-1|\+1\/\+1) )?counter on it dies, (.+)$/i)))
      add('dies', m[3], { withCounter: m[2] ? m[2].trim() : 'any', mine: /you control/i.test(m[1] || ''), theirs: /opponent/i.test(m[1] || '') });
    else if ((m = line.match(/^Whenever one or more \+1\/\+1 counters are put on ~, (.+)$/i)))
      add('counterPut', m[1], { self: true, kind: '+1/+1' });
    else if ((m = line.match(/^Whenever you put one or more \+1\/\+1 counters on ~, (.+)$/i)))
      add('counterPut', m[1], { self: true, kind: '+1/+1', byMe: true });
    else if ((m = line.match(/^Whenever one or more \+1\/\+1 counters are put on (?:a|another) creature you control, (.+)$/i)))
      add('counterPut', m[1], { anyOfMine: true, kind: '+1/+1' });
    else if ((m = line.match(/^Whenever you put one or more \+1\/\+1 counters on a creature you control, (.+)$/i)))
      add('counterPut', m[1], { anyOfMine: true, kind: '+1/+1', amountIsN: true });
    // Tergrid
    else if ((m = line.match(/^Whenever an opponent sacrifices a nontoken permanent or discards a permanent card, (.+)$/i))) {
      add('sacrificed', m[1], { kind: 'permanent', who: 'an opponent', nontoken: true });
      add('p:discard', m[1], { pred: (c, ev) => opponents(c.controller).includes(ev.pid) && !!card(ev.iid) && !/Instant|Sorcery/.test(tlOf(card(ev.iid).def)) && { it: { iid: ev.iid }, thatPlayer: ev.pid } });
    }
    else if ((m = line.match(/^Whenever (you|a player|an opponent) sacrifices? (a|an|another|one or more other|one or more) ([^,]+?)( during your turn)?, (.+)$/i)))
      add('sacrificed', m[5], { kind: m[3].toLowerCase().replace(/^nontoken /, ''), who: m[1].toLowerCase(), other: /another|other/i.test(m[2]), nontoken: /nontoken/i.test(m[3]), yourTurn: !!m[4] });
    else if ((m = line.match(/^Whenever you create (?:a|one or more) (?:creature )?tokens?, (.+)$/i)))
      add('tokensCreated', m[1], /creature tokens?, /i.test(line.split(m[1])[0]) ? { creatureTokens: true } : {});
    else if ((m = line.match(/^Whenever you (scry or surveil|scry|surveil)( for the first time each turn)?[^,]*, (.+)$/i))) {
      for (const ev of m[1].toLowerCase().split(' or ')) add(ev, m[3], m[2] ? { oncePerTurn: true } : {});
    }
    // Nicanzil, Current Conductor: "Whenever a creature you control explores a land card / a nonland card, …"
    else if ((m = line.match(/^Whenever (?:~|a creature you control) explores an? (land|nonland) card, (.+)$/i)))
      add('explored', m[2], { exploreKind: m[1].toLowerCase() });
    else if ((m = line.match(/^Whenever (?:~|a creature you control) explores, (.+)$/i)))
      add('explored', m[1]);
    else if ((m = line.match(/^Whenever (~|a creature you control) connives, (.+)$/i)))
      add('connived', m[2], { self: m[1] === '~' });
    // Mangara, the Diplomat
    else if ((m = line.match(/^Whenever an opponent attacks with creatures, if two or more of those creatures are attacking you(?: and\/or planeswalkers you control)?, (.+)$/i)))
      add('youAttack', m[1], { defend: true, minCount: 2 });
    // Curse of Opulence (two-player: the only one attacking the enchanted player is you)
    else if ((m = line.match(/^Whenever enchanted player is attacked, (.+?)(?: Each opponent attacking that player does the same\.)?$/i)))
      add('youAttack', m[1], { enchanted: true });
    else if ((m = line.match(/^When(?:ever)? ~ becomes monstrous, (.+)$/i)))
      add('monstrous', m[1], { self: true });
    else if ((m = line.match(/^When ~ exploits a creature, (.+)$/i)))
      add('exploited', m[1], { self: true });
    // Cases: "To solve — You control seven or more lands. (If unsolved, solve at the beginning of your end step.)"
    else if ((m = line.match(/^To solve — (.+?)\.?(?: \(.*\))?$/i)))
      add('endStep', `if ${m[1][0].toLowerCase()}${m[1].slice(1)}, solve ~`, { whose: 'your', solves: true });
    else if ((m = line.match(/^When (?:this Class|~) becomes level (\d+), (.+)$/i)))
      add('classLevel', m[2], { self: true, level: +m[1] });
    // Interface Ace, Dionus's Elves: "Whenever this creature becomes tapped during your turn, untap it[ and …]." (once each turn: handled generically)
    else if ((m = line.match(/^Whenever ~ becomes tapped during your turn, (.+?)(?: This ability triggers only once each turn\.)?$/i)))
      add('p:tapped', m[1], { pred: (c, ev) => { if (ev.iid !== c.iid || G.s.active !== c.controller) return false; if (/only once each turn/i.test(line)) { if (c.tapUntapTurn === G.s.turn) return false; c.tapUntapTurn = G.s.turn; } return { it: { iid: c.iid } }; } });
    // Ashling, Rimebound: "Whenever this creature transforms into Ashling, Rimebound and at the beginning of your first main phase, add two mana …"
    else if ((m = line.match(/^Whenever ~ transforms into (?:~|[^,]+(?:, [^,]+?)?) and at the beginning of your first main phase, (.+)$/i))) {
      add('transformed', m[1], { self: true });
      add('mainPhase', m[1], { whose: 'your' });
    }
    // Blightsower Thallid: "When this creature transforms into Blightsower Thallid or dies, …"
    else if ((m = line.match(/^When(?:ever)? ~ transforms into [^,]+? or dies, (.+)$/i))) {
      add('transformed', m[1], { self: true });
      add('dies', m[1], { self: true });
    }
    // ("becomes untapped", "becomes the target of …", "becomes renowned" are other events: they're read further down)
    else if ((m = line.match(/^When(?:ever)? ~ (?:transforms into|becomes (?=~|[A-Z])) ?[^,]+, (.+)$/) || line.match(/^When(?:ever)? ~ transforms into [^,]+, (.+)$/i)))
      add('transformed', m[1], { self: true });
    // Ashling, Rekindled: "Whenever this creature enters or transforms into Ashling, Rekindled"
    else if ((m = line.match(/^Whenever ~ enters or transforms into [^,]+, (.+)$/i))) {
      add('enters', m[1], { self: true });
      add('transformed', m[1], { self: true });
    }
    // Legion's Landing: "When you attack with three or more creatures, transform ~."
    else if ((m = line.match(/^When(?:ever)? you attack with (\w+) or more creatures, (.+)$/i)))
      add('youAttack', m[2], { kind: '', minCount: { two: 2, three: 3, four: 4, five: 5 }[m[1].toLowerCase()] || +m[1] || 3 });
    // Zenos: "When the chosen creature leaves the battlefield, transform ~."
    else if ((m = line.match(/^When the chosen creature leaves the battlefield, (.+)$/i)))
      add('leaves', m[1], { chosenOf: true });
    else if ((m = line.match(/^Whenever a permanent becomes untapped, (.+)$/i)))
      add('untapped', m[1], { anyPlayer: true }); // Mesmeric Orb
    else if ((m = line.match(/^Whenever the Ring tempts you, (.+)$/i)))
      add('ringTempts', m[1]);
    else if ((m = line.match(/^Whenever players finish voting, (.+)$/i)))
      add('votingDone', m[1]); // Grudge Keeper, Model of Unity, Erestor of the Council
    else if ((m = line.match(/^Whenever you complete a dungeon, (.+)$/i)))
      add('dungeonDone', m[1]);
    else if ((m = line.match(/^Whenever ~ becomes tapped, (.+)$/i)))
      add('tapped', m[1], { self: true });
    else if ((m = line.match(/^When(?:ever)? ~ mutates, (.+)$/i)))
      add('mutates', m[1], { self: true });
    // saga chapters
    else if ((m = line.match(/^((?:[IVX]+)(?:, [IVX]+)*) — (.+)$/))) {
      const chapters = m[1].split(/, /).map((r) => ROMAN[r] || 0);
      out.push({ event: 'chapter', chapters, text: m[2].replace(/ ¶•/g, '\n•'), raw: line, self: true, optional: /^you may/i.test(m[2]) });
    } else {
      let q;
      // ---- batch 13: triggers with their own conditions (predicate triggers, matched in matches()) ----
      // "When ~ enters and whenever …" / "Whenever X and whenever Y, …": each half is its own trigger
      if ((q = line.match(/^(When|Whenever) (.+?) and whenever (.+?), (.+)$/)) && !/^Whenever (?:you|a player) (?:cast|play)/.test(line)) {
        for (const t of parseTriggerText(`${q[1]} ${q[2]}, ${q[4]}`, speed).concat(parseTriggerText(`Whenever ${q[3]}, ${q[4]}`, speed))) out.push({ ...t, raw: line });
        continue;
      }
      if ((q = line.match(/^When ~ enters? and at the beginning of your (upkeep|end step|precombat main phase|first main phase), (.+)$/))) {
        add('enters', q[2], { self: true });
        add({ upkeep: 'upkeep', 'end step': 'endStep' }[q[1]] || 'mainPhase', q[2], {});
        continue;
      }
      // static mana abilities written as triggers (rules.js manaAbility applies them)
      if (/^Whenever you tap a (?:permanent|land) for \{C\}, add an additional \{C\}/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; } // Forsaken Monument (rules.js manaAbility)
      if (/^Whenever (?:you tap an? (?:Plains|Island|Swamp|Mountain|Forest) for mana, add an additional|a player taps a (?:basic )?land for mana, that player adds one mana|you tap a land for mana, add one mana of any type|a land's ability causes you to add one or more mana of the chosen color|enchanted (?:land|Forest|[A-Z][a-z]+) is tapped for mana, its controller adds an additional|a basic land is tapped for mana of the chosen color|you tap a land for mana while you're the monarch, add an additional|a land with the same name as the exiled card is tapped for mana)/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      // ability copiers (cast.js activationCopies), Grafted Exoskeleton (state.js), Selfless Squire (state.inkshieldFlush)
      if (/^Whenever (?:you activate an ability|an ability of equipped creature is activated)\b[^,]*, if (?:it isn't a mana ability|one or more permanents were sacrificed to activate it|life was paid to activate it), you may (?:pay|copy)/i.test(line)
        || /^Whenever damage that would be dealt to you is prevented, put that many \+1\/\+1 counters on/i.test(line)) { add('ruleMarker', 'rule marker noop', {}); continue; }
      if ((q = line.match(/^Whenever a player taps a land for mana, if ~ is tapped, that player adds one mana of any type that land produced\. Then that land deals 1 damage to that player\.$/i))) {
        add('p:manaTapped', '', { pred: (c, ev) => ev.land && c.tapped && { thatPlayer: ev.pid }, fn: async (ctx, hit, ev) => { changeLife(ev.pid, -1); return [`${nameTag(card(ev.iid))} deals 1 damage to ${seatName(ev.pid)}`]; } });
        continue;
      }
      // casting
      if ((q = line.match(/^Whenever another player casts a spell from anywhere other than their hand, (.+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => ev.controller !== c.controller && card(ev.iid) && card(ev.iid).castFrom && card(ev.iid).castFrom !== 'hand' && { thatPlayer: ev.controller } }); continue; }
      if ((q = line.match(/^Whenever you play (a|a legendary) land or cast (?:a|a legendary) spell, (.+)$/i))) {
        const leg = q[1] !== 'a';
        add('p:cast', q[2], { pred: (c, ev) => ev.controller === c.controller && !ev.copy && (!leg || /Legendary/.test(P.tl(ev))) });
        add('p:landfall', q[2], { pred: (c, ev) => ev.controller === c.controller && G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid && (!leg || /Legendary/.test(P.tl(ev))) });
        continue;
      }
      if ((q = line.match(/^Whenever you play a card with two or more card types, (.+)$/i))) {
        add('p:cast', q[1], { pred: (c, ev) => ev.controller === c.controller && !ev.copy && P.ntypes(P.tl(ev)) >= 2 });
        add('p:landfall', q[1], { pred: (c, ev) => ev.controller === c.controller && G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid && P.ntypes(P.tl(ev)) >= 2 });
        continue;
      }
      if ((q = line.match(/^Whenever you cast an instant, sorcery, or ([A-Z]\w+) spell, (.+)$/))) { const ty = q[1]; add('p:cast', q[2], { pred: (c, ev) => ev.controller === c.controller && (/Instant|Sorcery/.test(P.tl(ev)) || new RegExp('\\b' + ty + '\\b').test(P.tl(ev))) }); continue; }
      if ((q = line.match(/^Whenever you cast a spell using teamwork, (.+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => ev.controller === c.controller && card(ev.iid) && card(ev.iid).teamworkUsed }); continue; }
      if ((q = line.match(/^Whenever you cast a spell with power, toughness, or mana value (\d+), (.+)$/i))) {
        const k = +q[1];
        add('p:cast', q[2], { pred: (c, ev) => { if (ev.controller !== c.controller) return false; const d = DB[ev.def]; const f = d && (d.faces[0] || {}); return !!d && ((d.cmc || 0) === k || +f.power === k || +f.toughness === k); } });
        continue;
      }
      if ((q = line.match(/^Whenever you cast your first spell with \{X\} in its mana cost each turn, (.+)$/i))) {
        add('p:cast', q[1], { pred: (c, ev) => { if (ev.controller !== c.controller || ev.copy) return false; const d = DB[ev.def]; if (!d || !/\{X\}/.test(d.manaCost || (d.faces[0] || {}).manaCost || '')) return false; const st = (G.s.xFirst = G.s.xFirst || {}); if (st[c.controller] === G.s.turn) return false; st[c.controller] = G.s.turn; return true; } });
        continue;
      }
      if ((q = line.match(/^When you cast ~ from anywhere other than exile, (.+)$/i))) { add('castSelf', q[1], { notFromExile: true }); continue; }
      // abilities activated
      if ((q = line.match(/^Whenever an opponent activates an ability of an artifact they control, (.+)$/i))) { add('p:activated', q[1], { pred: (c, ev) => ev.controller !== c.controller && /Artifact/.test(P.tl(ev)) && { thatPlayer: ev.controller } }); continue; }
      if ((q = line.match(/^Whenever an opponent activates an ability of an? ([a-z, ]+?) (?:on the battlefield, if it isn't a mana ability|that isn't a mana ability), (.+)$/i))) {
        const kinds = q[1].replace(/,? or /, ', ').split(/,\s*/).map((x) => x.trim()).filter(Boolean);
        add('p:activated', q[2], { pred: (c, ev) => ev.controller !== c.controller && kinds.some((k) => new RegExp('\\b' + k + '\\b', 'i').test(P.tl(ev))) && { thatPlayer: ev.controller } });
        continue;
      }
      if ((q = line.match(/^Whenever you activate a power-up ability, (.+)$/i))) { add('p:activated', q[1], { pred: (c, ev) => ev.controller === c.controller && ev.powerUp }); continue; }
      if ((q = line.match(/^Whenever you activate a loyalty ability of enchanted planeswalker, (.+)$/i))) {
        if (/^copy that ability/i.test(q[1])) { add('ruleMarker', 'rule marker noop', {}); continue; } // Rowan's Talent: cast.js copies it
        add('p:loyaltyActivated', q[1], { pred: (c, ev) => ev.iid === c.attachedTo });
        continue;
      }
      // mana
      if ((q = line.match(/^Whenever fortified land is tapped for mana, (.+)$/i))) { add('p:manaTapped', q[1], { pred: (c, ev) => ev.iid === c.attachedTo && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever an opponent taps a land for mana, (.+)$/i))) { add('p:manaTapped', q[1], { pred: (c, ev) => ev.land && ev.pid !== c.controller && card(ev.iid) && card(ev.iid).zone === 'battlefield' && { it: { iid: ev.iid }, thatPlayer: ev.pid } }); continue; } // Vorinclex, Voice of Hunger
      if ((q = line.match(/^Whenever one or more other creatures you control leave the battlefield without dying, (.+)$/i))) { add('leaves', q[1], { mine: true, kind: 'creature', notTo: 'graveyard', batchOnce: true }); continue; } // Dour Port-Mage
      if ((q = line.match(/^Whenever an opponent taps an artifact for mana, (.+)$/i))) { add('p:manaTapped', q[1], { pred: (c, ev) => ev.artifact && ev.pid !== c.controller && card(ev.iid) && card(ev.iid).zone === 'battlefield' && { it: { iid: ev.iid }, thatPlayer: ev.pid } }); continue; }
      // entering
      // Spot, Felis catus: "Whenever ~ or another nontoken legendary permanent you control enters"
      if ((q = line.match(/^Whenever ~ or another (nontoken )?legendary (permanent|creature|artifact) you control enters, (.+)$/i))) { const nt = !!q[1]; const kind = q[2].toLowerCase(); add('p:enters', q[3], { pred: (c, ev) => { const nc = card(ev.iid); if (!nc || nc.zone !== 'battlefield') return false; if (nc.iid === c.iid) return true; return nc.controller === c.controller && (!nt || !nc.token) && /Legendary/.test(typeLine(nc)) && (kind === 'permanent' || isType(nc, kind[0].toUpperCase() + kind.slice(1))) && { it: { iid: nc.iid } }; } }); continue; }
      // Morph/manifest/disguise payoffs: "Whenever ~ or another creature you control is turned face up", "Whenever a permanent you control is turned face up, if it's a creature, …"
      if ((q = line.match(/^Whenever (~ or )?(another )?(?:a )?(permanent|creature) you control is turned face up(, if it's a creature)?, (.+)$/i))) {
        const selfOk = !!q[1] || !q[2];
        const creatureOnly = /creature/i.test(q[3]) || !!q[4];
        add('p:turnedFaceUp', q[5], { pred: (c, ev) => { const x = card(ev.iid); if (!x || x.controller !== c.controller || x.zone !== 'battlefield') return false; if (x.iid === c.iid && !selfOk) return false; if (creatureOnly && !isCreature(x)) return false; return { it: { iid: x.iid } }; } });
        continue;
      }
      // Centaur Vinecrasher: "Whenever a land card is put into a graveyard from anywhere, … return ~ from your graveyard to your hand"
      if ((q = line.match(/^Whenever a land card is put into a graveyard from anywhere, (.+)$/i))) { add('p:toGraveyard', q[1], { pred: (c, ev) => /Land/.test(((DB[ev.def] || {}).faces || [{}])[0].typeLine || '') && ev.iid !== c.iid }); continue; }
      // Crawling Sensation: "Whenever one or more land cards are put into your graveyard from anywhere for the first time each turn"
      if ((q = line.match(/^Whenever one or more land cards are put into your graveyard from anywhere for the first time each turn, (.+)$/i))) { add('p:toGraveyard', q[1], { pred: (c, ev) => { if (ev.owner !== c.controller || !/Land/.test(((DB[ev.def] || {}).faces || [{}])[0].typeLine || '')) return false; if (c.crawlTurn === G.s.turn) return false; c.crawlTurn = G.s.turn; return true; } }); continue; }
      // Scrap Trawler: "Whenever ~ dies or another artifact you control is put into a graveyard from the battlefield"
      if ((q = line.match(/^Whenever ~ dies or another artifact you control is put into a graveyard from the battlefield, (.+)$/i))) { add('p:toGraveyard', q[1], { pred: (c, ev) => ev.from === 'battlefield' && ev.controller === c.controller && ev.iid !== c.iid && /Artifact/.test(((DB[ev.def] || {}).faces || [{}])[0].typeLine || '') && { it: { iid: ev.iid } } }); add('dies', q[1], { self: true }); continue; }
      // Landroval: "Whenever two or more creatures you control attack a player"
      if ((q = line.match(/^Whenever two or more creatures you control attack a player, (.+)$/i))) { add('youAttack', q[1], { minMine: 2 }); continue; }
      // Forbidden Orchard: "Whenever you tap ~ for mana, …"
      if ((q = line.match(/^Whenever you tap ~ for mana, (.+)$/i))) { add('p:manaTapped', q[1], { pred: (c, ev) => ev.iid === c.iid }); continue; }
      // Deep Gnome Terramancer: "Whenever one or more lands enter under an opponent's control without being played"
      if ((q = line.match(/^Whenever one or more lands enter under an opponent's control without being played, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const x = card(ev.iid); if (!x || !isLand(x) || x.controller === c.controller) return false; if (G.s.lastLandPlay && G.s.lastLandPlay.iid === x.iid) return false; if (c.moldTurn === G.s.turn) return false; c.moldTurn = G.s.turn; return { thatPlayer: x.controller }; } }); continue; }
      // Bandit's Haul: "Whenever you commit a crime"
      if ((q = line.match(/^Whenever you commit a crime, (.+)$/i))) { add('p:crime', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      // Ironsoul Enforcer: "Whenever ~ or a commander you control attacks alone"
      if ((q = line.match(/^Whenever ~ or a commander you control attacks alone, (.+)$/i))) { add('p:attacksAlone', q[1], { pred: (c, ev) => { const a = card(ev.iid); return !!a && a.controller === c.controller && (a.iid === c.iid || a.isCommander); } }); continue; }
      // The Master, Mesmerist: "Whenever a creature with skulk deals combat damage to one of your opponents"
      if ((q = line.match(/^Whenever a creature with ([a-z ]+) deals combat damage to one of your opponents, (.+)$/i))) { const kw = q[1].toLowerCase(); add('p:combatDamagePlayer', q[2], { pred: (c, ev) => { const a = card(ev.iid); return !!a && ev.player !== c.controller && opponents(c.controller).includes(ev.player) && hasKw(a, kw); } }); continue; }
      // The Rani: "Whenever a goaded creature deals combat damage to one of your opponents"
      if ((q = line.match(/^Whenever a goaded creature deals combat damage to one of your opponents, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => { const a = card(ev.iid); return !!a && opponents(c.controller).includes(ev.player) && isGoaded(a); } }); continue; }
      // The Beast, Deathless Prince: "Whenever a creature deals combat damage to its owner"
      if ((q = line.match(/^Whenever a creature deals combat damage to its owner, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => { const a = card(ev.iid); return !!a && a.owner === ev.player; } }); continue; }
      // Siona: "Whenever an Aura you control becomes attached to a creature you control"
      if ((q = line.match(/^Whenever an Aura you control becomes attached to a creature you control, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const x = card(ev.iid); if (!x || x.controller !== c.controller || !hasSubtype(x, 'Aura')) return false; const h = x.attachedTo && card(x.attachedTo); return !!h && isCreature(h) && h.controller === c.controller; } }); continue; }
      // Marionette Apprentice, Tarrian's Soulcleaver: "another creature or artifact (you control) is put into a graveyard from the battlefield"
      if ((q = line.match(/^Whenever another (creature or artifact|artifact or creature) (you control )?is put into a graveyard from the battlefield, (.+)$/i))) { const mine = !!q[2]; add('p:toGraveyard', q[3], { pred: (c, ev) => ev.from === 'battlefield' && ev.iid !== c.iid && (!mine || ev.controller === c.controller) && /Creature|Artifact/.test(((DB[ev.def] || {}).faces || [{}])[0].typeLine || '') }); continue; }
      // Archivist of Oghma, Wan Shi Tong: "Whenever an opponent searches their library"
      if ((q = line.match(/^Whenever an opponent searches their library, (.+)$/i))) { add('p:searched', q[1], { pred: (c, ev) => ev.pid !== c.controller && opponents(c.controller).includes(ev.pid) }); continue; }
      // Magda: "Whenever a Dwarf you control becomes tapped"
      if ((q = line.match(/^Whenever an? ([A-Z][\w-]+) you control becomes tapped, (.+)$/))) { const ty = q[1]; add('p:tapped', q[2], { pred: (c, ev) => { const x = card(ev.iid); return !!x && x.controller === c.controller && hasSubtype(x, ty) && { it: { iid: x.iid } }; } }); continue; }
      // Haliya: "Whenever ~ or another creature or artifact you control enters"
      if ((q = line.match(/^Whenever ~ or another creature or artifact you control enters, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const x = card(ev.iid); return !!x && x.controller === c.controller && (x.iid === c.iid || isCreature(x) || isType(x, 'Artifact')) && { it: { iid: x.iid } }; } }); continue; }
      // Vaultborn Tyrant: "Whenever ~ or another creature you control with power 4 or greater enters"
      if ((q = line.match(/^Whenever ~ or another creature you control with power (\d+) or greater enters, (.+)$/i))) { const k = +q[1]; add('p:enters', q[2], { pred: (c, ev) => { const x = card(ev.iid); return !!x && x.controller === c.controller && isCreature(x) && (x.iid === c.iid || power(x) >= k) && { it: { iid: x.iid } }; } }); continue; }
      // Aurelia, the Law Above: "Whenever a player attacks with three or more creatures"
      if ((q = line.match(/^Whenever a player attacks with (three|four|five|six|\d+) or more creatures, (.+)$/i))) { const k = { three: 3, four: 4, five: 5, six: 6 }[q[1].toLowerCase()] || +q[1]; add('youAttack', q[2], { anyPlayerMin: k }); continue; }
      // No Mercy: "Whenever a creature deals damage to you, destroy it."
      if ((q = line.match(/^Whenever a creature deals damage to you, (.+)$/i))) { add('p:dealsDamagePlayer', q[1], { pred: (c, ev) => ev.player === c.controller && !!card(ev.iid) && (isCreature(card(ev.iid)) || ev.combat) && { it: { iid: ev.iid } } }); continue; }
      // Mindcrank: "Whenever an opponent loses life, that player mills that many cards."
      if ((q = line.match(/^Whenever an opponent loses life, (.+)$/i))) { add('p:lifeLost', q[1], { pred: (c, ev) => ev.pid !== c.controller && opponents(c.controller).includes(ev.pid) && { thatPlayer: ev.pid, amount: ev.amount } }); continue; }
      // Chronicle of Victory: "Whenever you cast a spell of the chosen type"
      if ((q = line.match(/^Whenever you cast a spell of the chosen type, (.+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => ev.controller === c.controller && !!c.chosenType && (P.tl(ev).includes(c.chosenType) || /Changeling/.test((DB[ev.def || (card(ev.iid) || {}).def] || { faces: [{}] }).faces[0].oracle || '')) }); continue; }
      // Jin-Gitaxias, Progress Tyrant: "Whenever you cast an artifact, instant, or sorcery spell" / "Whenever an opponent casts …"
      if ((q = line.match(/^Whenever (you cast|an opponent casts) an? ([A-Za-z]+), ([A-Za-z]+), or ([A-Za-z]+) spell, (.+)$/))) {
        const tys = [q[2], q[3], q[4]].map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase());
        const mine = /you cast/.test(q[1]);
        add('p:cast', q[5], { pred: (c, ev) => (mine ? ev.controller === c.controller : opponents(c.controller).includes(ev.controller)) && tys.some((t) => new RegExp('\\b' + t + '\\b').test(P.tl(ev))) && { it: { iid: ev.iid }, thatPlayer: ev.controller } });
        continue;
      }
      // Call of the Ring: "Whenever you choose a creature as your Ring-bearer" (each time the Ring tempts you and you have a creature)
      if ((q = line.match(/^Whenever you choose a creature as your Ring-bearer, (.+)$/i))) { add('p:ringTempts', q[1], { pred: (c, ev) => ev.pid === c.controller && cardsIn(c.controller, 'battlefield').some(isCreature) }); continue; }
      // Kutzil: "Whenever one or more creatures you control each with power greater than its base power deals combat damage to a player"
      if ((q = line.match(/^Whenever one or more creatures you control each with power greater than its base power deals? combat damage to a player, (.+)$/i))) {
        add('p:combatDamagePlayer', q[1], { pred: (c, ev) => { const a2 = card(ev.iid); if (!a2 || a2.controller !== c.controller || !(power(a2) > basePT(a2).p)) return false; const key = `${G.s.turn}:${G.s.combatsThisTurn ? G.s.combatsThisTurn.n : 0}`; if (c.kutzilKey === key) return false; c.kutzilKey = key; return true; } });
        continue;
      }
      // Diamond Mare: "Whenever you cast a spell of the chosen color"
      if ((q = line.match(/^Whenever you cast a spell of the chosen color, (.+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => ev.controller === c.controller && !!c.chosenColor && (DB[ev.def || (card(ev.iid) || {}).def] || { colors: [] }).colors.includes(c.chosenColor) }); continue; }
      // Staff of the Sun Magus: "Whenever you cast a white spell or a Plains you control enters"
      if ((q = line.match(/^Whenever you cast an? (white|blue|black|red|green) spell or an? (Plains|Island|Swamp|Mountain|Forest) you control enters, (.+)$/))) {
        const col = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[q[1]];
        const land = q[2];
        add('p:cast', q[3], { pred: (c, ev) => ev.controller === c.controller && (DB[ev.def || (card(ev.iid) || {}).def] || { colors: [] }).colors.includes(col) });
        add('p:enters', q[3], { pred: (c, ev) => { const nc = card(ev.iid); return !!nc && nc.controller === c.controller && hasSubtype(nc, land); } });
        continue;
      }
      // Firemane Commando: "Whenever another player attacks with two or more creatures, they draw a card if none of those creatures attacked you."
      if ((q = line.match(/^Whenever another player attacks with two or more creatures, they draw a card if none of those creatures attacked you\.$/i))) {
        add('youAttack', 'that player draws a card.', { otherAttacks2NotMe: true });
        continue;
      }
      // Kang, Suspicious Captain: "Whenever one or more goaded creatures attack" (anyone's)
      if ((q = line.match(/^Whenever one or more goaded creatures attack, (.+)$/i))) { add('youAttack', q[1], { goadedAtk: true }); continue; }
      // Thousand-Faced Shadow: "When ~ enters from your hand, if it's attacking, …" (ninjutsu)
      if ((q = line.match(/^When ~ enters from your hand, if it's attacking, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => ev.iid === c.iid && card(c.iid) && card(c.iid).enteredFrom === 'hand' && !!card(c.iid).attacking }); continue; }
      if ((q = line.match(/^When ~ enters from a graveyard, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => ev.iid === c.iid && card(c.iid) && card(c.iid).enteredFrom === 'graveyard' }); continue; }
      if ((q = line.match(/^Whenever ~ or another creature enters from your graveyard, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const nc = card(ev.iid); return nc && isCreature(nc) && nc.controller === c.controller && nc.owner === c.controller && nc.enteredFrom === 'graveyard' && { it: { iid: nc.iid } }; } }); continue; }
      if ((q = line.match(/^Whenever ~ or another permanent enters from a graveyard, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => { const nc = card(ev.iid); return nc && nc.enteredFrom === 'graveyard' && { it: { iid: nc.iid } }; } }); continue; }
      if ((q = line.match(/^When ~ enters or becomes monstrous, (.+)$/i))) { add('enters', q[1], { self: true }); add('p:monstrous', q[1], { pred: (c, ev) => ev.iid === c.iid }); continue; }
      if ((q = line.match(/^Whenever an artifact or creature an opponent controls enters untapped, they may tap that permanent\. If they don't, you create (a 1\/1 [^.]+ token[^.]*)\.$/i))) {
        const tok = q[1];
        add('p:enters', '', { pred: (c, ev) => { const nc = card(ev.iid); return nc && nc.controller !== c.controller && !nc.tapped && (isCreature(nc) || isType(nc, 'Artifact')) && { it: { iid: nc.iid }, thatPlayer: nc.controller }; },
          fn: async (ctx, hit) => {
            const nc = card(hit.it.iid);
            if (!nc || nc.zone !== 'battlefield' || nc.tapped) return [];
            const o = nc.controller;
            const yes = isAI(o) ? !(isCreature(nc) && hasKw(nc, 'haste')) && !(/\{T\}/.test(oracle(nc)) && !isCreature(nc)) : await T.confirm(cardName(hit.src), `Tap ${cardName(nc)}? If you don't, ${seatName(ctx.me)} creates a Vampire token.`);
            if (yes) { tapPerm(nc); return [`${seatName(o)} taps ${nameTag(nc)}`]; }
            return await resolveEffects(`Create ${tok}.`, hit.src, ctx);
          } });
        continue;
      }
      if ((q = line.match(/^Whenever ~ or another ([A-Z]\w+) or ([A-Z]\w+) you control enters, (.+)$/))) { const a = q[1], b = q[2]; add('p:enters', q[3], { pred: (c, ev) => { const nc = card(ev.iid); return nc && (nc.iid === c.iid || (nc.controller === c.controller && (hasSubtype(nc, a) || hasSubtype(nc, b)))) && { it: { iid: nc.iid } }; } }); continue; }
      if ((q = line.match(/^Whenever ~ or another creature you control with power (\d+) or less enters, (.+)$/i))) { const k = +q[1]; add('p:enters', q[2], { pred: (c, ev) => { const nc = card(ev.iid); return nc && (nc.iid === c.iid || (nc.controller === c.controller && isCreature(nc) && power(nc) <= k)) && { it: { iid: nc.iid } }; } }); continue; }
      if ((q = line.match(/^When you control (\w+) or more ([A-Z]\w+?)s, (.+)$/))) { const k = P.num(q[1]), ty = q[2]; add('p:enters', q[3], { pred: (c, ev) => card(ev.iid) && card(ev.iid).controller === c.controller && cardsIn(c.controller, 'battlefield').filter((x) => hasSubtype(x, ty)).length >= k }); continue; }
      if ((q = line.match(/^When ~ enters during the declare attackers step, (.+)$/i))) { add('p:enters', q[1], { pred: (c, ev) => ev.iid === c.iid && !!(G.s.combat && (G.s.combat.attackers || []).length && !G.s.combat.damageDone) }); continue; }
      // attacking
      if ((q = line.match(/^Whenever a creature (with a counter on it |with flying )?attacks one of your opponents(?: or a planeswalker an opponent controls)?, (.+)$/i))) {
        const w = (q[1] || '').trim();
        add('p:attacks', q[2], { pred: (c, ev) => { const a = card(ev.iid); const d = P.defP(ev); return a && d && opponents(c.controller).includes(d) && (!w || (w === 'with flying' ? hasKw(a, 'flying') : Object.values(a.counters || {}).some((v) => v > 0))) && { it: { iid: a.iid }, thatPlayer: d }; } });
        continue;
      }
      if ((q = line.match(/^Whenever a creature with flying attacks, (.+)$/i))) { add('p:attacks', q[1], { pred: (c, ev) => card(ev.iid) && hasKw(card(ev.iid), 'flying') && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever a creature you control that((?: entered this turn)|(?:'s enchanted or equipped)) attacks, (.+)$/i))) {
        const ent = /entered/.test(q[1]);
        add('p:attacks', q[2], { pred: (c, ev) => { const a = card(ev.iid); return a && a.controller === c.controller && (ent ? a.enteredTurn === G.s.turn : P.attachedTo(a.iid).length > 0) && { it: { iid: a.iid } }; } });
        continue;
      }
      if ((q = line.match(/^Whenever equipped creature attacks the monarch, (.+)$/i))) { add('p:attacks', q[1], { pred: (c, ev) => ev.iid === c.attachedTo && P.defP(ev) === G.s.monarch && { thatPlayer: G.s.monarch, it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever ~ or equipped creature attacks, (.+)$/i))) { add('attacks', q[1], { self: true }); add('attacks', q[1], { attachedTo: true }); continue; }
      if ((q = line.match(/^When(?:ever)? (?:equipped|enchanted) creature attacks or blocks, (.+)$/i))) { add('attacks', q[1], { attachedTo: true }); add('p:blocks', q[1], { pred: (c, ev) => ev.iid === c.attachedTo && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever a player attacks you(?: or a planeswalker you control)?, (.+)$/i))) { add('youAttack', q[1], { defend: true }); continue; }
      if ((q = line.match(/^Whenever a player attacks, (.+)$/i))) { add('youAttack', q[1], { anyAttacker: true }); continue; }
      // Breena, the Demagogue
      if (/^Whenever a player attacks one of your opponents, if that opponent has more life than another of your opponents, that attacking player draws a card and you put two \+1\/\+1 counters on a creature you control\.?$/i.test(line)) {
        add('p:youAttack', 'Breena', { pred: (c, ev) => { const ds = P.defenders(ev).filter((d) => d !== c.controller && opponents(c.controller).includes(d) && d !== ev.controller); return ds.some((d) => opponents(c.controller).some((o) => o !== d && G.s.players[o] && !G.s.players[o].lost && G.s.players[o].life < G.s.players[d].life)) && { thatPlayer: ev.controller }; },
          fn: async (ctx, hit, ev) => {
            drawCards(ev.controller, 1, true);
            const mine = cardsIn(hit.src.controller, 'battlefield').filter(isCreature);
            const out = [`${seatName(ev.controller)} draws a card`];
            if (mine.length) { const best = mine.slice().sort((a, b) => cardValue(b) - cardValue(a))[0]; const [p] = await (T.choosers[hit.src.controller] || T.choosers.p).pickCards({ prompt: 'Put two +1/+1 counters on a creature you control', cards: mine.map((x) => x.iid), min: 1, max: 1, forced: true, purpose: 'counters', src: hit.src, aiScore: (x) => (x.iid === best.iid ? 1 : 0) }); if (p && card(p)) { addCounters(card(p), '+1/+1', 2); out.push(`two +1/+1 counters on ${nameTag(card(p))}`); } }
            return out;
          } });
        continue;
      }
      if ((q = line.match(/^Whenever (a player|an opponent) attacks (one|one or more|another one) of your opponents, (.+)$/i))) {
        const oppOnly = q[1] === 'an opponent';
        const t = q[3];
        add('p:youAttack', t, { pred: (c, ev) => { if (oppOnly && ev.controller === c.controller) return false; const ds = P.defenders(ev).filter((d) => d !== c.controller && opponents(c.controller).includes(d) && d !== ev.controller); if (!ds.length) return false; return /^that attacking player creates a tapped (?:2\/1|1\/1 black Fungus Zombie)/i.test(t) ? ds.map((d) => ({ thatPlayer: d, attacker: ev.controller })) : { thatPlayer: ev.controller, attacker: ev.controller }; },
          ...(/^that attacking player creates a tapped 1\/1 black Fungus Zombie creature token named Cordyceps Infected/i.test(t) ? { fn: async (ctx, hit, ev) => { const [tk] = createToken(genericTokenDef(1, 1, 'Fungus Zombie', ['B'], { name: 'Cordyceps Infected' }), ev.controller, 1); P.joinAttack(tk, hit.thatPlayer); return [`${seatName(ev.controller)} creates an attacking Cordyceps Infected`]; } }
            : /^that attacking player creates a tapped 2\/1/i.test(t) ? { fn: async (ctx, hit, ev) => { const [tk] = createToken(genericTokenDef(2, 1, 'Inkling', ['W', 'B'], { keywords: ['flying'] }), ev.controller, 1); P.joinAttack(tk, hit.thatPlayer); return [`${seatName(ev.controller)} creates an attacking Inkling`]; } }
            : /^that attacking player creates a Treasure token/i.test(t) ? { fn: async (ctx, hit, ev) => { createToken(genericTokenDef(0, 0, 'Treasure'), ev.controller, 1); return [`${seatName(ev.controller)} creates a Treasure`]; } }
            : /^you and the attacking player each draw a card and lose 1 life/i.test(t) ? { fn: async (ctx, hit, ev) => { for (const p of [ctx.me, ev.controller]) { drawCards(p, 1, true); changeLife(p, -1); } return ['you and the attacking player each draw a card and lose 1 life']; } } : {}) });
        continue;
      }
      if ((q = line.match(/^Whenever one or more creatures attack one of your opponents or a planeswalker they control, (.+)$/i))) {
        add('p:youAttack', q[1], { pred: (c, ev) => { const cb = G.s.combat || {}; const by = {}; for (const a of cb.attackers || []) { const ac = card(a); if (!ac || ac.controller !== ev.controller) continue; const d = P.defP({ iid: a, defender: ev.defender }); if (d && opponents(c.controller).includes(d)) (by[d] = by[d] || []).push(a); } const r = Object.entries(by).map(([d, ids]) => ({ thatPlayer: d, them: ids })); return r.length ? r : false; } });
        continue;
      }
      if ((q = line.match(/^Whenever one or more creatures (you control that entered this turn attack a player|that are enchanted by an Aura you control attack), (.+)$/i))) {
        const ent = /entered/.test(q[1]);
        add('p:youAttack', q[2], { pred: (c, ev) => { const ids = ((G.s.combat || {}).attackers || []).map(card).filter((a) => a && (ent ? a.controller === c.controller && a.enteredTurn === G.s.turn : P.attachedTo(a.iid).some((x) => x.controller === c.controller && /Aura/.test(typeLine(x))))); return ids.length && (!ent || ev.controller === c.controller) && { thatPlayer: ev.defender && G.s.players[ev.defender] ? ev.defender : opp(c.controller), them: ids.map((a) => a.iid) }; } });
        continue;
      }
      if ((q = line.match(/^When you attack enchanted opponent or a planeswalker they control or when they attack you or a planeswalker you control, (.+)$/i))) {
        add('p:youAttack', q[1], { pred: (c, ev) => { const e = c.enchantedPlayer || (card(c.attachedTo) || {}).controller; return !!e && ((ev.controller === c.controller && P.defenders(ev).includes(e)) || (ev.controller === e && P.defenders(ev).includes(c.controller))); } });
        continue;
      }
      if ((q = line.match(/^At the beginning of enchanted (?:player|opponent)'s (upkeep|draw step|end step), (.+)$/i))) { add({ upkeep: 'upkeep', 'draw step': 'drawStep', 'end step': 'endStep' }[q[1]], q[2], { whose: 'enchanted' }); continue; }
      if ((q = line.match(/^At the beginning of the monarch's end step, (.+)$/i))) { add('p:endStep', q[1], { pred: (c, ev) => !!G.s.monarch && ev.active === G.s.monarch && { thatPlayer: ev.active } }); continue; }
      if ((q = line.match(/^At end of combat on your turn, (.+)$/i))) { add('endCombat', q[1], {}); continue; }
      if ((q = line.match(/^Whenever a creature you control becomes blocked, (.+)$/i))) { add('blocked', q[1], { anyOfMine: true }); continue; }
      // combat damage
      if ((q = line.match(/^When your commander deals combat damage to a player, (.+)$/i))) { add('p:combatDamagePlayer', q[1], { pred: (c, ev) => { const a = card(ev.iid); return a && a.isCommander && a.owner === c.controller && { thatPlayer: ev.player, it: { iid: a.iid } }; } }); continue; }
      if ((q = line.match(/^Whenever (a creature token you control|~ or another ([A-Z]\w+) you control|an? ([A-Z]\w+(?:, [A-Z]\w+)*,? or [A-Z]\w+) you control|a creature you control with power greater than its base power|a creature) deals combat damage to (a player|you), (.+)$/))) {
        const who_ = q[1], sub = q[2], subs = q[3] ? q[3].replace(/,? or /, ', ').split(/,\s*/) : null, toMe = q[4] === 'you';
        add('p:combatDamagePlayer', q[5], { pred: (c, ev) => {
          const a = card(ev.iid);
          if (!a || !(ev.amount > 0)) return false;
          if (toMe) return ev.player === c.controller && { it: { iid: a.iid }, thatPlayer: a.controller, amount: ev.amount };
          if (who_ === 'a creature' ) return false;
          if (a.controller !== c.controller) return false;
          const ok = /token/.test(who_) ? a.token : sub ? a.iid === c.iid || hasSubtype(a, sub) : subs ? subs.some((t) => hasSubtype(a, t)) : power(a) > (+face(a).power || 0);
          return ok && { it: { iid: a.iid }, thatPlayer: ev.player, amount: ev.amount };
        } });
        continue;
      }
      if ((q = line.match(/^Whenever one or more (creatures you control that entered this turn|creature tokens you control|creatures you control with (trample|flying)|([A-Z]\w+?)s you control|creatures an opponent controls) deal combat damage to (a player|one or more of your opponents), (.+)$/))) {
        const w = q[1], kw = q[2], sub = q[3];
        const t = q[5];
        add('p:combatDamageOnce', t, { pred: (c, ev) => {
          if (/opponent controls/.test(w)) return ev.controller !== c.controller && ev.player !== c.controller && { thatPlayer: ev.controller };
          if (ev.controller !== c.controller) return false;
          if (/one or more of your opponents/.test(q[4]) && !opponents(c.controller).includes(ev.player)) return false;
          const srcs = (ev.sources || []).filter((x) => { const a = card(x.iid); return a && (/entered/.test(w) ? a.enteredTurn === G.s.turn : /token/.test(w) ? a.token : kw ? hasKw(a, kw) : hasSubtype(a, sub)); });
          if (!srcs.length) return false;
          const amt = srcs.reduce((n, x) => n + x.amount, 0);
          return { thatPlayer: ev.player, amount: amt, x: amt, them: srcs.map((x) => x.iid) };
        }, ...(/^you and the controller of those creatures each draw a card/i.test(t) ? { fn: async (ctx, hit) => { drawCards(ctx.me, 1, true); drawCards(hit.thatPlayer, 1, true); return ['you and that player each draw a card']; } } : {}) });
        continue;
      }
      if ((q = line.match(/^Whenever one or more creatures an opponent controls deal combat damage to you, (.+)$/i))) { add('combatDamagedMe', q[1], {}); continue; }
      // damage
      if ((q = line.match(/^Whenever (a ([A-Z]\w+)|a source you control|another source you control|a red source you control|~|an ([A-Z]\w+) you control) deals (exactly (\d+) |(\d+) or more |noncombat )?damage to (you|a player|a permanent or player|a creature|one or more permanents and\/or players|one or more of your opponents during your turn), (.+)$/))) {
        const who_ = q[1], sub = q[2] || q[3], exact = q[5] ? +q[5] : null, min = q[6] ? +q[6] : null, noncombat = /noncombat/.test(q[4] || ''), to = q[7];
        const t = q[8];
        add('p:dealsDamage', t, { pred: (c, ev) => {
          const s0 = card(ev.iid);
          if (!s0 || !(ev.amount > 0)) return false;
          if (who_ === '~' ? s0.iid !== c.iid : /source you control/.test(who_) ? s0.controller !== c.controller || (/another/.test(who_) && s0.iid === c.iid) || (/red/.test(who_) && !(DB[s0.def].colors || []).includes('R')) : sub ? !hasSubtype(s0, sub) || (/you control/.test(who_) && s0.controller !== c.controller) : false) return false;
          if (exact !== null && ev.amount !== exact) return false;
          if (min !== null && ev.amount < min) return false;
          if (noncombat && ev.combat) return false;
          if (to === 'you' && ev.player !== c.controller) return false;
          if (to === 'a player' && !ev.player) return false;
          if (to === 'a creature' && !(ev.other && card(ev.other) && isCreature(card(ev.other)))) return false;
          if (/opponents during your turn/.test(to) && !(ev.player && opponents(c.controller).includes(ev.player) && G.s.active === c.controller)) return false;
          const r = { amount: ev.amount, it: { iid: ev.other || s0.iid }, thatPlayer: ev.player || (ev.other && card(ev.other) ? card(ev.other).controller : null) };
          if (to === 'you') r.it = { iid: s0.iid };
          if (exact !== null) r.text = ev.player ? `~ deals 2 damage to that player.` : `~ deals 2 damage to that creature.`;
          return r;
        } });
        continue;
      }
      if ((q = line.match(/^Whenever (?:~ or a creature it's paired with|a ([A-Z]\w+) you control|a creature deals damage to enchanted planeswalker,?) ?(?:is dealt damage)?, (.+)$/))) {
        const sub = q[1];
        const pw = /enchanted planeswalker/.test(line.split(',')[0]);
        add('p:dealtDamage', q[2], { pred: (c, ev) => {
          const t0 = card(ev.iid);
          if (!t0 || !(ev.amount > 0)) return false;
          if (pw) return ev.iid === c.attachedTo && ev.other && card(ev.other) && isCreature(card(ev.other)) && { it: { iid: ev.other } };
          if (sub) return t0.controller === c.controller && hasSubtype(t0, sub) && { it: { iid: t0.iid }, amount: ev.amount, text: `It deals ${ev.amount} damage to any target that isn't a ${sub}.` };
          return (ev.iid === c.iid || (c.pairedWith && ev.iid === c.pairedWith)) && { amount: ev.amount };
        } });
        continue;
      }
      // dying / leaving
      if ((q = line.match(/^Whenever a nontoken creature you control with a \+1\/\+1 counter on it dies, (.+)$/i))) { add('dies', q[1], { mine: true, nontoken: true, withCounter: '+1/+1' }); continue; }
      if ((q = line.match(/^Whenever a creature with an? ([a-z]+) counter on it dies, (.+)$/i))) { add('dies', q[2], { withCounter: q[1] }); continue; }
      if ((q = line.match(/^Whenever a creature you don't control with an? ([a-z]+) counter on it dies, (.+)$/i))) { add('dies', q[2], { withCounter: q[1], theirs: true }); continue; }
      if ((q = line.match(/^When a creature you control dies, (.+)$/i))) { add('dies', q[1], { mine: true }); continue; }
      if ((q = line.match(/^Whenever a creature with a coin counter on it dies or is put into exile, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.creature && (ev.to === 'graveyard' || ev.to === 'exile') && (ev.counters || {}).coin > 0 && { it: { iid: ev.iid }, thatPlayer: ev.controller } }); continue; }
      if ((q = line.match(/^Whenever a creature other than ~ is exiled from the battlefield, you gain life equal to its power\.$/i))) { add('p:leaves', '', { pred: (c, ev) => ev.to === 'exile' && ev.creature && ev.iid !== c.iid && { text: `You gain ${Math.max(0, ev.power || 0)} life.` } }); continue; }
      if ((q = line.match(/^Whenever a creature is exiled from the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'exile' && ev.creature && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever a creature with (toughness|power) (\d+) or (greater|less) is put into your graveyard from the battlefield, (.+)$/i))) {
        const st = q[1], k = +q[2], gt = q[3] === 'greater';
        add('p:dies', q[4], { pred: (c, ev) => ev.owner === c.controller && (gt ? (ev[st] || 0) >= k : (ev[st] || 0) <= k) && { it: { iid: ev.iid } } });
        continue;
      }
      if ((q = line.match(/^Whenever a creature you control exploits a creature, (.+)$/i))) { add('p:exploited', q[1], { pred: (c, ev) => ev.controller === c.controller }); continue; }
      if ((q = line.match(/^Whenever a modified creature you control leaves the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.creature && ev.controller === c.controller && P.wasModified(ev) }); continue; }
      if ((q = line.match(/^Whenever enchanted creature or another modified creature you control dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => ((ev.attached || []).includes(c.iid) || (ev.controller === c.controller && P.wasModified(ev))) && { it: { iid: ev.iid }, x: Math.max(0, ev.power || 0) } }); continue; }
      if ((q = line.match(/^Whenever one or more creature cards are put into your graveyard from anywhere during your turn, (.+)$/i))) { add('p:toGraveyard', q[1], { pred: (c, ev) => ev.owner === c.controller && G.s.active === c.controller && /Creature/.test(P.tl(ev)) }); continue; }
      // Valkyrie's Call: "Whenever a nontoken, non-Angel creature you control dies, …"
      if ((q = line.match(/^Whenever a nontoken, non-([A-Z][a-z]+) creature you control dies, (.+)$/))) { const ty = q[1]; add('p:dies', q[2], { pred: (c, ev) => ev.controller === c.controller && !ev.token && !!DB[ev.def] && (ev.type === 'dies' || /Creature/.test(DB[ev.def].typeLine || '')) && !new RegExp('\\b' + ty + '\\b').test(DB[ev.def].typeLine || '') && { it: { iid: ev.iid } } }); continue; }
      // The Ooze: "Whenever a creature you control with a +1/+1 counter on it leaves the battlefield, …" (X = those counters)
      if ((q = line.match(/^Whenever a creature you control with a \+1\/\+1 counter on it leaves the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.controller === c.controller && ev.creature && ((ev.counters || {})['+1/+1'] || 0) > 0 && { it: { iid: ev.iid }, x: ev.counters['+1/+1'] } }); continue; }
      // Jackdaw Savior: "Whenever ~ or another creature you control with flying dies, …"
      if ((q = line.match(/^Whenever ~ or another creature you control with ([a-z]+) dies, (.+)$/i))) { const kw = q[1].toLowerCase(); add('p:dies', q[2], { selfGone: true, pred: (c, ev) => ev.controller === c.controller && (ev.iid === c.iid || (!!DB[ev.def] && (ev.type === 'dies' || /Creature/.test(DB[ev.def].typeLine || '')) && new RegExp('\\b' + kw + '\\b', 'i').test(((DB[ev.def].faces[ev.face || 0] || DB[ev.def].faces[0]).oracle || '').split('\n')[0] + ' ' + (DB[ev.def].keywords || []).join(' ')))) && { it: { iid: ev.iid } } }); continue; }
      // Norin the Wary: "When a player casts a spell or a creature attacks, …"
      if ((q = line.match(/^When(?:ever)? a player casts a spell or a creature attacks, (.+)$/i))) { add('p:cast', q[1], { pred: () => true }); add('p:attacks', q[1], { pred: () => true }); continue; }
      // Grave Betrayal: "Whenever a creature you don't control dies, …"
      if ((q = line.match(/^Whenever a (nontoken )?creature you don't control dies, (.+)$/i))) { const nt = !!q[1]; add('p:dies', q[2], { pred: (c, ev) => ev.controller !== c.controller && !(nt && ev.token) && !!DB[ev.def] && (ev.type === 'dies' || /Creature/.test(DB[ev.def].typeLine || '')) && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever a nontoken creature enchanted player controls dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => !ev.token && ev.controller === (c.enchantedPlayer || opp(c.controller)) && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever an attacking creature you control or a blocking creature an opponent controls dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => (ev.controller === c.controller && ev.wasAttacking) || (ev.controller !== c.controller && ev.wasBlocking) }); continue; }
      if ((q = line.match(/^Whenever a nontoken artifact you control is put into a graveyard from the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'graveyard' && ev.artifact && !ev.token && ev.controller === c.controller && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever an artifact an opponent controls is put into a graveyard from the battlefield, (.+)$/i))) { add('p:leaves', q[1], { pred: (c, ev) => ev.to === 'graveyard' && ev.artifact && ev.controller !== c.controller && { thatPlayer: ev.controller } }); continue; }
      if ((q = line.match(/^Whenever (~ or another nontoken artifact you control|an artifact) is put into a graveyard from the battlefield or is put into exile from the battlefield, (.+)$/i))) {
        const mine = /you control/.test(q[1]);
        add('p:leaves', q[2], { pred: (c, ev) => (ev.to === 'graveyard' || ev.to === 'exile') && ev.artifact && ev.iid !== c.iid && (!mine || (ev.controller === c.controller && !ev.token)) });
        if (mine) add('p:leaves', q[2], { selfGone: true, pred: (c, ev) => ev.iid === c.iid && (ev.to === 'graveyard' || ev.to === 'exile') });
        continue;
      }
      if ((q = line.match(/^Whenever another artifact is put into your graveyard from the battlefield or an artifact card is put into your graveyard from anywhere other than the battlefield, (.+)$/i))) { add('p:toGraveyard', q[1], { pred: (c, ev) => ev.owner === c.controller && ev.iid !== c.iid && /Artifact/.test(P.tl(ev)) }); continue; }
      if ((q = line.match(/^Whenever a creature card is put into an opponent's graveyard from their library, (.+)$/i))) { add('p:toGraveyard', q[1], { pred: (c, ev) => ev.from === 'library' && ev.owner !== c.controller && /Creature/.test(P.tl(ev)) && { it: { iid: ev.iid }, thatPlayer: ev.owner } }); continue; }
      if ((q = line.match(/^Whenever one or more (artifacts you control leave the battlefield during your turn|other creatures you control leave the battlefield), (.+)$/i))) {
        const art = /artifacts/.test(q[1]);
        add('p:leaves', q[2], { pred: (c, ev) => ev.controller === c.controller && ev.iid !== c.iid && (art ? ev.artifact && G.s.active === c.controller : ev.creature) });
        continue;
      }
      if ((q = line.match(/^Whenever another permanent you control is put into a graveyard from the battlefield, if it had one or more counters on it, you may put that number of \+1\/\+1 counters on target creature\.$/i))) {
        add('p:leaves', '', { pred: (c, ev) => { const k = Object.values(ev.counters || {}).reduce((a, v) => a + Math.max(0, v), 0); return ev.to === 'graveyard' && ev.controller === c.controller && ev.iid !== c.iid && k > 0 && { amount: k, text: `You may put ${k} +1/+1 counters on target creature.` }; }, optional: true });
        continue;
      }
      if ((q = line.match(/^Whenever another nontoken ([A-Z]\w+) is put into your graveyard from the battlefield, (.+)$/))) { const ty = q[1]; add('p:leaves', q[2], { pred: (c, ev) => ev.to === 'graveyard' && ev.owner === c.controller && !ev.token && ev.iid !== c.iid && new RegExp('\\b' + ty + '\\b').test(P.tl(ev)) }); continue; }
      // Padishah Emperor Shaddam IV: "Whenever another nontoken creature dies while you're the monarch, …"
      if ((q = line.match(/^Whenever another nontoken creature dies while you're the monarch, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => ev.iid !== c.iid && !ev.token && G.s.monarch === c.controller }); continue; }
      // Enkira, Hostile Scavenger: "Whenever ~ and at least two Zombies attack, …"
      if ((q = line.match(/^Whenever ~ and at least (\w+) ([A-Z][\w-]+)s attack, (.+)$/i))) { const k = q[2], need = ({ one: 1, two: 2, three: 3, four: 4 })[q[1].toLowerCase()] || +q[1]; add('p:youAttack', q[3], { pred: (c) => { const at = ((G.s.combat && G.s.combat.attackers) || []).map(card).filter(Boolean); return at.some((x) => x.iid === c.iid) && at.filter((x) => x.iid !== c.iid && hasSubtype(x, k)).length >= need; } }); continue; }
      // Blinkmoth Urn: "At the beginning of each player's first main phase, if this artifact is untapped, that player adds {C} for each artifact they control."
      if (/^At the beginning of each player's (?:first|precombat) main phase, if (?:~|this artifact) is untapped, that player adds \{C\} for each artifact they control\.$/i.test(line)) { add('mainPhase', 'Blinkmoth Urn', { whose: 'each', fn: async (ctx, hit, ev) => { const pid = ev.pid || G.s.active; if (card(hit.src.iid).tapped) return ['it is tapped']; const k = G.s.players[pid].zones.battlefield.filter((i) => card(i) && isType(card(i), 'Artifact')).length; G.s.pool = G.s.pool || {}; G.s.pool[pid] = G.s.pool[pid] || []; G.s.pool[pid].push(...Array(k).fill('C')); return [`${seatName(pid)} adds ${k} {C}`]; } }); continue; }
      // Sentinel Tower: "Whenever an instant or sorcery spell is cast during your turn, … deals damage to any target equal to 1 plus the number of instant and sorcery spells cast before that spell this turn."
      if (/^Whenever an instant or sorcery spell is cast during your turn, (?:~|this artifact) deals damage to any target equal to 1 plus the number of instant and sorcery spells cast before that spell this turn\.$/i.test(line)) { add('p:cast', '~ deals X damage to any target.', { pred: (c, ev) => { if (G.s.active !== c.controller || !/\b(?:Instant|Sorcery)\b/.test(tlOf(ev.def))) return false; /* every player's casts this turn, including this spell (recorded before the cast event fires) = 1 + the spells cast before it */ const n = Object.values(G.s.ts || {}).reduce((a, t) => a + ((t && t.castSpells) || []).filter(x => /\b(?:Instant|Sorcery)\b/.test(x.tl)).length, 0); return { x: Math.max(1, n) }; } }); continue; }
      // Phyrexian Processor: "As this artifact enters, pay any amount of life."
      if (/^As (?:~|this artifact) enters, pay any amount of life\.$/i.test(line)) { add('enters', 'pay any amount of life as ~ enters', { self: true }); continue; }
      // Knowledge Pool: "Whenever a player casts a spell from their hand, that player exiles it. …"
      if ((q = line.match(/^Whenever a player casts a spell from their hand, (that player exiles it\..+)$/i))) { add('p:cast', q[1], { pred: (c, ev) => { const sp = card(ev.iid); return !!sp && sp.castFrom === 'hand' && !sp.kpoolFree && { thatPlayer: ev.controller, it: { iid: ev.iid } }; } }); continue; }
      // Hansk, Slayer Zealot: "Whenever a Zombie an opponent controls dies, …"
      if ((q = line.match(/^Whenever an? ([A-Z][\w-]+|creature|nontoken creature) an opponent controls dies, (.+)$/))) { const k = q[1]; add('p:dies', q[2], { pred: (c, ev) => ev.controller !== c.controller && (k === 'creature' || (k === 'nontoken creature' ? !ev.token : new RegExp('\\b' + k + '\\b').test(tlOf(ev.def, ev.face)))) }); continue; }
      // Evin, Waterdeep Opportunist: "Whenever one or more players sacrifice one or more creatures, …" (once each turn is handled generically)
      if ((q = line.match(/^Whenever one or more players sacrifice one or more creatures, (.+?)(?: This ability triggers only once each turn\.)?$/i))) { add('p:sacrificed', q[1], { pred: (c, ev) => /\bCreature\b/.test(ev.types || tlOf(ev.def, ev.face)) && (() => { const key = `${G.s.turn}:${G.s.step}:${G.s.evBatch || 0}`; c.batchKeys = c.batchKeys || {}; if (c.batchKeys.sacBatch === key) return false; c.batchKeys.sacBatch = key; return true; })() }); continue; }
      // Kratos, Stoic Father: "Whenever you attack with one or more Gods and whenever a God dies, …"
      if ((q = line.match(/^Whenever you attack with one or more ([A-Z][\w-]+)s and whenever an? \1 dies, (.+)$/))) { const k = q[1]; add('youAttack', q[2], { kindCount: k + 's' }); add('p:dies', q[2], { pred: (c, ev) => new RegExp('\\b' + k + '\\b').test(tlOf(ev.def, ev.face)) }); continue; }
      if ((q = line.match(/^Whenever a commander an opponent controls dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => ev.isCommander && ev.controller !== c.controller }); continue; }
      if ((q = line.match(/^Whenever a creature dealt damage by ~ this turn dies, (.+)$/i))) { add('p:dies', q[1], { pred: (c, ev) => (ev.dmgBy || []).includes(c.iid) && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^When you sacrifice ~, (.+)$/i))) { add('p:sacrificed', q[1], { selfGone: true, pred: (c, ev) => ev.iid === c.iid }); continue; }
      if ((q = line.match(/^When ~ is put into a graveyard from anywhere, (.+)$/i))) { add('p:toGraveyard', q[1], { fromGy: true, pred: (c, ev) => ev.iid === c.iid }); continue; }
      if ((q = line.match(/^When you lose control of ~, (.+)$/i))) { add('p:controlLost', q[1], { pred: (c, ev) => ev.iid === c.iid && { controller: ev.from } }); continue; }
      // exile batches (Hero of Bretagard, Ranar)
      if ((q = line.match(/^Whenever one or more cards are put into exile from your hand or a spell or ability you control exiles one or more permanents from the battlefield, (.+)$/i))) {
        add('p:exiledBatch', q[1], { pred: (c, ev) => { const k = (ev.items || []).filter((x) => (x.from === 'hand' && x.owner === c.controller) || (x.from === 'battlefield' && x.by === c.controller)).length; return k > 0 && { amount: k }; } });
        continue;
      }
      // targets
      if ((q = line.match(/^Whenever a Sliver creature you control becomes the target of a spell or ability an opponent controls, (.+)$/i))) { add('becomesTarget', q[1], { sub: 'Sliver' }); continue; }
      if ((q = line.match(/^Whenever a creature or planeswalker you control becomes the target of a spell or ability an opponent controls, (.+)$/i))) { add('p:becomesTarget', q[1], { pred: (c, ev) => { const t0 = card(ev.iid); return t0 && t0.controller === c.controller && ev.controller !== c.controller && (isCreature(t0) || isType(t0, 'Planeswalker')) && { thatPlayer: ev.controller }; } }); continue; }
      if ((q = line.match(/^Whenever one or more creatures you control become the target of an activated ability, (.+)$/i))) { add('p:becomesTarget', q[1], { pred: (c, ev) => { const t0 = card(ev.iid); return t0 && !ev.bySpell && t0.controller === c.controller && isCreature(t0); } }); continue; }
      // counters
      if ((q = line.match(/^Whenever an opponent puts one or more counters on a creature they control, they put the same number and kind of counters on ~\.$/i))) {
        add('p:counterPut', '', { pred: (c, ev) => { const t0 = card(ev.iid); return ev.by && ev.by !== c.controller && t0 && t0.controller === ev.by && isCreature(t0) && ev.iid !== c.iid && ev.n > 0; },
          fn: async (ctx, hit, ev) => { const me = card(hit.src.iid); if (!me || me.zone !== 'battlefield') return []; addCounters(me, ev.kind, ev.n); return [`gets ${ev.n} ${ev.kind} counter${ev.n === 1 ? '' : 's'}`]; } });
        continue;
      }
      if ((q = line.match(/^Whenever you put one or more time counters on a permanent you control, (.+)$/i))) { add('p:counterPut', q[1], { pred: (c, ev) => ev.kind === 'time' && (!ev.by || ev.by === c.controller) && card(ev.iid) && card(ev.iid).controller === c.controller && card(ev.iid).zone === 'battlefield' }); continue; }
      if ((q = line.match(/^Whenever (?:a|you remove a) time counter is removed from ~ while it's exiled, (.+)$/i)) || (q = line.match(/^Whenever you remove a time counter from ~ while it's exiled, (.+)$/i))) { add('p:timeRemoved', q[1], { inExile: true, selfGone: true, pred: (c, ev) => ev.iid === c.iid }); continue; }
      if ((q = line.match(/^Whenever one or more time counters are removed from ~, (.+)$/i))) { add('p:timeRemoved', q[1], { pred: (c, ev) => ev.iid === c.iid }); continue; }
      // life
      if ((q = line.match(/^Whenever one or more opponents lose life, (.+)$/i))) { add('p:lifeLost', q[1], { pred: (c, ev) => ev.amount > 0 && opponents(c.controller).includes(ev.pid) && { thatPlayer: ev.pid } }); continue; }
      if ((q = line.match(/^Whenever an opponent loses life for the first time during each of their turns, (.+)$/i))) {
        add('p:lifeLost', q[1], { pred: (c, ev) => { if (!(ev.amount > 0) || !opponents(c.controller).includes(ev.pid) || G.s.active !== ev.pid) return false; const st = (G.s.firstLoss = G.s.firstLoss || {}); const key = c.iid + ':' + ev.pid; if (st[key] === G.s.turn) return false; st[key] = G.s.turn; return { thatPlayer: ev.pid }; } });
        continue;
      }
      if ((q = line.match(/^Whenever an opponent who controls an artifact named ~ (draws a card|gains life) during their turn, (.+)$/i))) {
        const ev_ = /draws/.test(q[1]) ? 'p:draw' : 'p:lifeGained';
        add(ev_, q[2], { pred: (c, ev) => ev.pid !== c.controller && G.s.active === ev.pid && cardsIn(ev.pid, 'battlefield').some((x) => DB[x.def].name === DB[c.def].name) && { thatPlayer: ev.pid } });
        continue;
      }
      // misc events
      if ((q = line.match(/^Whenever you investigate for the first time each turn, (.+)$/i))) { add('p:investigated', q[1], { pred: (c, ev) => ev.pid === c.controller && ev.first }); continue; }
      if ((q = line.match(/^Whenever a creature you control fights, (.+)$/i))) { add('p:fought', q[1], { pred: (c, ev) => ev.controller === c.controller && card(ev.iid) && { it: { iid: ev.iid } } }); continue; }
      if ((q = line.match(/^Whenever you roll a (\d+) or higher, (.+)$/i))) {
        const k = +q[1];
        add('p:dieRolled', q[2], { pred: (c, ev) => ev.pid === c.controller && ev.result >= k && { amount: ev.result, x: ev.result, ...(/If you rolled (\d+) or higher, instead create that token and a Treasure token/i.test(q[2]) ? { text: ev.result >= +q[2].match(/If you rolled (\d+) or higher/i)[1] ? 'Create a 3/3 colorless Robot artifact creature token and a Treasure token.' : 'Create a 3/3 colorless Robot artifact creature token.' } : {}) } });
        continue;
      }
      if ((q = line.match(/^Whenever you roll a die's highest natural result, (.+)$/i))) { add('p:dieRolled', q[1], { pred: (c, ev) => ev.pid === c.controller && ev.result === ev.sides }); continue; }
      if ((q = line.match(/^Whenever you roll one or more dice, (.+)$/i))) { add('p:dieRolled', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      if ((q = line.match(/^Whenever you win a coin flip, (.+)$/i))) { add('p:coinFlipWon', q[1], { pred: (c, ev) => ev.pid === c.controller }); continue; }
      if ((q = line.match(/^Whenever an opponent commits a crime, (.+)$/i))) { add('p:crime', q[1], { pred: (c, ev) => ev.pid !== c.controller && { thatPlayer: ev.pid } }); continue; }
      if ((q = line.match(/^Whenever you expend (\d+), (.+)$/i))) { const k = +q[1]; add('p:expend', q[2], { pred: (c, ev) => ev.pid === c.controller && ev.n === k }); continue; }
      if ((q = line.match(/^Whenever (a player|an opponent) loses the game, (.+)$/i))) {
        const oppOnly = /opponent/.test(q[1]);
        add('p:playerLost', q[2], { pred: (c, ev) => (!oppOnly || ev.pid !== c.controller) && { thatPlayer: ev.pid } });
        continue;
      }
      if ((q = line.match(/^Whenever an opponent (scries|surveils), (?:surveils, )?(?:or )?(?:searches their library, )?(.+)$/i)) || (q = line.match(/^Whenever an opponent scries, surveils, or searches their library, (.+)$/i))) {
        const t = q[2] || q[1];
        add('p:scry', t, { pred: (c, ev) => ev.pid !== c.controller && { thatPlayer: ev.pid } });
        add('p:surveil', t, { pred: (c, ev) => ev.pid !== c.controller && { thatPlayer: ev.pid } });
        add('p:searched', t, { pred: (c, ev) => ev.pid !== c.controller && { thatPlayer: ev.pid } });
        continue;
      }
      if ((q = line.match(/^Whenever a creature an opponent controls becomes tapped, if it isn't being declared as an attacker, (.+)$/i))) { add('p:tapped', q[1], { pred: (c, ev) => { const t0 = card(ev.iid); return t0 && isCreature(t0) && t0.controller !== c.controller && !t0.attacking && !(G.s.declaringAttack) && { it: { iid: t0.iid } }; } }); continue; }
      if ((q = line.match(/^Whenever ~ evolves, (.+)$/i))) { add('p:evolved', q[1], { pred: (c, ev) => ev.iid === c.iid }); continue; }
      if ((q = line.match(/^Whenever you discard one or more nonland cards for the first time each turn, (.+)$/i))) {
        add('p:discard', q[1], { pred: (c, ev) => { if (ev.pid !== c.controller || !card(ev.iid) || isLand(card(ev.iid))) return false; const st = (G.s.firstDiscard = G.s.firstDiscard || {}); if (st[c.iid] === G.s.turn) return false; st[c.iid] = G.s.turn; return true; } });
        continue;
      }
      if ((q = line.match(/^Whenever the final chapter ability of a Saga you control (?:triggers|resolves), (.+)$/i))) {
        add('p:chapter', q[1], { pred: (c, ev) => { const sg = card(ev.iid); if (!sg || ev.controller !== c.controller) return false; const last = finalChapter(sg); return ev.chapter >= last && last > 0 && { it: { iid: sg.iid }, x: DB[sg.def].cmc || 0 }; } });
        continue;
      }
    }
  }
  return out;
}

// "When ~ has no ice counters on it" / "… twenty or more charge counters on it": triggers once when it becomes true
function stateTriggerCheck() {
  if (!G.s) return;
  for (const pid of seats()) for (const iid of G.s.players[pid].zones.battlefield) {
    const c = G.s.cards[iid];
    if (!c || c.phasedOut || !/ has (?:no|\w+ or more) [a-z+\/1-]+ counters on it|(?:^|\n)(?:[^\n]{1,40} — )?When(?:ever)? (?:you (?:have|control|don't)|an opponent has|a player (?:has|other than)|there are |[^\n,]+(?:'s (?:power|toughness) is| has ))/.test(oracle(c))) continue;
    for (const trig of triggersOf(c)) {
      if (trig.event === 'stateCond') {
        let on = false;
        try { on = evalCond(trig.cond, { me: c.controller, src: c, did: [], unknown: [] }) === true; } catch (e) { on = false; }
        c.stFired = c.stFired || {};
        if (on && !c.stFired[trig.raw]) { c.stFired[trig.raw] = true; queueEvent({ type: 'stateCounters', iid: c.iid, raw: trig.raw }); }
        else if (!on) c.stFired[trig.raw] = false;
        continue;
      }
      if (trig.event !== 'stateCounters') continue;
      const k = (c.counters || {})[trig.kind] || 0;
      const on = trig.cmp === 'none' ? k === 0 && c.hadCtr && c.hadCtr[trig.kind] : k >= trig.n;
      if (k > 0) (c.hadCtr = c.hadCtr || {})[trig.kind] = true;
      c.stFired = c.stFired || {};
      if (on && !c.stFired[trig.raw]) {
        c.stFired[trig.raw] = true;
        queueEvent({ type: 'stateCounters', iid: c.iid, raw: trig.raw });
      } else if (!on) c.stFired[trig.raw] = false;
    }
  }
}

// ------------------------------------------------------------ keyword triggers
// Remembered per card until something relevant changes (the board, its grants, counters, face, the turn/step):
// with hundreds of tokens every event used to re-check every keyword on every permanent.
const kwTrigCache = new WeakMap();
function keywordTriggers(c) {
  if (!c || !G.s || G.s.cards[c.iid] !== c) return keywordTriggersRaw(c);
  const key = [G.s.bfv || 0, G.s.turn, G.s.step, G.s.active, c.zone, c.controller, c.face || 0, c.faceDown ? 1 : 0, c.lostAbilities ? 1 : 0,
    (c.grants || []).join(','), (c.eotGrants || []).join(','), JSON.stringify(c.counters || {}), c.extraText || '', (c.layerFx || []).length, c.attachedTo || '', c.bloodthirstGrant || 0,
    (G.s.players[c.controller] && (G.s.players[c.controller].emblems || []).length) || 0, (G.s.afterlifeEOT && G.s.afterlifeEOT.ids[c.iid]) || 0].join('|');
  const hit = kwTrigCache.get(c);
  if (hit && hit.key === key) return hit.out;
  const out = keywordTriggersRaw(c);
  kwTrigCache.set(c, { key, out });
  return out;
}
function keywordTriggersRaw(c) {
  if (!c || c.faceDown || (c.zone === 'battlefield' ? abilitiesGone(c) : c.lostAbilities) || c.zone === 'command') return [];
  const out = [];
  const t = (event, text, extra = {}) => out.push({ event, text, raw: text, kw: true, ...extra });
  const f = (event, fn, label, extra = {}) => out.push({ event, fn, raw: label, kw: true, ...extra });
  const o = oracle(c);
  if (hasKw(c, 'prowess')) t('cast', '~ gets +1/+1 until end of turn', { spell: 'noncreature', mine: true, self: false });
  // Increment: "Whenever you cast a spell, if the amount of mana you spent to cast it is greater than this creature's power or toughness, put a +1/+1 counter on this creature."
  if (hasKw(c, 'increment')) t('p:cast', 'put a +1/+1 counter on ~', { pred: (src, ev) => { if (ev.controller !== src.controller || ev.iid === src.iid) return false; const sp = card(ev.iid); const spent = sp && sp.manaSpent !== undefined ? sp.manaSpent : (DB[ev.def] || {}).cmc || 0; return spent > Math.min(power(src), toughness(src)); } });
  // Soulbond: pair this creature with another unpaired creature you control when either enters
  if (/(?:^|\n|, )Soulbond\b/i.test(o)) {
    const unpaired = (x) => x && x.zone === 'battlefield' && isCreature(x) && !(x.pairedWith && card(x.pairedWith) && card(x.pairedWith).zone === 'battlefield' && card(x.pairedWith).controller === x.controller);
    const pair = async (me, other) => {
      if (!unpaired(me) || !unpaired(other) || me.iid === other.iid || me.controller !== other.controller) return [];
      const pid = me.controller;
      const yes = isAI(pid) ? true : await T.confirm(cardName(me), `Soulbond: pair ${cardName(me)} with ${cardName(other)}?`);
      if (!yes) return [];
      me.pairedWith = other.iid;
      other.pairedWith = me.iid;
      return [`pairs with ${nameTag(other)}`];
    };
    f('enters', async (ctx, hit) => {
      const me = card(c.iid);
      if (!unpaired(me)) return [];
      const pool = cardsIn(me.controller, 'battlefield').filter((x) => x.iid !== me.iid && unpaired(x));
      if (!pool.length) return [];
      let pick;
      if (isAI(me.controller)) pick = pool.sort((a, b) => cardValue(b) - cardValue(a))[0];
      else { const [i] = await T.choosers[me.controller].pickCards({ prompt: `Soulbond: pair ${cardName(me)} with another creature? (none to skip)`, cards: pool.map((x) => x.iid), min: 0, max: 1, purpose: 'pair', src: me, aiScore: (x) => cardValue(x) }); pick = i && card(i); if (!pick) return []; me.pairedWith = pick.iid; pick.pairedWith = me.iid; return [`pairs with ${nameTag(pick)}`]; }
      return pair(me, pick);
    }, 'Soulbond', { self: true });
    f('enters', async (ctx, hit, ev) => {
      const me = card(c.iid);
      const nc = card(ev.iid);
      if (!me || !nc || nc.iid === me.iid) return [];
      return pair(me, nc);
    }, 'Soulbond', { other: true, mine: true, kind: 'creature' });
  }
  const oEx = o.replace(/\([^)]*\)/g, '').match(/(?:^|\n|, )Exalted(?=$|\n|,| \n)/gm) || []; // (not 'The Book of Exalted Deeds')
  const ex = oEx.length + (hasKw(c, 'exalted') && !oEx.length ? 1 : 0);
  for (let k = 0; k < ex; k++) t('attacksAlone', 'it gets +1/+1 until end of turn', { anyOfMine: true });
  if (hasKw(c, 'battle cry')) t('attacks', 'each other attacking creature you control gets +1/+0 until end of turn', { self: true });
  if (kwNum(c, 'Annihilator')) t('attacks', `defending player sacrifices ${kwNum(c, 'Annihilator')} permanents`, { self: true });
  if (kwNum(c, 'Afflict')) t('blocked', `defending player loses ${kwNum(c, 'Afflict')} life`, { self: true });
  if (kwNum(c, 'Bushido')) {
    t('blocks', `~ gets +${kwNum(c, 'Bushido')}/+${kwNum(c, 'Bushido')} until end of turn`, { self: true });
    t('blocked', `~ gets +${kwNum(c, 'Bushido')}/+${kwNum(c, 'Bushido')} until end of turn`, { self: true });
  }
  if (kwNum(c, 'Rampage')) f('blocked', async (ctx, hit, ev) => {
    const k = (ev.blockers || []).length - 1;
    if (k > 0) pumpEOT(c, { p: kwNum(c, 'Rampage') * k, t: kwNum(c, 'Rampage') * k, grants: [] });
    return k > 0 ? [`rampage: +${kwNum(c, 'Rampage') * k}/+${kwNum(c, 'Rampage') * k}`] : [];
  }, 'Rampage', { self: true });
  // Cavalry Master: "Other creatures you control with flanking have flanking." (each instance triggers)
  if (hasKw(c, 'flanking')) for (let k = 1 + (c.zone === 'battlefield' ? cardsIn(c.controller, 'battlefield').filter((x) => x.iid !== c.iid && !x.phasedOut && /Other creatures you control with flanking have flanking/.test(oracle(x))).length : 0); k > 0; k--) f('blocked', async (ctx, hit, ev) => {
    const did = [];
    for (const b of (ev.blockers || []).map(card).filter(Boolean)) {
      if (hasKw(b, 'flanking')) continue;
      pumpEOT(b, { p: -1, t: -1, grants: [] });
      did.push(`${nameTag(b)} gets -1/-1 (flanking)`);
    }
    return did;
  }, 'Flanking', { self: true });
  if (hasKw(c, 'melee')) t('attacks', '~ gets +1/+1 until end of turn', { self: true });
  if (hasKw(c, 'dethrone')) f('attacks', async () => {
    const def = attackedPlayer(c);
    // "the player with the most life or tied for most life"
    const most = multiplayer() ? Math.max(...livingSeats().map((k) => G.s.players[k].life)) : G.s.players[c.controller].life;
    if (G.s.players[def].life >= most) {
      addCounters(c, '+1/+1', 1);
      return ['dethrone: +1/+1 counter'];
    }
    return [];
  }, 'Dethrone', { self: true });
  if (hasKw(c, 'training')) f('attacks', async () => {
    const atk = (G.s.combat ? G.s.combat.attackers : []).map(card).filter(Boolean);
    if (atk.some((a) => a.iid !== c.iid && power(a) > power(c))) {
      addCounters(c, '+1/+1', 1);
      queueEvent({ type: 'trains', iid: c.iid, controller: c.controller });
      return ['training: +1/+1 counter'];
    }
    return [];
  }, 'Training', { self: true });
  if (hasKw(c, 'mentor')) f('attacks', async (ctx) => {
    const atk = (G.s.combat ? G.s.combat.attackers : []).map(card).filter((a) => a && a.iid !== c.iid && power(a) < power(c));
    if (!atk.length) return [];
    const pick = await ctx.choosers[c.controller].target({ forced: true, prompt: 'Mentor: put a +1/+1 counter on an attacking creature with lesser power', candidates: atk.map((a) => a.iid), harm: false, src: c });
    if (pick && pick.iid) {
      addCounters(card(pick.iid), '+1/+1', 1);
      queueEvent({ type: 'mentored', iid: pick.iid, by: c.iid });
      return [`mentors ${nameTag(card(pick.iid))}`];
    }
    return [];
  }, 'Mentor', { self: true });
  if (kwNum(c, 'Renown')) f('combatDamagePlayer', async () => {
    if (c.renowned) return [];
    addCounters(c, '+1/+1', kwNum(c, 'Renown'));
    c.renowned = true;
    return [`becomes renowned (+${kwNum(c, 'Renown')} counters)`];
  }, 'Renown', { self: true });
  if (kwNum(c, 'Frenzy')) t('unblocked', `~ gets +${kwNum(c, 'Frenzy')}/+0 until end of turn`, { self: true });
  // Avenger of the Fallen: "Mobilize X, where X is the number of creature cards in your graveyard"; Infantry Shield: "has menace and mobilize X, where X is its power"
  { const worn = Object.values(G.s ? G.s.cards : {}).find((x) => x.attachedTo === c.iid && x.zone === 'battlefield' && /creature has [^.\n]*mobilize X, where X is its power/i.test(oracle(x))), q = oracle(c).match(/(?:^|\n)Mobilize X, where X is ([^.(\n]+)/i); if (worn || q) t('attacks', `create X 1/1 red Warrior creature tokens tapped and attacking, where X is ${worn ? "~'s power" : q[1].trim()}. sacrifice them at the beginning of the next end step`, { self: true }); }
  if (kwNum(c, 'Mobilize')) t('attacks', `create ${kwNum(c, 'Mobilize')} 1/1 red Warrior creature tokens tapped and attacking. sacrifice them at the beginning of the next end step`, { self: true });
  // Myriad: "Whenever this creature attacks, for each opponent other than defending player, you may create a token that's a copy of
  // this creature that's tapped and attacking that player or a planeswalker they control. Exile the tokens at end of combat."
  if (hasKw(c, 'myriad')) f('attacks', async (ctx) => {
    const me = card(c.iid);
    if (!me || me.zone !== 'battlefield' || !G.s.combat) return [];
    const hit = (G.s.combat.targets || {})[me.iid];
    const defender = hit && G.s.players[hit] ? hit : hit && card(hit) ? card(hit).controller : attackedPlayer(me);
    const others = opponents(me.controller).filter((o) => inGame(o) && o !== defender);
    if (!others.length) return [];
    const yes = await ctx.choosers[me.controller].choose({ prompt: `Myriad: create an attacking copy of ${cardName(me)} for each other opponent?`, options: [{ label: `Yes (${others.length} cop${others.length === 1 ? 'y' : 'ies'})` }, { label: 'No' }], aiPick: () => 0 });
    if (yes !== 0) return [];
    const made = [];
    for (const o of others) {
      const [tk] = createToken(me.def, me.controller, 1, { tapped: true, face: me.face || 0 });
      const t = card(tk);
      if (!t) continue;
      if (me.notLegendary) t.notLegendary = true;
      t.endOfCombat = 'exile';
      G.s.combat.attackers.push(tk);
      G.s.combat.targets = { ...(G.s.combat.targets || {}), [tk]: o };
      t.attacking = true;
      made.push(`a copy attacking ${seatName(o)}`);
    }
    return made.length ? [`myriad: ${made.join(', ')}`] : [];
  }, 'Myriad', { self: true });
  if (hasKw(c, 'provoke')) f('attacks', async (ctx) => {
    const def = attackedPlayer(c);
    const cands = cardsIn(def, 'battlefield').filter(isCreature);
    if (!cands.length) return [];
    const pick = await ctx.choosers[c.controller].target({ prompt: 'Provoke: choose a creature that must block', candidates: cands.map((x) => x.iid), harm: true, src: c, optional: true });
    if (!pick || !pick.iid) return [];
    const b = card(pick.iid);
    b.tapped = false;
    b.provokedBy = c.iid;
    return [`provokes ${nameTag(b)}`];
  }, 'Provoke', { self: true });
  if (hasKw(c, 'enlist')) f('attacks', async (ctx) => {
    const cands = cardsIn(c.controller, 'battlefield').filter((x) => isCreature(x) && !x.attacking && !x.tapped && !x.sick && x.iid !== c.iid);
    if (!cands.length) return [];
    const [pick] = await ctx.choosers[c.controller].pickCards({ prompt: 'Enlist: tap a non-attacking creature to add its power', cards: cands.map((x) => x.iid), min: 0, max: 1, purpose: 'enlist', src: c, aiScore: (x) => power(x) - cardValue(x) / 3 });
    if (!pick) return [];
    tapPerm(card(pick));
    pumpEOT(c, { p: power(card(pick)), t: 0, grants: [] });
    if (card(c.iid)) card(c.iid).enlistedTurn = G.s.turn; // Aradesh
    return [`enlists ${nameTag(card(pick))} (+${power(card(pick))}/+0)`];
  }, 'Enlist', { self: true });
  if (hasKw(c, 'evolve')) f('enters', async (ctx, hit, ev) => {
    const nc = card(ev.iid);
    if (!nc || !isCreature(nc) || nc.iid === c.iid) return [];
    if (power(nc) > power(c) || toughness(nc) > toughness(c)) {
      addCounters(c, '+1/+1', 1);
      queueEvent({ type: 'evolved', iid: c.iid, controller: c.controller }); // Watchful Radstag
      return ['evolves'];
    }
    return [];
  }, 'Evolve', { other: true, mine: true, kind: 'creature' });
  // Graft N: "Whenever another creature enters, you may move a +1/+1 counter from this permanent onto it."
  if (/(?:^|\n|, )graft \d/i.test(o)) f('enters', async (ctx, hit, ev) => {
    const nc = card(ev.iid), me = card(c.iid);
    if (!nc || !me || !isCreature(nc) || nc.zone !== 'battlefield' || me.zone !== 'battlefield' || !((me.counters || {})['+1/+1'] > 0)) return [];
    // an AI helps its own creatures, and doesn't shrink one that would die of it
    const yes = await ctx.choosers[c.controller].confirm(cardName(c), `Graft: move a +1/+1 counter from ${cardName(c)} onto ${cardName(nc)}?`, { aiPick: () => nc.controller === c.controller && (!isCreature(me) || (toughness(me) > 1 && me.counters['+1/+1'] > 1)) });
    if (!yes) return [];
    me.counters['+1/+1']--; if (!me.counters['+1/+1']) delete me.counters['+1/+1'];
    addCounters(nc, '+1/+1', 1);
    return [`moves a +1/+1 counter onto ${nameTag(nc)}`];
  }, 'Graft', { other: true, kind: 'creature' });
  // Partner with X: "When this creature enters, target player may put X into their hand from their library, then shuffle."
  { const pw = o.match(/(?:^|\n)Partner with ([^\n(]+?)\s*(?:\(|\n|$)/);
    if (pw) f('enters', async (ctx) => {
      const me = c.controller, found = cardsIn(me, 'library').find((x) => DB[x.def].name === pw[1] || DB[x.def].name.split(' // ')[0] === pw[1]);
      if (!isAI(me) && !(await ctx.choosers[me].confirm(cardName(c), `Search your library for ${pw[1]}?`, {}))) return [];
      if (found) move(found.iid, 'hand');
      shuffle(me);
      return [found ? `finds ${nameTag(found)}` : `searches for ${pw[1]} and finds nothing`];
    }, 'Partner with', { self: true }); }
  // Sieges (Windcrag Siege, Outpost Siege…): "As this enchantment enters, choose Mardu or Jeskai."
  {
    const sm = (DB[c.def].faces[c.face || 0].oracle || '').match(/(?:^|\n)As (?:~|this [a-z]+|[^,\n]+) enters(?: the battlefield)?, choose ([A-Z][A-Za-z]+) or ([A-Z][A-Za-z]+)\./);
    if (sm && !c.chosenMode)
      f('enters', async () => {
        const opts = [sm[1], sm[2]];
        const raw = DB[c.def].faces[c.face || 0].oracle || '';
        // the AI takes the mode that does something every turn
        const aiPick = () => (new RegExp(`• ${opts[1]} — At the beginning`).test(raw) ? 1 : 0);
        const k = await (T.choosers[c.controller] || T.choosers.p).choose({ prompt: `${cardName(c)}: choose ${opts[0]} or ${opts[1]}`, options: opts.map((x) => ({ label: x })), aiPick });
        if (!card(c.iid)) return [];
        card(c.iid).chosenMode = opts[k === 1 ? 1 : 0];
        return [`chooses ${card(c.iid).chosenMode}`];
      }, 'Choose a mode', { self: true, asEnters: true });
  }
  // Talion, the Kindly Lord: "As Talion enters, choose a number between 1 and 10."
  { const nm = (DB[c.def].faces[c.face || 0].oracle || '').match(/(?:^|\n)(?:[A-Z][\w' -]* — )?As [^,\n]+ enters(?: the battlefield)?, choose a number between (\d+) and (\d+)\./);
    if (nm && c.chosenNumber == null)
      f('enters', async () => {
        const lo = +nm[1], hi = +nm[2];
        // the AI picks the most common mana value among opponents' cards it has seen (else 2)
        const seen = opponents(c.controller).flatMap((o) => [...cardsIn(o, 'battlefield'), ...cardsIn(o, 'graveyard')]).filter((x) => !x.token && !isLand(x)).map((x) => DB[x.def].cmc || 0).filter((v) => v >= lo && v <= hi);
        const counts = {}; for (const v of seen) counts[v] = (counts[v] || 0) + 1;
        const best = Object.keys(counts).sort((a2, b2) => counts[b2] - counts[a2])[0];
        const k = await (T.choosers[c.controller] || T.choosers.p).chooseNumber({ prompt: `${cardName(c)}: choose a number between ${lo} and ${hi}`, min: lo, max: hi, ai: best ? +best : Math.max(lo, Math.min(hi, 2)) });
        if (!card(c.iid)) return [];
        card(c.iid).chosenNumber = k;
        return [`chooses ${k}`];
      }, 'Choose a number', { self: true, asEnters: true });
  }
  if (/(?:^|\n|\. )As (?:~|this [a-z]+|it) enters(?: the battlefield)?, choose a creature type/i.test(asName(o, c)) && !c.chosenType)
    f('enters', async () => {
      const t = await chooseCreatureType(c.controller, `${cardName(c)}: choose a creature type`);
      if (!t || !card(c.iid)) return [];
      const had = hasSubtype(card(c.iid), t);
      card(c.iid).chosenType = t;
      // Adaptive Automaton naming Angel: the choice is made as it enters, so Giada (and Metallic Mimic-style effects) see it
      if (!had && hasSubtype(card(c.iid), t)) enterCounterBonus(card(c.iid), t);
      return [`chooses ${t}`];
    }, 'Choose a creature type', { self: true, asEnters: true });
  // Sieges: "As a Siege enters, choose an opponent to protect it. You and others can attack it."
  if (hasSubtype(c, 'Siege') && isType(c, 'Battle') && multiplayer()) f('enters', async (ctx) => {
    const os = opponents(c.controller).filter((o) => !G.s.players[o].lost); if (os.length < 2 || !card(c.iid)) return [];
    const k = await ctx.choosers[c.controller].choose({ prompt: `${cardName(c)}: which opponent protects it?`, options: os.map((o) => ({ label: seatName(o) })), aiPick: () => { const n = os.map((o) => cardsIn(o, 'battlefield').filter((x) => isCreature(x) && !x.tapped).length); return n.indexOf(Math.min(...n)); } });
    card(c.iid).protector = os[k] || os[0];
    return [`is protected by ${seatName(card(c.iid).protector)}`];
  }, 'Choose a protector', { self: true, asEnters: true });
  // Squall, Gunblade Duelist: "As Squall enters, choose a number."
  if (/(?:^|\n|\. )As (?:~|this [a-z]+|it) enters(?: the battlefield)?, choose a number/i.test(asName(o, c)) && c.chosenNumber === undefined && !/choose a number between \d+ and \d+/i.test(o))
    f('enters', async () => {
      const mine = cardsIn(c.controller, 'battlefield').concat(cardsIn(c.controller, 'library')).filter(isCreature);
      const counts = {};
      // Sanctum Prelate: the mana value its opponents' noncreature spells have most often
      const prelate = /mana value equal to the chosen number can't be cast/i.test(o);
      if (prelate) for (const y of opponents(c.controller).flatMap((p) => [...cardsIn(p, 'graveyard'), ...cardsIn(p, 'battlefield')])) { if (!y.token && !isCreature(y) && !isLand(y)) { const v = DB[y.def].cmc || 0; counts[v] = (counts[v] || 0) + 1; } }
      else for (const y of mine) { const p = parseInt(DB[y.def].faces[0].power, 10); if (!isNaN(p)) counts[p] = (counts[p] || 0) + 1; }
      const best = +(Object.entries(counts).sort((a, b) => b[1] - a[1])[0] || [prelate ? 2 : 3])[0];
      const ch = T.choosers[c.controller] || T.choosers.p;
      const k = ch.chooseNumber ? await ch.chooseNumber({ prompt: `${cardName(c)}: choose a number`, min: 0, max: 20, ai: best }) : best;
      if (!card(c.iid)) return [];
      card(c.iid).chosenNumber = +k || 0;
      return [`chooses ${card(c.iid).chosenNumber}`];
    }, 'Choose a number', { self: true, asEnters: true });
  // Serra's Emissary: "As ~ enters, choose a card type."
  if (/(?:^|\n|\. )As (?:~|this [a-z]+|it) enters(?: the battlefield)?, choose a card type/i.test(asName(o, c)) && !c.chosenCardType)
    f('enters', async () => {
      const types = ['Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Land', 'Battle', 'Kindred'];
      // the AI shuts off what the opponent has shown most of (usually creatures)
      const aiPick = () => {
        const seen = Object.values(G.s.cards).filter((y) => y.owner !== c.controller && ['battlefield', 'graveyard', 'exile', 'command'].includes(y.zone) && !/Land/.test(DB[y.def].typeLine || ''));
        const n = types.map((t) => seen.filter((y) => new RegExp('\\b' + t + '\\b').test((DB[y.def].typeLine || '').split('—')[0])).length);
        n[0] += 3; // creatures also stop attackers and blockers
        return n.indexOf(Math.max(...n));
      };
      const k = await (T.choosers[c.controller] || T.choosers.p).choose({ prompt: `${cardName(c)}: choose a card type`, options: types.map((x) => ({ label: x })), aiPick });
      if (!card(c.iid)) return [];
      card(c.iid).chosenCardType = types[k] || 'Creature';
      return [`chooses ${card(c.iid).chosenCardType.toLowerCase()}`];
    }, 'Choose a card type', { self: true, asEnters: true });
  // Pithing Needle, Disruptor Flute, Phyrexian Revoker, Meddling Mage, Sorcerous Spyglass, Runed Halo: "As ~ enters, choose a card name."
  {
    const nm = asName(o, c).match(/(?:^|\n|\. )As (?:~|this [a-z]+|it) enters(?: the battlefield)?, (look at an opponent's hand, then )?choose (?:a|any) (nonland |creature |nonland creature |noncreature, nonland |nonbasic land )?card name/i);
    if (nm && !c.chosenName)
      f('enters', async () => {
        const me = c.controller;
        const kind = (nm[2] || '').trim();
        const ab = /Activated abilities of sources with the chosen name/i.test(o);
        // Sorcerous Spyglass: look at an opponent's hand first (the cards in it are offered as names)
        let seen = [];
        if (nm[1]) {
          const foes = opponents(me).filter(inGame);
          const who = foes.length > 1 && T.choosers[me] && !isAI(me) ? foes[await T.choosers[me].choose({ prompt: `${cardName(c)}: look at whose hand?`, options: foes.map((k) => ({ label: seatName(k) })), aiPick: () => 0 })] || foes[0] : foes.sort((a, b) => cardsIn(b, 'hand').length - cardsIn(a, 'hand').length)[0];
          if (who) { seen = cardsIn(who, 'hand'); log(me, `${nameTag(c)}: ${me === 'p' ? 'you look' : seatName(me) + ' looks'} at ${seatName(who)}'s hand${me === 'p' ? ': ' + (seen.map((x) => cardName(x)).join(', ') || 'empty') : ''}.`); }
        }
        const okKind = (x) => (!/nonland/.test(kind) || !isLand(x)) && (!/nonbasic land/.test(kind) || (isLand(x) && !/\bBasic\b/.test(DB[x.def].typeLine || ''))) && (!/noncreature/.test(kind) || !/\bCreature\b/.test(DB[x.def].typeLine || '')) && (!/(?<!non)creature/.test(kind) || /\bCreature\b/.test(DB[x.def].typeLine || ''));
        // names worth naming: what the opponents have shown (commanders, permanents, graveyards), plus the hand just seen
        const pool = new Map();
        const score = (x) => {
          let v = cardValue(x) / 10;
          if (x.isCommander) v += 6;
          if (ab) v += activatedAbilities(x).some((a) => a.kind !== 'mana' && a.kind !== 'loyalty') ? 4 : activatedAbilities(x).some((a) => a.kind === 'loyalty') ? 5 : -3;
          if (x.zone === 'battlefield') v += 1;
          return v;
        };
        for (const x of Object.values(G.s.cards)) {
          if (x.owner === me || x.token || x.faceDown || !DB[x.def] || !okKind(x)) continue;
          if (!['battlefield', 'graveyard', 'exile', 'command'].includes(x.zone) && !seen.includes(x)) continue;
          const n0 = DB[x.def].name;
          pool.set(n0, Math.max(pool.get(n0) ?? -99, score(x)));
        }
        const names = [...pool.keys()].sort((a, b) => pool.get(b) - pool.get(a));
        const ch = T.choosers[me] || T.choosers.p;
        let pick = null;
        if (!isAI(me) && ch.chooseName) pick = await ch.chooseName({ prompt: `${cardName(c)}: choose a ${kind ? kind + ' ' : ''}card name`, suggestions: names.slice(0, 24), src: c });
        else if (names.length) { const k = await ch.choose({ prompt: `${cardName(c)}: choose a card name`, options: names.slice(0, 24).map((x) => ({ label: x })), aiPick: () => 0 }); pick = names[k] || null; }
        if (!card(c.iid)) return [];
        if (!pick) return ['names nothing'];
        card(c.iid).chosenName = pick;
        G.s.namedAny = true;
        return [`chooses ${pick}`];
      }, 'Choose a card name', { self: true, asEnters: true });
  }
  // Cloud Key: "As ~ enters, choose artifact, creature, enchantment, instant, or sorcery."
  {
    const lm = asName(o, c).match(/(?:^|\n|\. )As (?:~|this [a-z]+|it) enters(?: the battlefield)?, choose ((?:(?:artifact|creature|enchantment|instant|sorcery|planeswalker|land|battle), )+or (?:artifact|creature|enchantment|instant|sorcery|planeswalker|land|battle))\./i);
    if (lm && !c.chosenCardType)
      f('enters', async () => {
        const types = lm[1].replace(/,? or /, ', ').split(/,\s*/).map((t) => t[0].toUpperCase() + t.slice(1).toLowerCase());
        // the AI names what it casts most (Cloud Key's discount is for its own spells)
        const aiPick = () => {
          const mine = [...cardsIn(c.controller, 'library'), ...cardsIn(c.controller, 'hand')];
          const n = types.map((t) => mine.filter((y) => new RegExp('\\b' + t + '\\b').test((DB[y.def].typeLine || '').split('—')[0])).length);
          return n.indexOf(Math.max(...n));
        };
        const k = await (T.choosers[c.controller] || T.choosers.p).choose({ prompt: `${cardName(c)}: choose ${types.join(', ')}`, options: types.map((x) => ({ label: x })), aiPick });
        if (!card(c.iid)) return [];
        card(c.iid).chosenCardType = types[k] || types[0];
        return [`chooses ${card(c.iid).chosenCardType.toLowerCase()}`];
      }, 'Choose a card type', { self: true, asEnters: true });
  }
  // "As ~ enters, choose a color" (Utopia Sprawl, Caged Sun, Gauntlet of Power…)
  if (/(?:^|\n|\. )As (?:~|this [a-z]+|it) enters(?: the battlefield)?, choose a color(?! and an opponent)/i.test(asName(o, c)) && !c.chosenColor)
    f('enters', async () => {
      // "choose a color other than red" (Thriving lands)
      const other = (o.match(/choose a color other than (white|blue|black|red|green)/i) || [])[1];
      const allNames = ['white', 'blue', 'black', 'red', 'green'];
      const names = allNames.filter((x) => x !== (other || '').toLowerCase());
      const cols = names.map((x) => ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[x]);
      // the AI picks its most common color
      const aiPick = () => {
        const n = cols.map((x) => Object.values(G.s.cards).filter((y) => y.owner === c.controller && (DB[y.def].colors || []).includes(x)).length);
        return n.indexOf(Math.max(...n));
      };
      const k = await (T.choosers[c.controller] || T.choosers.p).choose({ prompt: `${cardName(c)}: choose a color`, options: names.map((x) => ({ label: x })), aiPick });
      if (!card(c.iid)) return [];
      card(c.iid).chosenColor = cols[k] || 'G';
      return [`chooses ${names[k] || 'green'}`];
    }, 'Choose a color', { self: true, asEnters: true });
  // Pontiff of Blight gives it to the others; each instance triggers on its own
  for (let k = (o.match(/(?:^|\n|, )extort\b/gi) || []).length + [...(c.grants || []), ...grantsOf(c)].filter((g) => g === 'extort').length; k > 0; k--) f('cast', async () => {
    if (!T.payMana) return [];
    const paid = await T.payMana(c.controller, '{W/B}', `Extort (${cardName(c)})`);
    if (!paid) return [];
    const opps = opponents(c.controller);
    let n = 0;
    for (const def of opps) { const was = G.s.players[def].life; changeLife(def, -1); n += Math.max(0, was - G.s.players[def].life); }
    if (n) changeLife(c.controller, n);
    return [`extorts ${n}`];
  }, 'Extort', { spell: '', mine: true });
  if (hasKw(c, 'exploit')) f('enters', async (ctx) => {
    const cands = cardsIn(c.controller, 'battlefield').filter(isCreature);
    const yes = isAI(c.controller) ? cands.some((x) => x.token || cardValue(x) < 3) : await T.confirm(cardName(c), 'Exploit: sacrifice a creature?');
    if (!yes) return [];
    const [pick] = await ctx.choosers[c.controller].pickCards({ forced: true, prompt: 'Exploit: choose a creature to sacrifice', cards: cands.map((x) => x.iid), min: 1, max: 1, purpose: 'sacrifice', src: c, aiScore: (x) => -cardValue(x) + (x.iid === c.iid ? -3 : 0) });
    if (!pick) return [];
    const nm = nameTag(card(pick));
    if (card(c.iid)) card(c.iid).exploitedIid = pick;
    sacrifice(pick);
    queueEvent({ type: 'exploited', iid: c.iid, controller: c.controller });
    return [`exploits ${nm}`];
  }, 'Exploit', { self: true });
  if (kwNum(c, 'Fabricate')) f('enters', async (ctx) => {
    const k = kwNum(c, 'Fabricate');
    const choice = await ctx.choosers[c.controller].choose({ prompt: `Fabricate ${k}`, options: [{ label: `Put ${k} +1/+1 counter${k > 1 ? 's' : ''} on ${cardName(c)}` }, { label: `Create ${k} 1/1 Servo token${k > 1 ? 's' : ''}` }], aiPick: () => (isCreature(c) && cardsIn(c.controller, 'battlefield').filter(isCreature).length >= 3 ? 0 : 1) });
    if (choice === 0) {
      addCounters(c, '+1/+1', k);
      return [`fabricate ${k}: puts ${k} +1/+1 counter${k > 1 ? "s" : ""} on itself`];
    }
    createToken(genericTokenDef(1, 1, 'Servo', [], { types: 'Artifact' }), c.controller, k);
    return [`fabricates ${k} Servo${k > 1 ? 's' : ''}`];
  }, 'Fabricate', { self: true });
  if (hasKw(c, 'riot')) f('enters', async (ctx) => {
    const choice = await ctx.choosers[c.controller].choose({ prompt: `Riot: ${cardName(c)}`, options: [{ label: 'Haste' }, { label: '+1/+1 counter' }], aiPick: () => (G.s.active === c.controller && G.s.step === 'main1' ? 0 : 1) });
    if (choice === 0) c.grants = [...(c.grants || []), 'haste'];
    else addCounters(c, '+1/+1', 1);
    return [choice === 0 ? 'riots (haste)' : 'riots (+1/+1 counter)'];
  }, 'Riot', { self: true });
  if (kwNum(c, 'Devour')) f('enters', async (ctx) => {
    const k = kwNum(c, 'Devour');
    const cands = cardsIn(c.controller, 'battlefield').filter((x) => isCreature(x) && x.iid !== c.iid);
    if (!cands.length) return [];
    const picks = await ctx.choosers[c.controller].pickCards({ prompt: `Devour ${k}: sacrifice any number of other creatures`, cards: cands.map((x) => x.iid), min: 0, max: cands.length, purpose: 'devour', src: c, aiScore: (x) => (x.token ? 5 : -cardValue(x)) });
    const eat = isAI(c.controller) ? picks.filter((i) => card(i).token) : picks;
    c.devoured = eat.map((i) => ({ iid: i, def: card(i).def })); // "for each creature it devoured" (Skullmulcher)
    eat.forEach((i) => sacrifice(i));
    G.s.bfv = (G.s.bfv || 0) + 1;
    addCounters(c, '+1/+1', k * eat.length);
    return eat.length ? [`devours ${eat.length}`] : [];
  }, 'Devour', { self: true, asEnters: true });
  // Afterlife Insurance grants it until end of turn: remembered by card id, since the grant is gone once the creature dies
  const alEot = G.s && G.s.afterlifeEOT && G.s.afterlifeEOT.turn === G.s.turn ? G.s.afterlifeEOT.ids[c.iid] || 0 : 0;
  const alN = kwNum(c, 'Afterlife') + ((c.eotGrants || []).some((g) => /^afterlife /.test(g)) ? 0 : alEot);
  if (alN) t('dies', `create ${alN} 1/1 white and black Spirit creature tokens with flying`, { self: true });
  if (hasKw(c, 'persist')) f('dies', async (ctx, hit, ev) => {
    if ((ev.counters || {})['-1/-1'] || ev.token || !card(ev.iid) || card(ev.iid).zone !== 'graveyard') return [];
    toBattlefield(ev.iid, ev.owner);
    addCounters(card(ev.iid), '-1/-1', 1);
    return ['persists'];
  }, 'Persist', { self: true });
  if (hasKw(c, 'undying')) f('dies', async (ctx, hit, ev) => {
    if ((ev.counters || {})['+1/+1'] || ev.token || !card(ev.iid) || card(ev.iid).zone !== 'graveyard') return [];
    toBattlefield(ev.iid, ev.owner);
    addCounters(card(ev.iid), '+1/+1', 1);
    return ['undying: returns'];
  }, 'Undying', { self: true });
  if (kwNum(c, 'Modular')) f('dies', async (ctx, hit, ev) => {
    const k = (ev.counters || {})['+1/+1'] || 0;
    if (!k) return [];
    const cands = cardsIn(ev.controller, 'battlefield').filter((x) => isCreature(x) && isType(x, 'Artifact'));
    if (!cands.length) return [];
    const pick = await ctx.choosers[ev.controller].target({ prompt: `Modular: move ${k} +1/+1 counters onto an artifact creature`, candidates: cands.map((x) => x.iid), harm: false, src: c, optional: true });
    if (!pick || !pick.iid) return [];
    addCounters(card(pick.iid), '+1/+1', k);
    return [`moves ${k} counters to ${nameTag(card(pick.iid))}`];
  }, 'Modular', { self: true });
  if (kwNum(c, 'Soulshift')) t('dies', `you may return target Spirit card with mana value ${kwNum(c, 'Soulshift')} or less from your graveyard to your hand`, { self: true, optional: true });
  if (hasKw(c, 'decayed')) f('attacks', async () => {
    c.endOfCombat = 'sacrifice';
    return [];
  }, 'Decayed', { self: true });
  if (kwNum(c, 'Backup')) f('enters', async (ctx) => {
    const k = kwNum(c, 'Backup');
    const cands = seats().flatMap((k) => cardsIn(k, 'battlefield')).filter(isCreature);
    // the AI backs up a creature that can still attack this turn (it gets the abilities too), else itself
    const me = c.controller;
    const aiScore = (x) => (x.controller !== me ? -100 : x.iid === c.iid ? 3 : !x.sick || hasKw(x, 'haste') ? 6 + power(x) : 1);
    const pick = await ctx.choosers[me].target({ forced: true, prompt: `Backup ${k}: put ${k} +1/+1 counter${k === 1 ? '' : 's'} on target creature (another creature also gets ${cardName(c)}'s abilities until end of turn)`, candidates: cands.map((x) => x.iid), harm: false, src: c, aiScore });
    if (!pick || !pick.iid) return [];
    const tgt = card(pick.iid);
    addCounters(tgt, '+1/+1', k);
    if (tgt.iid !== c.iid) {
      // "it gains the following abilities until end of turn": everything printed below the Backup line
      const lines = (face(c).oracle || DB[c.def].faces[0].oracle || '').replace(/\([^)]*\)/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
      const after = lines.slice(lines.findIndex((l) => /^Backup \d+/i.test(l)) + 1);
      const kws = [];
      const texts = [];
      for (const l of after) {
        const kl = kwList(l.toLowerCase());
        if (kl.length && l.split(/,\s*/).length === kl.length) kws.push(...kl);
        else texts.push(l.split(DB[c.def].name).join('this creature'));
      }
      tgt.eotGrants = [...(tgt.eotGrants || []), ...kws];
      if (texts.length) tgt.eotText = ((tgt.eotText ? tgt.eotText + '\n' : '') + texts.join('\n')).trim();
    }
    return [`backs up ${nameTag(tgt)}`];
  }, 'Backup', { self: true });
  if (/\bLiving weapon\b/.test(o)) void 0; // handled on 'germ'
  if (kwNum(c, 'Bloodthirst') || c.bloodthirstGrant) f('enters', async () => {
    const bt = kwNum(c, 'Bloodthirst') || c.bloodthirstGrant || 0;
    delete c.bloodthirstGrant;
    if (opponents(c.controller).some((o) => (G.s.ts[o] || {}).lifeLost > 0)) {
      addCounters(c, '+1/+1', bt);
      return ['bloodthirst'];
    }
    return [];
  }, 'Bloodthirst', { self: true });
  if (kwNum(c, 'Tribute')) f('enters', async (ctx) => {
    const k = kwNum(c, 'Tribute');
    const opponent = opp(c.controller);
    const choice = await ctx.choosers[opponent].choose({ prompt: `Tribute ${k}: give ${cardName(c)} ${k} +1/+1 counters?`, options: [{ label: `Put ${k} counters on it` }, { label: "Don't (it gets its tribute bonus)" }], aiPick: () => 0 });
    if (choice === 0) {
      addCounters(c, '+1/+1', k);
      c.tributePaid = true;
      return [`gets tribute (${k} counters)`];
    }
    const bonus = (oracle(c).match(/if tribute wasn't paid, ([^\n]+)/i) || [])[1];
    return bonus ? await resolveEffects(bonus, c, { ...ctx, me: c.controller, forced: true }) : [];
  }, 'Tribute', { self: true });
  if (hasKw(c, 'unleash')) f('enters', async (ctx) => {
    const yes = isAI(c.controller) ? true : await T.confirm(cardName(c), 'Unleash: enter with a +1/+1 counter? (It can\'t block while it has one.)');
    if (yes) {
      addCounters(c, '+1/+1', 1);
      c.grants = [...(c.grants || []), 'unleashed'];
    }
    void ctx;
    return yes ? ['unleashed'] : [];
  }, 'Unleash', { self: true });
  // Firebending N: "Whenever this creature attacks, add {R} N times. This mana lasts until end of combat."
  // also when it's been given firebending (Sozin's Comet: "Each creature you control gains firebending 5 until end of turn.")
  const fbGranted = [...(c.eotGrants || []), ...(c.grants || [])].map((g) => String(g).match(/^firebending (\d+)$/i)).filter(Boolean).map((m) => +m[1]);
  const fbIf = / has firebending \d+ as long as /i.test(o);
  if (/(?:^|\n|, )Firebending (?:\d+|X\b)/i.test(o) || fbIf || fbGranted.length) f('attacks', async () => {
    const live = card(c.iid) || c;
    const more = [...(live.eotGrants || []), ...(live.grants || [])].map((g) => String(g).match(/^firebending (\d+)$/i)).filter(Boolean).reduce((a, m) => a + +m[1], 0);
    let k = (+(o.match(/(?:^|\n|, )Firebending (\d+)/i) || [])[1] || 0) + more + (/(?:^|\n|, )Firebending X, where X is /i.test(o) ? Math.max(0, countPhrase(live.controller, stripName(o, live).match(/Firebending X, where X is (?:the number of )?([^.(\n]+)/i)[1].trim().toLowerCase(), helpers, live.iid) || 0) : 0); // Fire Lord Zuko
    if (!k && !(fbIf && kwNum(live, 'firebending'))) return [];
    if (fbIf) k += kwNum(live, 'firebending');
    addMana(c.controller, Array(k).fill('R'));
    noteBend(c.controller, 'firebend');
    return [`adds ${'{R}'.repeat(k)} (until end of combat)`];
  }, 'Firebending', { self: true });
  // Exert: "You may exert ~ as it attacks. (When you do, …)"
  {
    const em = asName(o, c).replace(/\bthis creature\b/gi, '~').match(/(?:^|\n)(If ~ hasn't been exerted this turn, )?You may exert (?:~|it) as (?:it|he|she|they) attacks\.(?: When you do, ([^\n(]+))?/i);
    if (em) f('attacks', async (ctx) => {
      const live = card(c.iid);
      if (!live || live.zone !== 'battlefield' || (em[1] && live.exertedTurn === G.s.turn)) return []; // Combat Celebrant: once a turn
      const yes = isAI(live.controller) ? true : await T.confirm(cardName(live), `Exert ${cardName(live)}? (It won't untap during your next untap step.)`);
      if (!yes) return [];
      noteExert(live);
      const out_ = ['exerted'];
      if (em[2]) out_.push(...(await resolveEffects(em[2].trim(), live, { ...ctx, me: live.controller, forced: true })));
      return out_;
    }, 'Exert', { self: true });
  }
  if (kwNum(c, 'Hideaway')) f('enters', async (ctx) => {
    const k = kwNum(c, 'Hideaway');
    const ids = libTop(c.controller, k);
    if (!ids.length) return [];
    const [pick] = await ctx.choosers[c.controller].pickCards({ forced: true, prompt: `Hideaway ${k}: exile one face down`, cards: ids, min: 1, max: 1, purpose: 'hideaway', src: c, aiScore: (x) => DB[x.def].cmc });
    move(pick, 'exile');
    // you may look at it, the opponent can't; it's played only through the card's own condition ("play the exiled card…")
    Object.assign(card(pick), { hiddenBy: c.iid, hiddenExile: c.controller });
    ids.filter((i) => i !== pick).forEach((i) => move(i, 'library', { to: 'bottom' }));
    return ['hides a card away'];
  }, 'Hideaway', { self: true });
  if (/\bChampion an? /i.test(o)) f('enters', async (ctx) => {
    const what = (o.match(/Champion an? ([^\n(]+)/i) || [])[1] || 'creature';
    const cands = cardsIn(c.controller, 'battlefield').filter((x) => x.iid !== c.iid && matchesFilter(x, what.trim()));
    if (!cands.length) {
      sacrifice(c.iid);
      return ['is sacrificed (nothing to champion)'];
    }
    const [pick] = await ctx.choosers[c.controller].pickCards({ forced: true, prompt: `Champion a ${what}`, cards: cands.map((x) => x.iid), min: 1, max: 1, purpose: 'champion', src: c, aiScore: (x) => -cardValue(x) });
    move(pick, 'exile');
    card(pick).championedBy = c.iid;
    return [`champions ${nameTag(card(pick))}`];
  }, 'Champion', { self: true });
  if (hasKw(c, 'squad') && c.squadCount) f('enters', async () => {
    createToken(c.def, c.controller, c.squadCount);
    return [`creates ${c.squadCount} squad token${c.squadCount > 1 ? 's' : ''}`];
  }, 'Squad', { self: true });
  if (c.offspringPaid) f('enters', async () => {
    const [i] = createToken(c.def, c.controller, 1);
    card(i).setPT = { p: 1, t: 1 };
    return ['creates a 1/1 offspring'];
  }, 'Offspring', { self: true });
  if (c.castMode === 'evoke') f('enters', async () => {
    sacrifice(c.iid);
    return ['is evoked and sacrificed'];
  }, 'Evoke', { self: true });
  if (c.xPaid >= 5 && /\bRavenous\b/.test(o)) t('enters', 'draw a card', { self: true });
  if (hasKw(c, 'start your engines!') || /Start your engines!/i.test(o)) f('enters', async () => {
    const pl = G.s.players[c.controller];
    if (!pl.speed) pl.speed = 1;
    return pl.speed === 1 ? ['starts its engines (speed 1)'] : [];
  }, 'Start your engines', { self: true });
  return out;
}

// "Dragons" → "dragon", "creatures" → "", "Elves and/or Warriors" → "elf or warrior"
function kindWords(w) {
  w = String(w || '').trim().toLowerCase();
  if (/^creatures?$/.test(w)) return '';
  return w.replace(/,? and\/or /g, ' or ').replace(/,? or /g, ' or ').replace(/, /g, ' or ').replace(/\bcreatures\b/g, 'creature').replace(/\bcreature tokens?\b/g, 'token creature');
}
function kindOk(c, kind) {
  if (!kind) return true;
  if (/^(creature|nontoken creature)$/.test(kind)) return isCreature(c);
  if (/^permanent$/.test(kind)) return true;
  if (/^land$/.test(kind)) return isLand(c);
  if (/^(artifact|enchantment|planeswalker)$/.test(kind)) return isType(c, kind);
  if (/^token$/.test(kind)) return !!c.token;
  return matchesFilter(c, kind);
}

function spellMatches(filter, d, c) {
  if (!filter) return true;
  const f = filter.replace(/\b(?:spells?|an?)\b/g, '').replace(/\s+/g, ' ').trim();
  if (!f) return true;
  // Monstrous Vortex: "a creature spell with power 5 or greater"
  const pw = f.match(/power (\d+) or (greater|less)/), mv = f.match(/mana value (\d+) or (greater|less)/);
  if (pw) { let v = null; try { if (c) v = power(c); } catch (e) { v = null; } if (v == null || isNaN(v)) v = +(d.faces[0].power || 0) || 0; if (d.faces[0].power == null || (pw[2] === 'greater' ? v < +pw[1] : v > +pw[1])) return false; }
  if (mv && (mv[2] === 'greater' ? (d.cmc || 0) < +mv[1] : (d.cmc || 0) > +mv[1])) return false;
  const head = f.replace(/\b(?:with )?(?:power|mana value) \d+ or (?:greater|less)\b.*$/, '').replace(/ and /g, ' or ').trim();
  if (!head) return true;
  // "a multicolored instant or sorcery", "a Faerie or Wizard permanent", "an artifact creature or Equipment"
  const alts = head.split(/,? or |, /).map((x) => x.trim().split(' ').filter(Boolean)).filter((x) => x.length);
  const first = alts[0], last = alts[alts.length - 1];
  const lead = alts.length > 1 && first.length > 1 && last.length === 1 ? first.slice(0, -1) : [], noun = alts.length > 1 && last.length > 1 && alts.slice(0, -1).every((x) => x.length === 1) ? last.slice(1) : [];
  return alts.some((ws) => [...new Set([...lead, ...ws, ...noun])].every((w) => spellWord(w, d, c)));
}
const SPELL_COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
function spellWord(w, d, c) {
  const f = d.faces[(c && c.castFace) || 0] || d.faces[0], t = f.typeLine || d.typeLine || '';
  if (/^non-?/.test(w) && !/^nontoken$/.test(w)) return !spellWord(w.replace(/^non-?/, ''), d, c);
  if (SPELL_COLORS[w]) return (d.colors || []).includes(SPELL_COLORS[w]);
  if (/^(?:creature|artifact|enchantment|instant|sorcery|land|planeswalker|battle|legendary|snow|kindred|lesson|arcane|trap|aura|equipment|vehicle|saga|spacecraft|shrine|curse|room|class|rune|cartouche)$/.test(w)) return new RegExp('\\b' + w + '\\b', 'i').test(t);
  if (w === 'permanent') return !/Instant|Sorcery/.test(t);
  if (w === 'historic') return /Legendary|Artifact|Saga/.test(t);
  if (w === 'multicolored') return (d.colors || []).length > 1;
  if (w === 'colorless') return !(d.colors || []).length;
  if (w === 'monocolored') return (d.colors || []).length === 1;
  if (w === 'kicked') return !!(c && c.kicked);
  if (w === 'modal') return /\bchoose (?:one|two|three|up to|any number)\b[^\n]*(?:—|\n•)|\nSpree|^Spree/i.test(f.oracle || '');
  if (w === 'outlaw') return ['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'].some((x) => (c ? hasSubtype(c, x) : t.includes(x)));
  if (w === 'adventure') return (d.faces || []).some((x) => /\bAdventure\b/.test(x.typeLine || ''));
  if (w === 'prepared') return !!c && d !== DB[c.def];
  const subs = subtypeWords(w);
  if (subs.length) return subs.some((st) => (c ? hasSubtype(c, st) : false) || new RegExp('\\b' + st + 's?\\b', 'i').test(t));
  return true;
}
// the rest of "whenever you cast a creature spell …": "that has an Adventure", "with {X} in its mana cost", "of the chosen color"
function castTail(raw, d, sc, src, ts) {
  const m = String(raw || '').match(/\bcasts? (?:an?|another|(?:your|their) \w+) (.+?), /i);
  if (!m) return true;
  const p = m[1].toLowerCase(), cost = (d.faces[(sc && sc.castFace) || 0] || d.faces[0]).manaCost || d.manaCost || '', text = d.faces.map((x) => x.oracle || '').join('\n');
  let q;
  if ((q = p.match(/\b(?:with|that has|that have|has) (flying|infect|flash|convoke|cascade|affinity|toxic|mutate|haste|trample|deathtouch|lifelink|defender|cycling|flashback|storm|suspend|foretell)\b/)) && !(sc && hasKw(sc, q[1])) && !(d.keywords || []).some((k) => k.toLowerCase() === q[1]) && !new RegExp('(?:^|\\n|, )' + q[1] + '\\b', 'i').test(text)) return false;
  if (/\bwith doctor's companion\b/.test(p) && !(sc && hasSubtype(sc, 'Doctor')) && !/doctor's companion/i.test(text)) return false; // Rose Noble
  if (/\b(?:that has|with) an adventure\b/.test(p) && !d.faces.some((x) => /\bAdventure\b/.test(x.typeLine || ''))) return false;
  if (/\{x\} in its mana cost/.test(p) && !/ or activate /.test(p) && !/\{X\}/i.test(cost)) return false;
  if (/\{h\} in its mana cost/.test(p) && !/\/P\}/i.test(cost)) return false;
  if ((q = p.match(/one or more (white|blue|black|red|green) mana symbols in its mana cost/)) && !new RegExp('\\{[^}]*' + SPELL_COLORS[q[1]] + '[^}]*\\}').test(cost)) return false;
  if ((q = p.match(/with mana value equal to the number of ([a-z]+) counters on (?:~|this [a-z]+)/)) && (d.cmc || 0) + (sc && sc.xPaid && /\{X\}/.test(cost) ? sc.xPaid * (cost.match(/\{X\}/g) || []).length : 0) !== ((src.counters || {})[q[1]] || 0)) return false; // Chalice of the Void
  if (/with mana value equal to (?:~|[a-z]+|this creature)'s power/.test(p) && (d.cmc || 0) !== power(src)) return false;
  if (/of the chosen color\b/.test(p)) { const k = src.chosenColor; if (!k || !(d.colors || []).includes(SPELL_COLORS[String(k).toLowerCase()] || k)) return false; }
  if (/\bfrom (?:your|their) library\b/.test(p) && !(sc && sc.castFrom === 'library')) return false;
  if (/\bother than (?:your|their) first spell each turn\b/.test(p) && !(ts && ts.spells > 1)) return false;
  if (/\bshares a color or mana value with the exiled card\b/.test(p)) { const e = Object.values(G.s.cards).find((x) => x.zone === 'exile' && (x.exiledWithSrc === src.iid || x.exiledBy === src.iid || x.exiledWith === src.iid)); if (!e || !((DB[e.def].cmc || 0) === (d.cmc || 0) || (DB[e.def].colors || []).some((k) => (d.colors || []).includes(k)))) return false; }
  if (/\bdoesn't share a creature type with a creature you control or a creature card in your graveyard\b/.test(p) && sc) {
    const mine = (typeLine(sc).split('—')[1] || '').trim().split(/\s+/).filter(Boolean);
    if ([...cardsIn(src.controller, 'battlefield').filter((x) => isCreature(x)), ...cardsIn(src.controller, 'graveyard')].some((x) => x.iid !== sc.iid && mine.some((t) => hasSubtype(x, t)))) return false; // Volo
  }
  return true;
}

// ------------------------------------------------------------ which triggers does an event set off?
function onField() {
  // a permanent that lost all its abilities (Humility, Vedalken Humiliator, Darksteel Mutation) has no triggered abilities either
  const out = seats().flatMap((k) => cardsIn(k, 'battlefield')).filter((c) => !c.faceDown && !(abilitiesGone(c) && !c.becameTreasure));
  // Eminence: commanders' abilities that also work from the command zone
  for (const pid of seats()) for (const c of cardsIn(pid, 'command')) if (c.isCommander && /(?:^|\n)Eminence — /.test((DB[c.def].faces[0] || {}).oracle || '')) out.push(c);
  return out;
}

// graveyard cards with abilities that trigger from the graveyard (cached per card definition)
const gyTrigCache = new Map();
function gyTriggerCards() {
  const out = [];
  for (const pid of seats())
    for (const c of cardsIn(pid, 'graveyard')) {
      let k = gyTrigCache.get(c.def);
      if (k === undefined) {
        const txt = (DB[c.def].faces || []).map((f) => f.oracle || '').join('\n');
        const nm = String(DB[c.def].name || '').split(' // ')[0];
        const names = [nm, nm.split(',')[0]].filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        k = new RegExp(`(?:^|\\n)(?:[^\\n]* — )?(?:When|Whenever|At)\\b[^\\n]*\\b(?:(?:return|put|exile) (?:this card|${names}) from your graveyard|is in your graveyard|(?:this card|${names}) is put into (?:your|a) graveyard from (?:your library|anywhere))`, 'i').test(txt);
        gyTrigCache.set(c.def, k);
      }
      if (k) out.push(c);
    }
  return out;
}

// "Whenever you cast a spell during an opponent's turn, …" (Voracious Tome-Skimmer): whose turn it has to be, for any kind of trigger
function turnClause(line, event) {
  const m = String(line).match(/^(?:When|Whenever) [^,]*?\bduring (your turn|each of your turns|an opponent's turn|each opponent's turn|their turn|each of their turns)\b([^,]*),/i);
  if (!m) return {};
  // Voice of Resurgence: "…casts a spell during your turn and when this creature dies" — the second half has no turn limit
  if (/\band when\b/i.test(m[2]) && /dies|leaves/.test(event)) return {};
  const w = m[1].toLowerCase();
  return { turnOf: /your/.test(w) ? 'mine' : /opponent/.test(w) ? 'opp' : 'actor', ...(/other than your first spell that turn/i.test(m[2]) ? { notFirstSpell: true } : {}) };
}
function turnOk(hit, ev) {
  const t = hit.trig.turnOf;
  if (!t) return true;
  const me = hit.controller || hit.src.controller;
  if (t === 'mine') return G.s.active === me;
  if (t === 'opp') return G.s.active !== me;
  const actor = ev.controller || ev.pid || ev.player;
  return !actor || G.s.active === actor;
}
function matches(ev) {
  return matchesAnyTurn(ev).filter((h) => turnOk(h, ev));
}
function matchesAnyTurn(ev) {
  const out = [];
  const each = (fn) => {
    for (const c of onField()) for (const trig of triggersOf(c)) if (!trig.fromGy) fn(c, trig);
    for (const c of gyTriggerCards()) for (const trig of triggersOf({ ...c, controller: c.owner })) if (trig.fromGy) fn(c, trig);
    // emblems with triggered abilities (Garruk, Caller of Beasts: "Whenever you cast a creature spell, …")
    for (const pid of seats()) if ((G.s.players[pid].emblems || []).some((e) => /^(?:When|Whenever|At)\b/i.test(e))) for (const c of emblemObjects(pid)) for (const trig of triggersOf(c)) fn(c, trig);
    for (const pid of seats()) if ((G.s.players[pid].tempTrig || []).length) for (const c of tempTriggerObjects(pid)) for (const trig of triggersOf(c)) fn(c, trig);
  };
  const whoOk = (trigWho, c, pid) => !trigWho || (trigWho === 'you' ? pid === c.controller : trigWho === 'an opponent' ? pid !== c.controller : true);
  // predicate triggers ('p:<event>'): the parse supplies a test (c, ev) → false | true | hit fields | [hit fields…]
  const pushPred = (c, trig, extra = {}) => {
    let r;
    try { r = trig.pred(c, ev); } catch (e) { r = false; }
    if (!r) return;
    for (const x of [].concat(r)) out.push({ src: c, trig, ...extra, ...(x === true ? {} : x) });
  };
  // selfGone triggers also fire from the battlefield ("~ or another creature you control dies": the "another" half);
  // their predicates check the event's iid, so the "when ~ leaves" kind never matches a live source
  const hung = new Set(ev.attached && (ev.type === 'leaves' || ev.type === 'dies') ? ev.attached : []);
  each((c, trig) => { if (trig.event === 'p:' + ev.type && trig.pred && !(trig.byParts && hung.has(c.iid))) pushPred(c, trig); });
  // an Aura on something that just left, wherever the Aura is by now (Valor of the Worthy, the Genju)
  for (const iid of hung) {
    const g = card(iid);
    if (g) for (const trig of triggersOf({ ...g, zone: 'battlefield' }, g.def)) if (trig.event === 'p:' + ev.type && trig.byParts) pushPred(g, trig, { controller: (ev.attachedCtl || {})[iid] || g.controller });
  }
  // the permanent itself just left the battlefield (Ordeal of Nylea: "When you sacrifice ~", Psychomancer)
  if (ev.iid && (ev.type === 'leaves' || ev.type === 'sacrificed' || ev.type === 'dies' || ev.type === 'cycle' || ev.type === 'discard' || ev.type === 'gyToHand' || ev.type === 'plotted')) {
    const g = card(ev.iid);
    if (g && g.zone !== 'battlefield') for (const trig of triggersOf({ ...g, ...(ev.face !== undefined ? { face: ev.face } : {}), zone: 'battlefield', controller: ev.controller || g.controller }, ev.def)) if (trig.event === 'p:' + ev.type && trig.pred && trig.selfGone) pushPred({ ...g, controller: ev.controller || g.controller }, trig, { controller: ev.controller || g.controller });
  }
  // a card in exile (Dinosaurs on a Spaceship: "Whenever a time counter is removed from this card while it's exiled")
  if (ev.type === 'timeRemoved' && ev.exiled) {
    const g = card(ev.iid);
    if (g && g.zone === 'exile') for (const trig of triggersOf({ ...g, zone: 'battlefield', controller: g.owner })) if (trig.event === 'p:timeRemoved' && trig.pred && trig.inExile) pushPred({ ...g, controller: g.owner }, trig, { controller: g.owner });
  }
  switch (ev.type) {
    case 'enters': {
      const nc = card(ev.iid);
      if (!nc) break;
      // Theoretical Duplication: a token copy of each nontoken creature an opponent gets this turn
      if (!nc.token && isCreature(nc)) for (const e of (G.s.theoDup || []).filter((x) => x.turn === G.s.turn && x.pid !== nc.controller)) out.push({ src: card(e.src) || nc, controller: e.pid, trig: { event: 'enters', raw: 'Theoretical Duplication', fn: async () => { const [t] = createToken(nc.def, e.pid, 1); return t ? [`creates a token copy of ${nameTag(nc)}`] : []; } } });
      // Rite of Harmony: "Whenever a creature or enchantment you control enters this turn, draw a card."
      for (const e of (G.s.riteOfHarmony || []).filter((x) => x.turn === G.s.turn && x.pid === nc.controller && x.kinds.some((k) => isType(nc, k[0].toUpperCase() + k.slice(1)))))
        out.push({ src: nc, controller: e.pid, trig: { event: 'enters', raw: 'Rite of Harmony', fn: async () => { drawCards(e.pid, 1); return ['draws a card (Rite of Harmony)']; } } });
      // the permanent's own "when ~ enters"
      if (!nc.faceDown) for (const trig of triggersOf(nc)) if (trig.event === 'enters' && trig.self && !(trig.untappedOnly && nc.tapped)) out.push({ src: nc, trig });
      each((c, trig) => {
        if (trig.event !== 'enters' || trig.self) return;
        if (trig.enteredTapped && !nc.tapped) return; // Amulet of Vigor
        if (trig.other === true && c.iid === nc.iid && !trig.kw) return;
        if (c.iid === nc.iid && trig.kw) return;
        if (trig.mine && nc.controller !== c.controller) return;
        if (trig.theirs && nc.controller === c.controller) return;
        if (/\b(?:an opponent controls|your opponents control)\b/.test(trig.kind || '') && (nc.controller === c.controller || !opponents(c.controller).includes(nc.controller))) return;
        if (trig.commander && !(nc.isCommander && (trig.commander !== 'own' || nc.owner === c.controller))) return; // "your commander" is the one you own, whoever controls it
        if (trig.nontoken && nc.token) return;
        if (trig.dfcArt && !(DB[nc.def].doubleFaced && isType(nc, 'Artifact'))) return;
        {
          let k = trig.kind || '', z;
          if (/ enchanted player controls\b/.test(k)) { if (nc.controller !== (c.enchantedPlayer || opp(c.controller))) return; k = k.replace(/ enchanted player controls\b/, ''); }
          if (/ you own\b/.test(k)) { if (nc.owner !== c.controller) return; k = k.replace(/ you own\b/, ''); } // Park Bleater
          if ((z = k.match(/ with base power (\d+)\b/))) { if (basePT(nc).p !== +z[1]) return; k = k.replace(z[0], ''); } // Rapid Augmenter
          if (/^tokens?\b/.test(k)) { if (!nc.token) return; } // Kambal
          if (/ with the same name as the exiled card\b/.test(k)) { // Invader Parasite
            const e = Object.values(G.s.cards).filter((x) => x.zone === 'exile' && (x.exiledWithSrc === c.iid || x.exiledBy === c.iid || x.exiledWith === c.iid));
            if (!e.some((x) => DB[x.def].name === DB[nc.def].name)) return;
            k = k.replace(/ with the same name as the exiled card\b/, '');
          }
          if (!kindOk(nc, k)) return;
        }
        if (trig.chosenType && !(c.chosenType && hasSubtype(nc, c.chosenType))) return;
        if (trig.notOwned && (nc.owner === c.controller || nc.token)) return;
        if (trig.duringCombat && !(G.s.combat && G.s.active === c.controller)) return;
        if (trig.once) {
          const key = c.iid + trig.raw;
          if (ev.batchSeen) return;
          // Mister Fantastic: "Whenever one or more tokens you control enter" — once for everything that entered at the same time
          const bk = `${G.s.turn}:${G.s.evBatch || 0}`;
          c.batchKeys = c.batchKeys || {};
          if (c.batchKeys['enter:' + trig.raw] === bk) { batchMore(key, nc.iid); return; }
          c.batchKeys['enter:' + trig.raw] = bk;
          out.push(batchHit(key, nc.iid, { src: c, trig, it: { iid: nc.iid }, ...(nc.controller !== c.controller ? { thatPlayer: nc.controller } : {}) }));
          return;
        }
        // "Whenever a land an opponent controls enters, if that player …" (Archaeomancer's Map): that player is its controller
        out.push({ src: c, trig, it: { iid: nc.iid }, ...(nc.controller !== c.controller ? { thatPlayer: nc.controller } : {}) });
      });
      break;
    }
    case 'dies': {
      const dead = card(ev.iid) || { iid: ev.iid, def: ev.def, face: ev.face, controller: ev.controller, owner: ev.owner, zone: 'graveyard', counters: ev.counters || {}, token: ev.token, grants: [] };
      // (a dying crewed Vehicle or stationed Spacecraft was a creature: keep it one for "creature" filters)
      // (the face it had in play: Galian Beast's own "when this dies", not Vincent's)
      const ghost = { ...dead, ...(ev.face !== undefined ? { face: ev.face } : {}), zone: 'battlefield', counters: ev.counters || {}, controller: ev.controller, ...(ev.granted ? { extraText: ev.granted } : {}), ...(ev.type === 'dies' ? { crewedTurn: G.s.turn } : {}) };
      for (const trig of triggersOf(ghost, ev.def)) if (trig.event === 'dies' && trig.self && !(trig.minPower && !(ev.power >= trig.minPower))) out.push({ src: dead, trig, controller: ev.controller });
      if (ev.wasBlitzed) out.push({ src: dead, trig: { event: 'dies', text: 'draw a card', raw: 'Blitz' }, controller: ev.controller });
      // delayed "When that creature dies this turn, …" bound to this creature
      for (const pid of seats()) for (const o of tempTriggerObjects(pid)) if (o.iid === ev.iid) for (const trig of triggersOf(o)) if (trig.event === 'dies' && trig.self) out.push({ src: o, trig, controller: pid, it: { iid: ev.iid } });
      // "When enchanted creature dies" / "Whenever equipped creature dies"
      for (const aid of ev.attached || []) {
        const a = card(aid);
        if (!a) continue;
        for (const trig of triggersOf({ ...a, zone: 'battlefield' })) if (trig.event === 'dies' && trig.attachedTo) out.push({ src: a, trig, controller: ev.attachedCtl && ev.attachedCtl[aid] || a.controller, it: { iid: ev.iid } });
      }
      const diesOk = (c, trig) => {
        if (trig.event !== 'dies' || trig.self || trig.attachedTo) return false;
        if (trig.other && c.iid === ev.iid) return false;
        if (trig.notOwnedDies && ev.owner === ev.controller) return false;
        if (trig.attackingOnly && !ev.wasAttacking) return false;
        if (trig.nontoken && ev.token) return false;
        if (trig.mine && ev.controller !== c.controller) return false;
        if (trig.theirs && ev.controller === c.controller) return false;
        if (trig.kind && !matchesFilter({ ...ghost, zone: 'battlefield' }, trig.kind)) return false;
        if (trig.withCounter) {
          const cs = ev.counters || {};
          if (trig.withCounter === 'any' ? !Object.values(cs).some((v) => v > 0) : !(cs[trig.withCounter] > 0)) return false;
          if (!(DB[ev.def] && (ev.type === 'dies' || /Creature/.test(DB[ev.def].typeLine || '')))) return false;
        }
        return true;
      };
      // leaves-the-battlefield abilities look back: creatures that died at the same time as this one also trigger
      if (ev.tick) for (const lk of G.s.recentDead || []) {
        if (lk.tick !== ev.tick || lk.iid === ev.iid) continue;
        const was = card(lk.iid);
        if (was && was.zone === 'battlefield') continue;
        const src = was ? { ...was, controller: lk.controller } : { iid: lk.iid, def: lk.def, face: lk.face, controller: lk.controller, owner: lk.owner, zone: 'graveyard', counters: lk.counters, token: lk.token, grants: [] };
        const g2 = { ...src, zone: 'battlefield', counters: lk.counters, ...(lk.granted ? { extraText: lk.granted } : {}) };
        // its abilities as it last existed, worked out once (a wipe of 300 creatures looks back at the same 300 each time)
        if (!lk.trigs) lk.trigs = triggersOf(g2, lk.def).filter((t) => t.event === 'dies' || t.event === 'p:dies');
        for (const trig of lk.trigs) {
          if (trig.fromGy) continue;
          if (trig.event === 'p:dies' && trig.pred) {
            let r;
            try { r = trig.pred(g2, ev); } catch (e) { r = false; }
            if (r) for (const x of [].concat(r)) out.push({ src, trig, controller: lk.controller, ...(x === true ? {} : x) });
          } else if (diesOk(g2, trig)) out.push({ src, trig, controller: lk.controller, it: { iid: ev.iid }, thatPlayer: ev.controller });
        }
      }
      each((c, trig) => {
        if (trig.event !== 'dies' || trig.self || trig.attachedTo) return;
        if (trig.other && c.iid === ev.iid) return;
        if (trig.notOwnedDies && ev.owner === ev.controller) return;
        if (trig.attackingOnly && !ev.wasAttacking) return;
        if (trig.nontoken && ev.token) return;
        if (trig.mine && ev.controller !== c.controller) return;
        if (trig.theirs && ev.controller === c.controller) return;
        if (trig.kind && !matchesFilter({ ...ghost, zone: 'battlefield' }, trig.kind)) return;
        if (trig.withCounter) {
          const cs = ev.counters || {};
          if (trig.withCounter === 'any' ? !Object.values(cs).some((v) => v > 0) : !(cs[trig.withCounter] > 0)) return;
          if (ev.type === 'dies' && !(DB[ev.def] && (ev.type === 'dies' || /Creature/.test(DB[ev.def].typeLine || '')))) return;
        }
        out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: ev.controller });
      });
      // equipment / auras: "whenever equipped creature dies"
      break;
    }
    case 'leaves': {
      const gone = card(ev.iid) || { iid: ev.iid, def: ev.def, face: ev.face, controller: ev.controller, owner: ev.owner, zone: ev.to, counters: {}, grants: [] };
      // Kaya's Ghostform: "When enchanted permanent dies or is put into exile"
      if (ev.to === 'exile') for (const aid of ev.attached || []) { const a = card(aid); if (!a) continue; for (const trig of triggersOf({ ...a, zone: 'battlefield' })) if (trig.event === 'dies' && trig.attachedTo && trig.orExile) out.push({ src: a, trig, controller: a.controller, it: { iid: ev.iid } }); }
      for (const trig of triggersOf({ ...gone, ...(ev.face !== undefined ? { face: ev.face } : {}), zone: 'battlefield', controller: ev.controller }, ev.def)) if (trig.event === 'leaves' && trig.self && (!trig.toZone || trig.toZone === ev.to) && !(trig.minPower && !(ev.power >= trig.minPower))) out.push({ src: gone, trig, controller: ev.controller });
      const goneDef = DB[ev.def];
      // Zenos yae Galvus: "When the chosen creature leaves the battlefield"
      each((c, trig) => { if (trig.event === 'leaves' && trig.chosenOf && c.zenosChosen === ev.iid) out.push({ src: c, trig }); });
      each((c, trig) => {
        if (trig.event !== 'leaves' || !(trig.mine || trig.anyController) || c.iid === ev.iid) return;
        if (trig.toZone && trig.toZone !== ev.to) return;
        if (trig.mine && c.controller !== ev.controller) return;
        if ((trig.tokenOnly || trig.kind === 'token') && !ev.token) return;
        if (trig.nontoken && (ev.token || (gone && gone.token))) return;
        if (trig.kind === 'creature' && goneDef && !/Creature/.test(goneDef.faces[ev.face || 0] ? goneDef.faces[ev.face || 0].typeLine : goneDef.typeLine)) return;
        if (trig.notTo && ev.to === trig.notTo) return;
        // "one or more … leave": one trigger for creatures leaving together (same moment)
        if (trig.batchOnce) { const k = `${G.s.turn}:${G.s.log.length}`; c.batchSeen = c.batchSeen || {}; if (c.batchSeen[trig.raw] === k) return; c.batchSeen[trig.raw] = k; }
        out.push({ src: c, trig, it: { iid: ev.iid }, wasAttacking: ev.wasAttacking, leftCounters: ev.counters });
      });
      // championed / exiled-until cards come back; Oubliette's creature phases back in
      for (const x of Object.values(G.s.cards)) {
        // Mechtitan: "When that token leaves the battlefield, return all cards exiled with ~ …"
        if (G.s.onLeave && G.s.onLeave.some((r) => r.iid === ev.iid)) {
          const rs = G.s.onLeave.filter((r) => r.iid === ev.iid);
          G.s.onLeave = G.s.onLeave.filter((r) => r.iid !== ev.iid);
          for (const r of rs) for (const i of r.ids) if (card(i) && card(i).zone === 'exile') { toBattlefield(i, card(i).owner, { tapped: !!r.tapped }); log(card(i).owner, `${nameTag(card(i))} returns to the battlefield.`); }
        }
        // Mysterio, Stangg: "Exile those tokens when ~ leaves the battlefield"
        if (x.tiedTo && x.tiedTo.src === ev.iid && x.zone === 'battlefield') {
          const { verb } = x.tiedTo;
          delete x.tiedTo;
          log(x.controller, `${nameTag(x)} is ${verb === 'exile' ? 'exiled' : 'sacrificed'}.`);
          if (verb === 'exile') move(x.iid, 'exile'); else sacrifice(x.iid);
          continue;
        }
        if (x.phasedOut && x.phasedUntil === ev.iid) {
          delete x.phasedOut;
          delete x.phasedUntil;
          if (x.phaseInTapped) x.tapped = true;
          delete x.phaseInTapped;
          for (const a of Object.values(G.s.cards)) if (a.attachedTo === x.iid) delete a.phasedOut;
          log(x.controller, `${nameTag(x)} phases in.`);
          continue;
        }
        if (x.zone === 'exile' && (x.championedBy === ev.iid || x.exiledBy === ev.iid)) {
          delete x.championedBy;
          delete x.exiledBy;
          // Intellect Devourer: a card exiled from a hand goes back to that hand
          if (x.exiledFromHand) {
            delete x.exiledFromHand;
            move(x.iid, 'hand');
            log(x.owner, `${nameTag(x)} returns to its owner's hand.`);
            continue;
          }
          toBattlefield(x.iid, x.owner);
          log(x.owner, `${nameTag(x)} returns to the battlefield.`);
        }
      }
      break;
    }
    case 'toGraveyard': {
      const gc = card(ev.iid) || (ev.token && DB[ev.def] ? { iid: ev.iid, def: ev.def, controller: ev.controller, owner: ev.owner, token: true, counters: {} } : null);
      if (!gc) break;
      const tl = (DB[gc.def].faces[0].typeLine || DB[gc.def].typeLine || '');
      each((c, trig) => {
        if (trig.event !== 'toGraveyard') return;
        if (ev.token && (!trig.fromBf || /\bcard\b/.test(trig.kind))) return; // a token is never a card going to a graveyard
        if (trig.theirsGy && (ev.owner === c.controller)) return;
        if (trig.mine && c.controller !== (trig.fromBf ? ev.controller : ev.owner)) return;
        if (trig.other && ev.iid === c.iid) return;
        if (trig.theirs && ev.owner === c.controller) return; // Lorcan, Kothophed: an opponent's card
        if (trig.notFromBf && ev.from === 'battlefield') return;
        if (trig.fromBf && ev.from !== 'battlefield') return;
        const ok = trig.kind.split(/\s+/).every((w) => {
          if (w === 'permanent') return /Artifact|Creature|Enchantment|Land|Planeswalker|Battle/.test(tl);
          if (w === 'card') return true;
          return new RegExp('\\b' + w.replace(/s$/, ''), 'i').test(tl) || (/^[a-z]+$/.test(w) && hasSubtype({ ...gc, zone: 'battlefield' }, w));
        });
        if (ok) out.push({ src: c, trig, it: { iid: ev.iid }, ...(/\bthat many\b/i.test(trig.text) ? { amount: 1 } : {}) });
      });
      break;
    }
    case 'putIntoGraveyard': {
      // noncreature permanents: "When ~ is put into a graveyard from the battlefield"
      const gone = card(ev.iid);
      if (gone && ev.fromBattlefield) for (const trig of triggersOf({ ...gone, zone: 'battlefield', controller: ev.controller }, ev.def)) if (trig.event === 'dies' && trig.self) out.push({ src: gone, trig, controller: ev.controller });
      each((c, trig) => trig.event === 'putIntoGraveyard' && c.controller === ev.owner && out.push({ src: c, trig }));
      // G'raha Tia: "Whenever one or more other creatures and/or artifacts you control die"
      if (gone && ev.fromBattlefield)
        each((c, trig) => {
          if (trig.event !== 'dies' || !trig.noncreatureToo) return;
          if (trig.mine && ev.controller !== c.controller) return;
          if (trig.other && c.iid === ev.iid) return;
          if (trig.kind && !matchesFilter({ ...gone, zone: 'battlefield' }, trig.kind)) return;
          out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: ev.controller });
        });
      break;
    }
    case 'combatDamagePlayer': {
      each((c, trig) => {
        if (trig.event !== 'anyCombatDamage') return;
        const dealer = card(ev.iid);
        if (!dealer || dealer.controller !== c.controller || (trig.yourTurn && G.s.active !== c.controller) || !(ev.amount > 0)) return;
        out.push({ src: c, trig, amount: ev.amount, it: { iid: ev.iid } });
      });
      // Surge to Victory: copy the exiled card and cast the copy
      { const h = card(ev.iid); for (const e of (G.s.surge || []).filter((x) => x.turn === G.s.turn && h && h.controller === x.pid && card(x.iid) && card(x.iid).zone === 'exile')) out.push({ src: card(e.src) || h, controller: e.pid, trig: { event: 'combatDamagePlayer', raw: 'Surge to Victory: copy the exiled card', text: 'Copy the exiled card. You may cast the copy without paying its mana cost.', optional: false }, it: { iid: e.iid } }); }
      // The Sea Devils III
      { const h = card(ev.iid); for (const e of (G.s.seaDevils || []).filter((x) => x.turn === G.s.turn && h && hasSubtype(h, x.type))) out.push({ src: h, controller: e.pid, trig: { event: 'combatDamagePlayer', raw: 'The Sea Devils: deal that much damage to a creature', text: `~ deals ${ev.amount} damage to target creature that player controls.`, optional: false }, thatPlayer: ev.player, amount: ev.amount }); }
      // Kang Dynasty: "Until your next turn, whenever any of those creatures deals combat damage to a player, draw a card."
      const hitter = card(ev.iid);
      for (const e of (hitter && hitter.dmgDraw) || []) {
        if (G.s.turn >= e.until) continue;
        const src = card(e.src) || hitter;
        out.push({ src, controller: e.pid, trig: { event: 'combatDamagePlayer', text: e.text || 'Draw a card.', raw: `dmgDraw:${e.src}`, optional: false }, amount: ev.amount });
      }
    }
      each((c, trig) => {
        if (trig.event !== 'combatDamagePlayer') return;
        const atk = card(ev.iid);
        if (trig.anyCreatureToOpp) {
          if (ev.player !== c.controller) out.push({ src: c, trig, thatPlayer: ev.player, amount: ev.amount, it: { iid: ev.iid } });
          return;
        }
        // Brood Sliver: "Whenever a Sliver deals combat damage to a player" (anyone's)
        if (trig.anyCreatureAny) {
          if (atk && (!trig.kind || matchesFilter(atk, trig.kind))) out.push({ src: c, trig, controller: atk.controller, thatPlayer: ev.player, amount: ev.amount, it: { iid: ev.iid } });
          return;
        }
        if (trig.self && c.iid === ev.iid) out.push({ src: c, trig, thatPlayer: ev.player, amount: ev.amount });
        else if (trig.commander === 'own') { if (atk && atk.isCommander && atk.owner === c.controller) out.push({ src: c, trig, thatPlayer: ev.player, amount: ev.amount, it: { iid: ev.iid } }); }
        else if (trig.anyOfMine && c.controller === ev.controller && !(trig.other && c.iid === ev.iid) && !(trig.commander && !(atk && atk.isCommander)) && (!trig.kind || (atk && matchesFilter(atk, trig.kind))) && (!trig.faceUpTurn || (atk && atk.turnedUpTurn === G.s.turn)) && (!trig.enchanted || (atk && Object.values(G.s.cards).some((a) => a.attachedTo === atk.iid && a.zone === 'battlefield' && /Aura/.test(typeLine(a))))) && (!trig.withCounter || (atk && Object.entries(atk.counters || {}).some(([k, v]) => v > 0 && (trig.withCounter === 'any' || k === trig.withCounter))))) out.push({ src: c, trig, thatPlayer: ev.player, it: { iid: ev.iid }, amount: ev.amount });
        else if (trig.attachedTo && c.attachedTo === ev.iid) out.push({ src: c, trig, thatPlayer: ev.player, it: { iid: ev.iid }, amount: ev.amount });
      });
      // ciphered spells cast a copy
      for (const x of Object.values(G.s.cards)) {
        if (x.zone === 'exile' && x.encodedOn === ev.iid && T.castFree) out.push({ src: x, trig: { event: 'cipher', fn: async () => { await T.castFree(x.owner, x.iid, { copy: true }); return ['casts a copy of the encoded spell']; }, raw: 'Cipher' }, controller: x.owner });
      }
      break;
    case 'combatDamageOnce':
      each((c, trig) => {
        if (trig.event !== 'goadedDamage' || ev.player === c.controller) return;
        const goaded = (ev.sources || []).filter((x) => isGoaded(card(x.iid)));
        if (goaded.length) out.push({ src: c, trig, thatPlayer: ev.player, them: goaded.map((x) => x.iid) });
      });
      each((c, trig) => {
        if (trig.event !== 'combatDamagedMe' || ev.player !== c.controller) return;
        if (trig.monarch && G.s.monarch !== c.controller) return;
        out.push({ src: c, trig, thatPlayer: ev.controller, them: (ev.sources || []).map((x) => x.iid) });
      });
      each((c, trig) => {
        if (trig.event !== 'combatDamageOnce' || c.controller !== ev.controller) return;
        const srcs = (ev.sources || []).filter((x) => !trig.kind || (card(x.iid) && matchesFilter(card(x.iid), trig.kind)))
          .filter((x) => !trig.withCounters || (card(x.iid) && Object.values(card(x.iid).counters || {}).some((v) => v > 0)))
          .filter((x) => !trig.minPower || (card(x.iid) && power(card(x.iid)) >= trig.minPower));
        if (ev.sources && !srcs.length) return;
        const amount = srcs.reduce((n, x) => n + x.amount, 0);
        out.push({ src: c, trig, thatPlayer: ev.player, amount, them: srcs.map((x) => x.iid) });
      });
      break;
    case 'attacks':
      each((c, trig) => {
        if (trig.event !== 'attacks' || !attackOk(c, trig, ev)) return;
        if (trig.self && c.iid === ev.iid) {
          if (!trig.minAttackers || ((G.s.combat && G.s.combat.attackers.length) || 0) >= trig.minAttackers) out.push({ src: c, trig, thatPlayer: ev.defender });
        } else if (trig.commander === 'own') { const a = card(ev.iid); if (a && a.isCommander && a.owner === c.controller) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid } });
        } else if (trig.anyOfMine && c.controller === ev.controller && (trig.chosenType ? c.chosenType && hasSubtype(card(ev.iid), c.chosenType) : !trig.kind || matchesFilter(card(ev.iid), trig.kind)) && !(trig.other && c.iid === ev.iid) && !(trig.commander && !(card(ev.iid) || {}).isCommander)) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid } });
        else if (trig.attachedTo && c.attachedTo === ev.iid) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid } });
        else if (trig.anyAttackerType) { const a = card(ev.iid); if (a && hasSubtype(a, trig.anyAttackerType)) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid } }); }
        else if (trig.attacksMeFlying) { const a = card(ev.iid); if (a && a.controller !== c.controller && ev.defender === c.controller && hasKw(a, 'flying')) out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: a.controller }); }
        else if (trig.theirAttacker && c.controller !== ev.controller) out.push({ src: c, trig, it: { iid: ev.iid } });
        else if (trig.goadedAttacker) {
          const a = card(ev.iid);
          if (isGoaded(a)) out.push({ src: c, trig, thatPlayer: a.controller, it: { iid: ev.iid } });
        }
      });
      break;
    case 'attacksAlone':
      each((c, trig) => {
        if (trig.event !== 'attacksAlone' || !attackOk(c, trig, ev)) return;
        if (trig.self && c.iid === ev.iid) out.push({ src: c, trig, thatPlayer: ev.defender });
        else if (trig.attachedTo && c.attachedTo === ev.iid) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid } });
        else if (trig.anyOfMine && c.controller === ev.controller) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid } });
      });
      break;
    case 'youAttack':
      each((c, trig) => {
        if (trig.event !== 'youAttack') return;
        if (trig.anyAttacker) { out.push({ src: c, trig, thatPlayer: ev.controller }); return; }
        if (trig.oppAttacksMe) {
          if (ev.controller === c.controller) return;
          const cb = G.s.combat || {};
          const k = (cb.attackers || []).filter((a) => ((cb.targets || {})[a] || ev.defender) === c.controller).length;
          if (k >= trig.oppAttacksMe) out.push({ src: c, trig, thatPlayer: ev.controller });
          return;
        }
        // Squall: per opponent attacked, if an attacker there has power or toughness equal to the chosen number
        if (trig.chosenNumberAtk) {
          if (c.controller !== ev.controller || c.chosenNumber === undefined) return;
          const cb = G.s.combat || {};
          const defs = new Set();
          for (const aid of cb.attackers || []) {
            const a = card(aid);
            const d = (cb.targets || {})[aid] || ev.defender;
            if (a && a.controller === c.controller && opponents(c.controller).includes(d) && (power(a) === c.chosenNumber || toughness(a) === c.chosenNumber)) defs.add(d);
          }
          for (const d of defs) out.push({ src: c, trig, thatPlayer: d });
          return;
        }
        if (trig.anyPlayerMin) {
          const atk = ((G.s.combat && G.s.combat.attackers) || []).filter((i) => card(i) && card(i).controller === ev.controller);
          if (atk.length >= trig.anyPlayerMin) out.push({ src: c, trig, thatPlayer: ev.controller });
          return;
        }
        if (trig.minMine) {
          const mine = ((G.s.combat && G.s.combat.attackers) || []).filter((i) => card(i) && card(i).controller === c.controller);
          if (c.controller === ev.controller && mine.length >= trig.minMine) out.push({ src: c, trig });
          return;
        }
        if (trig.otherAttacks2NotMe) {
          const cb = G.s.combat || {};
          const atk = (cb.attackers || []).filter((i) => card(i) && card(i).controller === ev.controller);
          if (ev.controller === c.controller || atk.length < 2) return;
          const hitMe = atk.some((i) => { const t = (cb.targets || {})[i] || ev.defender; return t === c.controller || (card(t) && card(t).controller === c.controller); });
          if (!hitMe) out.push({ src: c, trig, thatPlayer: ev.controller });
          return;
        }
        if (trig.goadedAtk) {
          if (((G.s.combat && G.s.combat.attackers) || []).some((i) => card(i) && isGoaded(card(i)))) out.push({ src: c, trig });
          return;
        }
        if (trig.powerAtLeast) {
          if (c.controller !== ev.controller) return;
          const k = ((G.s.combat && G.s.combat.attackers) || []).map(card).filter((x) => x && x.controller === c.controller && power(x) >= trig.powerAtLeast).length;
          if (k) out.push({ src: c, trig, amount: k, thatPlayer: ev.defender });
          return;
        }
        // Fangorn: "Whenever one or more Treefolk you control attack" — that much = how many
        if (trig.kindCount) {
          if (c.controller !== ev.controller) return;
          const one = trig.kindCount.replace(/ves$/, 'f').replace(/ies$/, 'y').replace(/(x|ch|sh|ss)es$/, '$1').replace(/(?<![sx])s$/, ''); // Sphinxes → Sphinx // "Dragons" → Dragon, "Elves" → Elf (Fangorn's Treefolk stays)
          const k = ((G.s.combat && G.s.combat.attackers) || []).map(card).filter((x) => x && (hasSubtype(x, trig.kindCount) || hasSubtype(x, one))).length;
          if (k) out.push({ src: c, trig, amount: k, thatPlayer: ev.defender });
          return;
        }
        // Glimmer Lens: equipped creature and at least one other creature attack
        if (trig.equippedPlus) {
          const ids = (G.s.combat && G.s.combat.attackers) || [];
          if (c.controller === ev.controller && c.attachedTo && ids.includes(c.attachedTo) && ids.length > trig.equippedPlus) out.push({ src: c, trig });
          return;
        }
        // MacCready: a creature with power 4 or greater attacks you (each one)
        if (trig.minPowerAtk) {
          if (c.controller !== ev.defender || c.controller === ev.controller) return;
          for (const a of ((G.s.combat && G.s.combat.attackers) || []).map(card).filter((x) => x && power(x) >= trig.minPowerAtk && (((G.s.combat.targets || {})[x.iid] || ev.defender) === c.controller)))
            out.push({ src: c, trig, thatPlayer: a.controller, it: { iid: a.iid } });
          return;
        }
        if (trig.defend) {
          if (c.controller !== ev.defender || c.controller === ev.controller) return;
          if (trig.minCount && ((G.s.combat && G.s.combat.attackers) || []).filter((a) => ((G.s.combat.targets || {})[a] || ev.defender) === c.controller || (card((G.s.combat.targets || {})[a]) || {}).controller === c.controller).length < trig.minCount) return;
          // "attach this Aura to that player" does nothing when it already enchants them
          if (/attach (?:this aura|~) to that player/i.test(trig.text) && (c.enchantedPlayer || opp(c.controller)) === ev.controller) return;
          out.push({ src: c, trig, thatPlayer: ev.controller });
          return;
        }
        if (c.controller !== ev.controller) return;
        let ids = (G.s.combat && G.s.combat.attackers) || [];
        if (trig.enchanted) {
          const pl = c.enchantedPlayer || opp(c.controller);
          const tg = (G.s.combat && G.s.combat.targets) || {};
          ids = ids.filter((a) => (tg[a] || ev.defender) === pl);
          if (!ids.length && G.s.combat) return;
          if (ev.defender !== pl && !ids.length) return;
          out.push({ src: c, trig, thatPlayer: pl, amount: ids.length, them: ids });
          return;
        }
        ids = youAttackWith(c, trig, ev, ids);
        if (!ids) return;
        const atk = ids.map(card).filter((a) => a && (!trig.kind || matchesFilter(a, trig.kind)));
        if (trig.kind && !atk.length) return;
        if (trig.minCount && atk.length < trig.minCount) return; // "attack with two or more Spiders"
        if (trig.exactCount && atk.length !== trig.exactCount) return;
        if (trig.totalPower && atk.reduce((n, x) => n + Math.max(0, power(x)), 0) < trig.totalPower) return; // "creatures with total power 6 or greater"
        out.push({ src: c, trig, thatPlayer: /^Whenever you attack with a creature an opponent owns/i.test(trig.raw) && atk[0] ? atk[0].owner : ev.defender, amount: atk.length, them: atk.map((a) => a.iid) });
      });
      break;
    case 'blocks':
    case 'clashWon':
      each((c, trig) => trig.event === 'clashWon' && c.controller === ev.pid && out.push({ src: c, trig }));
      break;
    case 'bend':
      each((c, trig) => trig.event === 'bend' && c.controller === ev.pid && out.push({ src: c, trig }));
      break;
    case 'exerted':
      each((c, trig) => trig.event === 'exerted' && c.controller === ev.controller && out.push({ src: c, trig, it: { iid: ev.iid } }));
      break;
    case 'abilityTargets':
      each((c, trig) => trig.event === 'abilityTargets' && c.controller === ev.controller && out.push({ src: c, trig }));
      break;
    case 'blocked':
    case 'unblocked':
      each((c, trig) => {
        if (trig.event !== ev.type) return;
        if (trig.attackingMyOpp) {
          const a = card(ev.iid);
          if (a && ev.defender && ev.defender !== c.controller && opponents(c.controller).includes(ev.defender) && (ev.blockers || []).length >= (trig.minBlockers || 1)) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid } });
          return;
        }
        if (trig.self && c.iid === ev.iid) out.push({ src: c, trig, thatPlayer: ev.defender, amount: (ev.blockers || []).length });
        else if (trig.anyOfMine && card(ev.iid) && card(ev.iid).controller === c.controller && !(trig.other && c.iid === ev.iid) && (!trig.kind || matchesFilter(card(ev.iid), trig.kind))) out.push({ src: c, trig, thatPlayer: ev.defender, it: { iid: ev.iid }, amount: (ev.blockers || []).length });
      });
      break;
    case 'upkeep':
    case 'drawStep':
    case 'beginCombat':
    case 'endStep':
    case 'mainPhase':
    case 'main2':
    case 'endCombat':
      each((c, trig) => {
        if (trig.event !== ev.type) return;
        const w = trig.whose || 'your';
        if (trig.firstUpkeep && ev.extra) return;
        if (trig.solves && c.solved) return;
        if (w === 'enchanted') {
          const host = c.attachedTo && card(c.attachedTo);
          const pl = host ? host.controller : c.enchantedPlayer || opp(c.controller);
          if (pl === ev.active) out.push({ src: c, trig, thatPlayer: pl, it: host ? { iid: host.iid } : null });
          return;
        }
        if (w === 'each' || (w === 'your' && c.controller === ev.active) || (w === "each opponent's" && c.controller !== ev.active)) out.push({ src: c, trig, thatPlayer: ev.active });
      });
      break;
    case 'turnedFaceUp': {
      const c = card(ev.iid);
      if (c) for (const trig of triggersOf(c)) if (trig.event === 'turnedFaceUp' && trig.self) out.push({ src: c, trig });
      break;
    }
    case 'dealtDamage':
    case 'dealsDamage':
    case 'dealsDamagePlayer':
    case 'combatDamageCreature':
      // Quilled Greatwurm: any combat damage a creature you control deals during your turn
      if (ev.type === 'combatDamageCreature' || ev.type === 'combatDamagePlayer') each((c, trig) => {
        if (trig.event !== 'anyCombatDamage') return;
        const dealer = card(ev.iid);
        if (!dealer || dealer.controller !== c.controller || (trig.yourTurn && G.s.active !== c.controller) || !(ev.amount > 0)) return;
        out.push({ src: c, trig, amount: ev.amount, it: { iid: ev.iid } });
      });
      each((c, trig) => {
        if (trig.event !== ev.type) return;
        if (trig.noncombat && ev.combat) return;
        // Thor, Guardian of Midgard: any source you control dealing noncombat damage to an opponent
        if (trig.anySourceMine && trig.toSelf) {
          const s0 = card(ev.iid);
          if (s0 && s0.controller === c.controller && ev.player === c.controller && ev.type === 'dealsDamage') out.push({ src: c, trig, amount: ev.amount, thatPlayer: c.controller });
          return;
        }
        if (trig.anySourceMine) {
          const s0 = card(ev.iid);
          if (s0 && s0.controller === c.controller && ev.player && ev.player !== c.controller) out.push({ src: c, trig, amount: ev.amount, thatPlayer: ev.player });
          return;
        }
        // She-Hulk: a creature you control is dealt damage
        if (trig.anyMineDealt) {
          const t0 = card(ev.iid);
          if (ev.type === 'dealtDamage' && t0 && t0.controller === c.controller && isCreature(t0)) out.push({ src: c, trig, amount: ev.amount, it: { iid: ev.iid } });
          return;
        }
        if (trig.oppOnly && ev.player === c.controller) return;
        if (trig.minAmount && (ev.amount || 0) < trig.minAmount) return;
        if (trig.self && c.iid === ev.iid) out.push({ src: c, trig, amount: ev.amount, thatPlayer: ev.player, it: ev.other ? { iid: ev.other } : null });
        else if (trig.attachedTo && c.attachedTo === ev.iid) out.push({ src: c, trig, amount: ev.amount, thatPlayer: ev.player, it: { iid: ev.iid } });
      });
      // Enrage on a creature the damage killed (Vrondiss, Ripjaw Raptor): it left the battlefield, but its own "whenever ~ is dealt damage" still triggers
      if (ev.type === 'dealtDamage') {
        const dc = card(ev.iid);
        if (dc && dc.zone !== 'battlefield' && !dc.phasedOut) {
          const lk = { ...dc, zone: 'battlefield' };
          for (const trig of triggersOf(lk)) {
            if (trig.event !== 'dealtDamage' || !trig.self || (trig.noncombat && ev.combat) || (trig.minAmount && (ev.amount || 0) < trig.minAmount)) continue;
            out.push({ src: dc, trig, amount: ev.amount, thatPlayer: ev.player, it: ev.other ? { iid: ev.other } : null, controller: ev.controller || dc.controller });
          }
        }
      }
      break;
    case 'exiledBatch':
      each((c, trig) => {
        if (trig.event !== 'exiledBatch') return;
        const items = (ev.items || []).filter((x) => (!trig.other || x.iid !== c.iid) && (!trig.fromZones || trig.fromZones.includes(x.from)) && (!trig.mineOnly || x.owner === c.controller));
        if (items.length) out.push({ src: c, trig, amount: items.length, them: items.map((x) => x.iid) });
      });
      break;
    case 'playerTargeted':
    case 'becomesTarget':
      // "whenever you cast a spell that targets …": once for each spell, looking at everything it targets
      if (ev.bySpell && ev.spell && !(ev.tlog && ev.tlog.told)) {
        const aimed = ev.tlog || [ev.pid ? { player: ev.pid } : { iid: ev.iid }];
        Object.defineProperty(aimed, 'told', { value: true, enumerable: false });
        const sd = card(ev.spell), tl = sd ? (DB[sd.def].faces[sd.castFace || 0] || {}).typeLine || DB[sd.def].typeLine || '' : '';
        each((c, trig) => {
          if (trig.event !== 'spellTargets') return;
          if (trig.caster === 'you cast' ? c.controller !== ev.controller : trig.caster === 'an opponent casts' ? c.controller === ev.controller : false) return;
          if (trig.kindOfSpell === 'instant or sorcery' ? !/Instant|Sorcery/.test(tl) : trig.kindOfSpell === 'noncreature' ? /Creature/.test(tl) : trig.kindOfSpell === 'aura' ? !/\bAura\b/.test(tl) : false) return;
          const hits = trig.aims(c, aimed);
          if (!hits) return;
          if (trig.onceTurn) { if (c.aimTurn === G.s.turn) return; c.aimTurn = G.s.turn; }
          const copyOf = /\bcopy of (?:that|those)\b/i.test(trig.text || ''); // Vesuvan Duplimancy can copy something the spell removed
          const ids = hits.filter((r) => r.iid && (copyOf || (card(r.iid) && card(r.iid).zone === 'battlefield'))).map((r) => r.iid);
          if (!ids.length && /\b(?:that|those) (?:creatures?|permanents?|artifacts?)\b/i.test(trig.text || '')) return;
          const onSpell = /\b(?:that spell|that card)\b/i.test(trig.text || '');
          out.push({ src: c, trig, thatPlayer: ev.controller, it: onSpell ? { iid: ev.spell } : ids[0] ? { iid: ids[0] } : null, ...(ids.length ? { them: ids } : {}), amount: hits.length });
        });
      }
      if (ev.type === 'playerTargeted') break;
      each((c, trig) => {
        if (trig.event !== 'becomesTarget') return;
        if (trig.sub) {
          const t = card(ev.iid);
          if (!t || t.controller !== c.controller || (ev.controller === c.controller && !trig.anyCaster)) return;
          if (trig.spellOnly && !ev.bySpell) return;
          if (trig.sub === 'Creature' ? !isCreature(t) : !hasSubtype(t, trig.sub)) return;
          if (trig.withCounter && !((t.counters || {})[trig.withCounter] > 0)) return;
          out.push({ src: c, trig, thatPlayer: ev.controller, it: { iid: ev.iid } });
          return;
        }
        if (!trig.self || c.iid !== ev.iid) return;
        if (trig.spellOnly && !ev.bySpell) return;
        if (trig.oppOnly && ev.controller === c.controller) return;
        if (trig.mineOnly && ev.controller !== c.controller) return;
        out.push({ src: c, trig, thatPlayer: ev.controller });
      });
      break;
    case 'copySpell':
      each((c, trig) => trig.event === 'copySpell' && c.controller === ev.controller && out.push({ src: c, trig }));
      break;
    case 'unlock':
      each((c, trig) => {
        if (trig.event !== 'unlock') return;
        if (trig.self && c.iid === ev.iid && trig.door === ev.door) out.push({ src: c, trig });
        else if (trig.anyRoom && c.controller === ev.controller) {
          const r = card(ev.iid);
          if (trig.fully && !(r && r.unlocked && r.unlocked.every(Boolean))) return;
          out.push({ src: c, trig, it: { iid: ev.iid } });
        }
      });
      break;
    case 'landfall':
      each((c, trig) => trig.event === 'landfall' && (trig.theirs ? c.controller !== ev.controller : trig.anyPlayer) && G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid && out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: ev.controller }));
      each((c, trig) => trig.event === 'landfall' && !trig.theirs && !trig.anyPlayer && c.controller === ev.controller
        && (!trig.playedFrom || (G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid && (trig.playedFrom === 'any' || (trig.playedFrom === 'notHand' ? G.s.lastLandPlay.from !== 'hand' : G.s.lastLandPlay.from === trig.playedFrom))))
        && (!trig.otherLand || ev.iid !== c.iid)
        && (!trig.enteredFrom || (trig.enteredFrom === 'notHand' ? ev.from !== 'hand' : ev.from === trig.enteredFrom))
        && out.push({ src: c, trig, it: { iid: ev.iid } }));
      break;
    case 'cast': {
      // a copy of a prepared creature's spell: it's that half that was cast
      const d = ev.copyFace ? { ...DB[ev.def], ...DB[ev.def].faces[ev.copyFace], colors: DB[ev.def].colors, cmc: ((DB[ev.def].faces[ev.copyFace].manaCost || '').match(/\{(\d+)\}/g) || []).reduce((a, x) => a + +x.slice(1, -1), 0) + ((DB[ev.def].faces[ev.copyFace].manaCost || '').match(/\{[WUBRGC](?:\/[WUBRGP])?\}/g) || []).length } : DB[ev.def];
      const sc = card(ev.iid);
      const ts = G.s.ts[ev.controller];
      each((c, trig) => {
        if (trig.event !== 'cast') return;
        if (trig.mine && c.controller !== ev.controller) return;
        if (trig.whileAttacking && !c.attacking) return; // Fire Lord Azula
        if (trig.enchantedPlayer && (c.enchantedPlayer || opp(c.controller)) !== ev.controller) return; // Maddening Hex
        if (trig.theirs && c.controller === ev.controller) return;
        if (/casts? (?:a|an) [^,]*spell from (?:their|your) hand/i.test(trig.raw || '') && card(ev.iid) && card(ev.iid).castFrom !== 'hand') return; // Swindler's Scheme: from their hand only
        if (trig.notSelf && c.iid === ev.iid) return;
        // "your first instant or sorcery spell each turn": the first of that kind, not the first spell overall
        const nthOfKind = () => (ts.castIids || [ev.iid]).filter((i) => card(i) && spellMatches(trig.spell, DB[card(i).def], card(i))).length;
        if (trig.first && (trig.spell ? nthOfKind() !== 1 : ts.spells !== 1)) return;
        if (trig.notFirstSpell && ts.spells < 2) return; // Geralf, the Fleshwright
        if (trig.firstNotHand && (ts.spellsNotHand || 0) !== 1) return;
        if (trig.second && (trig.spell ? nthOfKind() !== 2 : ts.spells !== 2)) return;
        if (trig.nth && ts.spells !== trig.nth) return; // Captain Ripley Vance: your third spell
        if (trig.nthNoncreature && nthOfKind() !== trig.nthNoncreature) return; // The Fantasticar
        if (trig.hasX && !/\{X\}/.test((d.faces[(sc && sc.castFace) || 0] || d.faces[0]).manaCost || d.manaCost || '')) return; // Unbound Flourishing
        if (!spellMatches(trig.spell, d, sc) || !castTail(trig.raw, d, sc, c, ts)) return;
        // "a spell with mana value 4 or greater / 2 or less"
        if (trig.mvMin !== undefined && (d.cmc || 0) < trig.mvMin) return;
        if (trig.mvMax !== undefined && (d.cmc || 0) > trig.mvMax) return;
        if (trig.notOwned && (!sc || sc.owner === ev.controller)) return;
        if (trig.sharesType) {
          const mine_ = (typeLine(c).split('—')[1] || '').trim().split(/\s+/).filter(Boolean);
          if (!sc || !mine_.some((t) => hasSubtype(sc, t))) return;
        }
        if (trig.from) {
          const z = ev.from || (sc && sc.castFrom) || 'hand';
          const want = trig.from.toLowerCase();
          if (want === 'your hand' && z !== 'hand') return;
          if (want === 'your graveyard' && z !== 'graveyard') return;
          if (want === 'exile' && z !== 'exile') return;
          if (want === 'anywhere other than your hand' && z === 'hand') return;
        }
        out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: ev.controller });
      });
      break;
    }
    case 'castSelf': {
      const sc = card(ev.iid);
      if (sc) for (const trig of triggersOf(sc)) if (trig.event === 'castSelf' && !(trig.notFromExile && sc.castFrom === 'exile')) out.push({ src: sc, trig, controller: ev.controller });
      break;
    }
    case 'draw':
      each((c, trig) => trig.event === 'draw' && whoOk(trig.who, c, ev.pid) && !(trig.notFirstInDrawStep && G.s.step === 'draw' && G.s.active === ev.pid && ev.nth === 1) && (!trig.second || ev.nth === 2) && (!trig.nthDraw || ev.nth === trig.nthDraw) && out.push({ src: c, trig, thatPlayer: ev.pid }));
      break;
    case 'discard':
      each((c, trig) => {
        if (trig.event !== 'discard' || !trig.batchOnce || !whoOk(trig.who, c, ev.pid) || !card(ev.iid) || (trig.kind && !matchesFilter({ ...card(ev.iid), zone: 'battlefield' }, trig.kind))) return;
        const key = `discard:${c.iid}:${ev.pid}:${trig.raw}`;
        if (trig.firstDiscard) { if (batchMore(key, ev.iid)) return; if (c.firstDiscTurn === G.s.turn) return; c.firstDiscTurn = G.s.turn; }
        if (!batchMore(key, ev.iid)) out.push(batchHit(key, ev.iid, { src: c, trig, thatPlayer: ev.pid, it: { iid: ev.iid } })); // Magmakin Artillerist: "that much" is how many were discarded
      });
      each((c, trig) => trig.event === 'discard' && !trig.batchOnce && !(trig.notItself && c.iid === ev.iid) && whoOk(trig.who, c, ev.pid) && (!trig.kind || (card(ev.iid) && matchesFilter({ ...card(ev.iid), zone: 'battlefield' }, trig.kind.replace(/^non(\w)/, 'non$1')))) && out.push({ src: c, trig, thatPlayer: ev.pid, it: { iid: ev.iid } }));
      break;
    case 'cycle': {
      const sc = card(ev.iid);
      if (sc) for (const trig of triggersOf(sc)) if (trig.event === 'cycle' && trig.self) out.push({ src: sc, trig, controller: ev.pid, x: ev.x });
      each((c, trig) => trig.event === 'cycle' && !trig.self && (trig.anyPlayer || (trig.oppOnly ? c.controller !== ev.pid : c.controller === ev.pid)) && out.push({ src: c, trig, thatPlayer: ev.pid }));
      break;
    }
    case 'mill': {
      each((c, trig) => {
        if (trig.event !== 'mill' || (!trig.anyPlayer && c.controller !== ev.pid) || (ev.notMill && !trig.fromLib)) return;
        const ids = (ev.ids || []).filter((i) => card(i) && card(i).zone === 'graveyard' && (!trig.kind || (trig.kind === 'land' ? isLand(card(i)) : trig.kind === 'nonland' ? !isLand(card(i)) : trig.kind === 'creature' ? /Creature/.test(DB[card(i).def].typeLine || '') : /Artifact|Creature|Enchantment|Land|Planeswalker|Battle/.test(DB[card(i).def].typeLine || ''))));
        if (trig.perCard) for (const i of ids) out.push({ src: c, trig, them: [i], it: { iid: i }, thatPlayer: ev.pid, amount: 1 }); // Grolnok: one for each card
        else if (ids.length) out.push({ src: c, trig, them: ids, amount: ids.length, x: ids.length, thatPlayer: ev.pid }); // The Wise Mothman: X is how many
      });
      break;
    }
    case 'energyGained':
      each((c, trig) => trig.event === 'energyGained' && c.controller === ev.pid && ev.amount >= (trig.min || 1) && (!trig.yourTurn || ev.yourTurn) && out.push({ src: c, trig, amount: ev.amount }));
      break;
    case 'lifeGained':
    case 'lifeLost':
      each((c, trig) => trig.event === ev.type && whoOk(trig.who, c, ev.pid) && !(trig.byDamage && !ev.byDamage) && out.push({ src: c, trig, thatPlayer: ev.pid, amount: ev.amount }));
      break;
    case 'loyaltyActivated':
      each((c, trig) => {
        if (trig.event !== 'loyaltyActivated' || c.controller !== ev.controller) return;
        // Way of the Mind Sculptor: "if you removed two or more loyalty counters to activate it, …"
        const im = (trig.text || '').match(/^if you removed (\w+) or more loyalty counters to activate it, (.+)$/i);
        if (im) {
          const need = { one: 1, two: 2, three: 3, four: 4, five: 5 }[im[1].toLowerCase()] || +im[1] || 1;
          if (-(ev.cost || 0) < need) return;
          out.push({ src: c, trig: { ...trig, text: im[2] }, it: { iid: ev.iid } });
        } else out.push({ src: c, trig, it: { iid: ev.iid } });
      });
      break;
    case 'counterPut': {
      const tgt = card(ev.iid);
      if (!tgt) break;
      each((c, trig) => {
        if (trig.event !== 'counterPut') return;
        // Captain Marvel: "Whenever you put one or more counters on another creature"
        // Aragorn, Company Leader: "Whenever you put one or more counters on ~" (any kind)
        if (trig.anyKindSelf) {
          if (c.iid === ev.iid && (ev.by || tgt.controller) === c.controller) out.push({ src: c, trig, amount: ev.n, counterKind: ev.kind });
          return;
        }
        if (trig.anyKind) {
          if (!isCreature(tgt) || (trig.other && tgt.iid === c.iid) || (ev.by || tgt.controller) !== c.controller || ev.kind === 'loyalty') return;
          if (/ you don't control$/.test(trig.kindF || '')) { if (tgt.controller === c.controller || !kindOk(tgt, trig.kindF.replace(/ you don't control$/, ''))) return; } // Generous Patron
          else if (trig.kindF && !(tgt.controller === c.controller && kindOk(tgt, trig.kindF))) return;
          if (trig.counterKindOnly && trig.counterKindOnly !== ev.kind) return;
          out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: tgt.controller, amount: ev.n, counterKind: ev.kind });
          return;
        }
        if (ev.kind !== '+1/+1' && ev.kind !== 'loyalty' && ev.kind !== '-1/-1' && !(trig.nth && trig.kind === ev.kind)) return;
        if ((trig.kind || '+1/+1') !== ev.kind) return;
        if (trig.nth) {
          const now = (tgt.counters || {})[ev.kind] || 0;
          if (c.iid !== ev.iid || !(now >= trig.nth && now - ev.n < trig.nth)) return;
          out.push({ src: c, trig });
          return;
        }
        if (trig.anyCreature) {
          if (!isCreature(tgt)) return;
          if (trig.mine && tgt.controller !== c.controller) return;
          if (trig.theirs && tgt.controller === c.controller) return;
          if (trig.byMe && (ev.by ? ev.by !== c.controller : tgt.controller === c.controller)) return;
          const times = trig.perCounter ? ev.n : 1;
          for (let k = 0; k < times; k++) out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: tgt.controller, amount: ev.n });
          return;
        }
        if (ev.kind === 'loyalty' && (c.controller !== tgt.controller || !isType(tgt, 'Planeswalker'))) return;
        if (ev.kind === 'loyalty') return void out.push({ src: c, trig, it: { iid: ev.iid }, amount: ev.n });
        if (trig.self && c.iid === ev.iid) {
          if (!(trig.byMe && ev.by && ev.by !== c.controller)) out.push({ src: c, trig, amount: ev.n });
        } else if (trig.anyOfMine && c.controller === tgt.controller && isCreature(tgt)) out.push({ src: c, trig, it: { iid: ev.iid }, amount: ev.n });
      });
      break;
    }
    case 'sacrificed':
      each((c, trig) => {
        if (trig.event !== 'sacrificed') return;
        const who = trig.who || 'you';
        if (who === 'you' && c.controller !== ev.controller) return;
        if (who === 'an opponent' && c.controller === ev.controller) return;
        if (trig.other && c.iid === ev.iid) return;
        if (trig.nontoken && ev.token) return;
        if (trig.yourTurn && G.s.active !== c.controller) return;
        if (!sacKindOk(trig.kind, ev)) return;
        out.push({ src: c, trig, it: { iid: ev.iid }, thatPlayer: ev.controller });
      });
      break;
    case 'tokensCreated':
      each((c, trig) => trig.event === 'tokensCreated' && c.controller === ev.pid && (!trig.creatureTokens || (ev.ids || []).some((i) => card(i) && isCreature(card(i)))) && out.push({ src: c, trig }));
      break;
    case 'scry':
    case 'surveil':
    case 'ringTempts':
      // Elvish Mariner: "where X is the number of cards looked at while scrying this way"
      each((c, trig) => trig.event === ev.type && c.controller === ev.pid && out.push({ src: c, trig, ...(ev.n !== undefined ? { x: ev.n, amount: ev.n } : {}) }));
      break;
    case 'votingDone':
      each((c, trig) => trig.event === 'votingDone' && out.push({ src: c, trig }));
      break;
    // Custodi Lich: "Whenever you become the monarch"
    case 'becameMonarch':
      each((c, trig) => trig.event === 'becameMonarch' && (trig.theirs ? c.controller !== ev.pid : c.controller === ev.pid) && out.push({ src: c, trig, thatPlayer: ev.pid }));
      break;
    // Dark Depths, Darksteel Reactor: a state trigger noticed by settle()
    case 'stateCounters': {
      const sc = card(ev.iid);
      if (sc && sc.zone === 'battlefield') for (const trig of triggersOf(sc)) if ((trig.event === 'stateCounters' || trig.event === 'stateCond') && trig.raw === ev.raw) out.push({ src: sc, trig });
      break;
    }
    case 'giftGiven':
      each((c, trig) => trig.event === 'giftGiven' && c.controller === ev.pid && out.push({ src: c, trig }));
      break;
    case 'leftGraveyard':
      each((c, trig) => trig.event === 'leftGraveyard' && (!trig.myTurn || G.s.active === c.controller) && (!trig.oncePerTurn || c.onceTurn !== G.s.turn) && c.controller === ev.owner && (!trig.kind || (ev.defs || [ev.def]).some((df) => df && DB[df] && (trig.kind === 'nonland' ? !/\bLand\b/.test(DB[df].typeLine || '') : trig.kind === 'permanent' ? /Artifact|Creature|Enchantment|Land|Planeswalker|Battle/.test(DB[df].typeLine || '') : new RegExp(trig.kind.split(' ')[0], 'i').test(DB[df].typeLine || '')))) && (trig.oncePerTurn ? (c.onceTurn = G.s.turn) : 0, out.push({ src: c, trig, amount: ev.n })));
      break;
    case 'explored':
    case 'connived':
    case 'tapped':
    case 'monstrous':
    case 'exploited':
    case 'transformed':
    case 'mutates':
      // it turned over again before this was looked at: its own trigger is the one on the face it transformed into then
      if (ev.type === 'transformed' && ev.face !== undefined && card(ev.iid) && (card(ev.iid).face || 0) !== ev.face) {
        const c = card(ev.iid);
        if (c.zone === 'battlefield' && !c.phasedOut) for (const trig of triggersOf({ ...c, face: ev.face })) if (trig.event === 'transformed' && trig.self) out.push({ src: c, trig, it: { iid: c.iid } });
        each((x, trig) => trig.event === 'transformed' && !trig.self && x.controller === ev.controller && out.push({ src: x, trig, it: { iid: ev.iid } }));
        break;
      }
      each((c, trig) => trig.event === ev.type && (trig.self ? c.iid === ev.iid : c.controller === ev.controller) && (!trig.exploreKind || (trig.exploreKind === 'land') === !!ev.land) && out.push({ src: c, trig, it: { iid: ev.iid } }));
      break;
    case 'untapped':
      each((c, trig) => {
        if (trig.event !== 'untapped') return;
        for (const i of ev.ids || []) { const x = card(i); if (x && x.zone === 'battlefield') out.push({ src: c, trig, it: { iid: i }, thatPlayer: x.controller }); }
      });
      break;
    case 'classLevel': {
      const c = card(ev.iid);
      if (c) for (const trig of triggersOf(c)) if (trig.event === 'classLevel' && trig.level === ev.level) out.push({ src: c, trig });
      break;
    }
    case 'chapter': {
      const c = card(ev.iid);
      if (c) for (const trig of triggersOf(c)) if (trig.event === 'chapter' && trig.chapters.includes(ev.chapter)) out.push({ src: c, trig });
      break;
    }
  }
  // Firebender Ascension: an attacking creature's own triggered ability triggering puts a quest counter on it; at four, copy that ability
  if (ev.type === 'attacks') {
    const own = out.filter((h) => h.src && h.src.iid === ev.iid && h.trig && !h.trig.ascensionCopy && !h.trig.ascension);
    const atk = card(ev.iid);
    const asc = atk ? cardsIn(atk.controller, 'battlefield').filter((x) => /attacking causes a triggered ability of that creature to trigger/i.test(oracle(x))) : [];
    for (const a of asc) for (const h of own) out.push({ src: a, thatPlayer: h.thatPlayer, trig: { event: 'attacks', ascension: true, raw: 'Whenever a creature you control attacking causes a triggered ability of that creature to trigger, put a quest counter on ~.', fn: async () => {
      const live = card(a.iid);
      if (!live || live.zone !== 'battlefield') return [];
      addCounters(live, 'quest', 1);
      const k = (live.counters || {}).quest || 0;
      const out_ = [`quest counter (${k})`];
      if (k >= 4 && card(h.src.iid)) {
        const yes = isAI(live.controller) ? true : await T.confirm(cardName(live), `Copy ${cardName(h.src)}'s triggered ability?`);
        if (yes) {
          await resolveTrigger({ ...h, trig: { ...h.trig, ascensionCopy: true } }, live.controller, ev);
          out_.push(`copies ${nameTag(h.src)}'s ability`);
        }
      }
      return out_;
    } } });
  }
  // The Ring's abilities on your Ring-bearer (level 2: loot on attack, 3: blockers are sacrificed, 4: opponents lose 3)
  {
    const rb = (ev.type === 'attacks' || ev.type === 'blocked' || ev.type === 'combatDamagePlayer') && card(ev.iid);
    const lvl = rb ? ringLevel(rb) : 0;
    if (ev.type === 'attacks' && lvl >= 2) out.push({ src: rb, trig: { event: 'attacks', text: 'Draw a card, then discard a card.', raw: 'The Ring (Ring-bearer attacks)' }, thatPlayer: ev.defender });
    if (ev.type === 'blocked' && lvl >= 3 && (ev.blockers || []).length)
      out.push({ src: rb, trig: { event: 'blocked', raw: 'The Ring (Ring-bearer blocked)', fn: async () => {
        const bs = (ev.blockers || []).map(card).filter((b) => b && b.zone === 'battlefield');
        for (const b of bs) b.endOfCombat = 'sacrifice';
        return bs.length ? [`${bs.map(nameTag).join(', ')} will be sacrificed at end of combat (the Ring)`] : [];
      } } });
    if (ev.type === 'combatDamagePlayer' && lvl >= 4 && ev.player !== rb.controller) out.push({ src: rb, trig: { event: 'combatDamagePlayer', text: 'Each opponent loses 3 life.', raw: 'The Ring (Ring-bearer deals combat damage)' }, thatPlayer: ev.player });
  }
  return out;
}

// ------------------------------------------------------------ special events
async function specialEvent(ev) {
  const ch = T.choosers;
  // Words of Worship and co.: what happens instead of the draw
  if (ev.type === 'runText' && ev.shieldTo) { const e0 = { me: ev.pid, choosers: ch, did: [], src: card(ev.iid) || null, unknown: [] }; const t = ev.shieldTo; if (t.iid && card(t.iid)) damagePermanent(e0, e0.src, card(t.iid), ev.n); else if (t.player) damagePlayer(e0, e0.src, t.player, ev.n); if (e0.did.length) log(ev.pid, `Redirected damage: ${e0.did.join('; ')}.`); return true; }
  if (ev.type === 'runText') {
    const src = card(ev.iid) || { iid: null, controller: ev.pid, def: null };
    const did = await resolveEffects(ev.text, src, { me: ev.pid, choosers: ch, castFree: T.castFree, forced: true });
    log(ev.pid, `${src.def ? nameTag(src) : 'Effect'}${ev.why ? ` (${ev.why})` : ' (instead of a draw)'}: ${did.join('; ') || 'nothing happens'}.`);
    return true;
  }
  // draws replaced by Chains of Mephistopheles / Underrealm Lich
  if (ev.type === 'replacedDraw') {
    const pid = ev.pid;
    const src = card(ev.by);
    const c_ = ch[pid] || ch.ai;
    if (ev.kind === 'chains') {
      const hand = cardsIn(pid, 'hand');
      if (hand.length) {
        const [d] = await c_.pickCards({ forced: true, prompt: `${src ? cardName(src) : 'Chains of Mephistopheles'}: discard a card instead of drawing (then draw a card)`, cards: hand.map((x) => x.iid), min: 1, max: 1, purpose: 'discard', src, aiScore: (x) => (isLand(x) ? 5 : -(DB[x.def].cmc || 0)) });
        if (d) {
          log(pid, `${src ? nameTag(src) : 'Chains'}: ${pid === 'p' ? 'you discard' : 'the AI discards'} ${nameTag(card(d))} instead of drawing, then draw${pid === 'p' ? '' : 's'} a card.`);
          discardCard(d);
          drawCards(pid, 1, true, { noRepl: true });
        }
      } else {
        const ids = libTop(pid, 1);
        ids.forEach((i) => move(i, 'graveyard'));
        log(pid, `${src ? nameTag(src) : 'Chains'}: ${pid === 'p' ? 'you have' : 'the AI has'} no card to discard, so ${pid === 'p' ? 'you mill' : 'it mills'} ${ids.map((i) => nameTag(card(i))).join(', ') || 'nothing'} instead of drawing.`);
      }
    } else if (ev.kind === 'leng') {
      const x = card(ev.iid);
      if (x && x.zone === 'graveyard' && (await c_.confirm('Library', `Put ${cardName(x)} on top of your library instead of into your graveyard?`, { aiPick: () => !isLand(x) }))) { move(ev.iid, 'library'); log(pid, `${pid === 'p' ? 'You put' : `${seatName(pid)} puts`} the discarded card on top of ${pid === 'p' ? 'your' : 'their'} library.`); }
    } else if (ev.kind === 'zur') {
      // the card is revealed; another player may pay 2 life to put it into the graveyard
      const [i] = libTop(pid, 1);
      if (!i) { drawCards(pid, 1, true, { noRepl: true }); return true; }
      const x = card(i);
      log(pid, `${src ? nameTag(src) : "Zur's Weirding"}: ${pid === 'p' ? 'you reveal' : `${seatName(pid)} reveals`} ${nameTag(x)}.`);
      let by = null;
      for (const o of opponents(pid)) if (G.s.players[o].life > 2 && (await (ch[o] || ch.ai).confirm(cardName(x), `Pay 2 life to put ${cardName(x)} into ${pid === 'p' ? 'your' : `${seatName(pid)}'s`} graveyard instead of their hand?`, { aiPick: () => G.s.players[o].life > 12 && !isLand(x) && (DB[x.def].cmc || 0) >= 3 }))) { by = o; break; }
      if (by) { payLife(by, 2); move(i, 'graveyard'); log(by, `${by === 'p' ? 'You pay' : `${seatName(by)} pays`} 2 life: ${nameTag(x)} is put into the graveyard.`); } else drawCards(pid, 1, true, { noRepl: true });
    } else if (ev.kind === 'crypt') {
      const [i] = libTop(pid, 1);
      drawCards(pid, 1, true, { noRepl: true });
      const x = i && card(i);
      if (x && x.zone === 'hand') {
        log(pid, `${src ? nameTag(src) : "Breathstealer's Crypt"}: ${pid === 'p' ? 'you draw and reveal' : `${seatName(pid)} draws and reveals`} ${nameTag(x)}.`);
        if (/\bCreature\b/.test(DB[x.def].faces[0].typeLine || '')) {
          if (G.s.players[pid].life >= 3 && (await c_.confirm(cardName(x), `Pay 3 life to keep ${cardName(x)}?`, { aiPick: () => G.s.players[pid].life > 10 }))) payLife(pid, 3);
          else discardCard(i);
        }
      }
    } else if (ev.kind === 'sanctuary') {
      if (await c_.confirm(src ? cardName(src) : 'Island Sanctuary', 'Skip this draw? Until your next turn, only creatures with flying or islandwalk can attack you.', { aiPick: () => cardsIn(pid, 'hand').length >= 3 && opponents(pid).some((o) => cardsIn(o, 'battlefield').filter((x) => isCreature(x) && !hasKw(x, 'flying')).length > 1) })) {
        G.s.sanctuary = { ...(G.s.sanctuary || {}), [pid]: G.s.turn };
        log(pid, `${src ? nameTag(src) : 'Island Sanctuary'}: ${pid === 'p' ? 'you skip your draw' : `${seatName(pid)} skips the draw`}; only creatures with flying or islandwalk can attack ${pid === 'p' ? 'you' : 'them'} until ${pid === 'p' ? 'your' : 'their'} next turn.`);
      } else drawCards(pid, 1, true, { noRepl: true });
    } else if (ev.kind === 'lich') {
      const ids = libTop(pid, 3);
      if (ids.length) {
        const [keep] = await c_.pickCards({ forced: true, prompt: `${src ? cardName(src) : 'Underrealm Lich'}: put one into your hand (the rest go to your graveyard)`, cards: ids, min: 1, max: 1, purpose: 'keep', src, aiScore: (x) => (isLand(x) ? 2 : DB[x.def].cmc || 0) });
        const k = keep || ids[0];
        move(k, 'hand');
        ids.filter((i) => i !== k).forEach((i) => move(i, 'graveyard'));
        log(pid, `${src ? nameTag(src) : 'Underrealm Lich'}: ${pid === 'p' ? 'you keep' : 'the AI keeps'} ${pid === 'p' ? nameTag(card(k)) : 'a card'} and put${pid === 'p' ? '' : 's'} ${ids.length - 1} into the graveyard instead of drawing.`);
      }
    }
    return true;
  }
  // Love on the Battlefield: those creatures get a +1/+1 counter when they deal combat damage to a player this combat
  if (ev.type === 'combatDamagePlayer' && card(ev.iid) && card(ev.iid).loveTurn === G.s.turn) {
    addCounters(card(ev.iid), '+1/+1', 1);
    log(card(ev.iid).controller, `${nameTag(card(ev.iid))} gets a +1/+1 counter (Love on the Battlefield).`);
  }
  // Jocasta: "Whenever you attack with your commander, if this card is in your graveyard, you may return it to the battlefield tapped and attacking."
  if (ev.type === 'attacks' && card(ev.iid) && card(ev.iid).isCommander && card(ev.iid).owner === ev.controller && G.s.combat) {
    for (const x of cardsIn(ev.controller, 'graveyard')) {
      if (!/Whenever you attack with your commander, if (?:this card|~|[^,]+) is in your graveyard, you may return it to the battlefield tapped and attacking/i.test(oracle({ ...x, zone: 'battlefield' }))) continue;
      if (G.s.combat.jocasta === G.s.turn + ':' + x.iid) continue;
      G.s.combat.jocasta = G.s.turn + ':' + x.iid;
      const yes = isAI(ev.controller) ? true : await T.confirm(cardName(x), `Return ${cardName(x)} from your graveyard to the battlefield tapped and attacking?`);
      if (!yes) continue;
      toBattlefield(x.iid, ev.controller);
      const y = card(x.iid);
      if (!y) continue;
      tapPerm(y);
      y.attacking = true;
      G.s.combat.attackers.push(y.iid);
      if (G.s.combat.targets) G.s.combat.targets[y.iid] = G.s.combat.targets[ev.iid] || ev.defender;
      log(ev.controller, `${nameTag(y)} returns from the graveyard tapped and attacking.`);
    }
  }
  // Heroic Sacrifice: when the chosen creature dies this turn, move its counters and draw a card
  if (ev.type === 'dies' && G.s.redirect && G.s.redirect.onDie && G.s.redirect.iid === ev.iid && G.s.redirect.turn === G.s.turn) {
    const pid = G.s.redirect.pid;
    G.s.redirect = null;
    const cs = Object.entries(ev.counters || {}).filter(([, k]) => k > 0);
    const pool = cardsIn(pid, 'battlefield').filter(isCreature);
    if (cs.length && pool.length) {
      const [to] = await ch[pid].pickCards({ prompt: 'Put its counters on up to one target creature you control', cards: pool.map((c) => c.iid), min: 0, max: 1, purpose: 'counters', aiScore: (c) => cardValue(c) });
      if (to && card(to)) {
        for (const [k, n] of cs) addCounters(card(to), k, n);
        log(pid, `${nameTag(card(to))} gets ${cs.map(([k, n]) => `${n} ${k}`).join(', ')} counter(s).`);
      }
    }
    await resolveEffects('Draw a card.', { def: ev.def, face: ev.face, controller: pid, zone: 'graveyard' }, { me: pid, choosers: ch, forced: true });
  }
  // Jace, Reality Sculptor / Architect of Thought: attackers get −N/−0 until end of turn
  if (ev.type === 'attacks' && G.s.attackShrink && G.s.attackShrink.length) {
    const a = card(ev.iid);
    for (const sh of G.s.attackShrink) {
      if (!a || sh.until <= G.s.turn || sh.owner === ev.controller) continue;
      const tgt = ev.target || ev.defender;
      if (sh.onlyAtMe && !(tgt === sh.owner || (card(tgt) && card(tgt).controller === sh.owner))) continue;
      a.eot = { p: (a.eot ? a.eot.p : 0) - sh.n, t: a.eot ? a.eot.t : 0 };
      log(sh.owner, `${nameTag(a)} gets −${sh.n}/−0 as it attacks.`);
    }
  }
  if (ev.type === 'enterCounterChoice') {
    const c = card(ev.iid);
    if (!c || c.zone !== 'battlefield') return true;
    let left = ev.kinds.slice();
    const RANK = ['flying', 'double strike', 'hexproof', 'indestructible', 'deathtouch', 'lifelink', 'trample', 'menace', '+1/+1', 'first strike', 'vigilance', 'reach'];
    for (let i = 0; i < ev.n && left.length; i++) {
      let k = left.slice().sort((a, b) => (RANK.indexOf(a) + 99) % 99 - (RANK.indexOf(b) + 99) % 99)[0];
      if (!isAI(ev.controller) && left.length > 1) { const x = await T.choose({ prompt: `${cardName(c)} enters with which counter?`, options: left.map((label) => ({ label })), aiPick: () => 0 }); k = left[x] || left[0]; }
      addCounters(c, k, 1);
      left = left.filter((x) => x !== k);
      log(ev.controller, `${nameTag(c)} enters with ${/^[aeiou]/.test(k) ? 'an' : 'a'} ${k} counter.`);
    }
    T.render();
    return true;
  }
  if (ev.type === 'payToUntap') {
    const c = card(ev.iid);
    if (!c || c.zone !== 'battlefield' || !c.tapped) return true;
    const pl = G.s.players[ev.controller];
    let pay;
    if (isAI(ev.controller)) {
      // pay when it's the AI's own turn and it can afford the life (it wants to use the mana now)
      pay = isAI(G.s.active) && pl.life > 10 + ev.life && G.s.turn > 2;
    } else pay = await T.confirm(cardName(c), `Pay ${ev.life} life so ${cardName(c)} enters untapped?`);
    if (pay) {
      pl.life -= ev.life;
      G.s.ts[ev.controller].lifeLost += ev.life;
      c.tapped = false;
      log(ev.controller, `${ev.controller === 'p' ? 'You pay' : 'The AI pays'} ${ev.life} life; ${nameTag(c)} enters untapped.`);
    } else log(ev.controller, `${nameTag(c)} enters tapped.`);
    T.render();
    return true;
  }
  if (ev.type === 'legendRule') {
    await legendChoice(ev);
    return true;
  }
  if (ev.type === 'upkeep' && G.s.initiative === ev.active) {
    await venture(ev.active, { me: ev.active, choosers: ch, render: T.render }, { undercity: true });
    T.render();
  }
  if (ev.type === 'takeInitiative') {
    if (G.s.initiative !== ev.pid) await takeInitiative(ev.pid, { me: ev.pid, choosers: ch, render: T.render });
    return true;
  }
  if (ev.type === 'germ') {
    const eq = card(ev.iid);
    if (!eq) return true;
    const o = oracle(eq);
    let tok;
    if (/Living weapon/i.test(o)) [tok] = createToken(genericTokenDef(0, 0, 'Phyrexian Germ', ['B']), ev.controller, 1);
    else if (/For Mirrodin!/i.test(o)) [tok] = createToken(genericTokenDef(2, 2, 'Rebel', ['R']), ev.controller, 1);
    else if (/Job select/i.test(o)) [tok] = createToken(genericTokenDef(1, 1, 'Hero', [], {}), ev.controller, 1);
    if (tok) {
      attachTo(eq, card(tok));
      log(ev.controller, `${nameTag(eq)} enters attached to a new ${nameTag(card(tok))}.`);
    }
    return true;
  }
  if (ev.type === 'madness') {
    const c = card(ev.iid);
    if (!c || c.zone !== 'exile') return true;
    let cost = (oracle(c).match(/Madness ((?:\{[^}]+\})+)/) || [])[1];
    const mo = !cost && oracle(c).match(/Madness—(?:((?:\{[^}]+\})+), )?(?:Pay (\d+) life|Pay six \{C\})/); // Shadowgrange Archfiend, Emrakul, the World Anew
    if (mo && (!mo[2] || (G.s.players[ev.pid].life > +mo[2] + (isAI(ev.pid) ? 12 : 0)))) cost = mo[1] || '{C}{C}{C}{C}{C}{C}';
    const yes = cost && T.castFree ? await (isAI(ev.pid) ? Promise.resolve(true) : T.confirm(cardName(c), `Madness: cast ${cardName(c)} for ${cost}${mo && mo[2] ? ` and ${mo[2]} life` : ''}?`)) : false;
    if (yes && (await T.castFree(ev.pid, ev.iid, { cost, mode: 'madness', ...(mo && mo[2] ? { payLife: +mo[2] } : {}) }))) return true;
    if (card(ev.iid) && card(ev.iid).zone === 'exile') move(ev.iid, 'graveyard');
    return true;
  }
  if (ev.type === 'draw' && ev.nth === 1 && card(ev.iid) && T.castFree) {
    const c = card(ev.iid);
    let mc = (oracle(c).match(/Miracle ((?:\{[^}]+\})+)/) || [])[1];
    // Molecule Man: "Nonland cards in your hand have miracle {0}."
    if (!mc && !isLand(c)) {
      const giver = cardsIn(ev.pid, 'battlefield').find((x) => !x.phasedOut && /Nonland cards in your hand have miracle ((?:\{[^}]+\})+)/i.test(oracle(x)));
      if (giver) mc = oracle(giver).match(/Nonland cards in your hand have miracle ((?:\{[^}]+\})+)/i)[1];
    }
    if (mc && c.zone === 'hand') {
      const yes = isAI(ev.pid) ? true : await T.confirm(cardName(c), `Miracle: cast ${cardName(c)} for ${mc}?`);
      if (yes) await T.castFree(ev.pid, ev.iid, { cost: mc, mode: 'miracle' });
    }
  }
  if (ev.type === 'mainPhase') {
    // sagas get a lore counter; rad counters mill
    for (const c of cardsIn(ev.active, 'battlefield')) if (hasSubtype(c, 'Saga') || (c.counters && c.counters.lore !== undefined && /^[IVX]+(?:, [IVX]+)* — /m.test(face(c).oracle || ''))) loreUp(c);
    const pl = G.s.players[ev.active];
    if (pl.counters.rad > 0) {
      const ids = libTop(ev.active, pl.counters.rad);
      let lost = 0;
      for (const i of ids) {
        const nonland = !isLand(card(i));
        move(i, 'graveyard');
        if (nonland) lost++;
      }
      pl.life -= lost;
      pl.counters.rad -= lost;
      log(ev.active, `Rad counters: ${who(ev.active)} mill ${ids.length}, lose ${lost} life.`);
    }
  }
  if (ev.type === 'enters') {
    const c = card(ev.iid);
    if (c && c.counters && c.counters.lore === 0 && /^[IVX]+(?:, [IVX]+)* — /m.test(face(c).oracle || '')) {
      // read ahead: choose a starting chapter
      let start = 1;
      if (/Read ahead/i.test(oracle(c)) || cardsIn(c.controller, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n|— )Sagas you control have read ahead/.test(oracle(x)))) { // Barbara Wright
        const max = Math.max(...[...face(c).oracle.matchAll(/^([IVX]+)(?:, ([IVX]+))* — /gm)].flatMap((m) => m[0].replace(' — ', '').split(', ').map((r) => ROMAN[r] || 0)));
        start = 1 + (await ch[c.controller].choose({ prompt: `Read ahead: start ${cardName(c)} on which chapter?`, options: Array.from({ length: max }, (_, k) => ({ label: `Chapter ${k + 1}` })), aiPick: () => readAheadPick(c) }));
        c.counters.lore = start - 1;
      }
      loreUp(c);
    }
  }
  return false;
}
const who = (pid) => (seatName(pid));

// a lore counter goes on (draw step, entering): addCounters queues the chapter, so Doubling Season and Sigurd see it too
function loreUp(c) {
  addCounters(c, 'lore', 1, { by: c.controller });
}
// the Saga's final chapter number (0 if it has none)
export function finalChapter(c) {
  return Math.max(...[...(face(c).oracle || '').matchAll(/^((?:[IVX]+)(?:, [IVX]+)*) — /gm)].flatMap((m) => m[1].split(', ').map((r) => ROMAN[r] || 0)), 0);
}

// ------------------------------------------------------------ settling
let running = false;
export const unstick = () => { running = false; };

// A spell cast while a trigger is resolving (Commander Spock casting the card it revealed) is resolved right there, so
// settle() can't run again for it: its own "When you cast this spell" triggers (Starfleet Communicator, cascade-like
// copies) must still go before the spell resolves, so take them out of the queue and resolve them now.
export async function resolveCastSelfNow(iid) {
  if (!running || !T.choosers) return;
  const mine = eventQueue.filter((ev) => ev && ev.type === 'castSelf' && ev.iid === iid);
  if (!mine.length) return;
  for (let i = eventQueue.length - 1; i >= 0; i--) if (mine.includes(eventQueue[i])) eventQueue.splice(i, 1);
  for (const ev of mine) {
    const hits = withReadCache(() => matches(ev));
    for (const h of hits) await resolveTrigger(h, h.controller || h.src.controller, ev);
  }
}
// A dilemma faced while something else is going on: what it triggers resolves before the spell or ability that caused it.
// Only this event is looked at; whatever else is waiting keeps its place.
async function settleOnly(evs) {
  const held = eventQueue.splice(0), was = running, s = G.s, tq = s.trigQueue;
  eventQueue.push(...evs);
  running = false;
  try { await settle(); } finally {
    running = was;
    if (G.s === s) { s.trigQueue = tq; eventQueue.unshift(...held); }
  }
}
export async function dilemmaNow(pid, n) {
  const k = eventQueue.length;
  queueEvent({ type: 'dilemma', pid, n });
  if (T.choosers && eventQueue.length > k) await settleOnly(eventQueue.splice(k));
}
T.dilemmaNow = dilemmaNow;
// a modal spell cast while another effect resolves: its dilemma's triggers still go first
export async function resolveDilemmasNow() {
  if (!running || !T.choosers) return;
  const mine = eventQueue.filter((ev) => ev && ev.type === 'dilemma');
  if (!mine.length) return;
  for (let i = eventQueue.length - 1; i >= 0; i--) if (mine.includes(eventQueue[i])) eventQueue.splice(i, 1);
  await settleOnly(mine);
}
export async function settle() {
  if (running || !T.choosers) return;
  running = true;
  const s0 = G.s;
  try {
    let guard = 0;
    // runaway loops (Scute Swarm copying itself on every landfall…) stop after 400 rounds or 4000 events; a board wipe
    // of a few hundred creatures (dies + leaves + … for each) still resolves in one go
    const MAX_EVENTS = 4000;
    let processed = 0;
    stateTriggerCheck();
    // when the queue runs dry, check state-based actions: creatures that die from them trigger in this same pass
    const more = () => eventQueue.length > 0 || (G.s === s0 && (stateBased(), eventQueue.length > 0));
    while (guard++ < 400 && processed < MAX_EVENTS && more()) {
      // everything that happened at once triggers together: collect the whole batch, then put it on the stack
      // (active player's first, so the other player's resolve first), letting you order your own
      const batch = eventQueue.splice(0, Math.min(eventQueue.length, MAX_EVENTS - processed));
      G.s.evBatch = (G.s.evBatch || 0) + 1; // "one or more" triggers fire once per batch of simultaneous events (fourteen Treasures from Smaug: one trigger)
      processed += batch.length;
      const pending = [];
      const after = [];
      const oneOrMore = new Map();
      for (const ev of batch) {
      if (!ev) continue;
      if (G.s !== s0) break;
      if (ev.type === 'landfall' && ev.iid && card(ev.iid) && card(ev.iid).zone !== 'battlefield' && card(ev.iid).notEnteredTurn === G.s.turn) continue; // Lotus Vale wasn't paid for
      if (await specialEvent(ev)) continue;
      // a clone put onto the battlefield by an effect (Ureni, reanimation, Sneak Attack): it chooses what to copy as it enters,
      // before its enters triggers are looked at (Deceptive Frostkite, Clone, Spark Double)
      if (ev.type === 'enters') {
        const ec = card(ev.iid);
        if (ec) delete ec.clonePending;
        if (ec && ec.asPending) { delete ec.asPending; if (ec.zone === 'battlefield') await runAsEnters(ec, T, { chooseCreatureType, attach: attachTo }); if (ec.notEntered) { delete ec.notEntered; continue; } }
        if (ec && ec.zone === 'battlefield' && !ec.copyDone && !ec.origDef && /You may have [^.\n]+ enter(?: the battlefield)?(?: tapped)? as a copy of/i.test(DB[ec.def].faces[ec.face || 0].oracle || DB[ec.def].faces[0].oracle || '')) {
          ec.copyDone = true;
          const { enterAsCopy } = await import('./effects.js');
          const model = await enterAsCopy(ec.controller, ec, T.choosers);
          if (model && card(ev.iid)) {
            const cc = card(ev.iid);
            if (cc.enterExtra && cc.enterExtra.plus) addCounters(cc, '+1/+1', cc.enterExtra.plus);
            if (cc.enterExtra && cc.enterExtra.loyalty) addCounters(cc, 'loyalty', cc.enterExtra.loyalty);
            log(ec.controller, `${DB[cc.origDef || cc.def].name} enters as a copy of ${nameTag(model)}.`);
          }
        }
      }
      // Electric Seaweed: "until end of turn, whenever another creature dies, ~ deals 1 damage to each non-Wall creature"
      if (ev.type === 'dies') for (const sw of (G.s.seaweed || []).filter((x) => x.turn === G.s.turn && x.iid !== ev.iid)) { const src = card(sw.iid); if (!src || src.zone !== 'battlefield') continue; const { damagePermanent } = await import('./effects.js'); for (const k of seats()) for (const x of cardsIn(k, 'battlefield')) if (isCreature(x) && !hasSubtype(x, 'Wall')) damagePermanent({ me: sw.pid, did: [] }, src, x, 1); log(sw.pid, `${nameTag(src)} deals 1 damage to each non-Wall creature.`); stateBased(); }
      // Infested Thrinax: "until end of turn, whenever a nontoken creature you control dies, create … Saprolings equal to that creature's power"
      if (ev.type === 'dies' && !ev.token) for (const tx of (G.s.thrinax || []).filter((x) => x.turn === G.s.turn && x.pid === ev.controller)) { const k = Math.max(0, ev.power || 0); if (k) { createToken(genericTokenDef(1, 1, 'Saproling', ['G']), tx.pid, k); log(tx.pid, `Infested Thrinax: ${k} Saproling${k === 1 ? '' : 's'}.`); } }
      // Together Forever: "When that creature dies this turn, return that card to its owner's hand."
      if (ev.type === 'dies') { const dr = card(ev.iid); if (dr && dr.zone === 'graveyard' && dr.diesReturnTappedTurn && dr.diesReturnTappedTurn.turn === G.s.turn) { const to = dr.diesReturnTappedTurn.to; delete dr.diesReturnTappedTurn; toBattlefield(dr.iid, to, { tapped: true }); log(to, `${nameTag(dr)} returns to the battlefield tapped (Cryptek).`); } }
      if (ev.type === 'dies') { const dc = card(ev.iid); if (dc && dc.zone === 'graveyard' && dc.diesToHandTurn === G.s.turn) { delete dc.diesToHandTurn; move(dc.iid, 'hand'); log(dc.owner, `${nameTag(dc)} returns to ${dc.owner === 'p' ? 'your' : seatName(dc.owner) + "'s"} hand (Together Forever).`); } }
      // a copy of an Aura that entered without being cast (token copies, clones, Copy Enchantment): it goes on something
      if (ev.type === 'enters') { const ac = card(ev.iid); if (ac && ac.zone === 'battlefield' && !ac.attachedTo && !ac.enchantedPlayer && hasSubtype(ac, 'Aura') && !isCreature(ac)) { try { const { attachLooseAuras } = await import('./effects.js'); const d = await attachLooseAuras([ac.iid], ac.controller, T.choosers); if (d.length) log(ac.controller, d.join('; ') + '.'); } catch (e) { if (!(e instanceof Cancelled)) console.error(e); } } }
      let hits = withReadCache(() => { const all = matches(ev); return ['enters', 'dies', 'landfall'].includes(ev.type) ? all.filter((h) => (h.trig && h.trig.asEnters) || !triggerHushed(ev, h)) : all; }); // finding who triggers only reads the board (Torpor Orb, Hushbringer)
      // "When you next …": a one-shot delayed trigger is used up by the first event that triggers it
      for (const h of hits) if (h.src && h.src.tempOnce && G.s.players[h.src.tempPid]) G.s.players[h.src.tempPid].tempTrig = (G.s.players[h.src.tempPid].tempTrig || []).filter((t) => t.id !== h.src.tempId);
      // Aboleth Spawn: "Whenever a creature entering under an opponent's control causes a triggered ability of that creature to trigger, you may copy that ability."
      if (ev.type === 'enters' && hits.length) {
        const ec = card(ev.iid);
        if (ec && isCreature(ec)) {
          const own = hits.filter((h) => h.src && h.src.iid === ev.iid && !h.abolethCopy);
          if (own.length) {
            for (const ab of seats().flatMap((pid) => cardsIn(pid, 'battlefield')).filter((x) => !x.phasedOut && /Whenever a creature entering under an opponent's control causes a triggered ability of that creature to trigger, you may copy that ability/i.test(oracle(x)))) {
              const ctl = ab.controller;
              if (!opponents(ctl).includes(ec.controller)) continue;
              for (const h of own) {
                const yes = isAI(ctl) || (T.choosers[ctl] && (await T.choosers[ctl].confirm(cardName(ab), `Copy ${cardName(ec)}'s triggered ability?`, {})));
                if (yes) hits.push({ ...h, controller: ctl, abolethCopy: true });
              }
            }
          }
        }
      }
      // Lwaxana Troi: the chosen creature's triggers happen twice while she stays tapped
      if (hits.length) hits = hits.concat(hits.filter((h) => { const iid = h.src && h.src.iid; return iid && seats().flatMap((p) => cardsIn(p, 'battlefield')).some((x) => x.doublesTriggersOf === iid && (x.tapped || (delete x.doublesTriggersOf, false))); }));
      // Panharmonicon, Isshin, Teysa Karlov, Roaming Throne, Harmonic Prodigy …: "that ability triggers an additional time" (twice.js)
      if (hits.length) hits = withReadCache(() => hits.flatMap((h) => { const n = extraTriggers(h, ev); return n ? Array.from({ length: n + 1 }, () => h) : [h]; }));
      for (const hit0 of hits) {
        let hit = hit0, hitEv = ev;
        // "Whenever one or more creatures die / land cards are put into your graveyard": once for everything that went at the same time
        if ((ev.type === 'dies' || ev.type === 'toGraveyard') && hit.trig && /^(?:[^,.]{2,30} — )?Whenever one or more\b/i.test(hit.trig.raw || '')) {
          const key = `${hit.src && hit.src.iid}|${hit.controller || ''}|${hit.trig.raw}`, first = oneOrMore.get(key);
          if (first && first.ev !== ev) {
            for (const q of first.all) { q.hit.amount = (q.hit.amount || 1) + 1; q.ev.iids.push(ev.iid); }
            continue;
          }
          const at = first || { ev, all: [] };
          oneOrMore.set(key, at);
          at.all.push({ hit: (hit = { ...hit, amount: 1 }), ev: (hitEv = { ...ev, iids: [ev.iid] }) });
        }
        // "This ability triggers only once each turn" / "for the first time each turn": once it has triggered,
        // it doesn't trigger again this turn (so it never shows up on the stack)
        if (onceDone(hit)) continue;
        if (interveningIfFails(hit, ev)) continue;
        if (hit.trig && hit.trig.oncePerTurn && !hit.trig.doOnce) markOnce(hit);
        if (hit.src && hit.src.iid && card(hit.src.iid)) hit.flips = card(hit.src.iid).flips || 0;
        pending.push({ hit, ev: hitEv });
      }
      if (ev.type === 'chapter') after.push(ev);
      }
      if (G.s !== s0) break;
      // the order they resolve in
      const act = G.s.active;
      // "As ~ enters, choose …" isn't really a trigger: it happens first (Gathering Stone's type before its ETB look)
      const asEnters = pending.filter((x) => x.hit.trig && x.hit.trig.asEnters);
      const rest = pending.filter((x) => !(x.hit.trig && x.hit.trig.asEnters));
      const mine = rest.filter((x) => (x.hit.controller || x.hit.src.controller) === 'p');
      const theirs = rest.filter((x) => (x.hit.controller || x.hit.src.controller) !== 'p');
      const ordered = mine.length > 1 ? await orderTriggers(mine) : mine;
      const queue = [...asEnters, ...(act === 'p' ? [...theirs, ...ordered] : [...ordered, ...theirs])];
      // the stack panel shows what's waiting (last to resolve at the bottom)
      const tText = (h) => String(h.trig.text || h.trig.raw || '').replace(/~/g, cardName(h.src).split(',')[0]);
      G.s.trigQueue = queue.map(({ hit }) => ({ iid: hit.src.iid, def: hit.src.def, face: hit.src.face || 0, name: cardName(hit.src), text: tText(hit), by: hit.controller || hit.src.controller }));
      // Identical token-making triggers resolve together (500 Scute Swarms: one step that makes 500 tokens, not 500 steps)
      const batchKey = (q) => {
        const h = q.hit;
        const txt = String(h.trig.text || h.trig.raw || '');
        if (!/\bcreate\b/i.test(txt) || /\btarget\b|\byou may\b|\bchoose\b|\bsacrifice\b|\bexile\b|\breturn\b|\bdestroy\b|\bdamage\b|\bdraw\b|\bdiscard\b|\bpay\b|\bcounter\b|\bvote\b|\bthat many\b|\bthat much\b|\bx\b|\bunless\b/i.test(txt)) return null;
        return [h.controller || h.src.controller, h.src.def, h.src.face || 0, h.trig.raw, q.ev && q.ev.type, h.text || ''].join('|');
      };
      const passedAnn = new Set();
      for (let qi = 0; qi < queue.length; qi++) {
        const { hit, ev } = queue[qi];
        const controller = hit.controller || hit.src.controller;
        let batch = 1;
        const bk = queue.length > 1 ? batchKey(queue[qi]) : null;
        if (bk) while (qi + batch < queue.length && batchKey(queue[qi + batch]) === bk) batch++;
        if (batch > 1) {
          qi += batch - 1;
          G.s.trigQueue = (G.s.trigQueue || []).slice(batch - 1);
        }
        G.s.trigNow = (G.s.trigQueue || []).shift() || null;
        T.render();
        if (controller === 'p' && !G.settings.arenaMode) {
          log('p', `${nameTag(hit.src)} triggers: <i>${esc(hit.trig.text || hit.trig.raw)}</i>`);
          continue;
        }
        // Strict Proctor: "counter that ability unless its controller pays {2}"
        if (ev && /^(?:enters|landfall|p:enters)$/.test(ev.type || '') && T.payMana) {
          let gone = false;
          for (const sp of seats().flatMap((p) => cardsIn(p, 'battlefield')).filter((x) => !x.phasedOut && !abilitiesGone(x) && /Whenever a permanent entering causes a triggered ability to trigger, counter that ability unless its controller pays \{2\}/i.test(oracle(x)))) {
            if (hit.src.iid === sp.iid) continue;
            const paid = await T.payMana(controller, '{2}', `${cardName(sp)}: pay {2} or ${cardName(hit.src)}'s trigger is countered`);
            if (!paid) { log(controller, `${nameTag(sp)} counters ${nameTag(hit.src)}'s triggered ability.`); gone = true; break; }
          }
          if (gone) continue;
        }
        // your trigger on the stack: the AI may counter it (Stifle)
        if (controller === 'p' && T.aiRespondTrigger && (await T.aiRespondTrigger(hit, tText(hit)))) {
          if (G.s !== s0) return;
          continue;
        }
        // the AI's trigger waits on the stack so you can respond to it (Stifle, an instant…)
        // a run of identical triggers (Blood Artist × 40 deaths) asks once; letting the first resolve lets the rest resolve too
        const annKey = isAI(controller) ? (hit.src.def + '|' + tText(hit)) : null;
        if (annKey && passedAnn.has(annKey)) { /* already offered a response to this one */ } else if (isAI(controller) && T.announceTrigger && (await T.announceTrigger(hit, tText(hit)))) {
          log('p', `You counter ${nameTag(hit.src)}'s triggered ability.`);
          if (G.s !== s0) return;
          continue;
        }
        if (annKey) passedAnn.add(annKey);
        if (G.s !== s0) return;
        // Strionic Resonator, Lithoform Engine: copy this trigger first (the copy resolves before the original)
        const copies = await copyTriggerWith(hit, controller, tText(hit));
        for (let k = 0; k < copies && G.s === s0; k++) {
          try {
            await resolveTrigger(hit, controller, ev);
          } catch (e) {
            if (!(e instanceof Cancelled)) console.error(e);
          }
        }
        if (G.s !== s0) return;
        try {
          G.s.tokenMult = batch;
          G.s.trigBatch = batch;
          await resolveTrigger(hit, controller, ev);
        } catch (e) {
          if (!(e instanceof Cancelled)) console.error(e);
        } finally {
          if (G.s) G.s.tokenMult = G.s.trigBatch = 0;
          // the targets announced for the AI's trigger are used up
          if (isAI(controller) && T.choosers && T.choosers[controller] && T.choosers[controller].plan) T.choosers[controller].plan = null;
        }
        if (T.breathe) await T.breathe();
        if (G.s !== s0) return;
      }
      G.s.trigQueue = [];
      G.s.trigNow = null;
      for (const ev of after) {
      // sagas whose last chapter has resolved are sacrificed
      if (ev.type === 'chapter') {
        const c = card(ev.iid);
        // a Saga (Summon creatures included) with lore counters at or past its final chapter is sacrificed once no chapter of it is still waiting
        const last = c && c.zone === 'battlefield' && hasSubtype(c, 'Saga') ? finalChapter(c) : 0;
        const waiting = c && (G.s.trigQueue || []).some((h) => h.src && h.src.iid === c.iid && h.trig && h.trig.event === 'chapter');
        if (last && (c.counters.lore || 0) >= last && !waiting) {
          log(c.controller, `${nameTag(c)} has finished its chapters and is sacrificed.`);
          sacrifice(c.iid);
        }
      }
      }
    }
    if (G.s === s0) await assignSectors();
  } finally {
    running = false;
    if (G.s === s0) {
      G.s.trigQueue = [];
      G.s.trigNow = null;
      stateBased();
      T.render();
    }
  }
}

// Copying abilities on the stack: Strionic Resonator, Lithoform Engine, Adric, Tawnos, Echo, Weaver of Harmony, Abstruse
// Archaic, The Peregrine Dynamo, Peter Parker's Camera, Gogo, Mister Fantastic, Kirol, Scientist Supreme of A.I.M.
// ("Copy target [activated or] triggered ability you control [from a … source] [twice]") — offered while one of your
// abilities is on the stack; the copy resolves first. The AI copies abilities worth having twice.
const COPY_TOOL = /(?:^|\n)([^\n:]*?): Copy target (activated or )?triggered ability you control(?: from (?:an? )?(another legendary source that's not a commander|artifact source|enchantment source|creature source|colorless source))?( twice| X times)?\.([^\n]*)/i;
function copyWorthIt(text) {
  return /\b(?:draws?|create|destroy|exile|deals?|return|gain control|search|put [^.]* onto the battlefield|counters?|scry|investigate|treasure|untap|copy)\b/i.test(text) && !/\b(?:you lose|sacrifice|discard)\b/i.test(text);
}
function copyToolCost(controller, tool, cost, rest) {
  // can the cost be paid right now? → a plan (mana to pay, things to tap/remove), or null
  if (/\{T\}/.test(cost) && tool.tapped) return null;
  if (/Activate only once each turn/i.test(rest) && tool.copyUsedTurn === G.s.turn) return null;
  if (/Activate only during your turn/i.test(rest) && G.s.active !== controller) return null;
  const plan = { mana: (cost.match(/\{(?!T\})[^}]+\}/g) || []).join('').replace(/\{X\}\{X\}/, '{2}').replace(/\{X\}/g, '{1}'), tap: /\{T\}/.test(cost), life: 0, tapOthers: [], counter: null };
  const tm = cost.match(/Tap (two|three|\d+) untapped creatures you control/i);
  if (tm) {
    const k = { two: 2, three: 3 }[tm[1].toLowerCase()] || +tm[1];
    const pool = cardsIn(controller, 'battlefield').filter((x) => isCreature(x) && !x.tapped && x.iid !== tool.iid).sort((x, y) => cardValue(x) - cardValue(y));
    if (pool.length < k) return null;
    plan.tapOthers = pool.slice(0, k).map((x) => x.iid);
  }
  const lm = cost.match(/Pay (\d+) life/i);
  if (lm) {
    if (G.s.players[controller].life <= +lm[1]) return null;
    plan.life = +lm[1];
  }
  const rm = cost.match(/Remove an? (\w+) counter from/i);
  if (rm) {
    if (!((tool.counters || {})[rm[1].toLowerCase()] > 0)) return null;
    plan.counter = rm[1].toLowerCase();
  }
  return plan;
}
function sourceFits(kind, tool, src) {
  if (!kind) return true;
  if (/artifact/.test(kind)) return isType(src, 'Artifact');
  if (/enchantment/.test(kind)) return isType(src, 'Enchantment');
  if (/creature/.test(kind)) return isCreature(src);
  if (/colorless/.test(kind)) return !((DB[src.def] || {}).colors || []).length;
  if (/legendary/.test(kind)) return src.iid !== tool.iid && /\bLegendary\b/.test(typeLine(src)) && !src.isCommander;
  return true;
}
// How many times to copy this ability (each tool used once, after paying for it). kind: 'triggered' or 'activated'.
export async function copyAbilityWith(src, controller, text, kind) {
  if (!T.payMana) return 0;
  let n = 0;
  for (const tool of cardsIn(controller, 'battlefield')) {
    if (tool.phasedOut || tool.iid === src.iid && /\{T\}/.test(oracle(tool).match(COPY_TOOL)?.[1] || '')) continue;
    const m = oracle(tool).match(COPY_TOOL);
    if (!m || (kind === 'activated' && !m[2])) continue;
    if (!sourceFits((m[3] || '').toLowerCase(), tool, src)) continue;
    const plan = copyToolCost(controller, tool, m[1], m[5] || '');
    if (!plan) continue;
    const times = /twice/i.test(m[4] || '') ? 2 : 1;
    const costLabel = [plan.mana && `pay ${plan.mana}`, plan.tap && 'tap it', plan.life && `pay ${plan.life} life`, plan.tapOthers.length && `tap ${plan.tapOthers.map((i) => cardName(card(i))).join(' and ')}`, plan.counter && `remove a ${plan.counter} counter`].filter(Boolean).join(', ');
    const yes = isAI(controller)
      ? copyWorthIt(text) && (!plan.life || G.s.players[controller].life > 15)
      : await T.confirm(cardName(tool), `${cardName(src)}'s ${kind} ability is on the stack:\n${text}\n\nCopy it${times > 1 ? ' twice' : ''} with ${cardName(tool)}${costLabel ? ` (${costLabel})` : ''}? The copy resolves first.`);
    if (!yes) continue;
    if (plan.mana && !(await T.payMana(controller, plan.mana, cardName(tool)))) continue;
    if (plan.tap) tool.tapped = true;
    for (const i of plan.tapOthers) if (card(i)) card(i).tapped = true;
    if (plan.life) changeLife(controller, -plan.life, false);
    if (plan.counter) tool.counters[plan.counter]--;
    tool.copyUsedTurn = G.s.turn;
    log(controller, `${controller === 'p' ? 'You copy' : 'The AI copies'} ${nameTag(src)}'s ${kind} ability with ${nameTag(tool)}${times > 1 ? ' (twice)' : ''}.`);
    n += times;
  }
  return n;
}
T.copyAbilityWith = copyAbilityWith;
async function copyTriggerWith(hit, controller, text) {
  return copyAbilityWith(hit.src, controller, text, 'triggered');
}

// Several of your triggers at once: you choose the order they resolve in (identical ones needn't be ordered)
async function orderTriggers(list) {
  if (!G.settings.arenaMode || G.settings.orderTriggers === false || !T.choosers || !T.choosers.p || !T.choosers.p.choose) return list;
  const label = (x) => `${cardName(x.hit.src)}: ${String(x.hit.trig.text || x.hit.trig.raw || '').replace(/~/g, cardName(x.hit.src).split(',')[0]).slice(0, 110)}`;
  if (new Set(list.map(label)).size < 2) return list;
  const left = list.slice();
  const out = [];
  while (left.length > 1 && new Set(left.map(label)).size > 1) {
    const k = await T.choosers.p.choose({
      prompt: out.length ? `Which of your triggers resolves next? (${left.length} left)` : `${left.length} of your abilities triggered at the same time. Which resolves first?`,
      options: [...left.map((x) => ({ label: label(x) })), { label: 'Resolve all', detail: 'The rest resolve in the order shown above', cls: 'resolve-all' }],
      aiPick: () => 0,
    });
    if (k === left.length) break; // "Resolve all": keep the listed order
    const i = Math.max(0, Math.min(left.length - 1, typeof k === 'number' ? k : 0));
    out.push(left.splice(i, 1)[0]);
  }
  return [...out, ...left];
}

async function legendChoice(ev) {
  const ids = ev.ids.filter((i) => card(i) && card(i).zone === 'battlefield' && card(i).controller === ev.controller);
  if (ids.length < 2) return;
  const keep = await T.choosers[ev.controller].pickCards({
    forced: true, prompt: `Legend rule: choose the ${ev.name} to keep`, cards: ids, min: 1, max: 1, purpose: 'legend',
    src: card(ids[0]), aiScore: () => 0,
  });
  for (const i of ids) {
    if (keep.includes(i)) continue;
    log(ev.controller, `Legend rule: ${nameTag(card(i))} goes to the graveyard.`);
    move(i, 'graveyard');
  }
  stateBased();
  T.render();
}

const onceKey = (hit) => `${hit.src && hit.src.iid}|${hit.trig.raw}`;
function onceDone(hit) {
  return !!(hit.trig && hit.trig.oncePerTurn && G.s.trigOnce && G.s.trigOnce[onceKey(hit)] === G.s.turn);
}
function markOnce(hit) {
  G.s.trigOnce = G.s.trigOnce || {};
  G.s.trigOnce[onceKey(hit)] = G.s.turn;
}
// While a triggered ability resolves there's nothing to cancel: the player's pickers offer "Choose none", not "Cancel spell"
async function resolveTrigger(hit, controller, ev) {
  T.inTrigger = (T.inTrigger || 0) + 1;
  try {
    return await resolveTriggerRaw(hit, controller, ev);
  } finally {
    T.inTrigger--;
  }
}
// The AI skips a first chapter that would hurt it more than the opponent (The Elder Dragon War: 2 damage to each creature)
function readAheadPick(c) {
  const m = (face(c).oracle || '').match(/^I — [^\n]*?deals (\d+) damage to each creature/m);
  if (!m) return 0;
  const k = +m[1];
  const dies = (pid) => cardsIn(pid, 'battlefield').filter((x) => isCreature(x) && toughness(x) - (x.damage || 0) <= k && !hasKw(x, 'indestructible')).length;
  return dies(c.controller) > opponents(c.controller).reduce((a, o) => a + dies(o), 0) ? 1 : 0;
}
// "you may sacrifice a Zombie. If you do, draw a card": the AI doesn't give up its commander, the card itself or its best creature for that
function badTrade(text, src, pid) {
  const m = text.match(/^sacrifice (?:an?|another) ([a-z][a-z ,]*?)\. If you do, (?:you )?(?:draw a card|scry \d+|gain \d+ life|create an? [^.]*token)\b/i);
  if (!m) return false;
  const pool = cardsIn(pid, 'battlefield').filter((c) => c.iid !== src.iid && !c.isCommander && matchesFilter(c, m[1].toLowerCase()));
  return !pool.some((c) => c.token || cardValue(c) <= 4);
}
async function resolveTriggerRaw(hit, controller, ev) {
  const { src, trig } = hit;
  // a graveyard ability whose card has left the graveyard since it triggered (Endless Ranks of HYDRA already returned)
  if (trig.fromGy && trig.byParts && src.iid && card(src.iid) && card(src.iid).zone === 'battlefield') stateBased(); // the Genju: the Aura follows its land to the graveyard first
  if (trig.fromGy && src.iid && card(src.iid) && card(src.iid).zone !== 'graveyard') return;
  // "Do this only once each turn": the ability still triggers, but does nothing after the first time
  if (trig.oncePerTurn && trig.doOnce) {
    if (onceDone(hit)) return;
    markOnce(hit);
  }
  const ctx = {
    me: controller, choosers: T.choosers, forced: true, thatPlayer: hit.thatPlayer, it: hit.it || null, wasAttacking: hit.wasAttacking, castFree: T.castFree, deadCounters: ev && ev.counters,
    kicked: src.kicked, bargained: src.bargained, x: hit.x !== undefined ? hit.x : (ev && ev.type === 'cast' && /\bX\b/.test(trig.text || '') && !/where X is/i.test(trig.text || '') && card(ev.iid) && card(ev.iid).xPaid) || src.xPaid || 0, // Nev: "put X +1/+1 counters" from the spell's X castMode: src.castMode, castFrom: src.castFrom, event: ev,
    // a spell waiting on the other side of the stack (Transcendent Dragon: "counter target spell")
    stackTarget: controller === 'p' && G.s.stack && !G.s.stack.ability ? G.s.stack.iid : isAI(controller) && G.s.pstack ? G.s.pstack.iid : isAI(controller) && G.s.stack && !G.s.stack.ability && G.s.stack.by !== controller ? G.s.stack.iid : null,
  };
  if (hit.amount !== undefined) {
    ctx.lastAmount = hit.amount;
    ctx.thatMuch = ctx.amount = hit.amount;
    if (ev) ctx.event = ctx.event || ev;
  }
  if (hit.them) ctx.them_ = ctx.trigThem = hit.them;
  if (hit.flips !== undefined) ctx.flipsAt = hit.flips;
  if (hit.leftCounters) ctx.leftCounters = hit.leftCounters; // The Ozolith
  if (hit.counterKind) ctx.counterKind = hit.counterKind;
  if (trig.fn) {
    const did = await trig.fn(ctx, hit, ev);
    if (did && did.length) log(controller, `${nameTag(src)}: ${did.join('; ')}.`);
    stateBased();
    T.render();
    return;
  }
  let text = hit.text || trig.text;
  if (trig.optional) {
    text = text.replace(/^you may /i, '');
    // the AI takes optional triggers unless they cost it something
    const yes = /^choose two\. Each mode must target a different player/i.test(text) ? true /* Shadrix Silverquill: picking the modes asks this */ : isAI(controller) && badTrade(text, src, controller) ? false : isAI(controller) ? /^pay that much life\. if you do, draw that many cards/i.test(text) /* Niv-Mizzet, Ghost Counsel: the effect decides */ || /^sacrifice one of them\. If you do, reveal cards/i.test(text) /* Descendants' Fury */ || /^sacrifice up to (?:one|two|three) [A-Za-z]+\. When you sacrifice/i.test(text) /* Ravenous Rotbelly: the handler decides */ || /^draw cards equal to the number of opponents dealt damage this way/i.test(text) /* Hordewing Skaab: looting */ || /^discard (?:any number of|one or more) land cards\./i.test(text) /* Nantuko Cultivator, Loamcrafter Faun: the handler decides */ || /^remove a counter from a creature or planeswalker you control\. If you do, draw/i.test(text) /* Sanctuary Warden */ || /^sacrifice an artifact, creature, enchantment, land, or planeswalker\. If you do, each opponent/i.test(text) /* Braids */ || (/^pay life equal to its mana value\. If you do, put it onto the battlefield/i.test(text) && G.s.players[controller].life >= 20) /* Lorcan */ || /^pay (?:\{[^}]+\})+\. (?:If|When) you do, (?!sacrifice|discard|exile [^.]*you control)/i.test(text) || /^pay any amount of \{[WUBRGC]\}\. (?:If|When) you do, /i.test(text) || /^pay (?:\{[^}]+\})+ (?:any number of|up to \w+) times\./i.test(text) /* the Adversaries */ || knownEffect(text) || !/sacrifice|discard|(?:^|\byou )lose \d+ life|\bpay\b|exile [^.]*you control|return [^.]*you control to/i.test(text) : await T.confirm(cardName(src), `${trig.raw.replace(/~/g, cardName(src))}${ctx.thatMuch && /\bthat (?:much|many)\b/i.test(text) ? `\n\n(That's ${ctx.thatMuch}: ${text.replace(/\bthat much\b|\bthat many\b/gi, String(ctx.thatMuch)).replace(/^./, (x) => x.toUpperCase())})` : ''}\n\nDo it?`);
    if (!yes) return;
    ctx.lastMay = true; // "you may discard a card. If you do, draw two cards."
  }
  ctx.triggered = true;
  // a permanent's own ability transforms it only if it hasn't transformed since the ability triggered: don't ask anyone to pay for nothing
  // (Ashling with her triggers doubled used to turn over once for every copy)
  if (hit.flips !== undefined && card(src.iid) && (card(src.iid).flips || 0) !== hit.flips && /^(?:you may )?pay [^.]+\. If you do, (?:transform|convert) ~\.?$/i.test(text)) return;
  const named = nameTag(src); // (its name as it triggered: resolving may turn it over)
  const did = await resolveEffects(text, src, ctx);
  if (did.length) log(controller, `${named} ${trig.event === 'chapter' ? 'chapter' : 'triggers'}${G.s.trigBatch > 1 ? ` ×${G.s.trigBatch}` : ''}: ${did.join('; ')}.`);
  else if (!trig.kw && !did.skipped && (did.handled || knownEffect(text))) log(controller, `${nameTag(src)} triggers, but it does nothing${/\btarget\b/i.test(text) ? ' (no legal targets)' : ''}.`);
  else if (!trig.kw && !did.skipped) log(controller, `${nameTag(src)} triggers: <i>${esc(text.slice(0, 140))}</i> — apply it by hand.`);
  T.render(); // (resolveEffects has just checked the state)
}

export { isCreature, isLand, isType, oracle, face, spellText, payCost };

// Space sculptor: every creature needs a sector; its controller picks one (opponents of the sculptor's controller first).
export async function assignSectors() {
  const sc = sculptors();
  if (!sc.length) return;
  const owner = sc[0].controller;
  for (const pid of [...opponents(owner), owner]) {
    let all = null;
    for (const iid of [...G.s.players[pid].zones.battlefield]) {
      const c = card(iid);
      if (!c || c.phasedOut || !isCreature(c) || c.sector) continue;
      const count = (sec, who) => G.s.players[who].zones.battlefield.map(card).filter((x) => x && isCreature(x) && x.sector === sec).length;
      if (all) {
        c.sector = all;
        continue;
      }
      const left = G.s.players[pid].zones.battlefield.map(card).filter((x) => x && !x.phasedOut && isCreature(x) && !x.sector).length;
      const opts = SECTORS.map((sec) => ({ label: `${SECTOR_SIGN[sec]} ${sec[0].toUpperCase() + sec.slice(1)}`, detail: `yours: ${count(sec, pid)}, theirs: ${count(sec, opp(pid))}` }));
      if (left > 1) SECTORS.forEach((sec) => opts.push({ label: `All ${left} unassigned → ${SECTOR_SIGN[sec]} ${sec}` }));
      const k = await T.choosers[pid].choose({
        prompt: `Space sculptor: choose a sector for ${cardName(c)}`,
        options: opts,
        // the AI spreads its creatures out so one sector wipe can't take them all
        aiPick: () => SECTORS.map((sec, i) => [i, count(sec, pid)]).sort((a, b) => a[1] - b[1])[0][0],
      });
      if (k >= 3) {
        all = SECTORS[k - 3];
        c.sector = all;
      } else c.sector = SECTORS[k] || 'alpha';
    }
  }
  T.render && T.render();
}

// Creature types in a player's deck, most common first.
export function deckTypes(pid) {
  const count = {};
  const pl = G.s.players[pid];
  for (const z of ['library', 'hand', 'battlefield', 'graveyard', 'command', 'exile'])
    for (const iid of pl.zones[z]) {
      const c = card(iid);
      if (!c) continue;
      const tl = DB[c.def].faces[0].typeLine || '';
      if (!/Creature|Kindred|Tribal/.test(tl.split('—')[0]) || !tl.includes('—')) continue;
      for (const w of tl.split('—')[1].trim().split(/\s+/)) if (w) count[w] = (count[w] || 0) + 1;
    }
  return Object.entries(count).sort((a, b) => b[1] - a[1]).map(([w]) => w);
}
const COMMON_TYPES = ['Human', 'Elf', 'Goblin', 'Zombie', 'Vampire', 'Dragon', 'Angel', 'Merfolk', 'Wizard', 'Warrior', 'Soldier', 'Knight', 'Cat', 'Dinosaur', 'Sliver', 'Spirit', 'Beast', 'Elemental', 'Faerie', 'Rogue', 'Cleric', 'Pirate', 'Dog', 'Squirrel', 'Rat', 'Bird', 'Demon', 'Hydra', 'Insect', 'Snake'];
async function chooseCreatureType(pid, prompt) {
  const mine = deckTypes(pid);
  // your commander's creature types come first (Secluded Courtyard, Path of Ancestry-style choices usually want them)
  const cmdTypes = [];
  for (const c of Object.values(G.s.cards)) {
    if (!c.isCommander || (c.owner || c.controller) !== pid) continue;
    const tl = DB[c.def].faces[0].typeLine || '';
    if (/Creature|Kindred|Tribal/.test(tl.split('—')[0]) && tl.includes('—')) for (const w of tl.split('—')[1].trim().split(/\s+/)) if (w && !cmdTypes.includes(w)) cmdTypes.push(w);
  }
  const list = [...new Set([...cmdTypes, ...mine.slice(0, 12), ...COMMON_TYPES])].slice(0, 26);
  const cnt = (t) => mine.length - (mine.indexOf(t) < 0 ? mine.length : mine.indexOf(t));
  const aiBest = () => list.map((t, i) => [i, cnt(t) + (cmdTypes.includes(t) ? 6 : 0)]).sort((a, b) => b[1] - a[1])[0][0];
  const k = await T.choosers[pid].choose({ prompt, options: list.map((t) => ({ label: t, detail: [cmdTypes.includes(t) ? 'your commander' : '', mine.includes(t) ? 'in your deck' : ''].filter(Boolean).join(' · ') })), aiPick: aiBest });
  return list[k] || list[0];
}

T.loreUp = loreUp; // Esper Terra: "put up to three lore counters on it" triggers chapters

// What "a spell that targets …" is looking for: a function giving the targets that fit, or null when none do.
// (null instead of a function: a phrase this doesn't know.) Targets may be gone by now: the creature a removal spell killed still counts.
function targetWord(phrase, only) {
  let p = String(phrase || '').toLowerCase().trim().replace(/ or activate an ability that targets only .+$/, '');
  if (p === 'one or more targets') return (c, aimed) => (aimed.length ? aimed : null);
  if (p === 'a single target') return (c, aimed) => (aimed.length === 1 ? aimed : null);
  const single = /^a single /.test(p);
  p = p.replace(/^a single /, 'a ');
  const parts = [];
  let m;
  if ((m = p.match(/^(an opponent|you|a player) or (.+)$/))) { parts.push(m[1]); p = m[2]; }
  const self = /^(?:~|this (?:creature|permanent))$/.test(p);
  const what = self ? null : p.match(/^(?:an?|one or more) ((?:nonland |modified |legendary |artifact |attacking )*(?:creatures?|permanents?|artifacts?|lands?|planeswalkers?|vehicles?|[a-z]+s?)(?: or (?:creatures?|vehicles?|lands?|planeswalkers?|permanents?|artifacts?|enchantments?))*)( you control| you don't control| an opponent controls)?( other than ~)?$/);
  if (!self && !what) return null;
  return (c, aimed) => {
    const fits = (r) => {
      if (r.player) return parts.some((w) => (w === 'you' ? r.player === c.controller : w === 'an opponent' ? r.player !== c.controller : true));
      if (self) return r.iid === c.iid;
      const x = ghost(r.iid);
      if (!x || (what[3] && x.iid === c.iid)) return false;
      const own = x.zone === 'battlefield' ? x.controller : (G.s.lastCtl || {})[x.iid] || x.controller;
      if (what[2] === ' you control' ? own !== c.controller : what[2] ? own === c.controller : false) return false;
      return what[1].replace(/s\b(?= or |$)/g, '').split(' or ').some((k) => matchesFilter({ ...x, zone: 'battlefield', controller: own }, k));
    };
    const hits = aimed.filter(fits);
    if (!hits.length || ((only || single) && hits.length !== aimed.length) || (single && new Set(aimed.map((r) => r.iid || r.player)).size !== 1)) return null;
    return hits;
  };
}

// ---- the rest of "whenever … attacks …": alone, while saddled, the player with the most life, one of your opponents …
const LIFE_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const lifeOf = (p) => ((G.s.players[p] || {}).life || 0);
const topLife = (p) => livingSeats().every((x) => lifeOf(x) <= lifeOf(p));
function attackOk(c, trig, ev) {
  const m = String(trig.raw || '').match(/^When(?:ever)? (.+?) (?:enters or )?attacks?(?: or blocks| or becomes[^,]*?| or dies)?(?: ([^,]+?))?, /i), a = card(ev.iid);
  if (!m || !a || / attacks? /i.test(m[1])) return true;
  const who = m[1].toLowerCase(), q = (m[2] || '').toLowerCase();
  let z;
  // who attacks
  if (/\bsaddled creature\b/.test(who) && a.saddledTurn !== G.s.turn) return false;
  if (/\bwith a mana ability$/.test(who) && !manaAbility(a)) return false;
  if (/\bthat entered this turn$/.test(who) && a.enteredTurn !== G.s.turn) return false;
  if ((z = who.match(/\bwith (?:an?|one or more) (?:(\S+) )?counters? on it$/))) {
    const cs = a.counters || {};
    if (z[1] && !/^more$/.test(z[1]) ? !(cs[z[1]] > 0) : !Object.values(cs).some((v) => v > 0)) return false;
  }
  if (!q) return true;
  // whom, and when
  const target = ((G.s.combat || {}).targets || {})[ev.iid] || ev.target || ev.defender, d = attackedSeat(target, ev.defender);
  if (/\balone\b/.test(q) && ((G.s.combat || {}).attackers || []).length > 1) return false;
  if (/^while saddled\b/.test(q)) return a.saddledTurn === G.s.turn;
  if (/^the player with the most life\b/.test(q)) return isPlayer(target) && topLife(target);
  if (/^while you have the most life\b/.test(q)) return topLife(c.controller);
  if (/^a player who has more life than you\b/.test(q)) return isPlayer(target) && lifeOf(target) > lifeOf(c.controller);
  if ((z = q.match(/^a player who controls (\w+) or more lands\b/))) return isPlayer(target) && cardsIn(target, 'battlefield').filter(isLand).length >= (LIFE_NUM[z[1]] || +z[1] || 0);
  if (/^the monarch\b/.test(q)) return isPlayer(target) && G.s.monarch === target;
  if (/^a battle\b/.test(q)) return !!card(target) && isType(card(target), 'Battle');
  if (/^a player\b/.test(q)) return isPlayer(target);
  if (/^you$/.test(q)) return target === c.controller;
  if (/^you or\b/.test(q)) return d === c.controller;
  if (/^one of your opponents\b/.test(q)) return !!d && opponents(c.controller).includes(d) && (/planeswalker/.test(q) || isPlayer(target));
  if ((z = q.match(/^while (there are .+|creatures you control .+)$/))) { const r = evalCond(z[1], { src: c, me: c.controller, did: [], unknown: [] }); return r == null ? true : !!r; }
  return true;
}
const attackedSeat = (t, dflt) => { if (!t) return dflt; if (isPlayer(t)) return t; const x = card(t); return x ? x.protector || x.controller : dflt; };
// "Whenever you attack with …": the attackers that count, or null when the ability doesn't trigger
function youAttackWith(c, trig, ev, ids) {
  const m = String(trig.raw || '').match(/^Whenever you attack ([^,]+), /i);
  if (!m) return ids;
  const q = m[1].toLowerCase(), all = ids.map(card).filter(Boolean), tg = (G.s.combat || {}).targets || {};
  let z, keep = all;
  if (/^with ~ and\/or your commander$/.test(q)) keep = all.filter((a) => a.iid === c.iid || (a.isCommander && a.owner === c.controller));
  else if (/^with your commander$/.test(q)) keep = all.filter((a) => a.isCommander && a.owner === c.controller);
  else if (/^with ~ and another legendary creature$/.test(q)) keep = all.some((a) => a.iid === c.iid) ? all.filter((a) => a.iid !== c.iid && /\bLegendary\b/.test(typeLine(a))) : [];
  else if (/^with a creature an opponent owns$/.test(q)) keep = all.filter((a) => opponents(c.controller).includes(a.owner));
  else if (/^the player who has the initiative$/.test(q)) keep = all.filter((a) => (tg[a.iid] || ev.defender) === G.s.initiative);
  else if ((z = q.match(/^while (you control .+)$/))) { const r = evalCond(z[1], { src: c, me: c.controller, did: [], unknown: [] }); if (r === false) keep = []; } else {
    if (/^a player with\b/.test(q)) keep = keep.filter((a) => isPlayer(tg[a.iid] || ev.defender));
    if ((z = q.match(/\bcreatures? with power (\d+) or (greater|less)$/))) keep = keep.filter((a) => (z[2] === 'greater' ? power(a) >= +z[1] : power(a) <= +z[1]));
    if (/\bcreatures? with counters on them$/.test(q)) keep = keep.filter((a) => Object.values(a.counters || {}).some((v) => v > 0));
  }
  return keep.length || keep === all ? keep.map((a) => a.iid) : null;
}

// "Whenever you sacrifice an artifact or creature / a Clue or Food / a noncreature token / another nontoken Eldrazi"
function sacKindOk(kind, ev) {
  const cols = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }, tl = ev.types || '';
  return String(kind || '').toLowerCase().replace(/\b(?:another|other|one or more|an?)\b/g, ' ').split(/ (?:and\/)?or |, /).some((alt) => alt.trim().split(/\s+/).filter(Boolean).every((w) => {
    if (/^permanents?$/.test(w)) return true;
    if (/^tokens?$/.test(w)) return !!ev.token;
    if (w === 'nontoken') return !ev.token;
    if (cols[w]) return ((DB[ev.def] || {}).colors || []).includes(cols[w]);
    const not = /^non-?/.test(w), k = w.replace(/^non-?/, ''), hit = (x) => new RegExp('\\b' + x + '\\b', 'i').test(tl);
    return (hit(k) || hit(k.replace(/s$/, '')) || subtypeWords(k).some(hit)) !== not;
  }));
}

// "Whenever one or more …": one trigger for everything that happened at the same time, and it knows how many ("that much", "that many", "them")
const batchHits = { bk: '', m: new Map() };
const batchNow = () => { const bk = `${G.s.turn}:${G.s.evBatch || 0}`; if (batchHits.bk !== bk || batchHits.s !== G.s) { batchHits.bk = bk; batchHits.s = G.s; batchHits.m = new Map(); } return batchHits.m; };
function batchHit(key, iid, hit) {
  Object.assign(hit, { amount: 1, x: 1, them: [iid] });
  batchNow().set(key, hit);
  return hit;
}
function batchMore(key, iid) {
  const h = batchNow().get(key);
  if (!h) return false;
  if (!h.them.includes(iid)) { h.them.push(iid); h.amount++; h.x++; }
  return true;
}
