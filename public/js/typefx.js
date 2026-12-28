// "X are Y": ongoing effects that change types, colours and base power and toughness (layers 4, 5 and 7b), read from the card's own line.
// "Each land is a Swamp in addition to its other land types" (Urborg), "All lands are 1/1 creatures that are still lands" (Living Plane),
// "Nonbasic lands are Islands" (Harbinger of the Seas), "All Goblins are black and are Zombies in addition …" (Dralnu's Crusade).
// rules.js asks for these with the older hand-written ones (globalLayerFx); this file only reads text and never looks at types itself.
import { DB } from './data.js';
import { G, opponents } from './state.js';

const COL = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const CARD = { artifact: 'Artifact', enchantment: 'Enchantment', land: 'Land', creature: 'Creature' };
export const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
const IRREG = { elves: 'Elf', dwarves: 'Dwarf', wolves: 'Wolf', werewolves: 'Werewolf', mice: 'Mouse', oxen: 'Ox', allies: 'Ally', mercenaries: 'Mercenary', heroes: 'Hero', plains: 'Plains', pegasi: 'Pegasus', fungi: 'Fungus', faeries: 'Faerie', zombies: 'Zombie', foxes: 'Fox', equipment: 'Equipment', merfolk: 'Merfolk', kithkin: 'Kithkin', treefolk: 'Treefolk', detectives: 'Detective' };
const cap = (w) => w[0].toUpperCase() + w.slice(1);
export const sing = (w0) => { const w = w0.toLowerCase(); return IRREG[w] || cap(w.replace(/ies$/, 'y').replace(/(?<!s)s$/, '')); };
const KW = /^(?:flying|first strike|double strike|deathtouch|lifelink|trample|vigilance|haste|reach|menace|hexproof|indestructible|shroud|defender|prowess)$/;

// "a 4/4 Elemental creature", "1/1 green Elf creatures", "artifacts", "Food artifacts", "Forest lands", "black", "the chosen type" → what it does to the types
function kinds(phrase, r, plus) {
  let p = phrase.trim().replace(/^(?:an?|the) (?!chosen)/i, ''), m;
  if ((m = p.match(/^(\d+)\/(\d+) /))) { r.base = { p: +m[1], t: +m[2] }; p = p.slice(m[0].length); }
  if (/^the chosen (?:creature |land )?type$/i.test(p)) { r.chosen = plus ? 'add' : 'set'; return true; }
  if (/^(?:the )?second chosen type$/i.test(p)) { r.chosen = 'second'; return true; }
  if (/^every basic land type$/i.test(p)) { r.subAdd.push(...BASICS); return true; }
  if (/^every nonbasic land type$/i.test(p)) { r.subAdd.push('Cave', 'Desert', 'Gate', 'Lair', 'Locus', 'Mine', 'Power-Plant', 'Sphere', 'Tower', "Urza's", 'Town'); return true; }
  if (/^all creature types$|^every creature type$/i.test(p)) { r.allTypes = true; return true; }
  const words = p.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6) return false;
  const adds = [], subs = [], cols = [];
  for (const w of words) {
    const l = w.toLowerCase();
    if (/^(?:and|colorless)$/.test(l)) { if (l === 'colorless') r.colors = []; continue; }
    if (COL[l]) { cols.push(COL[l]); continue; }
    if (l === 'legendary') { r.legendary = true; continue; }
    if (l === 'snow') { r.snow = true; continue; } // Glittering Frost, Rimefeather Owl
    const s = l.replace(/s$/, '');
    if (CARD[s]) { adds.push(CARD[s]); continue; }
    if (/^[A-Z]/.test(w)) { subs.push(sing(w)); continue; }
    return false;
  }
  if (cols.length) r.colors = cols;
  r.add.push(...adds);
  if (plus || adds.length || r.base) r.subAdd.push(...subs);
  else if (subs.length) { r.subSet = subs.join(' '); if (subs.every((x) => BASICS.includes(x))) r.landSet = true; }
  return true;
}
const abil = (l) => l.replace(/\([^)]*\)/g, '').trim().replace(/\.$/, '').replace(/^(?!As long as|During )[A-Z][\w' -]{1,40} — /, '').trim();
// One line → { subj, cond, add, subAdd, subSet, colors, base, kws, loseAll, … } or null
export function readTypeLine(line0) {
  if (/^(?:Solved|Max speed) — /.test(line0)) return null;
  let line = abil(line0).replace(/^During your turn, as long as ([^,]+), /, "As long as $1 and it's your turn, "), m; // Kaito, Bane of Nightmares
  if (/^(?:When|Whenever|At |If |•|Until|You |Target|\{|[+−-]?\d+:)|\btarget\b|this turn|until end of turn|\bcopy\b|\bcopies\b|\bwould\b|\btoken that|\benters?\b/i.test(line.replace(/"[^"]*"/g, '').replace(/^As long as [^,]+, /, '')) || /^[^"]*: /.test(line)) return null;
  if (!/\b(?:is|are|isn't|aren't|have base|has base|loses? all)\b|^As long as [^,]+, (?:it|he|she)'s an? /.test(line)) return null;
  const same = /\. The same is true for (.+)$/.exec(line);
  if (same) line = line.slice(0, same.index);
  line = line.replace(/\. (?:They're|It's|They are) still (?:lands|a land)$/, '').replace(/ that are still lands$| that's still a (?:land|planeswalker)$/, '').replace(/"[^"]*"/g, '¤').replace(/\bthat are enchanted\b/g, 'that\u00a0are\u00a0enchanted');
  const elsewhere0 = / and land cards you own that aren't on the battlefield/.test(line); // Dune Chanter
  line = line.replace(/ and land cards you own that aren't on the battlefield/, '').replace(/( in addition to its other types) and it has annihilator \d+$/, '$1');
  const r = { add: [], subAdd: [], kws: [], elsewhere: elsewhere0 || !!same || /spells you control|cards you own that aren't on the battlefield/.test(line) };
  if ((m = line.match(/^As long as ([^,]+), (.+)$/))) { r.cond = m[1]; line = m[2]; } else if ((m = line.match(/^During (your turn|turns other than yours), (.+)$/))) { r.cond = m[1] === 'your turn' ? "it's your turn" : "it's not your turn"; line = m[2]; }
  line = line.replace(/^(?:it|he|she)'s (?=an? )/, 'it is '); // "As long as Arixmethes has a slumber counter on it, it's a land"
  if (r.cond && /enchanted|equipped/i.test(r.cond) && /^(?:it|he|she) /.test(line)) return null; // about the creature wearing it: worn.js
  m = line.match(/^(.+?) ((?:isn't|aren't|is|are|has|have|gets?|loses?) .+)$/);
  if (!m) return null;
  if (/^Enchanted land is the chosen type$/i.test(line)) return { ...r, subj: 'enchanted land', chosen: 'set', landSet: true }; // Convincing Mirage
  // Spreading Seas, Evil Presence, Lush Growth ("a Mountain, Forest, and Plains"), Nylea's Presence ("every basic land type in addition …")
  if ((m = line.match(/^Enchanted land is (every basic land type|(?:an? )?(?:Plains|Island|Swamp|Mountain|Forest)(?:,? and (?:an? )?(?:Plains|Island|Swamp|Mountain|Forest)|, (?:Plains|Island|Swamp|Mountain|Forest))*)( in addition to its other types)?$/i))) {
    const ts = /^every/i.test(m[1]) ? BASICS : BASICS.filter((t) => new RegExp(`\\b${t}\\b`, 'i').test(m[1]));
    return m[2] ? { ...r, subj: 'enchanted land', subAdd: [...ts] } : { ...r, subj: 'enchanted land', subSet: ts.join(' '), landSet: true };
  }
  m = line.match(/^(.+?) ((?:isn't|aren't|is|are|has|have|gets?|loses?) .+)$/);
  r.subj = m[1].replace(/ and (?:land|creature|nonland permanent|permanent) (?:cards|spells) you (?:own|control)(?: that aren't on the battlefield)?$/, '').trim();
  if (/^(?:enchanted|equipped|each of those|both|those|that|it's|there|its|their)\b|'s (?:power|toughness)|\bspells\b|\bplayers?\b(?! controls)|\bcards?\b|\bdamage\b|\bsources?\b/i.test(r.subj)) return null;
  // the clauses: "have base power and toughness 4/4", "have flying", "are Angels in addition to their other types", "lose all abilities"
  const body = m[2].replace(/ in addition to (?:its|their) other (?:colors and |land |creature |card )?types/g, ' +++');
  let any = false;
  for (const c0 of body.split(/, and (?=is |are |has |have |loses? |gets? )|,? and (?=is |are |has |have |loses? |gets? )|, (?=is |are |has |have |loses? )/)) {
    const c = c0.trim();
    let q;
    if (/^are no longer snow$/.test(c)) { r.noSnow = true; any = true; continue; } // Melting
    if ((q = c.match(/^(?:has|have) base power and toughness (\d+)\/(\d+)(?:, ([a-z ]+?))?$/))) { r.base = { p: +q[1], t: +q[2] }; if (q[3]) for (const k of q[3].split(/,? and |, /)) if (KW.test(k)) r.kws.push(k); any = true; continue; }
    if ((q = c.match(/^(?:has|have) base toughness (\d+)$/))) { r.baseT = +q[1]; any = true; continue; }
    if (/^(?:has|have) base power and base toughness each equal to its mana value$/.test(c)) { r.baseMv = true; any = true; continue; }
    if (/^loses? all (?:other )?abilities(?: except mana abilities)?$/.test(c)) { if (/except mana/.test(c)) r.keepMana = true; else r.loseAll = true; any = true; continue; }
    if (/^loses? all land types and abilities, and they gain ¤$/.test(c)) { r.loseAll = true; r.subSet = ''; r.gains = [...line0.matchAll(/"([^"]+)"/g)].map((x) => x[1]); any = true; continue; }
    if (/^(?:is|are) a creature with power and toughness each equal to the number of loyalty counters on it$/.test(c)) { r.add.push('Creature'); r.baseLoyalty = true; any = true; continue; }
    if (/^loses? all creature types$/.test(c)) { r.noSubs = true; any = true; continue; }
    if (/^gets? /.test(c)) continue; // (statics.js)
    if ((q = c.match(/^(?:has|have) (.+)$/))) { for (const k of q[1].split(/,? and |, /)) if (KW.test(k)) r.kws.push(k); if (/¤/.test(q[1])) r.gives = true; continue; }
    if ((q = c.match(/^(?:is|are) (an? [A-Z][a-z]+) with base power and toughness (\d+)\/(\d+), ((?:[a-z ]+, )*)(?:and )?¤$/))) { r.base = { p: +q[2], t: +q[3] }; for (const k of q[4].split(', ')) if (KW.test(k.trim())) r.kws.push(k.trim()); r.gives = true; r.subSet = sing(q[1].replace(/^an? /, '')); any = true; continue; } // Goddric
    if ((q = c.match(/^(?:is|are) (.+?)(?: with (?:base power and toughness (\d+)\/(\d+)|([a-z, ]+)))?( \+\+\+)?$/))) {
      if (/^(?:tapped|untapped|attacking|goaded|enchanted|equipped|each|all colors|equal|not|an? copy|historic|modified|suspected|monstrous|also)\b|^(?:\d+|X)$/.test(q[1])) return null;
      if (q[2]) r.base = { p: +q[2], t: +q[3] };
      if (q[4]) for (const k of q[4].split(/,? and |, /)) if (KW.test(k)) r.kws.push(k);
      if (!kinds(q[1].replace(/ \+\+\+$/, ''), r, !!q[5])) return null;
      if (!q[5] && /^a land$/i.test(q[1])) r.notCreature = true; // Arixmethes, asleep
      any = true; continue;
    }
    if (/^(?:is|are)n't (?:a )?creatures?$/.test(c)) { r.notCreature = true; any = true; continue; }
    return null;
  }
  if (!any) return null;
  if (r.loseAll && r.gives) r.gains = [...line0.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  if ((r.chosen === 'set' || r.chosen === 'second') && /\bland/i.test(r.subj)) r.landSet = true;
  if (r.landSet && !/\bland|Mountain|Forest|Island|Swamp|Plains/i.test(r.subj)) return null;
  return r;
}

// ---- does the sentence cover this permanent? tl: its type line as worked out so far
export function covers(r, inst, tl, src) {
  let s = ` ${r.subj.replace(/\u00a0/g, ' ')} `, m;
  const cut = (re) => { m = s.match(re); if (m) s = s.replace(re, ' '); return m; }, cs = inst.counters || {}, d = DB[inst.def], here = inst.zone === 'battlefield';
  const ctl = inst.controller || inst.owner, who = here || inst.zone === 'stack' ? ctl : inst.owner;
  if (/^enchanted land$/i.test(r.subj)) return src.attachedTo === inst.iid;
  if (!here && !(r.elsewhere && !/\bLand\b/.test(tl.split('—')[0]) === !/^(?:lands?)\b/i.test(r.subj))) return false;
  if (cut(/^ (?:~|[Tt]his (?:creature|Case|land|artifact|enchantment|permanent|vehicle|Vehicle|spacecraft|Spacecraft)|it) /)) return inst.iid === src.iid;
  cut(/^ (?:[Aa]ll|[Ee]ach) /);
  s = ` ${s.trim()} `;
  if (cut(/^ ([Aa]ll )?[Oo]ther /) && inst.iid === src.iid) return false;
  s = ` ${s.trim()} `;
  if (cut(/ of the first chosen type /) && !(src.chosenType && new RegExp(`\\b${src.chosenType}\\b`).test(tl))) return false;
  s = ` ${s.trim()} `;
  if (cut(/ but don't own /) && inst.owner === ctl) return false;
  s = ` ${s.trim()} `;
  if (cut(/ your opponents control /) && !opponents(src.controller).includes(who)) return false;
  if (cut(/ enchanted player controls /) && ![src.enchantedPlayer, src.attachedPlayer, src.attachedTo].includes(who)) return false;
  if (cut(/ that are enchanted by Auras you control /) && !G.s.players[src.controller].zones.battlefield.some((i) => G.s.cards[i] && G.s.cards[i].attachedTo === inst.iid && /\bAura\b/.test((DB[G.s.cards[i].def].faces[0] || {}).typeLine || ''))) return false;
  if (/ you control /.test(s)) { if (who !== src.controller) return false; s = s.replace(/ you control(?= )/g, ''); }
  s = ` ${s.trim()} `;
  if (cut(/^ [Cc]ommander creatures you own $/)) return !!inst.isCommander && inst.owner === src.controller && /\bCreature\b/.test(tl);
  if (cut(/ with (?:one or more |an? )?(\S+) counters? on (?:it|them) /)) { if (!((cs[m[1]] || 0) > 0)) return false; }
  if (cut(/ with mana value (\d+) or (greater|less) /)) { const v = d.cmc || 0; if (m[2] === 'greater' ? v < +m[1] : v > +m[1]) return false; }
  if (cut(/ with the chosen name /) && !(src.chosenName && d.name === src.chosenName)) return false;
  if (cut(/ that are enchanted /) && !Object.values(G.s.cards).some((x) => x.zone === 'battlefield' && x.attachedTo === inst.iid && /\bAura\b/.test((DB[x.def].faces[0] || {}).typeLine || ''))) return false;
  const [main, sub = ''] = tl.split('—');
  const one = (w0) => {
    const w = w0.replace(/,$/, ''), l = w.toLowerCase();
    if (/^(?:permanents?|creature cards?)$/.test(l)) return true;
    if (/^non-/.test(l)) return !new RegExp(`\\b${sing(w.slice(4))}\\b`).test(sub);
    if (/^non(?=[a-z])/.test(l)) { const x = l.slice(3).replace(/s$/, ''); return x === 'token' ? !inst.token : x === 'basic' ? !/\bBasic\b/.test(main) : x === 'legendary' ? !/\bLegendary\b/.test(main) : !new RegExp(`\\b${x}\\b`, 'i').test(tl); }
    if (/^tokens?$/.test(l)) return !!inst.token;
    if (l === 'basic' || l === 'legendary' || l === 'snow') return new RegExp(`\\b${l}\\b`, 'i').test(main);
    if (COL[l]) return (d.colors || []).includes(COL[l]);
    const c = CARD[l.replace(/s$/, '')] || (/^planeswalkers?$/.test(l) ? 'Planeswalker' : null);
    if (c) return new RegExp(`\\b${c}\\b`).test(main);
    return new RegExp(`\\b${sing(w).replace(/[^\w'-]/g, '')}\\b`).test(sub) || ((d.keywords || []).includes('changeling') && !BASICS.includes(sing(w)));
  };
  const parts = s.trim().split(/,? and (?:all |each )?|, (?:and )?(?=[A-Z])/).map((x) => x.trim()).filter(Boolean);
  // "Beast, Camel, Horse, Elephant, and Wolf creature": the last word is for all of them
  const lastWord = parts.length > 1 && (parts[parts.length - 1].match(/ (creatures?|lands?|artifacts?|permanents?)$/) || [])[1];
  return parts.some((p) => `${p}${lastWord && !new RegExp(`${lastWord}$`).test(p) && !/(?:creatures?|lands?|artifacts?)$/.test(p) ? ` ${lastWord}` : ''}`.split(/\s+/).every(one));
}
