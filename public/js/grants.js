// Abilities one permanent gives another: 'Other Zombies have "{B}: Regenerate this permanent."', 'All creatures have "At the beginning of your
// upkeep, …"', "Creatures you control … have all activated abilities of all creature cards exiled with ~" (Agatha's Soul Cauldron, Necrotic Ooze).
// rules.js adds these lines to a card's text, so everything that reads the text (triggers, abilities, statics) sees them.
import { DB } from './data.js';
import { G, seats, opponents, cardsIn, zoneOf } from './state.js';
import { abilitiesGone, typeLine, isCreature, isLand, isType, hasSubtype, hasKw, protections, helpers } from './rules.js';
import { countPhrase } from './statics.js';
import { evalCond, stripName } from './effects.js';
import { thing } from './replace.js';

export let depth = 0; // >0 while working grants out: texts read meanwhile leave the grants off, and aren't cached
const GIVES = /^(?:As long as ([^,]+), )?((?:All |Each |Other |Another )?[^".:]*?)(?: gets? [+-]\d+\/[+-]\d+ and)? (?:has|have) ((?:[a-z][a-z ,]*?(?: and|,) )?"[^"]+"(?:,? and "[^"]+")*)/;
const BORROWS = /^(?:As long as (.+?), )?([^".:]*?) (?:has|have) all (?:activated|loyalty) (and triggered )?abilities of (.+?)(?:\.|$| and gets )/;
const NOT_HERE = /^[^:]*:\s*Add\b|^bands with/; // mana abilities are read by grantedManaText (rules.js)
const parsed = new Map();
function givesOf(def, faceIdx) {
  const key = def + '|' + faceIdx;
  let v = parsed.get(key);
  if (v) return v;
  v = [];
  const d = DB[def], f = d && (d.faces[faceIdx] || d.faces[0]);
  if (f && /\b(?:has|have)\b[^\n]*(?:"|all activated|all loyalty|the loyalty abilities of|outlast|modular|living weapon|exploit)/.test(f.oracle || '')) {
    for (const l0 of stripName(f.oracle, { def, face: faceIdx }).replace(/\([^)]*\)/g, '').split('\n')) {
      const l = l0.replace(/^(?!Max speed|Solved)[A-Z][\w' -]* — (?=As long as )/, '').replace(/^(?!Max speed|Solved)[A-Z][\w' -]* — (?!.*: )/, '').trim();
      if (/^(?:When|Whenever|At |•|Until|During|[+−-]?[\dX]+:)/.test(l)) continue;
      let m;
      if (/^Each other planeswalker you control has the loyalty abilities of ~\.?$/.test(l)) v.push({ cond: '', subj: 'other planeswalkers you control', from: 'itself, for planeswalkers' }); // Kasmina, Enigma Sage
      else if ((m = l.match(/^(?:Each |All )?([^".:]*?) (?:has|have) (outlast (?:\{[^}]+\})+|modular \d+|living weapon|exploit)\.?$/i))) v.push({ cond: '', subj: m[1].replace(/^([Oo]ther )/, 'other '), abilities: [m[2][0].toUpperCase() + m[2].slice(1)] }); // Arcus Acolyte, Blaster, Ekthi
      else if (/^As long as ~ is enchanted, equipped, and has a counter on it, ~ has "/.test(l)) v.push({ cond: '~ is enchanted, equipped, and has a counter on it', subj: '~', abilities: [l.match(/"([^"]+)"/)[1]] }); // Kosei
      else if ((m = l.match(BORROWS))) v.push({ cond: m[1], subj: m[2], trig: !!m[3], from: m[4], once: /only once each turn/i.test(l) });
      else if ((m = l.match(/^As long as ([^,]+), (?:~|this [a-z]+|it|he|she)(?= )([^"]*?)\b(?:has|and) "/)) && !/\b(?:enchanted|equipped) (?:creature|permanent|artifact|land)/i.test(m[1]) && /\bhas\b/.test(l)) v.push({ cond: m[1], subj: '~', abilities: [...l.matchAll(/"([^"]+)"/g)].map((x) => x[1]) }); // "Threshold — As long as …, this creature gets +1/+1 and has "…""
      else if ((m = l.match(GIVES)) && [...m[3].matchAll(/"([^"]+)"/g)].some((x) => !NOT_HERE.test(x[1])) && !/^(?:it|they|enchanted|equipped|the token|you may|each of those|both creatures)\b|\btokens?\b(?! you control)|except/i.test(m[2])) v.push({ cond: m[1], subj: m[2].replace(/^(?:All|Each) /, '').replace(/ (?:is|are) .+? in addition to (?:its|their) other (?:creature |land |card )?types,? and$/, ''), abilities: [...[...l.replace(/"[^"]*"/g, '').matchAll(/\bequip ((?:[A-Z][a-z]+ )?(?:\{[^}]+\})+)/g)].map((x) => `Equip ${x[1]}`), ...m[3].matchAll(/"([^"]+)"/g)].map((x) => x[1]).filter((x) => m[1] || !NOT_HERE.test(x)) });
    }
  }
  parsed.set(key, v);
  return v;
}
const hasGives = new Map();
const mayGive = (def) => { let v = hasGives.get(def); if (v === undefined) hasGives.set(def, (v = !!DB[def] && DB[def].faces.some((f, i) => givesOf(def, i).length > 0))); return v; };
const srcCache = new WeakMap(); // player -> the permanents that give something, rebuilt when that battlefield changes
function givers(pid) {
  const P = G.s.players[pid], bf = P.zones.battlefield;
  let e = srcCache.get(P);
  if (!e || e.bf !== bf || e.n !== bf.length || e.last !== bf[bf.length - 1]) srcCache.set(P, (e = { bf, n: bf.length, last: bf[bf.length - 1], ids: bf.filter((i) => G.s.cards[i] && mayGive(G.s.cards[i].def)) }));
  return e.ids;
}
// is anything on the battlefield giving abilities away? (then no card's text can be remembered on its own)
export const anyGiver = () => seats().some((p) => givers(p).length > 0);
const same = (t) => t.replace(/\bthis (?:creature|permanent|artifact|enchantment|land|planeswalker|vehicle|equipment)\b/gi, '~').replace(/^\[([^\]]+)\]:/, '$1:').replace(/[.\s]+$/, '').toLowerCase();

// the extra lines for this permanent ('' when there are none). have: its text so far
export function grantedLines(inst, have) {
  if (!G.s || inst.zone !== 'battlefield' || depth > 0) return '';
  let out = '', known = null;
  const add = (line, once) => {
    if (!known) known = same(have.split('\n').join('\u0001')).split('\u0001').map(same);
    const s = same(line);
    if (known.includes(s)) return;
    known.push(s);
    out += '\n' + line.replace(/\bthis (?:creature|permanent|artifact|enchantment|land|planeswalker)\b/gi, '~').replace(/^\[([^\]]+)\]:/, '$1:') + (once && !/once each turn/i.test(line) ? ' Activate only once each turn.' : '');
  };
  depth++;
  try {
    for (const pid of seats()) for (const i of givers(pid)) {
      const x = G.s.cards[i];
      if (!x || x.phasedOut || x.faceDown || abilitiesGone(x)) continue;
      for (const g of givesOf(x.def, x.face || 0)) {
        if (!fits(inst, g.subj, x)) continue;
        if (g.cond && !(/^(?:~|this [a-z]+) is on the battlefield$/i.test(g.cond) || evalCond(g.cond.toLowerCase(), { me: x.controller, src: x, did: [], unknown: [] }) === true)) continue;
        if (g.abilities) { for (const a of g.abilities) add(a.replace(/,$/, '.')); continue; }
        for (const c of lenders(g.from, x)) if (c.iid !== inst.iid) for (const l of /planeswalkers/.test(g.from) ? loyaltyOf(c, inst) : abilitiesOf(c, inst, g.trig, /except mana/i.test(g.from))) add(l, g.once);
      }
    }
  } finally { depth--; }
  return out;
}
function fits(c, subj, x) {
  { const w = subj.match(/^(?:~|this creature) and (other .+)$/i); if (w) return c.iid === x.iid || fits(c, w[1], x); } // Henry Wu
  { const w = subj.match(/^(.+?) without an? (\S+) counter on (?:it|them)$/i); if (w) return !((c.counters || {})[w[2]] > 0) && fits(c, w[1], x); } // Arcus Acolyte
  if (/^(?:~|this [a-z]+|it)$/i.test(subj)) return c.iid === x.iid;
  if (/^commander creatures you own$/i.test(subj)) return !!c.isCommander && c.owner === x.controller && isCreature(c);
  if (/^(?:creatures?|permanents?|artifacts?) that|same name/i.test(subj)) return false;
  const nots = [];
  const s = subj.replace(/\bnon-([A-Z]\w+)\b,?/g, (m, w) => { nots.push(w); return ''; }).replace(/\s+/g, ' ').trim();
  return !nots.some((w) => hasSubtype(c, w)) && thing(c, s, x, x.controller);
}
// whose abilities are borrowed
function lenders(from, x) {
  const all = Object.values(G.s.cards), field = () => seats().flatMap((p) => cardsIn(p, 'battlefield')).filter((c) => !c.phasedOut && !c.faceDown), front = (c) => (DB[c.def].faces[0] || {}).typeLine || '';
  let q;
  const w = from.replace(/^all /i, '').replace(/ except .*$/i, '').trim();
  const linked = (c) => c.zone === 'exile' && (c.exiledWith === x.iid || c.exiledLinked === x.iid || c.exiledWithSrc === x.iid || c.exiledBy === x.iid);
  if ((q = w.match(/^(?:(\w+) )?cards? exiled with (?:it|~|this [a-z]+)$/i))) return all.filter((c) => linked(c) && (!q[1] || new RegExp('\\b' + q[1] + '\\b', 'i').test(front(c))));
  if (/^the exiled card$/i.test(w)) return all.filter(linked);
  if ((q = w.match(/^cards(?: you own)? in exile with (\w+) counters on them$/i))) return all.filter((c) => c.zone === 'exile' && (c.counters || {})[q[1]] > 0 && (!/you own/.test(w) || c.owner === x.controller));
  if ((q = w.match(/^(\w+) cards in (all graveyards|your graveyard)$/i))) return (/^all/.test(q[2]) ? seats() : [x.controller]).flatMap((p) => cardsIn(p, 'graveyard')).filter((c) => new RegExp('\\b' + q[1] + '\\b', 'i').test(front(c)) || hasSubtype(c, q[1]));
  if (/^that card$/i.test(w)) { const lib = zoneOf(x.controller, 'library'); return lib.length ? [G.s.cards[lib[lib.length - 1]]] : []; }
  if (w === 'itself, for planeswalkers') return [x];
  if (/^other planeswalkers on the battlefield$/i.test(w)) return field().filter((c) => c.iid !== x.iid && isType(c, 'Planeswalker')); // Nicol Bolas, Dragon-God
  if (/^lands on the battlefield$/i.test(w)) return field().filter(isLand);
  if (/^creatures you control that don't have the same name as/i.test(w)) return field().filter((c) => c.controller === x.controller && isCreature(c) && DB[c.def].name !== DB[x.def].name);
  if (/^each other creature with a \+1\/\+1 counter on it$/i.test(w)) return field().filter((c) => c.iid !== x.iid && isCreature(c) && (c.counters || {})['+1/+1'] > 0);
  if ((q = w.match(/^(legendary )?(creatures|lands|artifacts) (you control|your opponents control)$/i))) return field().filter((c) => (/^you /.test(q[3]) ? c.controller === x.controller : opponents(x.controller).includes(c.controller)) && isType(c, q[2][0].toUpperCase() + q[2].slice(1, -1)) && (!q[1] || /\bLegendary\b/.test(typeLine(c))));
  return [];
}
const loyaltyOf = (c, inst) => { const f = DB[c.def].faces[c.face || 0] || DB[c.def].faces[0], own = DB[inst.def].name.split(' // ')[0]; return (f.oracle || '').split('\n').filter((l) => /^[+−-]?[\dX]+: /.test(l)).map((l) => l.split(f.name).join(own).split(f.name.split(',')[0]).join(own.split(',')[0])); };
function abilitiesOf(c, inst, trig, noMana) {
  const f = DB[c.def].faces[c.face || 0] || DB[c.def].faces[0], own = DB[inst.def].name.split(' // ')[0], out = [];
  for (const l0 of (f.oracle || '').replace(/\([^)]*\)/g, '').split('\n')) {
    const l = l0.trim(), isTrig = /^(?:[A-Z][\w' ]{1,30} — )?(?:When|Whenever|At)\b/.test(l);
    if (isTrig ? !trig : !/^[^".]*(?:\{[^}]+\}|\b(?:Pay|Sacrifice|Discard|Remove|Exile|Tap|Return|Untap)\b)[^".:]*: /.test(l) || /^(?:Equip|Crew|Craft|Level|Ninjutsu|Cycling)/.test(l) || /: Level \d/.test(l)) continue;
    if (noMana && /: Add\b/.test(l)) continue;
    out.push(l.split(f.name).join(own).split(f.name.split(',')[0]).join(own.split(',')[0]));
  }
  // a basic land type's mana ability isn't printed (Manascape Refractor, Mirran Safehouse)
  if (!noMana) for (const [t, k] of [['Plains', 'W'], ['Island', 'U'], ['Swamp', 'B'], ['Mountain', 'R'], ['Forest', 'G']]) if (new RegExp('\\b' + t + '\\b').test((f.typeLine || '').split('—')[1] || '')) out.push(`{T}: Add {${k}}.`);
  return out;
}

// ---- abilities given to cards that aren't on the battlefield: "Artifact spells you cast have convoke" (Chief Engineer),
// "Each creature card in your graveyard has unearth {2}{B}" (Sedris), "The first spell you cast each turn has cascade" (Maelstrom Nexus)
const SPELLS = /^(During your turn, )?(?:Each |(The first )|All )?(.*?)\bspells? you (?:cast|control)(?: from (your hand|exile|your graveyard|anywhere other than your hand))?( each turn| during each of your turns)?(?: with mana value (\d+|X) or (greater|less))?(?: that's ([a-z ]+?))? (?:has|have|gain) (.+)$/i;
const CARDS = /^(During your turn, )?(?:Each |All )?(.*?) cards? (?:in (your|each player's) (hand|graveyard)(?: without foretell)?|(you own) that (?:aren't|isn't) on the battlefield)(?: that's (?:an? )?([A-Za-z ,/]+?))? (?:has|have) (.+)$/i;
const WORDS = ['convoke', 'improvise', 'delve', 'cascade', 'demonstrate', 'storm', 'rebound', 'split second', 'flash', 'lifelink', 'deathtouch', 'retrace', 'jump-start', 'conspire', 'assist'];
const cardRules = new Map();
function cardRulesOf(def, faceIdx) {
  const key = `${def}|${faceIdx}`;
  let v = cardRules.get(key);
  if (v) return v;
  v = [];
  const d = DB[def], f = d && (d.faces[faceIdx] || d.faces[0]);
  if (f && /\b(?:spells?|cards?)\b[^\n]*\b(?:has|have|gain)\b/i.test(f.oracle || '')) for (const l0 of stripName(f.oracle, { def, face: faceIdx }).replace(/\([^)]*\)/g, '').split('\n')) {
    const l = l0.replace(/^(?!Max speed|Solved)[A-Z][\w' -]* — /, '').trim();
    if (/^(?:When|Whenever|At |•|Until|This spell|~|If |As long|[+−-]?[\dX]+:)|^[^"]*: |"|sticker|to cast/.test(l)) continue;
    let m, r = null;
    if ((m = l.match(SPELLS))) r = { spell: true, turn: !!m[1], first: !!m[2], subj: m[3].trim(), from: m[4] || '', firstOwn: /during/.test(m[5] || ''), mv: m[6] ? [/x/i.test(m[6]) ? (m[9].match(/, where X is (?:the )?([^.]+)/i) || [])[1] || '0' : +m[6], m[7]] : null, extra: m[8] || '', gives: /x/i.test(m[6] || '') ? m[9].replace(/, where X is [^.]+/i, '') : m[9] };
    else if ((m = l.match(CARDS))) r = { turn: !!m[1], subj: m[2].trim(), zone: m[5] ? 'any' : m[4], all: /each/.test(m[3] || ''), extra: m[6] || '', gives: m[7] };
    if (r) v.push(r);
  }
  cardRules.set(key, v);
  return v;
}
const mayCard = new Map();
const givesCards = (def) => { let v = mayCard.get(def); if (v === undefined) mayCard.set(def, (v = !!DB[def] && DB[def].faces.some((f, i) => cardRulesOf(def, i).length > 0))); return v; };
const cardSrc = new WeakMap();
function cardGivers(pid) {
  const P = G.s.players[pid], bf = P.zones.battlefield;
  let e = cardSrc.get(P);
  if (!e || e.bf !== bf || e.n !== bf.length || e.last !== bf[bf.length - 1]) cardSrc.set(P, (e = { bf, n: bf.length, last: bf[bf.length - 1], ids: bf.filter((i) => G.s.cards[i] && givesCards(G.s.cards[i].def)) }));
  return e.ids;
}
export const anyCardGiver = () => seats().some((p) => cardGivers(p).length > 0);
const NCOL = { two: 2, three: 3, four: 4 };
// the keyword lines a card in a hand, graveyard, exile … or on the stack has been given
export function cardLines(c, have) {
  if (!G.s || !c.zone || c.zone === 'battlefield' || depth > 0) return '';
  const me = c.zone === 'stack' ? c.controller || c.owner : c.owner, d = DB[c.def], f = d.faces[c.face || 0] || d.faces[0], out = [];
  if (/\bLand\b/.test((f.typeLine || '').split('—')[0]) && !seats().some((p) => cardGivers(p).length)) return '';
  depth++;
  try {
    for (const pid of seats()) for (const i of cardGivers(pid)) {
      const x = G.s.cards[i];
      if (!x || x.phasedOut || x.faceDown || abilitiesGone(x)) continue;
      for (const r of cardRulesOf(x.def, x.face || 0)) {
        if (!(r.all || me === x.controller)) continue;
        if ((r.turn || r.firstOwn) && G.s.active !== x.controller) continue;
        const from = c.zone === 'stack' ? c.castFrom || 'hand' : c.zone, types = f.typeLine || '';
        if (r.spell) {
          if (/\bLand\b/.test(types.split('—')[0])) continue;
          if (r.from && !(r.from === 'your hand' ? from === 'hand' : r.from === 'exile' ? from === 'exile' : r.from === 'your graveyard' ? from === 'graveyard' : from !== 'hand')) continue;
          if (r.first) {
            const cast = (((G.s.ts || {})[me] || {}).castSpells || []).filter((q) => (!r.subj || r.subj.toLowerCase().split(/ or | and /).some((w) => w.split(' ').every((z) => (/^non/.test(z) ? !new RegExp(z.slice(3), 'i').test(q.tl || '') : z === 'historic' ? /Legendary|Artifact|Saga/.test(q.tl || '') : new RegExp(z, 'i').test(q.tl || ''))))) && (!r.from || (r.from === 'exile' ? q.from === 'exile' : q.from !== 'hand'))).length;
            if (cast > (c.zone === 'stack' ? 1 : 0)) continue;
          }
          if (r.mv && typeof r.mv[0] === 'string') { const n = countPhrase(x.controller, r.mv[0], helpers, x.iid) || 0; if (r.mv[1] === 'greater' ? (d.cmc || 0) < n : (d.cmc || 0) > n) continue; } // Abaddon the Despoiler
          else if (r.mv && !(r.mv[1] === 'greater' ? (d.cmc || 0) >= r.mv[0] : (d.cmc || 0) <= r.mv[0])) continue;
        } else if (r.zone !== 'any' && c.zone !== r.zone) continue;
        let q;
        if (r.extra) {
          const n = (d.colors || []).length;
          if ((q = r.extra.match(/^exactly (two|three|four) colors$/))) { if (n !== NCOL[q[1]]) continue; } else if (/^one or more colors$/.test(r.extra)) { if (!n) continue; } else if (!r.extra.split(/,? (?:and\/or|or|and) |, /).some((t) => hasSubtype(c, t.trim()))) continue;
        }
        const subj = r.subj.replace(/ cards\b/g, '').replace(/^Nonland$/, 'nonland').replace(/^(\w+) or (\w+) instant or sorcery$/, '$1 instant or $2 instant or $1 sorcery or $2 sorcery').replace(/^(\w+) instant (?:and|or) sorcery$/, '$1 instant or $1 sorcery');
        if (/without foretell$/.test(r.subj) && /^Foretell/m.test(f.oracle || '')) continue;
        if (subj && !/^nonland/i.test(subj) && !(/^commander$/i.test(subj) ? c.isCommander : thing({ ...c, zone: 'hand' }, `${subj.replace(/ without foretell$/, '')} card`, x, x.controller))) continue;
        if (/^nonland/i.test(subj) && (/\bLand\b/.test(types.split('—')[0]) || (/permanent/.test(subj) && /Instant|Sorcery/.test(types)))) continue;
        for (const line of render(r.gives, f.manaCost || d.manaCost || '', d)) if (!out.includes(line) && !new RegExp(`(?:^|\\n)${line.split(/[ —]/)[0]}\\b`, 'i').test(have)) out.push(line);
      }
    }
  } finally { depth--; }
  return out.length ? '\n' + out.join('\n') : '';
}
function render(gives, cost, d) {
  const g = gives.replace(/\.\s*$/, ''), first = g.split('. ')[0];
  const eq = g.match(/cost is equal to (?:its|the card's|that card's) mana cost(?: reduced by \{(\d+)\})?( plus exile three other cards from your graveyard)?/i);
  let c = cost, m;
  if (eq && eq[1]) c = cost.replace(/\{(\d+)\}/, (x, n) => (+n - +eq[1] > 0 ? `{${+n - +eq[1]}}` : '')) || '{0}';
  if ((m = first.match(/^(evoke|offspring) ((?:\{[^}]+\})+) as you cast them$/))) return [`${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}`];
  if ((m = first.match(/^([a-z][a-z-]*(?: second)?) (\{.+\}|\d+)$/i))) return [`${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}`.replace(/\{X\}/, `{${d.cmc || 0}}`)];
  if (/^affinity for /.test(first)) return [`A${first.slice(1)}`];
  if ((m = first.match(/^encore \{X\}, where X is its mana value$/))) return [`Encore {${d.cmc || 0}}`];
  if (eq) { const k = first.split(' ')[0]; if (!cost) return []; return eq[2] ? [`${k[0].toUpperCase()}${k.slice(1)}—${c}, Exile three other cards from your graveyard.`] : [`${k[0].toUpperCase()}${k.slice(1)} ${c}`]; }
  return first.split(/,? and |, /).filter((k) => WORDS.includes(k)).map((k) => k[0].toUpperCase() + k.slice(1));
}

// "As long as a card exiled with ~ has flying, ~ has flying. The same is true for first strike, protection, landwalk …"
// (Cairn Wanderer, Rayami, Urborg Scavengers, Soulflayer, Death-Mask Duplicant, Eater of Virtue, Escaped Shapeshifter): the keywords it has now.
const shares = new Map();
function shareOf(def) {
  let v = shares.get(def);
  if (v === undefined) {
    v = null;
    const d = DB[def];
    for (const f of (d && d.faces) || []) {
      const l = stripName(f.oracle || '', { def, face: d.faces.indexOf(f) }).split('\n').find((x) => /\bhas flying\b[^\n]*The same is true for/.test(x) && !/^(?:When|Whenever|At )|until end of turn|you removed/i.test(x)), m = l && l.match(/The same is true for ([^.]+)/);
      if (!m) continue;
      const from = /exiled creature card with a blood counter/.test(l) ? 'blood' : /exiled card used to craft/.test(l) ? 'craft' : /delve ability/.test(l) ? 'delve' : /in a graveyard/.test(l) ? 'graveyard' : /opponent controls a creature/.test(l) ? 'foes' : /exiled with/.test(l) ? 'exiled' : null;
      if (from) v = { from, kws: ['flying', ...m[1].split(/,? and |, /).map((k) => k.trim())], worn: /equipped creature has flying/.test(l) };
    }
    shares.set(def, v);
  }
  return v;
}
let sharing = 0;
export function sharedKws(c) {
  if (!G.s || sharing) return [];
  const out = new Set(), take = (src, r) => {
    const all = Object.values(G.s.cards), nm = DB[src.def].name;
    const pool = r.from === 'craft' ? (src.craftedFrom || []).map((x) => (typeof x === 'object' ? x : G.s.cards[x])).filter(Boolean)
      : r.from === 'foes' ? opponents(src.controller).flatMap((p) => cardsIn(p, 'battlefield')).filter((x) => !x.phasedOut && isCreature(x) && DB[x.def].name !== nm)
        : all.filter((x) => (r.from === 'graveyard' ? x.zone === 'graveyard' : x.zone === 'exile') && (r.from === 'graveyard' ? /\bCreature\b/.test(typeLine(x)) : r.from === 'blood' ? (x.counters || {}).blood > 0 && /\bCreature\b/.test(typeLine(x)) : r.from === 'delve' ? x.delvedFor === src.iid && /\bCreature\b/.test(typeLine(x)) : [x.exiledWith, x.exiledLinked, x.exiledWithSrc, x.exiledBy].includes(src.iid)));
    for (const x of pool) for (const k of r.kws) {
      if (/^protection/.test(k)) for (const p of protections(x)) { if (!/any color/.test(k) || /^(?:white|blue|black|red|green|each color|all colors)$/.test(p)) out.add(`protection from ${p}`); }
      else if (k === 'landwalk') { for (const w of ['plainswalk', 'islandwalk', 'swampwalk', 'mountainwalk', 'forestwalk', 'desertwalk', 'nonbasic landwalk', 'legendary landwalk']) if (hasKw(x, w)) out.add(w); }
      else if (hasKw(x, k)) out.add(k);
    }
  };
  const own = shareOf(c.def);
  sharing++;
  try {
    if (own && !own.worn && !c.faceDown) take(c, own);
    if (c.auraBuffs) for (const i in c.auraBuffs) { const e = G.s.cards[i], r = e && shareOf(e.def); if (r && r.worn && e.attachedTo === c.iid && !abilitiesGone(e)) take(e, r); }
  } finally { sharing--; }
  return [...out];
}
