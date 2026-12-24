// Attack and block restrictions that depend on more than one attacker/blocker pair:
// how many creatures one creature can block, how many can block one attacker, attacking or blocking alone, "can't attack unless …".
import { DB } from './data.js';
import { G, card, seats, opponents, inGame } from './state.js';
import { oracle, hasKw, isCreature, isLand, typeLine, power, toughness, abilitiesGone, canBlock, hasSubtype } from './rules.js';
import { matchesFilter, evalCond, subtypeWords, stripName } from './effects.js';
import { rules } from './bans.js';
import { hostCond } from './worn.js';

const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, 'ninety-nine': 99 };
const RULE = /can block (?:an additional|any number)|by more than one creature|except by (?:three|four|five|six|seven) or more|(?:attack|block) alone|only attack alone|by exactly one creature/i;
const bf = (pid) => G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut);

// permanents that hand these rules to other creatures (Brave the Sands, Familiar Ground, Echo Circlet)
let cache = { k: null, list: [] };
function givers() {
  const k = `${G.s.turn}:${G.s.bfv || 0}:${seats().map((p) => G.s.players[p].zones.battlefield.length).join()}`;
  if (cache.s !== G.s || cache.k !== k) cache = { s: G.s, k, list: seats().flatMap((p) => bf(p)).filter((x) => { const o = oracle(x); return RULE.test(o) && /(?:creatures? you control|[A-Z][a-z]+s you control|Equipped creature|Enchanted creature)/.test(o); }) };
  return cache.list;
}
// the sentences about attacking and blocking that apply to this creature right now
function linesFor(c) {
  const out = [];
  const own = oracle(c);
  const nm = DB[c.def] ? DB[c.def].name.split(' // ')[c.face || 0] || DB[c.def].name : '';
  if (RULE.test(own)) for (const s of own.split(/\n|(?<=\.)\s+/)) if (RULE.test(s) && !/^\(|(?:creatures?|[A-Z][a-z]+s) you control|^(?:Equipped|Enchanted|Target) creature|^\{|: |"/.test(s.split(/ can(?:'t)? /)[0]) && (/^(?:This|~|It\b)|[Tt]his creature|\bit has\b/.test(s) || (nm && s.includes(nm.split(/[ ,]/)[0])))) {
    const as = s.match(/^(?:[^—\n]{1,40} — )?As long as ([^,]+), /);
    if (as && condOf(as[1], c) === false) continue;
    out.push(s);
  }
  for (const x of givers()) {
    if (abilitiesGone(x)) continue;
    for (const s of oracle(x).split(/\n|(?<=\.)\s+/)) {
      if (!RULE.test(s) || /^\{|^(?:Until|Target)/.test(s)) continue;
      if (/^(?:Equipped|Enchanted) creature/.test(s)) { if (x.attachedTo === c.iid) out.push(s); continue; }
      const m = s.match(/^(?:Each creature you control|Creatures you control|([A-Z][a-z]+)s you control)((?: with [^']+?)?) can/);
      if (!m || x.controller !== c.controller) continue;
      if (m[1] && !hasSubtype(c, m[1])) continue;
      const w = m[2].trim();
      if (w) {
        const p = w.match(/^with power (\d+) or greater$/), k = w.match(/^with an? ([+a-z0-9/-]+) counter on it$/i);
        if (p ? power(c) < +p[1] : k ? !((c.counters || {})[k[1]] > 0) : /^with a counter on it$/.test(w) ? !Object.values(c.counters || {}).some((v) => v > 0) : /^with ([a-z ]+)$/.test(w) ? !hasKw(c, w.slice(5)) : true) continue;
      }
      out.push(s);
    }
  }
  return out;
}
function condOf(text, c) {
  const t = text.toLowerCase().replace(/\bthis (?:creature|artifact)\b/g, '~');
  const own = boardCond(t, c);
  if (own !== null) return own;
  const ask = (q) => { try { return evalCond ? evalCond(q, { me: c.controller, src: c, it: { iid: c.iid }, did: [], unknown: [] }) ?? null : null; } catch { return null; } };
  return ask(t) ?? ask(t.replace(/^(?:it|he|she)\b/, '~')) ?? ask(t.replace(/\b(?:it|he|she|him|her)\b/g, '~'));
}
const HOW_MANY = (w) => WORDS[w] || +w || { eight: 8, nine: 9, ten: 10 }[w] || 0;
const all = () => seats().flatMap((p) => bf(p));
// conditions about the whole board that the general reader doesn't know
function boardCond(t, c) {
  let m;
  if ((m = t.match(/^you control more (creatures|lands) than (?:defending|attacking) player$/))) { const ok = (x) => (m[1] === 'lands' ? isLand(x) : isCreature(x)); return opponents(c.controller).filter(inGame).some((d) => bf(c.controller).filter(ok).length > bf(d).filter(ok).length); }
  if ((m = t.match(/^there are (\w+) or more cards in exile$/))) return Object.values(G.s.cards).filter((x) => x.zone === 'exile').length >= HOW_MANY(m[1]);
  if ((m = t.match(/^(?:there is |there's )?(an?|another) ([a-z ]+?)(?: is)? on the battlefield$/))) return all().some((x) => !(m[1] === 'another' && x.iid === c.iid) && matchesFilter(x, m[2]));
  if ((m = t.match(/^there are (\w+) or more ([a-z]+?)s on the battlefield$/))) return all().filter((x) => matchesFilter(x, m[2])).length >= HOW_MANY(m[1]);
  if ((m = t.match(/^there are (\w+) or more counters among creatures you control$/))) return bf(c.controller).filter(isCreature).reduce((n, x) => n + Object.values(x.counters || {}).reduce((a, v) => a + Math.max(0, v), 0), 0) >= HOW_MANY(m[1]);
  if (/^(?:~|it) has a counter on (?:~|it)$/.test(t)) return Object.values(c.counters || {}).some((v) => v > 0);
  if (/^(?:~|it) has an even number of counters on (?:~|it)$/.test(t)) return Object.values(c.counters || {}).reduce((a, v) => a + Math.max(0, v), 0) % 2 === 0;
  if (/^a player has no cards in hand$/.test(t)) return seats().filter(inGame).some((p) => !G.s.players[p].zones.hand.length);
  if (/^(?:~|it|it's) paired with a creature with soulbond$/.test(t)) return !!c.pairedWith && !!card(c.pairedWith) && hasKw(card(c.pairedWith), 'soulbond');
  if ((m = t.match(/^you control (\w+) or more other ([a-z]+?)s$/)) || (m = t.match(/^you control at least (\w+) other ([a-z]+?)s$/))) return bf(c.controller).filter((x) => x.iid !== c.iid && matchesFilter(x, m[2].replace(/^wolve$/, 'wolf').replace(/^elve$/, 'elf'))).length >= HOW_MANY(m[1]);
  if ((m = t.match(/^(?:his|her|its) power is (\d+) or less$/))) return power(c) <= +m[1];
  return null;
}

// ---- who may block whom: "can't be blocked by artifact creatures", "except by creatures with flying or reach", "Cowards can't block Warriors" …
// does this blocker fit "artifact creatures", "creatures with power 3 or greater", "Walls and/or creatures with flying"? null: can't read it
export function fitsWho(b, who, a) {
  const parts = who.toLowerCase().replace(/ or (greater|less)\b/g, '_or_$1').split(/ and\/or |, (?:and |or )?| or | and /).map((x) => x.replace(/_or_/g, ' or ').trim()).filter(Boolean);
  let withKw = false, sure = true;
  for (let p of parts) {
    if (withKw && /^(?:flying|reach|defender|shadow|horsemanship)$/.test(p)) p = `creatures with ${p}`;
    const r = fitsOne(b, p, a);
    withKw = / with /.test(p);
    if (r) return true;
    if (r === null) sure = false;
  }
  return sure ? false : null;
}
function fitsOne(b, p, a) {
  let m;
  if (/more than one|(?:two|three|four|five|six|seven) or more creatures/.test(p)) return null;
  if (/^creatures with greater power$|^creatures with power greater than (?:~|this creature|that creature)'s power$/.test(p)) return power(b) > power(a);
  if (/^creatures with (?:lesser power|power less than (?:~|this creature)'s power)$/.test(p)) return power(b) < power(a);
  if ((m = p.match(/^((?:[a-z]+ )?)creatures with (power|toughness) (\d+) or (greater|less)$/))) { if (m[1] && !matchesFilter(b, `${m[1]}creature`)) return false; const v = m[2] === 'power' ? power(b) : toughness(b); return m[4] === 'greater' ? v >= +m[3] : v <= +m[3]; }
  if ((m = p.match(/^creatures with (flying|reach|defender|shadow|horsemanship|haste|trample|menace)$/))) return hasKw(b, m[1]);
  if (/^creatures with (?:no )?abilities$/.test(p)) { const has = !!oracle(b).replace(/\([^)]*\)/g, '').trim(); return /no abilities/.test(p) ? !has : has; }
  if ((m = p.match(/^creatures with (even|odd) mana values$/))) return ((DB[b.def].cmc || 0) % 2 === 0) === (m[1] === 'even');
  if (/^creatures the monarch controls$/.test(p)) return G.s.monarch === b.controller;
  if (/^creatures that don't have a name$/.test(p)) return !!b.faceDown;
  if (/^(?:creature )?tokens$/.test(p)) return !!b.token;
  if (/^creatures?$/.test(p)) return true;
  if ((m = p.match(/^non-([a-z]+)(?: creatures)?$/))) return !hasSubtype(b, m[1][0].toUpperCase() + m[1].slice(1));
  if ((m = p.match(/^((?:white|blue|black|red|green|artifact|enchantment|legendary|snow|enchanted|equipped|monocolored|multicolored|colorless|token|goaded|tapped))(?: creatures)?$/))) return matchesFilter(b, `${m[1]} creature`);
  if ((m = p.match(/^([a-z]+?)(?: creatures)?$/)) || (m = p.match(/^([a-z]+ [a-z]+?)$/))) { // a creature type: "Walls", "Eldrazi Scions", "Wolves"
    const subs = subtypeWords(m[1]);
    return subs.length ? subs.every((s) => hasSubtype(b, s)) : null;
  }
  return null;
}
const EVADE = /can't be blocked|can't (?:attack or )?block/;
const evadeSeen = new Map();
// the sentences of a card that say who can't block whom, read once per text
function evadeLines(text) {
  let v = evadeSeen.get(text);
  if (v) return v;
  v = [];
  for (const line of text.replace(/\([^)]*\)/g, '').split('\n')) {
    if (!EVADE.test(line) || /^(?:When|Whenever|At |\{|[−+\d]|•|Until)/.test(line) || /this turn|until end of turn|target |: /.test(line.replace(/(can't be blocked (?:if|as long as) [^.]*?) this turn(?=\.|$)/, '$1'))) continue;
    for (const s0 of line.split(/(?<=\.)\s+/)) {
      let s = s0.replace(/\.$/, '').replace(/^[^—.]{1,40} — /, ''), when = '', m;
      if (!EVADE.test(s)) continue;
      s = s.replace(/^(.+?) can't block and can't be blocked/, "$1 can't be blocked"); // (its own "can't block" is read in rules.js)
      if ((m = s.match(/^As long as ([^,]+), (.+)$/))) { when = m[1]; s = m[2]; }
      if ((m = s.match(/^Creatures with power (less|greater) than (?:this creature|~|[A-Z][^,.]*?)'s power can't block (it|this creature|~|him|her|creatures you control)$/i))) { v.push({ group: m[2] === 'creatures you control' ? 'creatures you control' : '', rel: m[1].toLowerCase(), when }); continue; }
      if ((m = s.match(/^Creatures with power less than the number of ([A-Z]\w+?)s you control can't block (?:this creature|it|~)$/))) { v.push({ group: '', lands: m[1], when }); continue; }
      if (/^Your opponents can't block with creatures with (even|odd) mana values$/.test(s)) { v.push({ group: 'all', by: `creatures with ${/even/.test(s) ? 'even' : 'odd'} mana values`, foes: true, when }); continue; }
      if ((m = s.match(/^(.+?) (?:gets? [^,.]*? and |has [^.]*? and |have [^.]*? and )?can't be blocked(?: (except by|by) (.+?))?(?: (as long as|if|unless) (.+))?$/))) {
        const who = m[1], self = /^(?:this creature|~|it|he|she)$/i.test(who) || !(/creature|you control/i.test(who) || /^[A-Z][a-z]+s$/.test(who));
        if (/more than one creature|or more creatures$/.test(m[3] || '')) continue;
        v.push({ group: self ? '' : who, by: m[2] === 'by' ? m[3] : '', except: m[2] === 'except by' ? m[3] : '', when: when || (m[4] && m[4] !== 'unless' ? m[5] : ''), unless: m[4] === 'unless' ? m[5] : '' });
        continue;
      }
      if ((m = s.match(/^(.+?) can't (?:attack or )?block(?: (.+))?$/)) && !/^(?:enchanted|equipped) /i.test(m[1]) && !/^(?:unless|if|alone|as long)/.test(m[2] || '')) {
        const self = /^(?:this creature|~)$/i.test(m[1]) || !(/creature|you control|opponents control/i.test(m[1]) || /^[A-Z][a-z]+s$/.test(m[1])); // Bower Passage: "Creatures with flying can't block creatures you control"
        if (/ unless |^a\b/.test(m[2] || '')) continue;
        if (self && !m[2]) continue; // "~ can't block": rules.js
        v.push({ blocker: self ? '' : m[1], what: m[2] || '', when });
      }
    }
  }
  evadeSeen.set(text, v);
  return v;
}
// is c one of "Creatures you control with power 2 or less", "Slivers", "Goaded creatures your opponents control"? (src: whose sentence it is)
export function inGroup(c, group, src) {
  let g = group.replace(/^(?:each|all) /i, '');
  if (g === 'all') return true;
  if (/^(?:enchanted|equipped) (?:creature|permanent)$/i.test(g)) return src.attachedTo === c.iid;
  if (/^other /i.test(g)) { if (c.iid === src.iid) return false; g = g.slice(6); }
  if (/ you control\b/.test(g)) { if (c.controller !== src.controller) return false; g = g.replace(/ you control\b/, ''); }
  if (/ your opponents control\b/.test(g)) { if (!opponents(src.controller).includes(c.controller)) return false; g = g.replace(/ your opponents control\b/, ''); }
  g = g.toLowerCase().trim();
  let m;
  if ((m = g.match(/^creatures that are (enchanted|equipped)$/))) g = `${m[1]} creatures`; // Infiltrator's Magemark, Song of Serenity
  if ((m = g.match(/^creatures with power or toughness (\d+) or less$/))) return power(c) <= +m[1] || toughness(c) <= +m[1];
  if (/^creatures with counters on them$/.test(g)) return Object.values(c.counters || {}).some((v) => v > 0);
  if ((m = g.match(/^creatures with ([+-]1\/[+-]1|[a-z]+) counters on them$/))) return ((c.counters || {})[m[1]] || 0) > 0;
  if (/^creatures? without flying or reach$/.test(g)) return !hasKw(c, 'flying') && !hasKw(c, 'reach');
  if (/^creature$/.test(g)) return true;
  return fitsWho(c, g.replace(/^creature with/, 'creatures with'), c) === true;
}
let evadeCache = {};
function evadeSources() {
  const k = `${G.s.turn}:${G.s.bfv || 0}:${seats().map((p) => G.s.players[p].zones.battlefield.length).join()}`;
  if (evadeCache.s !== G.s || evadeCache.k !== k) evadeCache = { s: G.s, k, list: all().filter((x) => EVADE.test(oracle(x))) };
  return evadeCache.list;
}
export function mayBlock(b, a) {
  if (!G.s) return true;
  for (const src of [...new Set([...evadeSources(), ...(EVADE.test(oracle(a)) ? [a] : []), ...(EVADE.test(oracle(b)) ? [b] : [])])]) {
    if (src.phasedOut || abilitiesGone(src)) continue;
    const nm = (DB[src.def].name || '').split(' // ')[src.face || 0] || DB[src.def].name;
    for (const r of evadeLines(oracle(src).split(nm).join('~').split(nm.split(',')[0]).join('~'))) {
      const when = () => !r.when || evadeCond(r.when, src, a, b) === true;
      if (r.blocker !== undefined) {
        if (r.blocker ? !inGroup(b, r.blocker, src) : src.iid !== b.iid) continue;
        if (r.what && !(/ you control$/.test(r.what) ? inGroup(a, r.what, src) : fitsWho(a, r.what, b) === true)) continue;
        if (when()) return false;
        continue;
      }
      if (r.foes ? !opponents(src.controller).includes(b.controller) : r.group ? !inGroup(a, r.group, src) : src.iid !== a.iid) continue;
      if (r.rel) { if ((r.rel === 'less' ? power(b) < power(src) : power(b) > power(src)) && when()) return false; continue; }
      if (r.lands) { if (power(b) < bf(src.controller).filter((x) => hasSubtype(x, r.lands)).length) return false; continue; }
      if (r.unless) { if (evadeCond(r.unless, src, a, b) === false) return false; continue; }
      if (r.by && fitsWho(b, r.by, a) !== true) continue;
      if (r.except && fitsWho(b, r.except, a) !== false) continue;
      if (when()) return false;
    }
  }
  return true;
}
function evadeCond(text, src, a, b) {
  const t = text.toLowerCase(), d = b.controller;
  let m;
  if (/^(?:it's|~ is|~'s) attacking alone$/.test(t)) { const at = (G.s.combat && G.s.combat.attackers) || []; return at.length === 1 && at[0] === a.iid; }
  if (/^all creatures defending player controls block it$/.test(t)) return null;
  if (/^defending player controls the most creatures or is tied for the most$/.test(t)) { const k = (p) => bf(p).filter(isCreature).length; return seats().filter(inGame).every((p) => k(p) <= k(d)); }
  if ((m = t.match(/^defending player has an? ([a-z]+) counter$/))) return ((G.s.players[d].counters || {})[m[1]] || G.s.players[d][m[1]] || 0) > 0;
  if ((m = t.match(/^defending player controls (\w+) or more creatures that share a creature type$/))) { const cs = bf(d).filter(isCreature), ty = new Set(cs.flatMap((x) => (typeLine(x).split('—')[1] || '').trim().split(/\s+/).filter(Boolean))); return [...ty].some((x) => cs.filter((y) => hasSubtype(y, x)).length >= HOW_MANY(m[1])); }
  if ((m = t.match(/^defending player controls (\w+) or more ([a-z ]+?)s$/))) return bf(d).filter((x) => matchesFilter(x, m[2])).length >= HOW_MANY(m[1]);
  if ((m = t.match(/^defending player controls an? (.+)$/))) return bf(d).some((x) => matchesFilter(x, m[1]));
  return condOf(text, src);
}
// "As long as you control a creature with power 4 or greater, this creature can attack as though it didn't have defender"
export function defenderLifted(c) {
  if (seats().some((p) => bf(p).some((x) => x.attachedTo === c.iid && /As long as (?:equipped|enchanted) creature has defender, it can attack as though it didn't have defender/.test(oracle(x))))) return true; // Warmonger's Chariot
  // Guardians of Oboro: "Modified creatures you control can attack as though they didn't have defender."
  for (const x of bf(c.controller)) { const g = !abilitiesGone(x) && oracle(x).match(/(?:^|\n)([A-Z][a-z]+) creatures you control can attack as though they didn't have defender/); if (g && matchesFilter(c, `${g[1].toLowerCase()} creature`)) return true; }
  const o = oracle(c).replace(/\([^)]*\)/g, '');
  for (const s of o.split(/\n|(?<=\.)\s+/)) {
    if (!/as though (?:it|he|she|they) didn't have defender/.test(s) || /^(?:When|Whenever|\{|Until)|: |can attack this turn|target /.test(s) || /creatures you control/i.test(s.split(' can ')[0].replace(/^As long as [^,]+, /, ''))) continue;
    if (/players who attacked you during their last turn/.test(s)) { if (opponents(c.controller).some((p) => { const l = (G.s.attackLog || {})[p]; return l && l.targets.includes(c.controller); })) return true; continue; }
    const m = s.match(/^(?:[^—]{1,40} — )?As long as ([^,]+), /) || s.match(/didn't have defender as long as (.+?)\.?$/);
    if (!m || condOf(m[1], c) === true) return true;
  }
  return false;
}
// "can't attack if defending player controls an untapped land", "can't attack or block if an enchantment is on the battlefield"
function barred(c, what, def) {
  for (const m of oracle(c).matchAll(/(?:^|\n|\. )([^.\n]*?)can't (attack or block|attack|block) if ([^.\n]+)/g)) {
    if (/^(?:creatures|each|your|equipped|enchanted)/i.test(m[1].trim()) || !m[2].includes(what)) continue;
    const cond = m[3];
    if (/^it attacked during your last turn$/.test(cond)) { if (c.attackedTurn && c.attackedTurn < G.s.turn && G.s.turn - c.attackedTurn <= seats().filter(inGame).length) return true; continue; }
    if (/^defending player /i.test(cond)) { if ((def ? [def] : opponents(c.controller).filter(inGame)).every((d) => defOk(c, d, cond))) return true; continue; }
    if (condOf(cond, c) === true) return true;
  }
  return false;
}

// how many attackers this creature can block at once
export function blockCapacity(b) {
  let k = 1 + (b.extraBlocksTurn && b.extraBlocksTurn.turn === G.s.turn ? b.extraBlocksTurn.n : 0);
  for (const s of linesFor(b)) {
    if (/can block any number of creatures/i.test(s)) return 99;
    const m = s.match(/can block an additional ((?:[a-z]+(?:-[a-z]+)? )?)creatures?/i);
    if (!m) continue;
    const w = s.match(/as long as (.+?)\.?$/i);
    if (w && /can block/.test(s.slice(0, w.index)) && condOf(w[1], b) === false) continue;
    let n = m[1].trim() ? WORDS[m[1].trim().toLowerCase()] || 1 : 1;
    if (/for each Equipment attached to/i.test(s)) n = seats().flatMap((p) => bf(p)).filter((x) => x.attachedTo === b.iid && hasSubtype(x, 'Equipment')).length;
    k += n;
  }
  return Math.min(k, 99);
}
// how many creatures have to block this attacker (1, or more with menace), and how many may
export function minBlockers(a) {
  let k = hasKw(a, 'menace') || /can't be blocked except by two or more creatures/i.test(oracle(a).replace(/\([^)]*\)/g, '')) ? 2 : 1;
  for (const s of linesFor(a)) { const m = s.match(/can't be blocked except by (three|four|five|six|seven) or more creatures/i); if (m) k = Math.max(k, WORDS[m[1].toLowerCase()]); }
  return k;
}
export function maxBlockers(a) {
  if (a.oneBlockerTurn === G.s.turn) return 1;
  return linesFor(a).some((s) => /can't be blocked by more than one creature|must be blocked by exactly one creature if able/i.test(s)) ? 1 : 99;
}
const alone = (c, what) => linesFor(c).some((s) => (what === 'attack' ? /can't attack (?:or block )?alone/i : /can't (?:attack or )?block alone/i).test(s) && !(/ unless (?:he|she|it) has an? \+1\/\+1 counter/i.test(s) && (c.counters || {})['+1/+1'] > 0));

// "can't attack unless …": is there anyone it could attack? With a player given, could it attack that one?
export function attackUnless(c, def) {
  const o = oracle(c);
  if (/can't attack (?:or block )?if /.test(o) && barred(c, 'attack', def)) return false;
  if (!/can't attack (?:or block )?unless/i.test(o)) return true;
  for (const m of o.matchAll(/(?:^|\n|\. )([^.\n]*?)can't attack (?:or block )?unless ([^.\n]+)/gi)) {
    if (/^(?:creatures|each|your|equipped|enchanted)/i.test(m[1].trim())) continue;
    const cond = m[2].trim();
    if (/also attacks?$|other creatures attack|\bpays?\b|\bpay \{/i.test(cond)) continue; // checked at declaration
    if (/defending player/i.test(cond)) { if (!(def ? [def] : opponents(c.controller).filter(inGame)).some((d) => defOk(c, d, cond))) return false; continue; }
    if (condOf(cond, c) === false) return false;
  }
  return true;
}
function defOk(c, d, cond) {
  { const mr = cond.toLowerCase().match(/^you control more (creatures|lands) than defending player$/); if (mr) { const k = (p) => bf(p).filter(mr[1] === 'lands' ? isLand : isCreature).length; return k(c.controller) > k(d); } }
  const P = G.s.players[d], w = cond.toLowerCase().replace(/^(?:the )?defending player /, '');
  let m;
  if (/^is poisoned$/.test(w)) return (P.poison || (P.counters || {}).poison || 0) > 0;
  if (/^is the monarch$/.test(w)) return G.s.monarch === d;
  if ((m = w.match(/^has (\w+) or more cards in their graveyard$/))) return P.zones.graveyard.length >= (WORDS[m[1]] || +m[1] || 7);
  if ((m = w.match(/^controls (.+)$/))) return m[1].split(/ or (?=an? )/).some((x) => { const ph = x.replace(/^an? /, ''); if (ph === 'enchanted permanent') return bf(d).some((y) => seats().flatMap((p) => bf(p)).some((z) => z.attachedTo === y.iid && hasSubtype(z, 'Aura'))); return bf(d).some((y) => matchesFilter(y, ph)); });
  return true;
}
export function blockUnless(b) {
  if (/can't (?:attack or )?block if /.test(oracle(b)) && barred(b, 'block')) return false;
  const m = oracle(b).match(/(?:^|\n|\. )(?:~|This creature|[A-Z][^.\n]*?) can't (?:attack or )?block unless ([^.\n]+)/);
  if (!m || /other creatures block|\bpay/i.test(m[1])) return true;
  return condOf(m[1], b) !== false;
}

// "No more than one creature can attack each combat" (Silent Arbiter, Dueling Grounds, Caverns of Despair), "No more than two creatures can attack you each combat" (Crawlspace)
const groupCaps = (verb) => (G.s ? rules(new RegExp(`^no more than (one|two) creatures? can ${verb}( you)? each combat`, 'i')).map(({ x, ctl, m }) => ({ x, n: WORDS[m[1].toLowerCase()], at: m[2] ? ctl : null })) : []);
export function tooMany(ids, targets) {
  for (const c of groupCaps('attack')) {
    if (c.at && !targets) continue;
    const k = c.at ? ids.filter((i) => targets[i] === c.at).length : ids.length;
    if (k > c.n) return `${c.x ? DB[c.x.def].name : 'An emblem'}: no more than ${c.n === 1 ? 'one creature' : 'two creatures'} can attack${c.at ? ` ${c.at === 'p' ? 'you' : 'that player'}` : ''} each combat.`;
  }
  return null;
}
// the AI keeps its strongest attackers within the limits
export function capAttackers(cb) {
  let ids = cb.attackers;
  for (const c of groupCaps('attack')) {
    const under = ids.filter((i) => !c.at || cb.targets[i] === c.at), keep = new Set([...under].sort((a, b) => (card(b) ? power(card(b)) : 0) - (card(a) ? power(card(a)) : 0)).slice(0, c.n));
    ids = ids.filter((i) => !under.includes(i) || keep.has(i));
  }
  cb.attackers = ids;
  for (const i of Object.keys(cb.targets)) if (!ids.includes(i) && !ids.includes(+i)) delete cb.targets[i];
  return ids;
}
// Declaring attackers: which ones aren't allowed as a group? Returns [{ iid, why }]
export function illegalAttackers(ids, targets) {
  const out = [];
  const nameOf = (c) => DB[c.def].name.split(' // ')[c.face || 0] || DB[c.def].name;
  for (const i of ids) {
    const c = card(i);
    if (!c) continue;
    if (ids.length < 2 && alone(c, 'attack')) out.push({ iid: i, why: `${nameOf(c)} can't attack alone.` });
    else if (ids.length > 1 && linesFor(c).some((s) => /can only attack alone/i.test(s))) out.push({ iid: i, why: `${nameOf(c)} can only attack alone.` });
    else {
      const o = oracle(c);
      const k = o.match(/can't attack unless at least (two|three) other creatures attack/i), also = o.match(/can't attack unless an? (.+?) (?:creature )?also attacks/i);
      if (k && ids.length - 1 < WORDS[k[1].toLowerCase()]) out.push({ iid: i, why: `${nameOf(c)} needs at least ${k[1]} other attackers.` });
      else if (also && !ids.some((j) => j !== i && card(j) && also[1].split(/ or /).some((w) => matchesFilter(card(j), w.replace(/^an? /, '').trim().replace(/ creature$/, '') + ' creature')))) out.push({ iid: i, why: `${nameOf(c)} can't attack unless ${/^[aeiou]/i.test(also[1]) ? 'an' : 'a'} ${also[1]} creature also attacks.` });
      else if (targets && targets[i] && G.s.players[targets[i]] && !attackUnless(c, targets[i])) out.push({ iid: i, why: `${nameOf(c)} can't attack that player.` });
    }
  }
  return out;
}
// Blocks as declared, made legal: too many attackers for one blocker, too many or too few blockers for an attacker, lone blockers
export function legalizeBlocks(blocks, note) {
  const load = {};
  for (const a of Object.keys(blocks)) {
    const ac = card(a);
    const mx = ac ? maxBlockers(ac) : 0;
    blocks[a] = [...new Set(blocks[a] || [])].filter((b) => {
      const bc = card(b);
      if (!bc || (load[b] || 0) >= blockCapacity(bc)) return false;
      load[b] = (load[b] || 0) + 1;
      return true;
    });
    if (blocks[a].length > mx) { for (const b of blocks[a].slice(mx)) load[b]--; blocks[a] = blocks[a].slice(0, mx); if (note) note(`${DB[ac.def].name} can't be blocked by more than one creature.`); }
    if (ac && blocks[a].length && blocks[a].length < minBlockers(ac)) { for (const b of blocks[a]) load[b]--; if (note) note(`${DB[ac.def].name} needs ${minBlockers(ac)} or more blockers.`); blocks[a] = []; }
    if (!blocks[a].length) delete blocks[a];
  }
  // Tromokratis: "can't be blocked unless all creatures defending player controls block it"
  for (const a of Object.keys(blocks)) { const ac = card(a); if (ac && /can't be blocked unless all creatures defending player controls block it/i.test(oracle(ac)) && card(blocks[a][0]) && bf(card(blocks[a][0]).controller).some((x) => isCreature(x) && !blocks[a].includes(x.iid))) { if (note) note(`${DB[ac.def].name} can't be blocked unless every creature blocks it.`); delete blocks[a]; } }
  for (const c of groupCaps('block')) { // Silent Arbiter, Dueling Grounds: the first blockers declared stay
    const seen = new Set();
    for (const a of Object.keys(blocks)) { blocks[a] = blocks[a].filter((b) => { if (!seen.has(b) && seen.size >= c.n) { if (note) note(`${c.x ? DB[c.x.def].name : 'An emblem'}: no more than ${c.n === 1 ? 'one creature' : 'two creatures'} can block each combat.`); return false; } seen.add(b); return true; }); if (!blocks[a].length) delete blocks[a]; }
  }
  const all = new Set(Object.values(blocks).flat());
  if (all.size === 1) { const [b] = all; if (card(b) && alone(card(b), 'block')) { if (note) note(`${DB[card(b).def].name} can't block alone.`); for (const a of Object.keys(blocks)) delete blocks[a]; } }
  return blocks;
}
// creatures with "blocks each combat if able" / "attacks or blocks each combat if able" that aren't blocking yet
// "All creatures able to block this creature do so" (Lure, Taunting Elf, Nemesis Mask), printed on the attacker or on what it wears
const LURE = /(?:^|\n|— )(?:As long as ([^,\n]+), )?(?:it gets [+-]\d+\/[+-]\d+ and )?all creatures able to block (~(?: or enchanted creature)?|this creature or enchanted creature|this creature|enchanted creature|equipped creature|it|[A-Z][^.\n]*?) do so\b/i;
export function lures(a) {
  if (!a || !G.s) return false;
  const says = (x, worn) => { if (x.phasedOut || !/able to block/.test(oracle(x))) return false; const m = stripName(oracle(x), x).match(LURE); return !!m && (/ or enchanted/i.test(m[2]) || worn === (/^(?:enchanted|equipped)/i.test(m[2]) || (/^it$/i.test(m[2]) && /^(?:enchanted|equipped) creature/i.test(m[1] || '')))) && !(m[1] && (worn && /^(?:enchanted|equipped) creature/i.test(m[1]) ? hostCond(m[1], x, a) : condOf(m[1], x)) !== true); };
  return says(a, false) || seats().some((p) => bf(p).some((x) => x.attachedTo === a.iid && says(x, true)));
}
// has to block this attacker: a lure, or "target creature blocks it this turn if able"
// Talruum Piper: "All creatures with flying able to block this creature do so."; Marble Priest: "All Walls …"
const partLure = (b, a) => { const m = /able to block/.test(oracle(a)) && !abilitiesGone(a) && stripName(oracle(a), a).match(/(?:^|\n)All (creatures with [a-z ]+|[A-Z][a-z]+s) able to block (?:~|this creature) do so/); return !!m && (/^creatures with/.test(m[1]) ? hasKw(b, m[1].slice(15)) : hasSubtype(b, m[1].replace(/s$/, ''))); };
export const drawnTo = (b, a) => b.controller !== a.controller && (lures(a) || partLure(b, a) || (b.mustBlockTurn === G.s.turn && b.mustBlockIid === a.iid));
// Invasion Plans: "All creatures block each combat if able. The attacking player chooses how each creature blocks each combat."
// (Grand Melee has the first half only)
export const plansFor = (line) => !!G.s && seats().some((p) => bf(p).some((x) => !x.phasedOut && !abilitiesGone(x) && (line === 'choose' ? /The attacking player chooses how each creature blocks each combat/ : /All creatures block each combat if able/).test(oracle(x))));
export const mustBlockEach = (b) => plansFor(true) || /(?:^|\n|\. )(?:~|This creature|[A-Z][^.\n]*?) (?:attacks or )?blocks each combat if able/.test(oracle(b));
// a creature that may block more attackers than it already does: which would it be glad to add? (the AI: kills it or stops damage, and survives)
export function extraBlockTargets(b, blocks, attackers) {
  const now = Object.entries(blocks).filter(([, v]) => v.includes(b.iid)).map(([a]) => a);
  let left = blockCapacity(b) - now.length;
  if (left <= 0) return [];
  let dmg = now.reduce((n, a) => n + Math.max(0, power(card(a))), 0);
  const out = [];
  for (const a of attackers) {
    if (left <= 0) break;
    const ac = card(a);
    if (!ac || now.includes(a) || (blocks[a] || []).length || minBlockers(ac) > 1 || !canBlock(b, ac) || hasKw(ac, 'deathtouch')) continue;
    if (dmg + Math.max(0, power(ac)) >= toughness(b) - (b.damage || 0) && !hasKw(b, 'indestructible')) continue;
    dmg += Math.max(0, power(ac));
    out.push(a);
    left--;
  }
  return isCreature(b) ? out : [];
}

// rules.js asks these through G (it loads first)
G.attackUnless = attackUnless;
G.blockUnless = blockUnless;
G.mayBlock = mayBlock;
G.fitsWho = fitsWho;
G.defenderLifted = defenderLifted;
