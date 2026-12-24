// What an Aura or Equipment does to the card it's on when there's a condition or a limit in the sentence:
// "Enchanted creature gets +3/+3 as long as it's a Zombie. Otherwise, it gets -3/-3" (Clutch of Undeath), "Equipped creature has deathtouch during
// your turn", "It gets -5/-5 instead as long as …", "Enchanted permanent can't attack or block" (Realmbreaker's Grasp), "… can't attack you" (the Vows).
// The plain sentences ("Enchanted creature gets +2/+2 and has flying") are read by attachTo and auraGrants in effects.js.
import { DB } from './data.js';
import { G, seats, opponents } from './state.js';
import { oracle, helpers, power, toughness, abilitiesGone } from './rules.js';
import { countPhrase, kwList, eachFor } from './statics.js';
import { evalCond, statusOf, stripName, GRANTABLE } from './effects.js';

const SUBJ = '(?:enchanted|equipped) (?:creature|permanent|land|artifact|equipment|planeswalker)';
const tidy = (s) => s.trim().replace(/\.$/, '').replace(/^(?!as long as)[A-Z][\w' -]{1,30} — /, '');
// "gets +2/+2 for each … and has flying and "…"" → { p, t, each, kws, text }, or null when there's nothing of the sort in it
function gives(body) {
  const quotes = [...body.matchAll(/"([^"]+)"/g)].map((q) => q[1].replace(/,$/, '.')), b = body.replace(/"[^"]*"/g, '¤');
  const pt = b.match(/\bgets (?:an additional )?([+-]\d+)\/([+-]\d+)(?: for each (.+?))?(?=,? and (?:has|have|can|is|loses|all creatures)\b|$|,)/i), kws = [];
  for (let part of b.split(/\b(?:has|have|gains?)\b/i).slice(1)) {
    part = part.split(/,? and (?:is|are|can't|attacks|loses|gets)\b|, (?:is|can't|attacks)\b|\.|¤/i)[0];
    for (const k of kwList(part.toLowerCase().trim().replace(/(?:,|\band)\s*$/, ''))) if (GRANTABLE.test(k)) kws.push(k);
  }
  const base = b.match(/\bbase power and toughness (\d+)\/(\d+)/i), loses = b.match(/\bloses (flying|defender|trample|haste|vigilance|reach|hexproof|indestructible)\b/i);
  if (!pt && !kws.length && !quotes.length && !base && !loses) return null;
  return { p: pt ? +pt[1] : 0, t: pt ? +pt[2] : 0, ...(pt && pt[3] ? { each: pt[3] } : {}), kws, ...(quotes.length ? { text: quotes.join('\n') } : {}), ...(base ? { base: { p: +base[1], t: +base[2] } } : {}), ...(loses ? { loses: loses[1].toLowerCase() } : {}) };
}
const seen = new Map();
// { plain: the text without the sentences that have a condition, conds: [{ cond | unless, p, t, each, kws, text }] }
export function hostRules(text) {
  let v = seen.get(text);
  if (v) return v;
  const conds = [], plain = [];
  for (const line of String(text || '').split('\n')) {
    if (!new RegExp(SUBJ, 'i').test(line) || /^(?:When|Whenever|At |\{|[+−-]?\d+:|If )/.test(line) || !/as long as|otherwise|during your turn|during turns|\bunless\b|\bif it's\b/i.test(line.replace(/"[^"]*"/g, '')) || /^[^"]*\}[^"]*: /.test(line)) { plain.push(line); continue; }
    const keep = [];
    let last = null, base = null;
    for (const s0 of line.replace(/\([^)]*\)/g, '').replace(/"[^"]*"/g, (q) => q.replace(/\. /g, '.\u0001')).split(/(?<=\.) (?=[A-Z])/)) {
      const s = tidy(s0.replace(/\u0001/g, ' '));
      let m, c = null;
      if ((m = s.match(new RegExp(`^As long as (.+?), (?:it|he|she|they|that creature|${SUBJ}) (.+)$`, 'i'))) && new RegExp(SUBJ, 'i').test(s)) c = { cond: m[1], body: m[2] };
      else if ((m = s.match(new RegExp(`^During (your turn|turns other than yours), ${SUBJ} (.+)$`, 'i')))) c = { cond: /^your/.test(m[1]) ? "it is your turn" : 'it is not your turn', body: m[2] };
      else if ((m = s.match(new RegExp(`^(?:it|${SUBJ}) (.+?) (?:as long as|if (?=it's|it is)) ?(.+)$`, 'i')))) c = { cond: m[2], body: m[1] };
      else if ((m = s.match(new RegExp(`^${SUBJ} (.+?) during (your turn|turns other than yours)$`, 'i')))) c = { cond: /^your/.test(m[2]) ? 'it is your turn' : 'it is not your turn', body: m[1] };
      else if (last && (m = s.match(/^Otherwise, (?:it|enchanted creature|equipped creature) (.+)$/i))) c = { unless: last, body: m[1] };
      else if ((m = s.match(new RegExp(`^${SUBJ} (gets (?:(?!can't).)+?) unless (.+)$`, 'i')))) c = { unless: m[2], body: m[1] };
      if (!c) { keep.push(s0); const b = s.match(/ gets ([+-]\d+)\/([+-]\d+)/); if (b) base = { p: +b[1], t: +b[2] }; continue; }
      if (c.cond) last = c.cond;
      const instead = / instead\b/i.test(c.body), g = gives(c.body.replace(/ instead\b/i, ''));
      if (!g) { if (!/can't (?:attack|block)/.test(c.body)) keep.push(s0); continue; } // (attack and block limits: hostLock below reads the whole text)
      if (instead && base) { g.p -= base.p; g.t -= base.t; }
      conds.push({ ...(c.cond ? { cond: c.cond } : { unless: c.unless }), ...g });
    }
    if (keep.length) plain.push(keep.join(' '));
  }
  v = { plain: plain.join('\n'), conds };
  if (seen.size > 5000) seen.clear();
  seen.set(text, v);
  return v;
}

let deep = 0;
// is "it's a Zombie" / "its power is 3 or less" / "you control a Gate" true for this Aura or Equipment and the card it's on? (null: can't tell)
export function hostCond(cond, src, host) {
  if (deep > 2) return false;
  deep++;
  try {
    const t = stripName(cond, src).toLowerCase().trim();
    if (/ and (?=you |it's |it is )/.test(t) && !/^there /.test(t)) { const l = t.split(/ and (?=you |it's |it is )/).map((x) => hostCond(x, src, host)); return l.includes(false) ? false : l.includes(null) ? null : true; }
    if (/^it is your turn$/.test(t)) return G.s.active === src.controller;
    if (/^it is not your turn$/.test(t)) return G.s.active !== src.controller;
    let m = t.match(new RegExp(`^(?:it|he|she|${SUBJ})(?:'s| is| (?=isn't)) ?(.+)$`));
    if (m) {
      let p = m[1].replace(/^isn't /, 'not ');
      if (/ you control$/.test(p)) { if (host.controller !== src.controller) return false; p = p.replace(/ you control$/, ''); }
      const v = statusOf(host, p, src);
      if (v !== null) return v;
    }
    if ((m = t.match(/^its (power|toughness) is (\d+) or (less|greater)$/))) { const v = m[1] === 'power' ? power(host) : toughness(host); return m[3] === 'less' ? v <= +m[2] : v >= +m[2]; }
    if ((m = t.match(/^its controller (.+)$/))) {
      if (/^controls no other creatures$/.test(m[1])) return !seats().some((p) => G.s.players[p].zones.battlefield.some((i) => i !== host.iid && G.s.cards[i] && G.s.cards[i].controller === host.controller && helpers.isCreature(G.s.cards[i])));
      return evalCond('you ' + m[1].replace(/^controls\b/, 'control').replace(/^has\b/, 'have').replace(/\btheir\b/g, 'your'), { me: host.controller, src: host, did: [], unknown: [] });
    }
    if (/^another player controls /.test(t)) return host.controller !== src.controller;
    if (/^you control (?:enchanted|equipped) /.test(t)) return host.controller === src.controller;
    if (/^it shares a color with the most common color among all permanents/.test(t)) {
      const count = {}, cols = (c) => helpers.colorsOf(c);
      for (const p of seats()) for (const i of G.s.players[p].zones.battlefield) for (const k of cols(G.s.cards[i])) count[k] = (count[k] || 0) + 1;
      const top = Math.max(0, ...Object.values(count));
      return cols(host).some((k) => count[k] === top);
    }
    return evalCond(t, { me: src.controller, src, did: [], unknown: [] });
  } finally { deep--; }
}
export function hostCondOk(c, src, host) { return c.unless !== undefined ? hostCond(c.unless, src, host) === false : hostCond(c.cond, src, host) === true; }
// "for each …" on an Aura or Equipment: some count things on the creature wearing it
let snowDeep = false;
export function hostCount(each, src, host) {
  const e = each.toLowerCase().replace(/\.$/, '').replace(/^the /, '');
  let m;
  const mine = () => seats().flatMap((p) => G.s.players[p].zones.battlefield.map((i) => G.s.cards[i])).filter((c) => c && !c.phasedOut);
  if (/^(?:its mana value|equipped creature's mana value)$/.test(e)) return DB[host.def].cmc || 0;
  if ((m = e.match(/^half the number of (.+?), rounded (up|down)$/))) { const k = (countPhrase(src.controller, m[1], helpers, src.iid) || 0) / 2; return m[2] === 'up' ? Math.ceil(k) : Math.floor(k); } // Aspect of Wolf
  // Snowblind: X snow lands of the defending player (while it attacks) or of its controller; Y is X, but it never kills by itself
  if (/^snowblind [xy]$/.test(e)) {
    if (snowDeep) return 0;
    const at = host.attacking && G.s.combat && (G.s.combat.targets || {})[host.iid], tc = at && G.s.cards[at], who = !at ? host.controller : tc ? tc.protector || tc.controller : at;
    const x = mine().filter((c) => c.controller === who && /\bSnow\b/.test(helpers.typeLine(c)) && /\bLand\b/.test(helpers.typeLine(c))).length;
    if (/x$/.test(e)) return x;
    snowDeep = true;
    try { return Math.max(0, Math.min(x, helpers.toughness(host) - 1)); } finally { snowDeep = false; }
  }
  if ((m = e.match(/^(aura|equipment|aura and equipment) attached to it$/))) return mine().filter((c) => c.attachedTo === host.iid && m[1].split(' and ').some((k) => helpers.hasSubtype(c, k[0].toUpperCase() + k.slice(1)))).length;
  if ((m = e.match(/^exiled card's (power|toughness|mana value)$/))) { const x = Object.values(G.s.cards).find((c) => c.zone === 'exile' && (c.exiledWith === src.iid || c.exiledWithSrc === src.iid || c.exiledLinked === src.iid || c.exiledBy === src.iid)); return x ? (m[1] === 'mana value' ? DB[x.def].cmc : +DB[x.def].faces[0][m[1]]) || 0 : 0; }
  if (/ in its controller's (?:hand|graveyard)$/.test(e)) return countPhrase(host.controller, e.replace(/its controller's/, 'your'), helpers, host.iid) || 0;
  if ((m = e.match(/^other creature (you control|on the battlefield) that shares a creature type with it$/))) {
    const types = (c) => helpers.typeLine(c).split('—').slice(1).join(' ').trim().split(/\s+/).filter(Boolean), t = types(host);
    return mine().filter((c) => c.iid !== host.iid && helpers.isCreature(c) && (/battlefield/.test(m[1]) || c.controller === src.controller) && t.some((k) => helpers.hasSubtype(c, k))).length;
  }
  if (/^\+1\/\+1 counter on other creatures you control$/.test(e)) return mine().filter((c) => c.iid !== host.iid && c.controller === src.controller && helpers.isCreature(c)).reduce((a, c) => a + ((c.counters || {})['+1/+1'] || 0), 0);
  if (/^other creature you control$/.test(e)) return mine().filter((c) => c.iid !== host.iid && c.controller === src.controller && helpers.isCreature(c)).length;
  if (/ on it$|^of its /.test(e)) { const v = eachFor(host, e, src, helpers); if (v !== null) return v; }
  return countPhrase(src.controller, each, helpers, src.iid) || 0;
}

// ---- "enchanted creature can't attack", "can't block creatures you control", "can't attack you or planeswalkers you control"
let index = { s: null, k: null, map: new Map() };
function wornBy(c) {
  const k = `${G.s.turn}:${G.s.bfv || 0}:${seats().map((p) => G.s.players[p].zones.battlefield.length).join()}`;
  if (index.s !== G.s || index.k !== k) {
    index = { s: G.s, k, map: new Map() };
    for (const p of seats()) for (const i of G.s.players[p].zones.battlefield) { const x = G.s.cards[i]; if (x && x.attachedTo) { if (!index.map.has(x.attachedTo)) index.map.set(x.attachedTo, []); index.map.get(x.attachedTo).push(x); } }
  }
  return (index.map.get(c.iid) || []).filter((x) => x.attachedTo === c.iid && x.zone === 'battlefield' && !x.phasedOut);
}
const LOCK = /can't (attack|block)\b/i;
// The Aura or Equipment that keeps c from attacking (`other` = the player it would attack, pw = it's their planeswalker) or blocking (`other` = the attacker)
export function hostLock(c, what, other = null, pw = false) {
  if (!G.s || !c || c.zone !== 'battlefield') return null;
  for (const x of wornBy(c)) {
    const o = oracle(x);
    if (!LOCK.test(o) || abilitiesGone(x)) continue;
    for (const line of stripName(o, x).replace(/\([^)]*\)/g, '').replace(/"[^"]*"/g, '').split('\n')) {
      if (!LOCK.test(line) || !new RegExp(SUBJ, 'i').test(line) || /^(?:when|whenever|at |if )|: |this turn/i.test(line)) continue;
      let last = null;
      for (const s0 of line.split(/(?<=\.) (?=[A-Z])/)) {
        const s = tidy(s0).toLowerCase();
        const asl = s.match(/^as long as ([^,]+), /) || s.match(/ (?:as long as|if (?=it's)) ?(.+)$/), other1 = /^otherwise, /.test(s) ? last : null;
        if (asl) last = asl[1];
        const m = s.match(/can't (attack(?:, block|,? or block)?|block)(.*)$/);
        if (!m || !m[1].includes(what) || / unless /.test(m[2])) continue; // (costs to attack: combatcost.js)
        if (asl && hostCond(asl[1], x, c) !== true) continue;
        if (other1 && hostCond(other1, x, c) !== false) continue;
        const tail = m[2].replace(/ (?:as long as|if it's) .*$/, '').replace(/,? (?:and|or) (?:can't be|loses|is|crew|transform|its activated).*$/, '').replace(/^,? (?:block|or crew).*$/, '').trim();
        if (/^alone/.test(tail)) continue;
        if (!tail || /^[,.]/.test(tail)) return x;
        if (what === 'attack') { if (/^you\b/.test(tail) && other === x.controller && (!pw || /planeswalkers/.test(tail))) return x; continue; }
        if (!other) continue;
        if (/^creatures you control$/.test(tail) ? other.controller === x.controller : /^creatures with power equal to or greater than the enchanted creature's toughness$/.test(tail) ? power(other) >= toughness(c) : (G.fitsWho && G.fitsWho(other, tail, c) === true)) return x;
      }
    }
  }
  return null;
}
// is there nobody it may attack because of what it wears?
export const wornBanned = (c) => !!hostLock(c, 'attack') || opponents(c.controller).filter((p) => !G.s.players[p].lost).every((p) => hostLock(c, 'attack', p));
