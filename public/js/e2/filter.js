// Object filters: "target nonblack creature an opponent controls with mana value 3 or less" → a structured filter,
// and a matcher that checks a card against it. Pure parsing; no game state is touched while parsing.
//
// A filter = { any: [conj, …], controller, zone, other, quals: [...] }  (any = OR of conjunctions)
// conj     = { types: [], subtypes: [], not: [], colors: [], notColors: [], supers: [], notSupers: [], status: [], token }

import { KEYWORDS } from './keywords.js';
const KWALT = KEYWORDS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
import { SUBTYPES } from './subtypes.js';
const TYPES = ['creature', 'artifact', 'enchantment', 'planeswalker', 'land', 'battle', 'instant', 'sorcery', 'kindred', 'permanent', 'spell', 'card'];
// type groups printed as one word: "non-outlaw creature", "historic spell"
const BATCH = { outlaw: ['assassin', 'mercenary', 'pirate', 'rogue', 'warlock'], party: ['cleric', 'rogue', 'warrior', 'wizard'] };
const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const SUPERS = ['legendary', 'basic', 'snow'];
const STATUS = ['tapped', 'untapped', 'attacking', 'blocking', 'enchanted', 'equipped', 'face-down', 'modified', 'suspected'];
// subtypes we accept as nouns/adjectives without a list of every subtype in Magic: anything capitalised in the
// printed text is a subtype; the caller passes the original casing via `orig` when it has it
const PLURAL_EXCEPT = /^(?:this|has|its|plus|was|is|his|as|us|less|toughness|colorless|status|class|aurochs|fungus|octopus|platypus|walrus|cyclops|pegasus|homunculus|mongoose|sphinx|lens)$/;

export function singular(w) {
  if (PLURAL_EXCEPT.test(w)) return w;
  if (/ies$/.test(w)) return SUBTYPES.has(w.slice(0, -1)) ? w.slice(0, -1) : w.slice(0, -3) + 'y'; // zombies → zombie, faeries → faerie
  if (/(?:ch|sh|x)es$/.test(w)) return w.slice(0, -2);
  if (/ves$/.test(w) && /(?:elves|dwarves|wolves)$/.test(w)) return w.replace(/ves$/, 'f');
  if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
  return w;
}

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
export const num = (w) => (w in NUM ? NUM[w] : /^\d+$/.test(w) ? +w : w === 'x' ? 'X' : null);

// --- trailing qualifiers, peeled off the end of the phrase one at a time ------------------------------------------
const QUALS = [
  [/ (?:that )?you control$/, (f) => { f.controller = 'you'; }],
  [/ (?:that )?you don't control$/, (f) => { f.controller = 'notyou'; }],
  [/ (?:that )?(?:an opponent controls|your opponents control|opponents control)$/, (f) => { f.controller = 'opponent'; }],
  [/ (?:that )?(?:the )?defending player controls$/, (f) => { f.controller = 'defending'; }],
  [/ (?:that )?(?:target player|target opponent|that player|that opponent) controls$/, (f, m) => { f.controller = m[0].includes('target') ? m[0].trim().replace(/ controls$/, '').replace(/^that /, '') : 'thatplayer'; }],
  [/ (?:from|in) (?:a|any|target player's|an opponent's|your|their|its owner's|that player's|each opponent's) graveyards?$/, (f, m) => { f.zone = 'graveyard'; f.zoneOwner = /your/.test(m[0]) ? 'you' : /opponent/.test(m[0]) ? 'opponent' : /target player/.test(m[0]) ? 'target player' : /that player/.test(m[0]) ? 'thatplayer' : 'any'; }],
  [/ (?:from|in) (?:all )?graveyards$/, (f) => { f.zone = 'graveyard'; f.zoneOwner = 'any'; }],
  [/ (?:from|in) (?:your|target player's|that player's|an opponent's) hand$/, (f, m) => { f.zone = 'hand'; f.zoneOwner = /your/.test(m[0]) ? 'you' : 'thatplayer'; }],
  [/ on the battlefield$/, () => {}],
  [/ (?:that )?you own$/, (f) => { f.owner = 'you'; }],
  [/ (?:that )?(?:aren't|isn't) (legendary|basic|snow)$/, (f, m) => f.quals.push({ q: 'notsuper', w: m[1] })],
  [/ (?:that )?(?:aren't|isn't) (?:a |an )?(tokens?|creatures?|artifacts?|enchantments?|lands?|planeswalkers?)$/, (f, m) => f.quals.push({ q: 'isnt', w: m[1] })],
  [/ with (?:mana value|converted mana cost) (\w+) or (less|greater|more)$/, (f, m) => f.quals.push({ q: 'mv', n: num(m[1]), cmp: m[2] === 'less' ? '<=' : '>=' })],
  [/ with (?:mana value|converted mana cost) (\w+)$/, (f, m) => f.quals.push({ q: 'mv', n: num(m[1]), cmp: '==' })],
  [/ with (power|toughness) (\w+) or (less|greater|more)$/, (f, m) => f.quals.push({ q: m[1], n: num(m[2]), cmp: m[3] === 'less' ? '<=' : '>=' })],
  [/ with (power|toughness) (\w+)$/, (f, m) => f.quals.push({ q: m[1], n: num(m[2]), cmp: '==' })],
  [/ with power or toughness (\w+) or (less|greater)$/, (f, m) => f.quals.push({ q: 'pot', n: num(m[1]), cmp: m[2] === 'less' ? '<=' : '>=' })],
  [/ (?:that's|that is) one or more colors$/, (f) => f.quals.push({ q: 'colored' })],
  [/ (?:that's|that is|that are) (?:a |an )?([\w-]+(?:(?:,| or| and|, or|, and) (?:a |an )?[\w-]+)+)$/, (f, m) => { const g = parseFilter(m[1].replace(/\b(?:a|an) /g, '')); f.quals.push(g ? { q: 'isF', f: g } : { q: 'unsupported' }); }],
  [/ (?:that's|that is) (?:a |an )?(\w+)$/, (f, m) => f.quals.push({ q: 'is', w: m[1] })],
  [/ (?:that isn't|that's not|that is not) (?:a |an )?(\w+)$/, (f, m) => f.quals.push({ q: 'isnt', w: m[1] })],
  [/ with flying$/, (f) => f.quals.push({ q: 'kw', kw: 'flying' })],
  [new RegExp(` (with|without) (${KWALT})$`), (f, m) => f.quals.push({ q: m[1] === 'with' ? 'kw' : 'nokw', kw: m[2] })],
  [/ with (?:a|one or more) ([+\-]\d\/[+\-]\d|\w+) counters? on (?:it|them)$/, (f, m) => f.quals.push({ q: 'counter', kind: m[1] })],
  // "with power less than or equal to 2", "with mana value greater than 3", "with toughness greater than its power"
  [/ with (power|toughness|mana value) (less than or equal to|greater than or equal to|less than|greater than|equal to) (.+)$/, (f, m) => {
    const cmp = { 'less than or equal to': '<=', 'greater than or equal to': '>=', 'less than': '<', 'greater than': '>', 'equal to': '==' }[m[2]];
    const k = num(m[3]);
    // a number that depends on the game ("the number of lands you control", "~'s power") is worked out when matching
    if (k === null || k === undefined || Number.isNaN(k)) return f.quals.push({ q: m[1] === 'mana value' ? 'mv' : m[1], expr: m[3], cmp });
    f.quals.push({ q: m[1] === 'mana value' ? 'mv' : m[1], n: k, cmp });
  }],
  [/ with (toughness|power) greater than its (power|toughness)$/, (f, m) => f.quals.push({ q: 'ptGreater', a: m[1] })],
  [/ with (?:power|toughness|mana value) (?:less than|greater than|equal to) .+$/, (f) => f.quals.push({ q: 'unsupported' })],
  [/ with (?:a|one or more) counters? on (?:it|them)$/, (f) => f.quals.push({ q: 'anycounter' })],
  [/ (?:that )?entered(?: the battlefield)? this turn$/, (f) => f.quals.push({ q: 'entered' })],
  [/ (?:that )?attacked this turn$/, (f) => f.quals.push({ q: 'attacked' })],
  [/ (?:that's |that are )?attacking (you|one of your opponents|an opponent)$/, (f, m) => f.quals.push({ q: 'attackingWho', who: m[1] === 'you' ? 'me' : 'opp' })],
  [/ (?:that )?(?:aren't|isn't) (enchanted|equipped|tapped|untapped|attacking|blocking)$/, (f, m) => f.quals.push({ q: 'notStatus', s: m[1] })],
  [/ with an? (even|odd) mana value$/, (f, m) => f.quals.push({ q: 'mvParity', odd: m[1] === 'odd' })],
  [new RegExp(` with ((?:(?:${KWALT}), )*(?:${KWALT}),? (?:and\\/)?or (?:${KWALT}))$`), (f, m) => f.quals.push({ q: 'kwAny', kws: m[1].split(/,? (?:and\/)?or |, /).filter(Boolean) })],
  [/ without (?:a|an|any) ([+\-]\d\/[+\-]\d |\w+ )?counters? on (?:it|them)$/, (f, m) => f.quals.push({ q: 'nocounter', kind: m[1] ? m[1].trim() : null })],
  [/ with no counters on (?:it|them)$/, (f) => f.quals.push({ q: 'nocounter', kind: null })],
  [/ (?:that|which) (?:isn't|aren't|is not|are not) (?:a |an )?((?:[\w-]+, )+(?:or |and )?[\w-]+)$/, (f, m) => { const g = parseFilter(m[1]); f.quals.push(g ? { q: 'notF', f: g } : { q: 'unsupported' }); }],
  [/ other than (?:~|this creature|this permanent|this artifact|this enchantment)$/, (f) => { f.other = true; }],
  [/ (?:that )?(?:dealt damage to you this turn)$/, (f) => f.quals.push({ q: 'unsupported', w: 'dealt damage to you this turn' })],
];

// parse a bare object phrase (no quantifier): "nonblack creature an opponent controls"
export function parseFilter(phrase, orig = phrase) {
  // a comparison against a game number ends the phrase and may contain its own "you control":
  // "creature with power less than or equal to the number of lands you control" — read it first
  {
    const cm = phrase.trim().match(/^(.+?) with (power|toughness|mana value) (less than or equal to|greater than or equal to|less than|greater than|equal to) ((?:the (?:number|total|greatest|amount)|~'s|its|your|that) .+)$/);
    if (cm) {
      const g = parseFilter(cm[1]);
      if (!g) return null;
      const cmp = { 'less than or equal to': '<=', 'greater than or equal to': '>=', 'less than': '<', 'greater than': '>', 'equal to': '==' }[cm[3]];
      g.quals.push({ q: cm[2] === 'mana value' ? 'mv' : cm[2], expr: cm[4], cmp });
      return g;
    }
  }
  const f = { any: [], controller: null, zone: 'battlefield', zoneOwner: null, other: false, quals: [] };
  let p = phrase.trim();
  for (let guard = 0; guard < 6; guard++) {
    let hit = false;
    for (const [re, fn] of QUALS) {
      const m = p.match(re);
      if (m) { fn(f, m); p = p.slice(0, m.index); hit = true; break; }
    }
    if (!hit) break;
  }
  if (/^(?:other|another) /.test(p)) { f.other = true; p = p.replace(/^(?:other|another) /, ''); }
  // disjunction of noun groups: "artifact, creature, or enchantment", "creature or planeswalker", "artifacts and enchantments"
  const groups = splitList(p);
  if (!groups) return null;
  // shared adjectives in front of a list ("nonland, nontoken permanent" is one group; "white or black creature" = colors list)
  for (const g of groups) {
    const conj = parseConj(g);
    if (!conj) return null;
    f.any.push(conj);
  }
  if (f.quals.some((q) => q.q === 'unsupported' || ((q.q === 'is' || q.q === 'isnt') && !parseConj(singular(q.w))))) return null;
  // "card" from a graveyard: a card noun means a non-battlefield zone
  if (f.any.some((c) => c.types.includes('card')) && f.zone === 'battlefield') f.zone = 'graveyard?';
  return f;
}

// "artifact, creature, or enchantment" → three groups; "white or black creature" → one group with two colors
function splitList(p) {
  const parts = p.split(/,? (?:and\/or|or|and) |, /).map((x) => x.trim()).filter(Boolean);
  if (parts.length === 1) return parts;
  // the last part carries the noun; earlier parts that are only adjectives join it ("white or black creature")
  const words = (x) => x.split(' ');
  const isNounish = (x) => words(x).some((w) => TYPES.includes(singular(w)) || /^[a-z]+$/.test(w) && !isAdj(w));
  if (parts.slice(0, -1).every((x) => !isNounish(x) && words(x).length === 1)) {
    // "nonartifact, nonblack creature": commas alone between adjectives mean all of them; "white or black creature": either
    if (!/ (?:or|and\/or) /.test(p)) return [parts.join(' ')];
    // "white or black creature": only colours combine this way; "token or Rabbit" is two separate groups
    if (parts.slice(0, -1).every((x) => x in COLORS) && words(parts.at(-1))[0] in COLORS) return [p.replace(/,? (?:and\/or|or|and) |, /g, '|OR|')];
    return parts;
  }
  // "attacking Cleric, Rogue, Warrior, or Wizard": adjectives in front of the first item apply to every bare item
  const first = words(parts[0]);
  const lead = first.slice(0, -1);
  if (lead.length && lead.every(isAdj) && parts.slice(1).every((x) => words(x).length === 1)) return parts.map((x, i) => (i === 0 ? x : [...lead, x].join(' ')));
  return parts;
}

const isAdj = (w) => w in COLORS || /^non[a-z-]+$/.test(w) || SUPERS.includes(w) || STATUS.includes(w) || ['colorless', 'multicolored', 'monocolored', 'token', 'nontoken'].includes(w);

function parseConj(g) {
  const c = { types: [], subtypes: [], not: [], colors: [], anyColor: [], notColors: [], supers: [], notSupers: [], status: [], token: null, colorless: false, multicolored: false, monocolored: false };
  // adjective alternatives joined by |OR| ("white|OR|black creature")
  const alt = g.split('|OR|');
  if (alt.length > 1) {
    const last = alt.pop();
    const head = parseConj(last);
    if (!head) return null;
    for (const a of [...alt, last.split(' ')[0]]) if (a in COLORS) head.anyColor.push(COLORS[a]);
    head.colors = head.colors.filter((x) => !head.anyColor.includes(x));
    return head;
  }
  const ws = g.split(' ').filter(Boolean);
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i], s = singular(w);
    if (w in COLORS) c.colors.push(COLORS[w]);
    else if (w === 'colorless') c.colorless = true;
    else if (w === 'multicolored') c.multicolored = true;
    else if (w === 'monocolored') c.monocolored = true;
    else if (/^non/.test(w)) {
      const x = singular(w.replace(/^non-?/, ''));
      if (x in COLORS) c.notColors.push(COLORS[x]);
      else if (SUPERS.includes(x)) c.notSupers.push(x);
      else if (x === 'token') c.token = false;
      else if (TYPES.includes(x) || SUBTYPES.has(x) || x in BATCH || x === 'historic') c.not.push(x);
      else return null;
    } else if (SUPERS.includes(w)) c.supers.push(w);
    else if (STATUS.includes(w)) c.status.push(w);
    else if (s === 'commander') { c.commander = true; if (!c.types.length && i === ws.length - 1) c.types.push('permanent'); }
    else if (s === 'token') { c.token = true; if (!c.types.length && i === ws.length - 1) c.types.push('permanent'); }
    else if (TYPES.includes(s)) c.types.push(s);
    else if (s in BATCH || s === 'historic') c.subtypes.push(s);
    else if (SUBTYPES.has(s) || SUBTYPES.has(w)) c.subtypes.push(SUBTYPES.has(s) ? s : w); // Elf, Goblin, Equipment, Aura, Vehicle…
    else return null; // a word this grammar doesn't know: don't guess
  }
  if (!c.types.length && !c.subtypes.length) return null;
  return c;
}

// quantifier + phrase: "up to two target creatures", "all nonland permanents", "each creature", "target card from a graveyard"
export function parseObjects(text) {
  let p = text.trim().replace(/\.$/, '').replace(/^up to any number of /, 'any number of ').replace(/ each$/, '');
  let m;
  // "all creatures you don't control and all planeswalkers you don't control": the union of both
  if ((m = p.match(/^(all|each) (.+?) and (?:all|each) (.+)$/))) {
    const a = parseObjects(`${m[1]} ${m[2]}`), b = parseObjects(`all ${m[3]}`);
    if (a && b && a.quant === 'all' && b.quant === 'all' && a.filter.zone === b.filter.zone && !a.filter.quals.length && !b.filter.quals.length && a.filter.controller === b.filter.controller) {
      return { quant: 'all', filter: { ...a.filter, any: [...a.filter.any, ...b.filter.any] } };
    }
  }
  if ((m = p.match(/^(?:up to (\w+)|any number of|(?!another |other )(\w+)) (other |another )?targets? (.+)$/)) || (m = p.match(/^()()(another |other )?targets? (.+)$/))) {
    const max = m[1] !== undefined && m[1] !== '' ? num(m[1]) : /^any number/.test(p) ? 99 : m[2] && num(m[2]) !== null ? num(m[2]) : 1;
    const min = /^up to|^any number/.test(p) ? 0 : max;
    const f = parseFilter(m[4]);
    if (!f) return null;
    if (m[3]) f.other = true;
    return { quant: 'target', min, max, filter: f };
  }
  if ((m = p.match(/^(all|each|every) (other |another )?(.+)$/))) {
    const f = parseFilter(m[3]);
    if (!f) return null;
    if (m[2]) f.other = true;
    return { quant: 'all', filter: f };
  }
  if (/^(?:~|this (?:creature|permanent|artifact|enchantment|land|saga|aura|equipment|card|vehicle))$/.test(p)) return { quant: 'self' };
  // a bare plural means all of them: "creatures you control", "other Rats you control", "attacking creatures"
  if ((m = p.match(/^(other |another )?(.+)$/)) && hasPluralNoun(m[2])) {
    const f = parseFilter(m[2]);
    if (f) { if (m[1]) f.other = true; return { quant: 'all', filter: f }; }
  }
  if (/^(?:it|that creature|that permanent|that card|that token|them|those creatures|those tokens|those cards)$/.test(p)) return { quant: 'ref', word: p };
  return null;
}
const pluralToSingular = (s) => s.split(' ').map((w) => (/^(?:you|your|opponents?|players?|graveyards?|its|their|has|is|this|less)$/.test(w) ? w : singular(w))).join(' ').replace(/\bopponent control\b/, 'opponents control');

function hasPluralNoun(p) {
  const head = p.split(/ (?:you|your|an?|that|with|without|on|in|from|other)\b/)[0];
  return head.split(/[ ,]+/).some((w) => w !== singular(w) && (TYPES.includes(singular(w)) || SUBTYPES.has(singular(w)) || singular(w) === 'token'));
}

// ------------------------------------------------------------------------------------------------- matching
// ctx = { me, src, R (rules module), S (state module), DB, thatPlayer, defending }
export function matches(f, c, ctx) {
  const { R, S, DB } = ctx;
  if (f.other && ctx.src && c.iid === ctx.src.iid) return false;
  if (f.zone === 'battlefield' && c.zone !== 'battlefield') return false;
  if (f.zone === 'graveyard' && c.zone !== 'graveyard') return false;
  if (f.zone === 'graveyard?' && c.zone !== 'graveyard') return false;
  if (f.zone === 'hand' && c.zone !== 'hand') return false;
  const ctl = c.zone === 'battlefield' ? c.controller : c.owner;
  if (f.controller === 'you' && ctl !== ctx.me) return false;
  if ((f.controller === 'notyou' || f.controller === 'opponent') && ctl === ctx.me) return false;
  if (f.controller === 'defending' && ctl !== ctx.defending) return false;
  if (f.controller === 'thatplayer' && ctl !== ctx.thatPlayer) return false;
  if (f.zoneOwner === 'you' && c.owner !== ctx.me) return false;
  if (f.owner === 'you' && c.owner !== ctx.me) return false;
  if (f.zoneOwner === 'opponent' && c.owner === ctx.me) return false;
  if ((f.zoneOwner === 'thatplayer' || f.zoneOwner === 'target player') && c.owner !== (ctx.chosenPlayer || ctx.thatPlayer)) return false;
  if (f.controller && /^target (?:player|opponent)$/.test(f.controller) && (c.zone === 'battlefield' ? c.controller : c.owner) !== (ctx.chosenPlayer || ctx.thatPlayer)) return false;
  if (!f.any.some((g) => conjMatch(g, c, ctx))) return false;
  for (const q of f.quals) if (!qualMatch(q, c, ctx)) return false;
  return true;
}

function conjMatch(g, c, ctx) {
  const { R, DB } = ctx;
  const tl = (R.typeLine(c) || '').toLowerCase();
  const isT = (t) => (t === 'permanent' ? c.zone === 'battlefield' || /\b(?:creature|artifact|enchantment|planeswalker|land|battle)\b/.test(tl)
    : t === 'card' ? true
    : t === 'spell' ? c.zone === 'stack'
    : t === 'creature' ? R.isCreature(c)
    : R.isType(c, t[0].toUpperCase() + t.slice(1)));
  for (const t of g.types) if (!isT(t)) return false;
  const sub = (st) => (st in BATCH ? BATCH[st].some((x) => R.hasSubtype(c, cap(x))) : st === 'historic' ? /\b(?:artifact|legendary|saga)\b/.test(tl) : R.hasSubtype(c, cap(st)));
  for (const t of g.not) if (TYPES.includes(t) ? isT(t) : sub(t)) return false;
  for (const st of g.subtypes) if (!sub(st)) return false;
  const cols = R.colorsOf(c);
  for (const x of g.colors) if (!cols.includes(x)) return false;
  if (g.anyColor.length && !g.anyColor.some((x) => cols.includes(x))) return false;
  for (const x of g.notColors) if (cols.includes(x)) return false;
  if (g.colorless && cols.length) return false;
  if (g.multicolored && cols.length < 2) return false;
  if (g.monocolored && cols.length !== 1) return false;
  for (const s of g.supers) if (!new RegExp('\\b' + s + '\\b').test(tl)) return false;
  for (const s of g.notSupers) if (new RegExp('\\b' + s + '\\b').test(tl)) return false;
  if (g.commander && !c.isCommander) return false;
  if (g.token === true && !c.token) return false;
  if (g.token === false && c.token) return false;
  for (const s of g.status) {
    if (s === 'tapped' && !c.tapped) return false;
    if (s === 'untapped' && c.tapped) return false;
    if (s === 'attacking' && !(ctx.S.G.s.combat && (ctx.S.G.s.combat.attackers || []).includes(c.iid))) return false;
    if (s === 'blocking' && !(ctx.S.G.s.combat && Object.values(ctx.S.G.s.combat.blocks || {}).flat().includes(c.iid))) return false;
    if (s === 'face-down' && !c.faceDown) return false;
    if (s === 'suspected' && !c.suspected) return false;
    // modified: equipped, enchanted by an Aura its controller controls, or has a counter
    if (s === 'modified' && !(Object.values(c.counters || {}).some((n) => n > 0) || Object.values(ctx.S.G.s.cards).some((a) => a.zone === 'battlefield' && a.attachedTo === c.iid && (ctx.R.hasSubtype(a, 'Equipment') || (ctx.R.hasSubtype(a, 'Aura') && a.controller === c.controller))))) return false;
    if ((s === 'enchanted' || s === 'equipped') && !Object.values(ctx.S.G.s.cards).some((a) => a.zone === 'battlefield' && a.attachedTo === c.iid && ctx.R.isType(a, s === 'enchanted' ? 'Enchantment' : 'Artifact'))) return false;
  }
  return true;
}
const cap = (s) => s.split('-').map((x) => x[0].toUpperCase() + x.slice(1)).join('-');

function qualMatch(q, c, ctx) {
  const { R, DB } = ctx;
  if (q.expr !== undefined && q.n === undefined) {
    const v = ctx.amount ? ctx.amount(q.expr) : null;
    if (v === null || v === undefined || Number.isNaN(+v)) return true;
    q = { ...q, n: +v };
  }
  const cmp = (v, n) => (n === 'X' ? true : q.cmp === '<=' ? v <= n : q.cmp === '>=' ? v >= n : q.cmp === '<' ? v < n : q.cmp === '>' ? v > n : v === n);
  switch (q.q) {
    case 'mv': return cmp((DB[c.def] || {}).cmc || 0, q.n === 'X' ? ctx.x ?? 0 : q.n);
    case 'power': return cmp(R.power(c), q.n);
    case 'toughness': return cmp(R.toughness(c), q.n);
    case 'ptGreater': return q.a === 'toughness' ? R.toughness(c) > R.power(c) : R.power(c) > R.toughness(c);
    case 'pot': return cmp(R.power(c), q.n) || cmp(R.toughness(c), q.n);
    case 'colored': return R.colorsOf(c).length > 0;
    case 'kw': return R.hasKw(c, q.kw);
    case 'nokw': return !R.hasKw(c, q.kw);
    case 'counter': return ((c.counters || {})[q.kind] || 0) > 0;
    case 'entered': return c.enteredTurn === ctx.S.G.s.turn;
    case 'attacked': return c.attackedTurn === ctx.S.G.s.turn;
    case 'attackingWho': { const cb = ctx.S.G.s.combat; if (!cb || !(cb.attackers || []).includes(c.iid)) return false; const d = (cb.targets || {})[c.iid]; const dp = d && ctx.S.card && ctx.S.card(d) ? ctx.S.card(d).controller : d; return q.who === 'me' ? dp === ctx.me : dp !== ctx.me; }
    case 'notStatus': return !conjMatch({ types: [], subtypes: [], not: [], colors: [], anyColor: [], notColors: [], supers: [], notSupers: [], status: [q.s], token: null }, c, ctx);
    case 'mvParity': return ((DB[c.def] || {}).cmc || 0) % 2 === (q.odd ? 1 : 0);
    case 'kwAny': return q.kws.some((k) => R.hasKw(c, k));
    case 'anycounter': return Object.values(c.counters || {}).some((n) => n > 0);
    case 'nocounter': return q.kind ? !((c.counters || {})[q.kind] > 0) : !Object.values(c.counters || {}).some((n) => n > 0);
    case 'notF': return !q.f.any.some((g) => conjMatch(g, c, ctx));
    case 'isF': return q.f.any.some((g) => conjMatch(g, c, ctx));
    case 'notsuper': return !new RegExp('\\b' + q.w + '\\b').test((R.typeLine(c) || '').toLowerCase());
    case 'is': return conjMatch(parseConjWord(q.w), c, ctx);
    case 'isnt': return !conjMatch(parseConjWord(q.w), c, ctx);
    default: return false;
  }
}
function parseConjWord(w) { return parseConj(singular(w)) || { types: [], subtypes: [w], not: [], colors: [], anyColor: [], notColors: [], supers: [], notSupers: [], status: [], token: null }; }
