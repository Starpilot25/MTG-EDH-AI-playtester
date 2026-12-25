// Standing rules that stop players from doing things: "Each player can't cast more than one spell each turn" (Rule of Law),
// "Activated abilities of artifacts can't be activated" (Stony Silence), "Your opponents can't search libraries" (Stranglehold),
// "Players can't pay life or sacrifice creatures to cast spells or activate abilities" (Angel of Jubilation) …
// Each question answers with the card in the way (a string for the player), or null.
import { DB } from './data.js';
import { G, card, cardsIn, seats, opponents, cardName, readCache } from './state.js';
import { oracle, typeLine, colorsOf, power, isCreature, isType, isLand, hasSubtype, abilitiesGone, nameLockedAbility } from './rules.js';
import { costWord, countPhrase } from './statics.js';
import { evalCond, stripName, matchesFilter, activatedAbilities } from './effects.js';

const HINT = /can't|can be blocked as though|\bis dealt (?:to you )?as though\b|\bno more than (?:one|two) creatures? can\b|\battacks? each (?:combat|turn) if able|\bonly\b|don't (?:untap|cause|lose the game)|doesn't untap|legend rule|\battack enchanted creature's controller\b|\benters? (?:the battlefield )?(?:un)?tapped\b|\bskips? (?:your|their)\b|didn't have hexproof|\byou\b[^.]* have (?:hexproof|shroud|protection from each of your opponents)|\bwould\b/i, KEY = /can't (?:\w+ )*?(?:cast|activate|be activated|be cast|play|search|pay life)|can cast (?:no more than \w+ )?spells|cast additional|lands or cast/i;
const known = new Map(), parsed = new Map();
function mayBan(def) {
  let v = known.get(def);
  if (v === undefined) { const d = DB[def]; const t = d ? d.faces.map((f) => f.oracle || '').join('\n') : ''; known.set(def, (v = HINT.test(t))); }
  return v;
}
function linesOf(text) {
  let v = parsed.get(text);
  if (!v) {
    v = text.replace(/\([^)]*\)/g, '').replace(/["“]legend rule["”]/gi, 'legend rule').replace(/"[^"\n]*"/g, '').split('\n').map((l) => l.trim())
      .filter((l) => HINT.test(l) && !/Arabian Nights/.test(l) && !/^(?:When|Whenever|At )\b|^[+−-]?[\dX]+:|^[^."]*\}[^."]*: |^[^.":]*\bSacrifice [^.":]*: |^•|^(?:[A-Z][\w' -]* — )?(?:When|At the)|^(?:[IVX]+(?:, )?)+ — /.test(l))
      .map((l) => (/^Solved — /.test(l) ? l : l.replace(/^[A-Z][\w' -]* — /, '')).replace(/\.$/, ''));
    parsed.set(text, v);
  }
  return v;
}
// every line in play that could forbid something: { x: the card (or emblem), who controls it, line }
function ruleLines() {
  if (!G.s) return [];
  if (readCache.on && readCache.banLines) return readCache.banLines;
  const out = [...findLines()];
  if (readCache.on) readCache.banLines = out;
  return out;
}
const banLines = () => ruleLines().filter((r) => KEY.test(r.line));
// the lines that match one pattern, with the card and its controller
const loose = new Map();
export const rules = (re) => {
  let any = loose.get(re.source); // the same pattern anywhere in the line: "As long as ~ is untapped, players can't untap …"
  if (!any) loose.set(re.source, (any = new RegExp(re.source.replace(/^\^/, ''), 'i')));
  return ruleLines().flatMap(({ x, ctl, line }) => { const l = any.test(line) ? opened(line, x, ctl) : null, m = l && l.match(re); return m ? [{ x, ctl, m, line: l }] : []; });
};
function* findLines() {
  for (const p of seats()) {
    for (const i of G.s.players[p].zones.battlefield) {
      const x = G.s.cards[i];
      if (!x || x.phasedOut || x.faceDown || !(mayBan(x.def) || (x.extraText && HINT.test(x.extraText))) || abilitiesGone(x)) continue;
      for (const line of linesOf(stripName(oracle(x), x))) yield { x, ctl: x.controller, line };
    }
    for (const e of G.s.players[p].emblems || []) if (HINT.test(e)) for (const line of linesOf(e)) yield { x: null, ctl: p, line };
  }
}
const on = (x, pid) => !!x && (x.enchantedPlayer === pid || x.attachedPlayer === pid || x.attachedTo === pid);
const inCombat = () => G.s.step === 'combat';
const said = (x) => (x ? cardName(x) : 'An emblem');
const NUM = { one: 1, two: 2, three: 3 };
const count = (pid, fn) => cardsIn(pid, 'battlefield').filter((c) => !c.phasedOut && fn(c)).length;
const linkedTo = (x) => Object.values(G.s.cards).filter((c) => c.zone === 'exile' && (c.exiledWith === x.iid || c.exiledLinked === x.iid || c.exiledBy === x.iid || c.hiddenBy === x.iid));

// is this player one the sentence talks about?
function whoFits(who, x, ctl, pid) {
  let q;
  const w = who.toLowerCase();
  if (w === 'you') return ctl === pid;
  if (/^(?:your opponents|each opponent)$/.test(w)) return opponents(ctl).includes(pid);
  if (/^(?:players|each player)$/.test(w)) return true;
  if (w === 'enchanted player') return on(x, pid);
  if (/^enchanted (?:creature|permanent)'s controller$/.test(w)) return !!x && !!x.attachedTo && !!card(x.attachedTo) && card(x.attachedTo).controller === pid;
  if (w === 'defending player') { const t = x && G.s.combat && (G.s.combat.targets || {})[x.iid]; return !!t && (t === pid || (card(t) && card(t).controller === pid)); }
  const ts = (G.s.ts || {})[pid] || {};
  if (w === 'each opponent who attacked with a creature this turn') return opponents(ctl).includes(pid) && !!ts.attacked;
  if (w === 'each opponent who attacked you or a planeswalker you control this turn') return opponents(ctl).includes(pid) && (ts.attackedPlayers || []).includes(ctl);
  if ((q = w.match(/^each opponent who controls more ([a-z]+) than you$/))) { const f = (c) => costWord(q[1], DB[c.def], c, typeLine(c)); return opponents(ctl).includes(pid) && count(pid, f) > count(ctl, f); }
  if (w === 'a player who controls more permanents than each other player') return seats().filter((p) => p !== pid && !G.s.players[p].lost).every((p) => count(pid, () => true) > count(p, () => true)) && !(x && (x.ignoredBy || {})[pid] === G.s.turn);
  return false;
}
// "During your turn, …", "As long as this Equipment is attached to a creature, …": does the opening apply now? (returns the rest, or null)
function opened(line, x, ctl) {
  let q;
  if (/^Solved — /.test(line)) { if (!x || !x.solved) return null; line = line.slice(9); }
  if ((q = line.match(/^During your turn, (.+)$/i))) return G.s.active === ctl ? q[1] : null;
  if ((q = line.match(/^During combat, (.+)$/i))) return inCombat() ? q[1] : null;
  if ((q = line.match(/^As long as this Equipment is attached to a creature, (.+)$/i))) return x && x.attachedTo && card(x.attachedTo) ? q[1] : null;
  if ((q = line.match(/^As long as (?:this creature|~) is attacking, (.+)$/i))) return x && x.attacking ? q[1] : null;
  if ((q = line.match(/^As long as (?:~|this [a-z]+) is (un)?tapped, (.+)$/i))) return x && !!x.tapped === !q[1] ? q[2] : null; // Winter Orb, Static Orb
  if ((q = line.match(/^As long as ([^,]+), (.+)$/i))) return evalCond(q[1].toLowerCase(), { me: ctl, src: x, did: [], unknown: [] }) === true ? q[2] : null;
  return line;
}
// "creature spells", "noncreature spells with mana value 4 or greater", "spells from graveyards or libraries" — is this one of them?
function spellIs(what, x, ctl, pid, c, f, from) {
  const d = DB[c.def], tl = f.typeLine || '', mv = f === d.faces[0] || !f.manaCost ? d.cmc || 0 : mvOf(f.manaCost);
  let q, p = what.trim();
  p = p.replace(/^additional /i, '').replace(/ (?:each turn|this turn)$/i, '');
  if (/ during your turn$/i.test(p)) { if (G.s.active !== ctl) return false; p = p.replace(/ during your turn$/i, ''); }
  if (/ during combat$/i.test(p)) { if (!inCombat()) return false; p = p.replace(/ during combat$/i, ''); }
  if ((q = p.match(/^(.*?spells) (from|with|of|that) (.+)$/i))) {
    const kind = q[2].toLowerCase(), r = q[3].toLowerCase(); let m;
    if (kind === 'from') {
      if (/^anywhere other than their hands$/.test(r)) { if (from === 'hand') return false; }
      else if (/^your hand$/.test(r)) { if (from !== 'hand') return false; }
      else if (!r.split(/ or /).some((z) => ({ graveyards: 'graveyard', libraries: 'library', exile: 'exile', 'their graveyards': 'graveyard' })[z] === from)) return false;
    } else if (kind === 'of') { if (r !== 'the chosen type' || !x || !(x.chosenCardType || x.chosenType) || !new RegExp('\\b' + (x.chosenCardType || x.chosenType) + '\\b', 'i').test(tl)) return false; }
    else if (kind === 'that') { const l = G.s.lastCast; if (!/^share a color with the spell most recently cast this turn$/.test(r) || !l || l.turn !== G.s.turn || !l.colors.some((k) => (d.colors || []).includes(k))) return false; }
    else if (/^even mana values$/.test(r)) { if (mv % 2) return false; }
    else if ((m = r.match(/^mana value (\d+) or (less|greater)$/))) { if (m[2] === 'less' ? mv > +m[1] : mv < +m[1]) return false; }
    else if (/^\{x\} in their mana costs$/.test(r)) { if (!/\{X\}/i.test(f.manaCost || '')) return false; }
    else if (/^mana value equal to the chosen number$/.test(r)) { if (!x || x.chosenNumber === undefined || mv !== +x.chosenNumber) return false; }
    else if (/^mana value greater than the number of lands that player controls$/.test(r)) { if (mv <= count(pid, isLand)) return false; }
    else if (/^the same name as (?:a card exiled with ~|the exiled card)$/.test(r)) { if (!x || !linkedTo(x).some((y) => DB[y.def].name === d.name)) return false; }
    else if (/^the same name as a nontoken permanent$/.test(r)) { if (!seats().some((s) => cardsIn(s, 'battlefield').some((y) => !y.token && DB[y.def].name === d.name))) return false; }
    else return false; // (chosen names are read by nameSpellBanned)
    p = q[1];
  }
  if (!/spells?$/i.test(p)) return false;
  const words = p.replace(/\s*spells?$/i, '').trim().toLowerCase();
  if (!words) return true;
  return words.split(/,? (?:or|and) |, /).some((alt) => alt.split(/\s+/).filter(Boolean).every((w) => costWord(w, d, c, tl)));
}
const mvOf = (cost) => (cost.match(/\{([^}]+)\}/g) || []).reduce((a, s) => { const k = s.slice(1, -1); return a + (/^\d+$/.test(k) ? +k : /^X$/i.test(k) ? 0 : 1); }, 0);
const castMatching = (pid, what) => (((G.s.ts || {})[pid] || {}).castSpells || []).filter((s) => {
  const w = what.toLowerCase().replace(/ ?spells?$/, '').trim();
  if (!w) return true;
  if (/^non-?/.test(w)) return !new RegExp('\\b' + w.replace(/^non-?/, '') + '\\b', 'i').test(s.tl);
  return new RegExp('\\b' + w + '\\b', 'i').test(s.tl);
}).length;

// Can pid cast this card now? face: which face, sorcery: true while a sorcery could be cast
export function castBan(pid, c, opt = {}, sorcery = true) {
  if (!G.s || !c || !DB[c.def]) return null;
  const d = DB[c.def], f = c.faceDown || opt.mode === 'faceDown' ? { typeLine: 'Creature', manaCost: '{3}' } : d.faces[opt.face || 0] || d.faces[0], from = c.zone === 'stack' ? opt.from || 'hand' : c.zone;
  if (/\bLand\b/.test((f.typeLine || '').split('—')[0])) return null;
  const own = selfBan(pid, c, f);
  if (own) return own;
  { const more = extraPayments(c, null, f.manaCost), why = more.length && extraShort(pid, more); if (why) return why; }
  for (const { x, ctl, line } of banLines()) {
    const l = opened(line, x, ctl);
    if (!l) continue;
    const no = (t) => `${said(x)}: ${t || l}.`;
    let q;
    if ((q = l.match(/^(each opponent|players) can cast spells only any time they could cast a sorcery/i))) { if (whoFits(q[1], x, ctl, pid) && !sorcery) return no(); continue; }
    if ((q = l.match(/^players can cast spells (?:and activate abilities )?only during their own turns/i))) { if (G.s.active !== pid) return no(); continue; }
    if (/^you can cast spells only during your turn and you can cast no more than two spells each turn/i.test(l)) { if (ctl === pid && (G.s.active !== pid || castMatching(pid, '') >= 2)) return no(); continue; }
    if ((q = l.match(/^(.+?) can't cast more than (one|two|three) (.*?spells?) each turn/i))) { if (whoFits(q[1], x, ctl, pid) && spellIs(q[3].replace(/spell$/i, 'spells'), x, ctl, pid, c, f, from) && castMatching(pid, q[3]) >= NUM[q[2].toLowerCase()]) return no(); continue; }
    if ((q = l.match(/^each player who has cast an? (\w+) spell this turn can't cast additional (\w+) spells/i))) { if (castMatching(pid, q[1]) && spellIs(q[2] + ' spells', x, ctl, pid, c, f, from)) return no(); continue; }
    if ((q = l.match(/^each opponent who controls more creatures than you can't cast creature spells\. The same is true for artifacts and enchantments/i))) {
      for (const k of ['creature', 'artifact', 'enchantment']) if (whoFits(`each opponent who controls more ${k}s than you`, x, ctl, pid) && spellIs(k + ' spells', x, ctl, pid, c, f, from)) return no();
      continue;
    }
    if ((q = l.match(/^a player who controls more permanents than each other player can't play lands or cast (.+?spells)/i))) { if (whoFits('a player who controls more permanents than each other player', x, ctl, pid) && spellIs(q[1], x, ctl, pid, c, f, from)) return no(); continue; }
    if ((q = l.match(/^(your opponents|players) can't cast spells with the same name as a card exiled with ~/i))) { if (whoFits(q[1], x, ctl, pid) && Object.values(G.s.cards).some((e) => e.zone === 'exile' && [e.exiledWithSrc, e.exiledWith, e.exiledBy, e.exiledLinked].includes(x.iid) && DB[e.def].name === d.name)) return no(); continue; } // Circu
    if ((q = l.match(/^(.*?spells(?: with [^.]+?)?) can't be cast/i))) { if (!/chosen names?/.test(q[1]) && spellIs(q[1], x, ctl, pid, c, f, from)) return no(); continue; }
    if ((q = l.match(/^(.+?) can't (?:play lands or )?cast (.*?spells?\b[^.]*?)(?: or (?:activate|play) .*)?$/i))) { if (!/ ~|chosen names?$/.test(q[2]) && whoFits(q[1], x, ctl, pid) && spellIs(q[2], x, ctl, pid, c, f, from)) return no(); continue; }
  }
  return null;
}
// "You can't cast ~ during your first, second, or third turns of the game", "… unless an opponent lost life this turn"
function selfBan(pid, c, f) {
  const o = f.oracle || '';
  if (!/can't cast/i.test(o)) return null;
  const line = stripName(o, c).replace(/\([^)]*\)/g, '').split('\n').find((l) => /^(?:[A-Z][\w' ]* — )?You can't cast (?:~|this spell)/i.test(l));
  if (!line) return null;
  let q;
  const nm = f.name || cardName(c);
  if (/during your first, second, or third turns of the game/i.test(line)) return ((G.s.turns || {})[pid] || Math.ceil(G.s.turn / Math.max(1, seats().length))) <= 3 ? `You can't cast ${nm} during your first three turns.` : null;
  if (/if you've played a land this turn/i.test(line)) return ((G.s.ts || {})[pid] || {}).landsPlayed > 0 ? `You can't cast ${nm}: you played a land this turn.` : null;
  if ((q = line.match(/ unless (.+?)\.?$/i)) && evalCond(q[1].toLowerCase(), { me: pid, src: c, did: [], unknown: [] }) === false) return `You can't cast ${nm} unless ${q[1]}.`;
  return null;
}

// Can this activated ability be used? kind: 'mana', 'loyalty' or anything else
// 'Spells cost an additional "Sacrifice a Swamp" to cast for each black mana symbol in their mana costs' (Drought),
// 'Activated abilities of nontoken Rebels cost an additional "Sacrifice a land" to activate' (Brutal Suppression): what else has to be paid
const EXTRA = /^(Spells|Activated abilities)( of [^\n"]+?)? cost an additional "([^"]+)" to (?:cast|activate)(?: for each (white|blue|black|red|green) mana symbol in their (?:mana|activation) costs)?\.?$/gm, extraKnown = new Map();
export function extraPayments(c, ab, cost) {
  const out = [];
  if (!G.s) return out;
  for (const p of seats()) for (const i of G.s.players[p].zones.battlefield) {
    const x = G.s.cards[i];
    if (!x || x.phasedOut || x.faceDown) continue;
    let ls = extraKnown.get(x.def);
    if (!ls) extraKnown.set(x.def, (ls = [...(DB[x.def].faces[0].oracle || '').matchAll(EXTRA)]));
    if (!ls.length || abilitiesGone(x)) continue;
    for (const m of ls) {
      if ((m[1] === 'Spells') !== !ab) continue;
      if (m[2] && !m[2].replace(/^ of /, '').split(/,? and |, /).some((w) => matchesFilter(c, w.replace(/s$/, '').toLowerCase()))) continue;
      const pips = m[4] ? (String(cost || '').match(new RegExp(`\\{[^}]*${{ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[m[4]]}[^}]*\\}`, 'g')) || []).length : 1;
      for (let k = 0; k < pips; k++) out.push(m[3].toLowerCase());
    }
  }
  return out;
}
// can this player pay them all? ("sacrifice a swamp" three times needs three Swamps)
export function extraShort(pid, list) {
  for (const t of new Set(list)) { const q = t.match(/^sacrifice an? ([a-z ]+)$/); if (q && count(pid, (x) => matchesFilter(x, q[1])) < list.filter((y) => y === t).length) return `Not enough to ${t} for each additional cost.`; }
  return null;
}
// "Loyalty abilities of planeswalkers your opponents control cost {1} more to activate" (Eidolon of Obstruction)
export const loyaltyTax = (pid) => seats().reduce((a, p) => a + (opponents(p).includes(pid) ? cardsIn(p, 'battlefield').reduce((b, x) => { const m = !x.phasedOut && !x.faceDown && (DB[x.def].faces[x.face || 0] || DB[x.def].faces[0]).oracle?.match(/(?:^|\n)Loyalty abilities of planeswalkers your opponents control cost \{(\d+)\} more to activate/); return b + (m && !abilitiesGone(x) ? +m[1] : 0); }, 0) : 0), 0);
export function activateBan(pid, c, ab = {}) {
  if (!G.s || !c) return null;
  const mana = ab.kind === 'mana', loyalty = ab.kind === 'loyalty', field = c.zone === 'battlefield';
  for (const { x, ctl, line } of banLines()) {
    if (!/activat/i.test(line)) continue;
    const l = opened(line, x, ctl);
    if (!l) continue;
    if (/unless they're mana abilities|aren't mana abilities/i.test(l) && mana) continue;
    const why = `${said(x)}: ${l}.`;
    let q;
    if (/its activated abilities with \{T\} in their costs can't be activated/i.test(l)) { if (field && ab.tap && x && x.attachedTo === c.iid) return why; continue; } // Serra Bestiary
    if ((q = l.match(/(?:^|, and )(?:its|enchanted (?:creature|permanent|artifact)'s) activated abilities can't be activated/i)) || /^enchanted .+ and its activated abilities can't be activated/i.test(l) || /\. Its activated abilities can't be activated/i.test(l)) { if (field && x && x.attachedTo === c.iid) return why; continue; }
    if ((q = l.match(/^activated abilities of (.+?) can't be activated/i))) {
      if (!field || /chosen/.test(q[1])) continue;
      let k = q[1].toLowerCase();
      if (/ your opponents control$/.test(k)) { if (!opponents(ctl).includes(c.controller)) continue; k = k.replace(/ your opponents control$/, ''); }
      if (k.split(/,? and |, /).some((t) => isType(c, t.replace(/s$/, '').replace(/^\w/, (u) => u.toUpperCase())))) return why;
      continue;
    }
    if (/^players can't activate planeswalkers' loyalty abilities/i.test(l)) { if (loyalty) return why; continue; }
    if (/^players can't cast spells from graveyards or activate abilities of cards in graveyards/i.test(l)) { if (c.zone === 'graveyard') return why; continue; }
    if (/^players can cast spells and activate abilities only during their own turns/i.test(l)) { if (G.s.active !== pid) return why; continue; }
    if (/^enchanted player can't activate abilities that aren't mana abilities or loyalty abilities/i.test(l)) { if (on(x, pid) && !loyalty) return why; continue; }
    if (/^players can't cast (?:\w+ )?spells or activate abilities that aren't mana abilities/i.test(l)) return why;
    if (/^your opponents can't cast spells or activate abilities of artifacts, creatures, or enchantments/i.test(l)) { if (opponents(ctl).includes(pid) && field && (isType(c, 'Artifact') || isCreature(c) || isType(c, 'Enchantment'))) return why; continue; }
    if (/^creatures with flying can't attack or block, and their activated abilities with \{t\}/i.test(l)) { if (field && isCreature(c) && ab.tap && /\bflying\b/i.test(oracle(c))) return why; }
  }
  return null;
}
export const manaBanned = (c) => activateBan(c.controller, c, { kind: 'mana', tap: true }) || nameLockedAbility(c, { kind: 'mana' });

// "Players can't play lands", "You can't play lands", "Your opponents can't play land cards from graveyards"
export function landBan(pid, c) {
  if (!G.s) return null;
  for (const { x, ctl, line } of banLines()) {
    const l = opened(line, x, ctl);
    if (!l || !/play|plays/.test(l)) continue;
    const why = `${said(x)}: ${l}.`;
    let q;
    if (/ from (?:your hand|graveyards)$/.test(l)) {
      if (/^you can't play lands or cast spells from your hand$/i.test(l) && ctl === pid && c && c.zone === 'hand') return why;
      if (/^your opponents can't play land cards from graveyards$/i.test(l) && opponents(ctl).includes(pid) && c && c.zone === 'graveyard') return why;
      continue;
    }
    if (/^players can't play nonbasic lands with the same name as a nontoken permanent/i.test(l)) { if (c && !/\bBasic\b/.test(DB[c.def].faces[0].typeLine) && seats().some((s) => cardsIn(s, 'battlefield').some((y) => !y.token && DB[y.def].name === DB[c.def].name))) return why; continue; }
    if ((q = l.match(/^(.+?) can't play lands(?: or cast [^.]+)?(?:\.|$)/i)) && !/ if /.test(l) && whoFits(q[1], x, ctl, pid)) return why;
  }
  // Rock Jockey
  if (cardsIn(pid, 'battlefield').some((y) => y.castTurn === G.s.turn && !y.phasedOut && /You can't play lands if this creature was cast this turn/i.test(oracle(y)))) return "Rock Jockey: you can't play lands this turn.";
  return null;
}
// "Players can't search libraries" (Mindlock Orb), "Your opponents can't search libraries" (Stranglehold), Leonin Arbiter (unless they paid)
export function searchBan(pid) {
  if (!G.s) return null;
  for (const { x, ctl, line } of banLines()) {
    const q = line.match(/^(players|your opponents|each opponent) can't search libraries/i);
    if (q && whoFits(q[1], x, ctl, pid) && !(x && (x.ignoredBy || {})[pid] === G.s.turn)) return { why: `${said(x)}: ${line}.`, x, pay: /Any player may pay \{2\} for that player to ignore this effect/i.test(line) ? '{2}' : null };
  }
  // Ashiok, Dream Render: "Spells and abilities your opponents control can't cause their controller to search their library"
  for (const { x, ctl, line } of banLines()) if (/^spells and abilities your opponents control can't cause their controller to search their library/i.test(line) && opponents(ctl).includes(pid)) return { why: `${said(x)}: ${line}.`, x, pay: null };
  return null;
}
// "Players can't pay life or sacrifice creatures to cast spells or activate abilities"
export function costBan(kind, victim, forMana = false, pid = null) {
  if (!G.s) return null;
  if (kind === 'life' && pid) { const r = rules(/^your life total can't change/i).find((y) => y.ctl === pid); if (r) return `${said(r.x)}: ${r.line}.`; } // Platinum Emperion
  for (const { x, line } of banLines()) {
    const q = line.match(/^players can't pay life(?: or sacrifice (creatures|nonland permanents))? to cast spells or (?:to )?activate abilities( that aren't mana abilities)?/i);
    if (!q || (q[2] && forMana)) continue;
    if (kind === 'life') return `${said(x)}: ${line}.`;
    if (kind === 'sacrifice' && q[1] && victim && (q[1] === 'creatures' ? isCreature(victim) : !isLand(victim))) return `${said(x)}: ${line}.`;
  }
  return null;
}

// ------------------------------------------------------------ rules about what happens, not who may act
// "Creature cards in graveyards and libraries can't enter the battlefield" (Grafdigger's Cage), "Lands can't enter the battlefield"
export function enterBan(c, from) {
  if (!G.s || !c || c.token) return null;
  const tl = (DB[c.def].faces[c.face || 0] || DB[c.def].faces[0]).typeLine || '';
  for (const { x, m } of rules(/^(?:(creature|(?:nonland )?permanent) cards in graveyards( and libraries)?|(lands)) can't enter the battlefield/i)) {
    if (m[3] ? /\bLand\b/.test(tl) : (from === 'graveyard' || (m[2] && from === 'library')) && (/creature/i.test(m[1]) ? /\bCreature\b/.test(tl) : !(/nonland/i.test(m[1]) && /\bLand\b/.test(tl)))) return x;
  }
  return null;
}
// "Creatures entering don't cause abilities to trigger" (Torpor Orb), "Creatures entering or dying …" (Hushbringer), Elesh Norn, Mother of Machines
export function triggerHushed(ev, h) {
  if (!G.s || (ev.type !== 'enters' && ev.type !== 'dies' && ev.type !== 'landfall')) return null;
  const list = rules(/^(.+?) entering( or dying)? don't cause abilities (?:of permanents (your opponents) control )?to trigger/i);
  if (!list.length) return null;
  const c = card(ev.iid) || { def: ev.def }, tl = ev.type === 'dies' || !c.zone ? (DB[ev.def || c.def].faces[ev.face || 0] || DB[ev.def || c.def].faces[0]).typeLine || '' : typeLine(c);
  for (const { x, ctl, m } of list) {
    if (ev.type === 'dies' && !m[2]) continue;
    if (!/^permanents$/i.test(m[1]) && !m[1].toLowerCase().split(/ and |, /).some((k) => new RegExp('\\b' + k.replace(/s$/, '') + '\\b', 'i').test(tl))) continue;
    if (m[3] && !(h && opponents(ctl).includes(h.controller || (h.src && h.src.controller)))) continue;
    return x;
  }
  return null;
}
// "Counters can't be put on …" (Solemnity), "Creatures your opponents control can't have +1/+1 counters put on them" (Blightbeetle)
export function counterBan(c, kind) {
  if (!G.s || !c || c.zone !== 'battlefield') return null;
  for (const { x, ctl, m } of rules(/^counters can't be put on artifacts, creatures, enchantments, or lands|(?:^|and )(?:(this creature|~|enchanted creature|creatures you control|creatures your opponents control)|enchanted creature can't become untapped and) can't have (\S+ )?counters put on (?:it|them)/i)) {
    if (/^counters/i.test(m[0])) { if (['Artifact', 'Creature', 'Enchantment', 'Land'].some((t) => isType(c, t))) return x; continue; }
    if (m[2] && m[2].trim() !== kind) continue;
    const who = (m[1] || 'enchanted creature').toLowerCase();
    if (/^enchanted/.test(who) ? x.attachedTo === c.iid : /^creatures/.test(who) ? isCreature(c) && (/opponents/.test(who) ? opponents(ctl).includes(c.controller) : c.controller === ctl) : x.iid === c.iid) return x;
  }
  return null;
}
// "Players can't get counters" (Solemnity), "You can't get poison counters" (Melira)
export const playerCounterBan = (pid, kind) => rules(/^(players|you|your opponents) can't get (\w+ )?counters/i).some(({ ctl, m }) => (!m[2] || m[2].trim() === kind) && whoFits(m[1], null, ctl, pid));
// "Players can't draw cards" (Omen Machine, Maralen)
export const drawBan = (pid) => (rules(/^(players|you|your opponents) can't draw cards/i).find(({ x, ctl, m }) => whoFits(m[1], x, ctl, pid)) || {}).x || null;
// "Your life total can't change" (Platinum Emperion); "Enchanted player can't gain life"
export const lifeLocked = (pid) => rules(/^your life total can't change/i).some((r) => r.ctl === pid);
export const gainBan = (pid) => rules(/^enchanted player can't gain life/i).some((r) => on(r.x, pid));
// "You can't lose the game" / "your opponents can't win the game" / "You can't win the game and your opponents can't lose the game"
export const cantLose = (pid) => rules(/\bcan't (?:lose|win) the game/i).some(({ ctl, line }) => (ctl === pid ? /\byou can't lose the game/i.test(line) : opponents(ctl).includes(pid) && /your opponents can't lose the game/i.test(line)));
export const cantWin = (pid) => rules(/\bcan't (?:lose|win) the game/i).some(({ ctl, line }) => (ctl === pid ? /\byou can't win the game/i.test(line) : opponents(ctl).includes(pid) && /your opponents can't win the game/i.test(line)));
export const zeroLifeOk = (pid) => rules(/\bdon't lose the game for having 0 or less life/i).some((r) => r.ctl === pid);
// "Spells and abilities your opponents control can't cause you to discard cards or sacrifice permanents" (Sigarda, Tamiyo)
export function forcedBan(kind, pid, by) {
  if (!by || !opponents(pid).includes(by)) return null;
  return (rules(/^spells and abilities your opponents control can't cause you to ([^.]+)/i).find(({ ctl, m }) => ctl === pid && new RegExp('\\b' + kind).test(m[1])) || {}).x || null;
}
// "Equipped creature … can't be sacrificed", "Creatures you control but don't own … can't be sacrificed", "~ …, can't be sacrificed, and …"
export function sacBan(c) {
  if (!G.s) return null;
  for (const { x, ctl, line } of rules(/can't be sacrificed/i)) {
    if (/^(?:equipped|enchanted) /i.test(line) ? x.attachedTo === c.iid : /^creatures you control but don't own/i.test(line) ? isCreature(c) && c.controller === ctl && c.owner !== ctl : /^(?:~|this )/i.test(line) && x.iid === c.iid) return x;
  }
  return null;
}
// "Creatures your opponents control lose flying and can't have or gain flying" (the Archetypes)
let arch = { s: null, v: -1, on: false };
export function keywordBan(c, kw) {
  if (!G.s || c.zone !== 'battlefield' || !/^(?:flying|trample|hexproof|first strike|deathtouch|infect|islandwalk)$/.test(kw)) return false;
  if (arch.s !== G.s || arch.v !== G.s.bfv || G.s.bfv === undefined) arch = { s: G.s, v: G.s.bfv, on: seats().some((p) => G.s.players[p].zones.battlefield.some((i) => G.s.cards[i] && /can't have or gain|opponents control lose infect|All creatures lose flying/.test((DB[G.s.cards[i].def].faces[0] || {}).oracle || ''))) };
  if (!arch.on) return false;
  if (/^(?:flying|islandwalk)$/.test(kw) && isCreature(c) && seats().some((p) => cardsIn(p, 'battlefield').some((x) => !x.phasedOut && !x.faceDown && (kw === 'flying' ? /(?:^|\n)All creatures lose flying/ : /(?:^|\n)All creatures lose flying and islandwalk/).test(oracle(x)) && !abilitiesGone(x)))) return true; // Gravity Sphere
  for (const p of opponents(c.controller)) for (const i of G.s.players[p].zones.battlefield) {
    const x = G.s.cards[i];
    if (!x || x.phasedOut || x.faceDown || !/can't have or gain|opponents control lose infect|All creatures lose flying/.test((DB[x.def].faces[0] || {}).oracle || '') || abilitiesGone(x)) continue;
    if (kw === 'infect' && /Creatures your opponents control lose infect/i.test(oracle(x)) && isCreature(c)) return true; // Melira
    if (new RegExp(`Creatures your opponents control lose ${kw} and can't have or gain ${kw}`, 'i').test(oracle(x)) && isCreature(c)) return true;
  }
  return false;
}
// "Damage can't be prevented" (Leyline of Punishment, Spider-Punk), "Combat damage … by creatures you control …" (Questing Beast)
export function noPreventing(src, combat = false) {
  if (!G.s) return false;
  if (G.s.noPreventTurn === G.s.turn) return true;
  return rules(/^(?:combat )?damage (?:that would be dealt by (creatures you control|this creature|~) )?can't be prevented/i).some(({ x, ctl, m, line }) => {
    if (/^combat/i.test(line) && !combat) return false;
    if (!m[1]) return true;
    return !!src && (/^creatures/i.test(m[1]) ? src.controller === ctl && isCreature(src) : src.iid === x.iid);
  });
}
// the legend rule doesn't apply to: "permanents you control", "tokens you control", "Slivers you control", "" (nothing at all)
export function legendExempt(c) {
  return rules(/^the legend rule doesn't apply(?: to (.+?) you control)?$/i).some(({ ctl, m }) => {
    if (!m[1]) return true;
    if (c.controller !== ctl) return false;
    const p = m[1].toLowerCase();
    return p === 'permanents' || (p === 'tokens' ? !!c.token : p === 'creature tokens' ? !!c.token && isCreature(c) : p === 'creatures' ? isCreature(c) : hasSubtype(c, m[1].replace(/s$/, '')));
  });
}
// "Creatures with power 3 or greater don't untap during their controllers' untap steps" (Meekstone, Back to Basics, Choke …)
function kindFits(phrase, x, c) {
  let p = phrase.trim(), q;
  if ((q = p.match(/ with power (\d+) or (less|greater)$/i))) { if (!isCreature(c) || (q[2] === 'less' ? power(c) > +q[1] : power(c) < +q[1])) return false; p = p.slice(0, q.index); }
  else if ((q = p.match(/ (with|without) flying$/i))) { if (matchesFilter(c, 'creature with flying') !== (q[1] === 'with')) return false; p = p.slice(0, q.index); }
  else if ((q = p.match(/ with (\w+) counters on them$/i))) { if (!((c.counters || {})[q[1].toLowerCase()] > 0)) return false; p = p.slice(0, q.index); }
  else if (/ of the chosen type$/i.test(p)) { if (!x.chosenType || !hasSubtype(c, x.chosenType)) return false; p = p.replace(/ of the chosen type$/i, ''); }
  const COL = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  return p.toLowerCase().split(/\s+/).every((w0) => {
    const non = /^non-?(?=[a-z])/.test(w0), w = (non ? w0.replace(/^non-?/, '') : w0).replace(/ies$/, 'y').replace(/s$/, '');
    const is = w === 'permanent' ? true : COL[w] ? colorsOf(c).includes(COL[w]) : new RegExp('\\b' + w + '\\b', 'i').test(typeLine(c));
    return is !== non;
  });
}
const STAY = /^((?:enchanted|equipped) [a-z]+|each permanent with an? \w+ counter on it|each land with an activated ability that isn't a mana ability|~|this [a-z]+|it)(?: .*? and)? doesn't untap during (?:your|its controller's) untap step(?: (if|unless) (.+)| and .+)?$/i;
export function staysTapped(c) {
  if (rules(/^(.+?) don't untap during their controllers' untap steps/i).some(({ x, m }) => kindFits(m[1], x, c))) return true;
  // "This creature doesn't untap during your untap step", "Enchanted creature doesn't untap … if this Aura has a net counter on it"
  for (const { x, ctl, line } of rules(/doesn't untap during/i)) {
    const q = line.match(STAY);
    if (!q) continue;
    const who = q[1].toLowerCase(); let r;
    const it = /^(?:enchanted|equipped) /.test(who) || (who === 'it' && x.attachedTo) ? x.attachedTo === c.iid
      : (r = who.match(/^each permanent with an? (\w+) counter on it$/)) ? (c.counters || {})[r[1]] > 0
        : /^each land with an activated ability that isn't a mana ability$/.test(who) ? isLand(c) && activatedAbilities(c).some((a) => a.kind !== 'mana' && !/\badd \{/i.test(a.text || ''))
          : /^(?:~|this [a-z]+|it)$/.test(who) && x.iid === c.iid;
    if (!it) continue;
    if (q[2]) {
      const cond = q[3].toLowerCase().replace(/\bthat player is the monarch\b/, 'M').replace(/\bthis (?:aura|creature|land|artifact|equipment)\b/g, '~'); let v;
      if (cond === 'M') v = G.s.monarch === c.controller;
      else if (/^(?:it|~) attacked during (?:your|its controller's) last turn$/.test(cond)) v = c.attackedTurn !== undefined && c.attackedTurn === (G.s.prevTurnOf || {})[c.controller];
      else v = evalCond(cond.replace(/^it has /, '~ has ').replace(/\bon it$/, 'on it'), { me: ctl, src: /^it has /.test(cond) ? c : x, did: [], unknown: [] }) === true;
      if (q[2].toLowerCase() === 'if' ? !v : v) continue;
    }
    return true;
  }
  return false;
}
// "Players can't untap more than one land during their untap steps" (Winter Orb, Static Orb, Smoke, Stoic Angel)
export function untapCaps(pid) {
  return rules(/^(players|you) can't untap more than (one|two|three) (.+?) during (?:their untap steps|your untap step)/i).filter(({ x, ctl, m }) => whoFits(m[1], x, ctl, pid)).map(({ x, m }) => ({ x, n: NUM[m[2].toLowerCase()], what: m[3], fits: (c) => kindFits(m[3], x, c) }));
}
// "Enchanted creature can't be the target of spells or abilities your opponents control", "Creatures can't be the targets of spells" …
export function targetBan(c, by, src) {
  if (!G.s || !c) return null;
  const foe = (ctl) => opponents(ctl).includes(by), isSpell = !!src && src.zone !== 'battlefield', cols = src && src.def ? (src.zone === 'battlefield' ? colorsOf(src) : DB[src.def].colors || []) : [];
  const COL = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  const colorFits = (words) => words.trim().split(/ or | and\/or /).some((w0) => { const w = w0.trim(), non = /^non/.test(w), k = COL[w.replace(/^non/, '')]; return k && cols.includes(k) !== non; });
  for (const { x, ctl, line } of rules(/can't be the targets? of /i)) {
    const q = line.match(/^(.*?) ?(?:gets [+-]\d+\/[+-]\d+ and )?can't be the targets? of (.+)$/i);
    if (!q || / that can target only /.test(q[2])) continue;
    const who = q[1].toLowerCase(), field = c.zone === 'battlefield';
    if (/ unless it attacked or blocked this turn$/.test(q[2]) && (c.attacking || c.blockedTurn === G.s.turn || c.attackedTurn === G.s.turn)) continue;
    const it = /^(?:~|this (?:creature|enchantment|artifact|permanent))$/.test(who) ? c.iid === x.iid && field
      : /^enchanted (?:creature|permanent)/.test(who) ? field && x.attachedTo === c.iid
        : /^creatures you control$/.test(who) ? field && isCreature(c) && c.controller === ctl
          : /^creatures$/.test(who) ? field && isCreature(c)
            : /^cards in graveyards$/.test(who) ? c.zone === 'graveyard'
              : /^lands on the battlefield and land cards in graveyards$/.test(who) ? (field && isLand(c)) || (c.zone === 'graveyard' && /\bLand\b/.test(DB[c.def].faces[0].typeLine || '')) : false;
    if (!it) continue;
    let what = q[2].toLowerCase().replace(/ and can't be enchanted by other auras$/, '').replace(/ unless it attacked .*$/, '');
    const parts = what.split(/ or (?=abilities)/); // "nongreen spells your opponents control or abilities from nongreen sources your opponents control"
    const allTheirs = /your opponents control$/.test(what);
    for (const p0 of parts) {
      if ((/your opponents control$/.test(p0) || (allTheirs && /^(?:spells|abilities)$/.test(p0))) && !foe(ctl)) continue;
      const p = p0.replace(/ your opponents control$/, '');
      let m;
      if (/^abilities$/.test(p)) { if (!isSpell) return x; continue; }
      if ((m = p.match(/^abilities from (.+?) sources$/))) { if (!isSpell && (m[1] === 'artifact' ? src && src.def && isType(src, 'Artifact') : colorFits(m[1]))) return x; continue; }
      if (/^spells$/.test(p)) { if (isSpell) return x; continue; }
      if (/^aura spells$/.test(p)) { if (isSpell && /\bAura\b/.test(DB[src.def].typeLine || DB[src.def].faces[0].typeLine || '')) return x; continue; }
      if ((m = p.match(/^(.+?) spells$/)) && isSpell && colorFits(m[1])) return x;
    }
  }
  return null;
}

// "This Equipment can be attached only to a creature with power 3 or greater" (O-Naginata), "This creature can't be equipped", "can't be enchanted by other Auras"
export function attachBan(att, host) {
  if (!att || !host || !DB[att.def]) return null;
  const m = stripName(oracle(att), att).match(/can be attached only to an? ([^.\n]+)/i);
  if (m && !matchesFilter(host, m[1].toLowerCase())) return `${cardName(att)} can be attached only to a ${m[1]}.`;
  const tl = typeLine(att), equip = /\bEquipment\b/.test(tl), aura = /\bAura\b/.test(tl);
  if (equip && /(?:^|\n)(?:~|This creature) can't be equipped/i.test(stripName(oracle(host), host))) return `${cardName(host)} can't be equipped.`;
  if (aura) {
    if (isType(host, 'Artifact') && !isCreature(host)) { const gb = cardsIn(host.controller, 'battlefield').find((x) => !x.tapped && !x.phasedOut && /noncreature artifacts you control can't be enchanted/.test(oracle(x)) && !abilitiesGone(x)); if (gb) return `${cardName(host)} can't be enchanted (${cardName(gb)}).`; } // Guardian Beast
    for (const { x, ctl, line } of rules(/can't be enchanted/i)) {
      if (/^enchanted .*can't be enchanted by other auras/i.test(line) && x.attachedTo === host.iid && x.iid !== att.iid) return `${cardName(host)} can't be enchanted (${cardName(x)}).`;
      if (/noncreature artifacts you control can't be enchanted/i.test(line) && host.controller === ctl && isType(host, 'Artifact') && !isCreature(host)) return `${cardName(host)} can't be enchanted (${cardName(x)}).`;
    }
  }
  return null;
}
// "You can't sacrifice Treasure tokens" (Quark)
export const treasureKept = (c) => rules(/^you can't sacrifice treasure tokens/i).some((r) => r.ctl === c.controller && c.token && hasSubtype(c, 'Treasure'));
// "Non-Human Werewolves you control can't transform" (Immerwolf)
export const transformBan = (c) => rules(/^non-human werewolves you control can't transform/i).some((r) => r.ctl === c.controller && hasSubtype(c, 'Werewolf') && !hasSubtype(c, 'Human'));
// "Creatures your opponents control can be the targets of spells and abilities as though they didn't have hexproof" (Nowhere to Run)
export const hexproofIgnored = (c, by) => (opponents(by).includes(c.controller) && rules(/^your opponents and permanents your opponents control with hexproof can be the targets of spells and abilities you control as though they didn't have hexproof/i).some((r) => r.ctl === by)) || rules(/^creatures your opponents control can be the targets of spells and abilities as though they didn't have hexproof/i).some((r) => r.ctl === by && isCreature(c) && opponents(by).includes(c.controller));
export const wardIgnored = (c) => rules(/ward abilities of those creatures don't trigger/i).some((r) => isCreature(c) && opponents(r.ctl).includes(c.controller));
// "Stun counters can't be removed from permanents your opponents control" (Fear of Sleep Paralysis)
export const stunKept = (c) => rules(/^stun counters can't be removed from permanents your opponents control/i).some((r) => opponents(r.ctl).includes(c.controller));

// "Artifacts and creatures your opponents control enter tapped", "Lands you control enter untapped", "As long as ~ is tapped, other permanents
// enter tapped": 'tapped', 'untapped' or null. With both, its controller picks the order, so it ends up untapped.
export function entersAs(c) {
  let out = null;
  for (const { x, ctl, m } of rules(/^(.+?) enters? (?:the battlefield )?(untapped|tapped)$/i)) {
    if (!x || x.iid === c.iid || out === 'untapped' || /^(?:~|this |it$|you may )/i.test(m[1])) continue;
    let p = m[1].trim().replace(/^other /i, ''), q;
    if ((q = p.match(/^(.+) enchanted player controls$/i))) { if (!on(x, c.controller)) continue; p = q[1]; }
    else if ((q = p.match(/^(.+) (?:your opponents control|played by your opponents)$/i))) { if (!opponents(ctl).includes(c.controller)) continue; if (/played by/.test(p) && !(c.castTurn === G.s.turn || isLand(c))) continue; p = q[1]; }
    else if ((q = p.match(/^(.+) you control$/i))) { if (c.controller !== ctl) continue; p = q[1]; }
    if ((q = p.match(/^each creature (with|without) mana value of the chosen quality$/i))) {
      if (!x.chosenMode || !isCreature(c) || (((DB[c.def].cmc || 0) % 2 === 1) === /odd/i.test(x.chosenMode)) !== (q[1].toLowerCase() === 'with')) continue;
    } else if (!p.split(/,? and |, /).some((k) => kindFits(k, x, c))) continue;
    out = m[2].toLowerCase();
  }
  return out;
}
// "Skip your draw step" (Necropotence), "Players skip their untap steps" (Stasis), "Hellbent — Skip your upkeep step if you have no cards in hand"
export function stepSkipped(pid, step) {
  for (const { x, ctl, m } of rules(/^(?:(players|each player) skips? their|skip your) (untap|upkeep|draw) steps?(?: if (.+))?$/i)) {
    if (m[2].toLowerCase() !== step || (!m[1] && ctl !== pid)) continue;
    if (m[3] && evalCond(m[3].toLowerCase(), { me: ctl, src: x, did: [], unknown: [] }) !== true) continue;
    return said(x);
  }
  return null;
}
// The Master, Multiplied: "Triggered abilities you control can't cause you to sacrifice or exile creature tokens you control." (returns the card)
export function tokenKept(c) {
  if (!G.s || !(G.s.delayNow || (G.s.effectTrig && G.s.effectCtl === c.controller)) || !isCreature(c)) return null;
  return (rules(/^triggered abilities you control can't cause you to sacrifice or exile creature tokens you control/i).find((r) => r.ctl === c.controller) || {}).x || null;
}
// "You have hexproof" (Leyline of Sanctity), "You have shroud" (Ivory Mask), "As long as ~ has a shield counter on him, you and other Heroes you control have hexproof"
export const playerShielded = (pid, by) => rules(/^you(?:(?:,| and) .+?)? have (hexproof|shroud|protection from each of your opponents)\b/i).some((r) => r.ctl === pid && (/^shroud$/i.test(r.m[1]) || opponents(pid).includes(by)));
