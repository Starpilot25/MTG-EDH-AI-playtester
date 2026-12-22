// Attack and block restrictions that depend on more than one attacker/blocker pair:
// how many creatures one creature can block, how many can block one attacker, attacking or blocking alone, "can't attack unless …".
import { DB } from './data.js';
import { G, card, seats, opponents, inGame } from './state.js';
import { oracle, hasKw, isCreature, power, toughness, abilitiesGone, canBlock, hasSubtype } from './rules.js';
import { matchesFilter, evalCond } from './effects.js';

const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, 'ninety-nine': 99 };
const RULE = /can block (?:an additional|any number)|by more than one creature|except by (?:three|four|five|six|seven) or more|(?:attack|block) alone|only attack alone/i;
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
  try { const v = evalCond ? evalCond(text.replace(/\b(?:this creature|this artifact|it|he|she)\b/gi, '~').toLowerCase(), { me: c.controller, src: c }) : null; return v; } catch { return null; }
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
  return linesFor(a).some((s) => /can't be blocked by more than one creature/i.test(s)) ? 1 : 99;
}
const alone = (c, what) => linesFor(c).some((s) => (what === 'attack' ? /can't attack (?:or block )?alone/i : /can't (?:attack or )?block alone/i).test(s) && !(/ unless (?:he|she|it) has an? \+1\/\+1 counter/i.test(s) && (c.counters || {})['+1/+1'] > 0));

// "can't attack unless …": is there anyone it could attack? With a player given, could it attack that one?
export function attackUnless(c, def) {
  const o = oracle(c);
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
  const P = G.s.players[d], w = cond.toLowerCase().replace(/^(?:the )?defending player /, '');
  let m;
  if (/^is poisoned$/.test(w)) return (P.poison || (P.counters || {}).poison || 0) > 0;
  if (/^is the monarch$/.test(w)) return G.s.monarch === d;
  if ((m = w.match(/^has (\w+) or more cards in their graveyard$/))) return P.zones.graveyard.length >= (WORDS[m[1]] || +m[1] || 7);
  if ((m = w.match(/^controls (.+)$/))) return m[1].split(/ or (?=an? )/).some((x) => { const ph = x.replace(/^an? /, ''); if (ph === 'enchanted permanent') return bf(d).some((y) => seats().flatMap((p) => bf(p)).some((z) => z.attachedTo === y.iid && hasSubtype(z, 'Aura'))); return bf(d).some((y) => matchesFilter(y, ph)); });
  return true;
}
export function blockUnless(b) {
  const m = oracle(b).match(/(?:^|\n|\. )(?:~|This creature|[A-Z][^.\n]*?) can't (?:attack or )?block unless ([^.\n]+)/);
  if (!m || /other creatures block|\bpay/i.test(m[1])) return true;
  return condOf(m[1], b) !== false;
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
  const all = new Set(Object.values(blocks).flat());
  if (all.size === 1) { const [b] = all; if (card(b) && alone(card(b), 'block')) { if (note) note(`${DB[card(b).def].name} can't block alone.`); for (const a of Object.keys(blocks)) delete blocks[a]; } }
  return blocks;
}
// creatures with "blocks each combat if able" / "attacks or blocks each combat if able" that aren't blocking yet
export const mustBlockEach = (b) => /(?:^|\n|\. )(?:~|This creature|[A-Z][^.\n]*?) (?:attacks or )?blocks each combat if able/.test(oracle(b));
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
