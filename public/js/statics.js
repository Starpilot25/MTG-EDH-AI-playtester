import { countHook } from './state.js';
// Continuous effects read from permanents' rules text: anthems and lords, keyword grants,
// cost changes, replacement effects, and counting phrases ("the number of creatures you control").
import { DB } from './data.js';
import { G, readCache, cacheTwin } from './state.js';
import { evalCond } from './effects.js';
import { abilitiesGone, helpers as rulesHelpersObj, globalLayerFx } from './rules.js';
import { covers } from './typefx.js';
import { seats, opponents, opp as oppOf } from './state.js';
import { thing } from './replace.js';

const COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const CHOSEN_NAME = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

const lines = (text) =>
  String(text || '')
    .replace(/\([^)]*\)/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^[IVX]+(?:, [IVX]+)* — /.test(l)); // Saga chapters are triggered abilities, never static ones (Three Blind Mice IV isn't an anthem)

const SELF_KW = /^(?:flying|first strike|double strike|deathtouch|lifelink|trample|vigilance|haste|reach|menace|hexproof|indestructible|shroud|defender|infect|wither|skulk|prowess|fear|intimidate|shadow|horsemanship|protection from [a-z ]+|ward \{\d+\}|hexproof from [a-z]+)$/;
export function kwList(s) {
  return s
    ? s
        .replace(/\.$/, '')
        .split(/, and |, | and /)
        .map((k, i, l) => { const w = k.trim().toLowerCase(); return /^from /.test(w) && l.slice(0, i).some((x) => /protection from/i.test(x)) ? `protection ${w}` : w; }) // "protection from artifacts and from each color"
        .filter(Boolean)
    : [];
}

// Words that narrow "creatures you control": subtypes, colors, token/nontoken, legendary, attacking…
function filterFrom(words) {
  const f = {};
  for (const w of String(words || '').toLowerCase().split(/\s+/).filter(Boolean)) {
    if (w === 'other') continue;
    if (w === 'nontoken') f.nontoken = true;
    else if (w === 'token') f.token = true;
    else if (w === 'legendary') f.legendary = true;
    else if (w === 'snow' || w === 'basic') f.supers = (f.supers || []).concat(w);
    else if (w === 'commander' || w === 'commanders') f.commander = true; // Dancer's Chakrams: "Other commanders you control"
    else if (w === 'modified' || w === 'enchanted' || w === 'equipped') f.worn = w;
    else if (w === 'attacking') f.attacking = true;
    else if (w === 'blocking') f.blocking = true;
    else if (w === 'tapped') f.tapped = true;
    else if (w === 'untapped') f.untapped = true;
    else if (w === 'artifact') f.artifact = true;
    else if (w === 'enchantment') f.enchantment = true;
    else if (w === 'multicolored') f.multicolored = true;
    else if (w === 'historic') f.historic = true;
    else if (w === 'permanent' || w === 'permanents') continue;
    else if (w === 'colorless') f.colorless = true;
    else if (COLOR_WORDS[w]) f.color = COLOR_WORDS[w];
    else if (/^non/.test(w)) f.not = (f.not || []).concat(w.slice(3).replace(/^-/, '')); // non-Human
    else if (!['creature', 'creatures', 'each', 'all', 'the', 'and', 'or'].includes(w)) f.subtypes = (f.subtypes || []).concat(w.replace(/s$/, ''));
  }
  return f;
}

const ANTHEM_SUBJ = /^~ and |\bcreatures?\b|\btokens?\b|\bpermanents?\b|^(?:other |all |each |another )?[a-z][a-z' -]*s?\b/;
function parseStatics(text, selfName) {
  // Homicidal Seclusion, Deadly Wanderings: "As long as you control exactly one creature, that creature gets +3/+1 and has lifelink."
  text = String(text || '').replace(/(^|\n)As long as you control exactly one creature, that creature gets ([^\n]+?) and has ([^.\n]+)\./gi, '$1Creatures you control get $2 and have $3 as long as you control exactly one creature.')
    // Flaring Flame-Kin: "As long as ~ is enchanted, it gets +2/+2, has trample, and has "…"" (the quoted ability is read in grants.js)
    .replace(/(^|\n)((?:[A-Z][\w' -]* — )?As long as [^,\n]+, (?:it|~|this creature) gets [+-]\d+\/[+-]\d+), has ([a-z ]+), and has "[^"\n]*"/gi, '$1$2 and has $3.')
    // Hellkite Hatchling
    .replace(/(^|\n)(~|This creature) has ([a-z ]+?) if it devoured a creature\./gi, '$1$2 has $3 as long as it devoured a creature.')
    // Guardian Beast (its other two parts: attachBan, and the control rule in state.js)
    .replace(/(^|\n)As long as (?:~|this creature) is untapped, noncreature artifacts you control can't be enchanted, they have indestructible, [^\n]+/gi, '$1Noncreature artifacts you control have indestructible as long as ~ is untapped.');
  const out = { anthems: [], costs: [], repl: {}, player: {}, self: [] };
  const me = String(selfName || '').split(' // ')[0].toLowerCase();
  const short = /,/.test(me) || !/^\S+ (?:of|the|and)\b/.test(me) ? me.split(',')[0] : me.split(' ')[0]; // Svyelun of Sea and Sky: "Svyelun has …"
  let cur = '';
  // an anthem written about "creatures" only touches creatures (Garruk's Uprising: not your lands and artifacts too)
  const pushAnthem = (...as) => {
    for (const a of as) {
      if (a && a.f && /\bcreatures?\b/.test(cur) && !/(?<!creature )\b(?:permanents|artifacts|lands|enchantments|planeswalkers|tokens)\b (?:you|your opponents) control/.test(cur)) a.f = { ...a.f, creature: true };
      if (a && a.f && a.f.supers && a.f.subtypes && / snow and /.test(` ${cur}`)) { const { supers, subtypes, ...f } = a.f; a.f = { ...f, anyOf: [{ supers }, { subtypes }] }; } // Narfi: "Other snow and Zombie creatures you control"
      out.anthems.push(a);
    }
  };
  // two rules on one line: "~ gets +1/+1 and has menace as long as …. ~ gets +5/+5 as long as …" (Elenda)
  const apart = (l) => (/^(?:when|whenever|at |\{|[+−-]?\d+:)|"|: |until|this turn/i.test(l.replace(/^[A-Z][\w' -]{1,40} — /, '')) || !/\b(?:gets?|have|has) .*\. .*\b(?:gets?|have|has) /.test(l) ? [l] : l.split(/(?<=\.) (?=[A-Z~])/));
  // Shalai: "You, planeswalkers you control, and other creatures you control have hexproof" → one line each
  const each = (l) => {
    const q = l.match(/^((?:As long as [^,]+|During your turn), )?you(?:,| and) (.+?) have ([a-z][a-z ]*?)\.?$/i), c0 = (q && q[1]) || '';
    if (q) q.splice(1, 1);
    return q && !/"|: /.test(l) ? [`${c0}You have ${q[2]}.`, ...q[1].split(/,? and (?=other |[a-z]+ you control)|, /i).map((x) => `${c0}${c0 ? x[0].toLowerCase() : x[0].toUpperCase()}${x.slice(1)} have ${q[2]}.`)] : [l.replace(/^((?:~|This creature|[A-Z][^".,]*?) has [a-z ,]+?) during your turn\.?$/, 'During your turn, $1.')];
  };
  for (let l of lines(text).flatMap(apart).flatMap(each)) {
    // Wayfaring Giant, Kavu Scout: "Domain — This creature gets +1/+1 for each basic land type among lands you control"
    l = l.toLowerCase().replace(/^(?!solved|companion|max speed|level|station|[ivx]+(?:, [ivx]+)* —)[a-z][a-z0-9'’!?, -]{1,40} — (?!.*: )/, '').replace(/\b(el|dwar|wol|werewol)ves\b/g, '$1fs'); // "Other Elves you control get +1/+1"
    // types whose plural has no s: "Other Merfolk you control get +1/+1", "Mice you control …", "Oxen you control have double strike"
    l = l.replace(/^((?:as long as [^,]+, |during your turn, )?(?:other |all (?:other )?|each other )?)(merfolk|mice|oxen|treefolk|kithkin|aetherborn|eldrazi|moonfolk|fish|kor|vedalken|myr|sheep|djinn|samurai|homunculi|fungi)( you control)?(?= (?:get|have) )/, (x, a, w, y) => `${a}${{ mice: 'mouse', oxen: 'ox', homunculi: 'homunculus', fungi: 'fungus' }[w] || w} creatures${y || ''}`);
    l = l.replace(/^during your turn, as long as ([^,]+), (?=it |he |she |~ )/, "as long as $1 and it's your turn, "); // Cloud, Planet's Champion
    cur = l;
    if (/^(when|whenever|at the beginning|\{|[+−-]?\d+:|level|station)/.test(l)) continue;
    let m;
    // buffs to this creature itself: "~ gets +1/+1 for each …", "As long as …, ~ gets +2/+2 and has flying"
    const wd = (x) => new RegExp('(?<![a-z])' + x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z])', 'g');
    let sl = (me ? l.replace(wd(me), '~') : l).replace(short && short.length <= 3 ? new RegExp(`(^|, |— |as long as )${short.replace(/[^a-z0-9-]/g, '')}(?= (?:gets|has|is|and) )`, 'g') : /\u0000/g, '$1~').replace(new RegExp(`(^|, |— )${(me.split(' ')[0] || '\u0000').replace(/[^a-z0-9'-]/g, '')}(?= (?:gets|has|attacks|can't) )`), '$1~').replace(short && short.length > 3 ? wd(short) : /\u0000/g, '~').replace(/\bthis (?:creature|permanent|vehicle|artifact|enchantment|spacecraft|planet|land)\b/g, '~');
    // "… gets +2/+2 and can't block": the numbers here, the rest in rules.js and blockrules.js. "gets an additional +2/+2" is just more
    if (/~ gets |, it gets /.test(sl)) sl = sl.replace(/ gets an additional /, ' gets ').replace(/( (?:gets [+-]\d+\/[+-]\d+|has [a-z ,]+?)),? and (?:can't|attacks|can|must|is|loses) [^."]*(?=\.?$)/, '$1');
    if ((m = sl.match(/^otherwise, (?:it|~) (?:gets ([+-]\d+)\/([+-]\d+))?(?:(?: and)? ?has ([a-z ,]+?))?\.?$/))) {
      const b = out.self[out.self.length - 1]; // Evolved Spinoderm: "… Otherwise, it has hexproof."
      if (b && b.cond) out.self.push({ unless: b.cond, p: +(m[1] || 0), t: +(m[2] || 0), grants: kwList(m[3]) });
      continue;
    }
    // bestow creatures: "~ and enchanted creature each get +1/+1 for each creature you control and +1/+1 for each Aura you control."
    if (/^~ and enchanted creature each get /.test(sl)) {
      const rest = sl.replace(/^~ and enchanted creature each get /, '');
      if ((m = rest.match(/^\+x\/\+(x|0), where x is (.+?)\.?$/))) {
        out.self.push({ p: 1, t: m[1] === 'x' ? 1 : 0, each: m[2].replace(/^the /, ''), grants: [] });
        continue;
      }
      let any = false;
      for (const part of rest.replace(/\.$/, '').split(/ and (?=[+-]\d+\/[+-]\d+)/)) {
        const pm = part.match(/^([+-]\d+)\/([+-]\d+)(?: for each (.+))?$/);
        if (pm) {
          out.self.push({ p: +pm[1], t: +pm[2], ...(pm[3] ? { each: pm[3] } : {}), grants: [] });
          any = true;
        }
      }
      if (any) continue;
    }
    // Elturel Survivors: "As long as ~ is attacking, it gets +X/+0, where X is the number of lands defending player controls."
    if ((m = sl.match(/^as long as ([^,]+), (?:~|it|he|she) gets \+x\/\+(x|0), where x is (?:the )?(.+?)\.?$/)) && !/enchanted|equipped/.test(m[1])) { out.self.push({ cond: m[1], p: 1, t: m[2] === 'x' ? 1 : 0, each: m[3], grants: [] }); continue; }
    // Coram, the Undertaker: "~ gets +X/+0, where X is the greatest power among creature cards in all graveyards."
    if ((m = sl.match(/^~ gets \+x\/\+(x|0), where x is (.+?)\.?$/))) {
      out.self.push({ p: 1, t: m[1] === 'x' ? 1 : 0, each: m[2].replace(/^the /, ''), grants: [] });
      continue;
    }
    if ((m = sl.match(/^~ gets ([+-]\d+)\/([+-]\d+) for every (two|three|four|five|six|seven|eight|nine|ten) (.+?)\.?$/))) { // Dark Matter Manipulator
      out.self.push({ p: +m[1], t: +m[2], every: { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[m[3]], each: m[4], grants: [] });
      continue;
    }
    if ((m = sl.match(/^~ gets ([+-]\d+)\/([+-]\d+) for each (.+?)\.?$/))) {
      out.self.push({ p: +m[1], t: +m[2], each: m[3], grants: [] });
      continue;
    }
    // Lieutenant (Angelic Field Marshal): "As long as you control your commander, ~ gets +2/+2 and creatures you control have vigilance."
    if ((m = sl.replace(/^[a-z][a-z' -]{1,30} — (?=as long as )/, '').match(/^as long as (.+?), (?:~|it) gets ([+-]\d+)\/([+-]\d+) and ((?:other )?(?:[\w-]+ )?creatures you control (?:have|get) .+?)\.?$/))) {
      const sub = parseStatics(m[4], selfName);
      if (sub.anthems.length) {
        out.self.push({ cond: m[1], p: +m[2], t: +m[3], grants: [] });
        for (const a of sub.anthems) pushAnthem({ ...a, cond: m[1] });
        continue;
      }
    }
    if ((m = sl.replace(/^[a-z][a-z' -]{1,30} — (?=as long as )/, '').match(/^as long as (.+?), (?:~|it) gets ([+-]\d+)\/([+-]\d+)(?: and (?:has|gains) (.+?))?\.?$/))) {
      out.self.push({ cond: m[1], p: +m[2], t: +m[3], grants: kwList(m[4]) });
      continue;
    }
    if ((m = sl.match(/^~ gets ([+-]\d+)\/([+-]\d+)(?: and (?:has|gains) (.+?))? as long as (.+?)\.?$/))) {
      out.self.push({ cond: m[4], p: +m[1], t: +m[2], grants: kwList(m[3]) });
      continue;
    }
    // unconditional ones (Max speed — "This creature gets +1/+2.", "This creature has double strike.")
    if ((m = sl.match(/^~ gets ([+-]\d+)\/([+-]\d+)(?: and (?:has|gains) (.+?))?\.?$/))) {
      out.self.push({ p: +m[1], t: +m[2], grants: kwList(m[3]) });
      continue;
    }
    // Tsagan: "~ has deathtouch and other creatures you control have first strike."
    if ((m = sl.match(/^~ has (.+?) and (other creatures you control (?:have|get) .+?)\.?$/))) {
      const g = kwList(m[1]);
      const sub = parseStatics(m[2], selfName);
      if (g.length && g.every((k) => SELF_KW.test(k)) && sub.anthems.length) {
        out.self.push({ p: 0, t: 0, grants: g });
        out.anthems.push(...sub.anthems);
        continue;
      }
    }
    if ((m = sl.match(/^~ has (.+?)\.?$/)) && !/ as long as | if | for each /.test(sl)) {
      const g = kwList(m[1]);
      if (g.length && g.every((k) => SELF_KW.test(k))) {
        out.self.push({ p: 0, t: 0, grants: g });
        continue;
      }
    }
    if ((m = sl.match(/^as long as (.+?), (?:~|it) (?:has|gains) (.+?)\.?$/)) || ((m = sl.match(/^~ has (.+?) as long as (.+?)\.?$/)) && (m = [m[0], m[2], m[1]]))) {
      const g = kwList(m[2]);
      if (g.length) {
        out.self.push({ cond: m[1], p: 0, t: 0, grants: g });
        continue;
      }
    }
    // Inspiring Paladin: "During your turn, this creature has first strike."
    if ((m = sl.match(/^during your turn, ~ has ([a-z ,]+?)\.?$/))) {
      const g = kwList(m[1]);
      if (g.length) { out.self.push({ cond: "it's your turn", p: 0, t: 0, grants: g }); continue; }
    }
    // Mesa Lynx: "During turns other than yours, ~ gets +0/+2"; Tadeas: "~ has hexproof unless it's attacking."
    if ((m = sl.match(/^during (your turn|turns other than yours), ~ (?:gets ([+-]\d+)\/([+-]\d+))?(?:(?: and)? ?has ([a-z ,]+?))?\.?$/)) && (m[2] || m[4])) {
      out.self.push({ cond: m[1] === 'your turn' ? "it's your turn" : "it's not your turn", p: +(m[2] || 0), t: +(m[3] || 0), grants: kwList(m[4]) });
      continue;
    }
    if ((m = sl.match(/^~ (?:gets ([+-]\d+)\/([+-]\d+))?(?:(?: and)? ?has ([a-z ,]+?))? unless ([^.]+?)\.?$/)) && (m[1] || m[3])) {
      out.self.push({ unless: m[4], p: +(m[1] || 0), t: +(m[2] || 0), grants: kwList(m[3]) });
      continue;
    }
    // K'Vort-Class Raider: "During your turn, ~ and creatures you control have hexproof."
    if ((m = sl.match(/^during your turn, (~ and )?((?:other )?(?:[\w-]+ )*?creatures you control(?: with [^.]+?)? (?:get|have) .+)$/))) {
      const sub = parseStatics(m[2], selfName);
      if (sub.anthems.length) {
        for (const a of sub.anthems) pushAnthem({ ...a, cond: "it's your turn" });
        const gm = m[2].match(/ have (.+?)\.?$/);
        if (m[1] && gm) out.self.push({ cond: "it's your turn", p: 0, t: 0, grants: kwList(gm[1]) });
        continue;
      }
    }
    // conditional anthems: "As long as you have at least 7 life more than your starting life total, creatures you control get +2/+2."
    if ((m = sl.match(/^as long as (.+?), ((?:other |all |each )?[\w -]*?(?:creatures|tokens|[\w-]+s) (?:you control |your opponents control )?(?:get|have) .+)$/))) {
      const sub = parseStatics(m[2], selfName);
      if (sub.anthems.length) {
        for (const a of sub.anthems) pushAnthem({ ...a, cond: m[1] });
        continue;
      }
    }
    // trailing condition: "Creatures you control get +1/+0 and have vigilance as long as you control three or more creatures." (Jetmir)
    if ((m = l.match(/^((?:other |all |each )?[\w -]*?(?:creatures|tokens|[\w-]+s) (?:you control |your opponents control )?(?:get|have) .+?) as long as (.+?)\.?$/))) {
      const sub = parseStatics(m[1] + '.', selfName);
      if (sub.anthems.length) {
        for (const a of sub.anthems) pushAnthem({ ...a, cond: m[2] });
        continue;
      }
    }
    // anthems: "Other Elf creatures you control get +1/+1 and have …"
    // Caged Sun, Gauntlet of Dominion-style: "Creatures you control of the chosen color get +1/+1."
    if ((m = l.match(/^(other )?((?:[\w-]+ ){0,3}?)creatures you control of the chosen color get ([+-]\d+)\/([+-]\d+)(?: and (?:have|gain) (.+?))?\.?$/))) {
      pushAnthem({ who: 'mine', other: !!m[1], f: { ...filterFrom(m[2]), chosenColorOf: true }, p: +m[3], t: +m[4], grants: kwList(m[5]) });
      continue;
    }
    if ((m = l.replace(/^(creatures you control get \S+)( for each [^.]+?)( and have [a-z ,]+?)(\.?)$/, '$1$3$2$4').match(/^(other )?((?:[\w-]+ ){0,3}?)creatures you control get ([+-]\d+)\/([+-]\d+)(?: and (?:have|gain) (.+?))?(?: for each ([^.]+))?\.?$/))) {
      // Minthara: "Creatures you control get +1/+0 for each experience counter you have."
      pushAnthem({ who: 'mine', other: !!m[1], f: filterFrom(m[2]), p: +m[3], t: +m[4], grants: kwList(m[5]), ...(m[6] ? { each: m[6] } : {}) });
      continue;
    }
    if ((m = l.match(/^(other )?([\w-]+?)s you control get ([+-]\d+)\/([+-]\d+)(?: and (?:have|gain) (.+?))?\.?$/)) && m[2] !== 'creature') {
      pushAnthem({ who: 'mine', other: !!m[1], f: filterFrom(m[2]), p: +m[3], t: +m[4], grants: kwList(m[5]) });
      continue;
    }
    // Bone-Cairn Butcher: "Attacking tokens you control have deathtouch."
    if ((m = l.match(/^(other )?((?:[\w-]+ ){0,2}?)tokens you control (?:have|get ([+-]\d+)\/([+-]\d+)(?: and have)?) ?(.*?)\.?$/))) {
      pushAnthem({ who: 'mine', other: !!m[1], f: { ...filterFrom(m[2]), token: true }, p: m[3] ? +m[3] : 0, t: m[4] ? +m[4] : 0, grants: kwList(m[5] || '') });
      continue;
    }
    // Don Andres: "Each creature you control but don't own gets +2/+2, has menace and deathtouch, and is a Pirate…"
    if ((m = l.match(/^each creature you control but don't own gets ([+-]\d+)\/([+-]\d+)(?:, has (.+?))?(?:, and is an? .+)?\.?$/))) {
      pushAnthem({ who: 'mine', f: { notOwned: true }, p: +m[1], t: +m[2], grants: kwList((m[3] || '').replace(/,? and is an? .*$/, '')) });
      continue;
    }
    // Serra's Emissary: "You and creatures you control have protection from creatures."
    if ((m = l.match(/^you and ((?:other )?(?:[\w-]+ ){0,3}?)creatures you control have (.+?)\.?$/))) {
      pushAnthem({ who: 'mine', other: /other/.test(m[1]), f: filterFrom(m[1]), p: 0, t: 0, grants: kwList(m[2]) });
      const pr = m[2].match(/^protection from (.+)$/);
      if (pr) out.player.protection = [...(out.player.protection || []), ...pr[1].split(/, and from | and from |, from | from /).map((x) => x.trim())];
      continue;
    }
    if ((m = l.match(/^you have protection from (.+?)\.?$/))) {
      out.player.protection = [...(out.player.protection || []), ...m[1].split(/, and from | and from |, from | from /).map((x) => x.trim())];
      continue;
    }
    // Sephara: "Other creatures you control with flying have indestructible."
    // Tesak, Judith's Hellhound: "Creatures you control with counters on them have haste." (+1/+1 counters: Rishkar-style)
    if ((m = l.match(/^(other )?((?:[\w-]+ ){0,3}?)creatures you control with (a \+1\/\+1 counter|one or more \+1\/\+1 counters|\+1\/\+1 counters|counters) on (?:it|them) (?:have|get ([+-]\d+)\/([+-]\d+)(?: and have)?) ?(.*?)\.?$/))) {
      pushAnthem({ who: 'mine', other: !!m[1], f: { ...filterFrom(m[2]), withCounters: /\+1/.test(m[3]) ? '+1/+1' : 'any' }, p: m[4] ? +m[4] : 0, t: m[5] ? +m[5] : 0, grants: kwList(m[6] || '') });
      continue;
    }
    if ((m = l.match(/^(other )?((?:[\w-]+ ){0,3}?)creatures you control with ([a-z ]+?) (?:have|get ([+-]\d+)\/([+-]\d+)(?: and have)?) ?(.*?)\.?$/))) {
      pushAnthem({ who: 'mine', other: !!m[1], f: { ...filterFrom(m[2]), withKw: m[3] }, p: m[4] ? +m[4] : 0, t: m[5] ? +m[5] : 0, grants: kwList(m[6] || '') });
      continue;
    }
    if ((m = l.match(/^(other )?((?:[\w-]+ ){0,3}?)creatures you control have (.+?)\.?$/))) {
      pushAnthem({ who: 'mine', other: !!m[1], f: filterFrom(m[2]), p: 0, t: 0, grants: kwList(m[3]) });
      continue;
    }
    // Koloth, Tribble Hunter: "All Tribbles get +1/+0 and are goaded." (the goad lives in state.js isGoaded)
    if ((m = l.match(/^all ([\w-]+?)s get ([+-]\d+)\/([+-]\d+)(?: and are goaded)?\.?$/)) && !/^(creature|permanent|artifact|land)$/.test(m[1])) {
      pushAnthem({ who: 'all', f: { subtypes: [m[1]] }, p: +m[2], t: +m[3], grants: [] });
      continue;
    }
    // I.K.S. Negh'Var: "Klingons and Warriors you control have vigilance." (either type)
    if ((m = l.match(/^(other )?([\w-]+?)s and ([\w-]+?)s you control (?:get ([+-]\d+)\/([+-]\d+)(?: and (?:have|gain) (.+?))?|have (.+?))\.?$/))) {
      pushAnthem({ who: 'mine', other: !!m[1], f: { subtypes: [m[2], m[3]] }, p: m[4] ? +m[4] : 0, t: m[5] ? +m[5] : 0, grants: kwList(m[6] || m[7] || '') });
      continue;
    }
    if ((m = l.match(/^(other )?([\w-]+?)s you control have (.+?)\.?$/)) && !/^(spell|land|permanent)$/.test(m[2])) {
      pushAnthem({ who: 'mine', other: !!m[1], f: filterFrom(m[2]), p: 0, t: 0, grants: kwList(m[3]) });
      continue;
    }
    // Lavaleaper, Concordant Crossroads, Fires of Yavimaya-style for everyone: "All creatures have haste."
    if ((m = l.match(/^(?:all|each) (other )?((?:[\w-]+ ){0,2}?)creatures (?:have|gain) (.+?)\.?$/))) {
      pushAnthem({ who: 'all', other: !!m[1], f: filterFrom(m[2]), p: 0, t: 0, grants: kwList(m[3]) });
      continue;
    }
    // Ward Sliver: "All Slivers have protection from the chosen color." (every Sliver on the battlefield, anyone's)
    if ((m = l.match(/^all ([a-z][\w-]+?)s (?:have|gain) (.+?)\.?$/)) && !/^(creature|permanent|artifact|land|player|card|spell|token|other)$/.test(m[1])) {
      pushAnthem({ who: 'all', f: { subtypes: [m[1]], creature: true }, p: 0, t: 0, grants: kwList(m[2]) });
      continue;
    }
    if ((m = l.match(/^creatures your opponents control get ([+-]\d+)\/([+-]\d+)/))) {
      pushAnthem({ who: 'theirs', f: {}, p: +m[1], t: +m[2], grants: [] });
      continue;
    }
    if ((m = l.match(/^(?:all|each) (other )?((?:[\w-]+ ){0,2}?)creatures get ([+-]\d+)\/([+-]\d+)/))) {
      pushAnthem({ who: 'all', other: !!m[1], f: filterFrom(m[2]), p: +m[3], t: +m[4], grants: [] });
      continue;
    }
    // Scion of Draco: "Each creature you control has vigilance if it's white, hexproof if it's blue, lifelink if it's black, …"
    if ((m = l.match(/^each (other )?creature you control has (.+? if it's (?:white|blue|black|red|green)(?:,? (?:and )?.+? if it's (?:white|blue|black|red|green))*)\.?$/))) {
      for (const part of m[2].split(/,? and |, /)) {
        const pm = part.match(/^(.+?) if it's (white|blue|black|red|green)$/);
        if (pm) pushAnthem({ who: 'mine', other: !!m[1], f: { creature: true, color: COLOR_WORDS[pm[2]] }, p: 0, t: 0, grants: kwList(pm[1]) });
      }
      continue;
    }
    // Bad Moon, Crusade, Gloomlance-style: "Black creatures get +1/+1.", "Nonblack creatures get -1/-1", "Green creatures have trample"
    if ((m = l.match(/^((?:[\w-]+ ){0,2}?)creatures (?:get ([+-]\d+)\/([+-]\d+)(?: and (?:have|gain) (.+?))?|have (.+?))\.?$/)) && !/\b(?:you|your|opponents?|that|those|attacking|blocking)\b/.test(m[1] || '')) {
      pushAnthem({ who: 'all', f: filterFrom(m[1]), p: m[2] ? +m[2] : 0, t: m[3] ? +m[3] : 0, grants: kwList(m[4] || m[5] || '') });
      continue;
    }
    if ((m = l.match(/^all ([\w-]+?)s get ([+-]\d+)\/([+-]\d+)/))) {
      pushAnthem({ who: 'all', f: filterFrom(m[1]), p: +m[2], t: +m[3], grants: [] });
      continue;
    }
    // Meatsqueak, Hoard Lord: "For every seven Foods you control, Squirrels you control get +3/+3."
    if ((m = l.match(/^for every (two|three|four|five|six|seven|eight|nine|ten) (.+?), ([a-z]+) you control get ([+-]\d+)\/([+-]\d+)\.?$/))) {
      pushAnthem({ who: 'you', f: filterFrom(m[3].replace(/s$/, '')), p: +m[4], t: +m[5], grants: [], each: m[2].replace(/s (?=you control)/, ' '), every: { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }[m[1]] });
      continue;
    }
    // Crescendo of War: "Attacking creatures get +1/+0 for each strife counter on ~." /
    // "Blocking creatures you control get +1/+0 for each strife counter on ~."
    if ((m = l.match(/^(attacking|blocking) creatures( you control)? get ([+-]\d+)\/([+-]\d+) for each ([^.]+?)\.?$/))) {
      pushAnthem({ who: m[2] ? 'you' : 'all', f: { creature: true, [m[1]]: true }, p: +m[3], t: +m[4], grants: [], each: m[5] });
      continue;
    }
    // Lord of Atlantis: "Other Merfolk get +1/+1 and have islandwalk." (a creature type on its own, no "creatures")
    if ((m = l.match(/^other ([a-z][a-z'-]+?)(?:s|es)? get ([+-]\d+)\/([+-]\d+)(?: and (?:have|gain) (.+?))?\.?$/)) && !/^(creature|permanent|artifact|land|token|player|card|spell|attacker|blocker|nontoken)$/.test(m[1])) {
      const ty = m[1] === 'elve' ? 'elf' : m[1] === 'dwarve' ? 'dwarf' : m[1] === 'wolve' ? 'wolf' : m[1];
      pushAnthem({ who: 'all', other: true, f: { subtypes: [ty], creature: true }, p: +m[2], t: +m[3], grants: kwList(m[4] || '') });
      continue;
    }
    // everything else of the form "<some creatures> get +1/+1 and have …": Gravitational Shift ("Creatures with flying"), Eladamri ("Other Elves"),
    // Spider-Ham ("Other Spiders, Boars, Bats … you control"), Blast-Furnace Hellkite ("Creatures attacking your opponents")
    sl = sl.replace(/ for each time it has attacked this turn/, ' for each attack of its own'); // Moraug
    // Jodah: "Legendary creatures you control get +X/+X, where X is the number of legendary creatures you control."
    if ((m = sl.match(/^(.*?(?: and)? gets?) ([+-])x\/([+-])(x|0)(.*?),? where x is (?:the )?([^.]+?)\.?$/)) && !/until end of turn|~ gets|^(?:enchanted|equipped)|target/.test(sl)) {
      const s2 = m[1].replace(/ (has|have) (.+?), attacks each combat if able,? and gets?$/, ' gets'), kws = (m[1].match(/ (?:has|have) ([a-z ]+?), attacks each combat/) || [])[1];
      const sub = parseStatics(`${s2} ${m[2]}1/${m[3]}${m[4] === 'x' ? 1 : 0}${kws ? ` and have ${kws}` : m[5]}.`, selfName);
      if (sub.anthems.length) { for (const a of sub.anthems) out.anthems.push({ ...a, each: m[6], eachX: true }); continue; }
    }
    if (!/(?:until end of turn|this turn|this combat|as though|in addition to|\btarget\b|\bcopy\b|\bpaired\b|\bcould\b|: )/.test(sl.replace(/"[^"]*"/g, '')) && (m = sl.replace(/^[a-z][a-z0-9' -]{1,40} — /, '').replace(/^(during your turn, |during turns other than yours, )?as long as (?:~|this creature) (is [^,]+|has [^,]+), (?:it|he|she) /, (x, t, c0) => `as long as ~ ${c0}${t ? " and it's your turn" : ''}, ~ `).replace(/(?: and|,) "[^\n]*"\.?$|,? and are [^.]*$|,? and can't be (?:sacrificed|blocked)[^.]*\.?$/, '').match(/^(?:(as long as [^,]+|during your turn|during turns other than yours), )?((?:other |all |each |another )?[a-z~][^."]*?) (?:(?:each )?gets? ([+-]\d+)\/([+-]\d+)(?: for each ([^.]+?))?)?(?:(?: and)? ?(?:have|has|gain) ([^."]+?))?(?: as long as ([^.]+?))?\.?$/)) && (m[3] || m[6]) && ANTHEM_SUBJ.test(m[2]) && !/^(?:enchanted|equipped|you|your|players?|target|it|they|this|that|those|up to|if|spells?|cards?)\b| spells?\b| cards?\b|\bplayers?(?:'s?)? (?!is|controls?$)|\bthat (?:entered|dealt|died|could)|\bcan't\b|\bif\b|^(?:when|whenever|at|until|pay|create|he|she|for (?:each|every)|prevent|except|fortified|each of those)\b/.test(m[2].replace(/ with that card$/, ''))) {
      const gs = kwList(m[6]);
      if (gs.every((k) => SELF_KW.test(k) || /walk$|^(?:protection from|hexproof from|ward|toxic|afflict|annihilator|bushido|rampage|exalted|flanking|shadow|horsemanship|fear|shroud|skulk|banding|infect|wither|haste|changeling|undying|persist|melee|myriad|dethrone|mentor|training|battle cry|bloodthirst|modular|riot|extort|landwalk)/.test(k))) {
        const cond = m[1] ? (m[1] === 'during your turn' ? "it's your turn" : m[1] === 'during turns other than yours' ? "it's not your turn" : m[1].replace(/^as long as /, '')) : m[7] || '';
        out.anthems.push({ who: 'any', f: {}, thing: m[2], p: +(m[3] || 0), t: +(m[4] || 0), grants: gs, ...(m[5] ? { each: m[5] } : {}), ...(cond ? { cond } : {}) });
        continue;
      }
    }
    // cost changes
    { const sc = parseSpellCost(l); if (sc) { out.costs.push(sc); continue; } }
    // Gagh Slinger: "Klingon spells and Warrior spells you cast cost {1} less" — either type (spellFits reads "a-or-b")
    l = l.replace(/^([a-z]+) spells and ([a-z]+) spells you cast/, '$1-or-$2 spells you cast');
    // Cid, Freeflier Pilot: "Equipment and Vehicle spells you cast cost {1} less" — "A and B spells" (or "A, B, and C spells") is each spell that's either
    l = l.replace(/^((?:[a-z]+, )*[a-z]+,? and [a-z]+) spells you cast/, (x, list) => list.split(/,? and |, /).join('-or-') + ' spells you cast');
    if ((m = l.match(/^(during your turn, )?((?:[\w-]+ ){0,4}?)spells you cast(?: of the chosen type)?(?: from (your graveyard|exile|anywhere other than your hand))?(?: with (power|toughness|mana value) (\d+) or (greater|less))? cost \{(\d+)\} less to cast(?: for each ([^.]+?))?\.?$/))) {
      // Goreclaw: "Creature spells you cast with power 4 or greater cost {2} less to cast."
      // Temur Battlecrier: "During your turn, spells you cast cost {1} less to cast for each creature you control with power 4 or greater."
      // Cloud Key: "Spells you cast of the chosen type cost {1} less to cast."
      out.costs.push({ who: 'mine', filter: m[2].trim(), from: m[3] || '', delta: -m[7], ...(m[4] ? { stat: m[4], statN: +m[5], statDir: m[6] } : {}), ...(m[1] ? { yourTurn: true } : {}), ...(m[8] ? { each: m[8] } : {}), ...(/of the chosen type/.test(l) ? { chosen: true } : {}) });
      continue;
    }
    // Doran, Besieged by Time: "Each creature spell you cast with toughness greater than its power costs {1} less to cast."
    if ((m = l.match(/^each ([\w-]+) spell you cast with toughness greater than its power costs \{(\d+)\} less to cast\.?$/))) {
      out.costs.push({ who: 'mine', filter: m[1], from: '', delta: -m[2], toughOverPow: true });
      continue;
    }
    if ((m = l.match(/^((?:[\w-]+ ){0,4}?)spells your opponents cast cost \{(\d+)\} more to cast/))) {
      out.costs.push({ who: 'theirs', filter: m[1].trim(), delta: +m[2] });
      continue;
    }
    if ((m = l.match(/^((?:[\w-]+ ){0,4}?)spells cost \{(\d+)\} (more|less) to cast/))) {
      out.costs.push({ who: 'all', filter: m[1].trim(), delta: m[3] === 'more' ? +m[2] : -m[2] });
      continue;
    }
    // replacement effects
    if (/if a card or token would be put into a graveyard from anywhere, exile it instead/.test(l)) out.repl.gyExile = 'all';
    if (/if a (?:card|nontoken card) would be put into an opponent's graveyard from anywhere, exile it instead/.test(l)) out.repl.gyExile = out.repl.gyExile || 'opponents';
    if (/if a card would be put into an opponent's graveyard from anywhere, instead exile it with a void counter on it/.test(l)) { out.repl.gyExile = out.repl.gyExile || 'opponents'; out.repl.gyVoid = 'opponents'; } // Dauthi Voidwalker
    if (/if an effect would create one or more tokens under your control, it creates twice that many/.test(l)) out.repl.tokenDouble = (out.repl.tokenDouble || 0) + 1;
    // Hardened Scales & co. (+1/+1 counters only — Optimization Annex's charge counters are handled in addCounters)
    if (/\+1\/\+1 counters would be put on [^,.]+ you control, (?:that many plus one|it puts that many plus one)/.test(l)) out.repl.counterPlusOne = (out.repl.counterPlusOne || 0) + 1;
    // Winding Constrictor: any kind of counter on an artifact or creature you control
    if (/^if one or more counters would be put on an artifact or creature you control, that many plus one of each of those kinds of counters/.test(l)) out.repl.counterPlusOneArtCre = (out.repl.counterPlusOneArtCre || 0) + 1;
    // Lae'zel, Vlaakith's Champion: any kind of counter, on your creatures/planeswalkers or on you
    if (/^if you would put one or more counters on a creature or planeswalker you control(?: or on yourself)?, put that many plus one/.test(l)) {
      out.repl.counterPlusOneAll = (out.repl.counterPlusOneAll || 0) + 1;
      if (/or on yourself/.test(l)) out.repl.playerCounterPlusOne = (out.repl.playerCounterPlusOne || 0) + 1;
    }
    if (/would be put on [^,.]+ you control, it puts twice that many|twice that many of each of those kinds of counters/.test(l)) out.repl.counterDouble = (out.repl.counterDouble || 0) + 1;
    if (/creatures your opponents control enter (?:the battlefield )?tapped|creatures entering the battlefield under your opponents' control enter tapped/.test(l)) out.repl.oppEnterTapped = true;
    if (/^permanents your opponents control enter (?:the battlefield )?tapped/.test(l)) out.repl.oppPermsTapped = true;
    if ((m = l.match(/if a source you control would deal damage to (?:a permanent or player|an opponent or a permanent an opponent controls)[^,]*, it deals (double|triple) that damage/))) out.repl.damageMult = m[1] === 'triple' ? 3 : 2;
    if (/^you have hexproof/.test(l)) out.player.hexproof = true;
    if (/^you have shroud/.test(l)) out.player.shroud = true;
    if (/^you have no maximum hand size/.test(l)) out.player.noMaxHand = true;
    if (/^(?:your opponents|players) can't gain life/.test(l)) out.player.noLifeGain = /^players/.test(l) ? 'all' : 'opponents';
    if (/^(?:spells|creature spells|noncreature spells) you control can't be countered/.test(l)) out.player.uncounterable = l.split(' ')[0];
    if (/^damage can't be prevented/.test(l)) out.player.noPrevent = true;
    if (/^you may look at the top card of your library any time/.test(l)) out.player.seeTop = true;
    if (/^you may play lands from your graveyard/.test(l)) out.player.landsFromGy = true;
    if (/^you may play an additional land on each of your turns/.test(l)) out.player.extraLands = (out.player.extraLands || 0) + 1;
  }
  void selfName;
  return out;
}

let textFn = null;
export function setTextFn(fn) {
  textFn = fn;
}

// Eminence: "As long as ~ is in the command zone or on the battlefield, …" — usable from either place.
export function eminenceText(text, name) {
  return String(text || '')
    .split('\n')
    .filter((l) => /^Eminence — /.test(l))
    .map((l) => l.replace(/^Eminence — /, '').replace(/^As long as [^,]+? is in the command zone or on the battlefield, /i, '').replace(/, if [^,]+? is in the command zone or on the battlefield,/i, ','))
    .join('\n')
    .split(name).join('~');
}
export function staticsOf(c) {
  const twin = readCache.on ? cacheTwin(c) : null;
  if (twin) {
    let m = readCache.statics;
    if (!m) m = readCache.statics = new WeakMap();
    const hit = m.get(twin);
    if (hit) return hit;
    const v = staticsOfRaw(twin);
    m.set(twin, v);
    return v;
  }
  return staticsOfRaw(c);
}
function staticsOfRaw(c) {
  const d = DB[c.def];
  if (!d) return { anthems: [], costs: [], repl: {}, player: {} };
  let text = textFn ? textFn(c) : (d.faces[c.face || 0] || d.faces[0]).oracle;
  // the parse only depends on the text, the card's name and whether it's in the command zone: remember it
  const rawText = text || '';
  const sub = (c.zone === 'command' ? 'C|' : 'B|') + d.name;
  let byText = staticsTextCache.get(rawText);
  if (byText) { const hit = byText.get(sub); if (hit) return hit; } else staticsTextCache.set(rawText, (byText = new Map()));
  const parsed = staticsParseText(rawText, c.zone === 'command', d);
  byText.set(sub, parsed);
  return parsed;
}
const staticsTextCache = new Map();
function staticsParseText(text, inCommand, d) {
  if (inCommand) text = eminenceText(text, d.name);
  else text = text.replace(/(^|\n)Eminence — As long as [^,]+? is in the command zone or on the battlefield, /g, '$1');
  // flavor ability words before a static line (Inquisitor Greyfax: "Unquestionable Wisdom — Other creatures you control get +1/+0 …")
  text = text.replace(/(^|\n)(?![IVX]+(?:, [IVX]+)* — )(?!Max speed|Eminence|Lieutenant|Chapter|Station|Companion|Coven|Metalcraft|Threshold|Delirium|Ferocious|Domain|Hellbent|Spell mastery|Revolt|Raid|Morbid|Formidable|Undergrowth|Kinship|Imprint)[A-Z][A-Za-z' ,.!?-]{1,40} — (?=(?:Other |Creatures |Each |Spells |Artifacts |Lands |Enchantments |You |Your |Permanents |Equipped |Enchanted ))/g, '$1');
  text = text.replace(/(^|\n)[^\n]*\bhas flying\b[^\n]*The same is true for [^\n]*/g, '$1'); // Cairn Wanderer, Rayami: sharedKws (grants.js)
  text = text.replace(/(^|\n)Creatures you control also get /g, '$1Creatures you control get '); // Jetmir
  text = text.replace(/(^|\n)Each ((?:[a-z]+ )*?)(creature|artifact|land|permanent|enchantment)( you control) has /g, '$1$2$3s$4 have '); // Depthshaker Titan: "Each artifact creature you control has …"
  text = text.replace(/(^|\n)Each ((?:[a-z]+ )*?)creature you control with (a|one or more) \+1\/\+1 counters? on it has /g, '$1$2creatures you control with a +1/+1 counter on them have '); // Abzan Battle Priest
  text = text.replace(/(\b(?:Equipped|Enchanted) creature gets [+-]\d+\/[+-]\d+) and doesn't untap during its controller's untap step\./g, '$1.'); // T-45 Power Armor (the untap part lives in the untap step)
  return parseStatics(text, d.name);
}

// Emblems act like permanents for static effects (Elspeth's "+2/+2 and flying")
// Delayed and "this turn" triggered abilities created by spells and abilities ("When you next cast an instant or sorcery
// spell this turn, copy that spell twice", "Whenever that creature deals combat damage to a player this turn, draw a card").
// Each is an invisible source the trigger engine scans like an emblem; one bound to a creature uses that creature's iid,
// so "~" in its text is that creature.
export function tempTriggerObjects(pid) {
  const P = G.s.players[pid];
  if (!P.tempTrig || !P.tempTrig.length) return [];
  P.tempTrig = P.tempTrig.filter((t) => t.until >= G.s.turn);
  return P.tempTrig.map((t) => {
    const id = `temptrig:${t.name}:${t.text}`;
    if (!DB[id]) DB[id] = { id, name: t.name, layout: 'emblem', cmc: 0, manaCost: '', typeLine: 'Emblem', colors: [], ci: [], keywords: [], produced: [], tokens: [], faces: [{ name: t.name, manaCost: '', typeLine: 'Emblem', oracle: t.text }] };
    return { iid: t.bind || `tt-${t.id}`, def: id, controller: pid, owner: pid, zone: 'emblem', counters: {}, face: 0, tempId: t.id, tempOnce: !!t.once, tempPid: pid };
  });
}
export function emblemObjects(pid) {
  return (G.s.players[pid].emblems || []).map((t, k) => {
    const id = 'emblem:' + t;
    if (!DB[id]) DB[id] = { id, name: 'Emblem', layout: 'emblem', cmc: 0, manaCost: '', typeLine: 'Emblem', colors: [], ci: [], keywords: [], produced: [], tokens: [], faces: [{ name: 'Emblem', manaCost: '', typeLine: 'Emblem', oracle: t }] };
    return { iid: `emblem-${pid}-${k}`, def: id, controller: pid, owner: pid, zone: 'emblem', counters: {}, face: 0 };
  });
}

// permanents (and emblems) that have anthem-style effects, with their parsed statics
// short-lived caches (same game, same board version, same synchronous run) — big boards stay fast
const tickCache = { s: null, v: -1, field: null, anthems: null };
function tick() {
  const v = (G.s && G.s.bfv) || 0;
  if (tickCache.s !== G.s || tickCache.v !== v) {
    if (tickCache.s === null) queueMicrotask(() => { tickCache.s = null; tickCache.field = tickCache.anthems = tickCache.repl = null; });
    tickCache.s = G.s;
    tickCache.v = v;
    tickCache.field = tickCache.anthems = tickCache.repl = null;
  }
  return tickCache;
}
function anthemSources() {
  if (readCache.on && readCache.anthems) return readCache.anthems;
  const tc = tick();
  if (tc.anthems) return tc.anthems;
  const res = [];
  for (const src of field()) {
    const st = staticsOf(src);
    if (st.anthems.length) res.push([src, st]);
  }
  if (readCache.on) readCache.anthems = res;
  tc.anthems = res;
  return res;
}

function field() {
  if (!G.s) return [];
  if (readCache.on && readCache.field) return readCache.field;
  const tc = tick();
  if (tc.field) return tc.field;
  const res = fieldRaw();
  if (readCache.on) readCache.field = res;
  tc.field = res;
  return res;
}
function fieldRaw() {
  if (!G.s) return [];
  const out = [];
  for (const pid of seats()) out.push(...emblemObjects(pid));
  for (const pid of seats())
  {
    for (const iid of G.s.players[pid].zones.battlefield) {
      const c = G.s.cards[iid];
      if (c && !c.phasedOut && !c.faceDown && !abilitiesGone(c)) out.push(c);
    }
    for (const iid of G.s.players[pid].zones.command) {
      const c = G.s.cards[iid];
      if (c && c.isCommander && /(?:^|\n)Eminence — /.test((DB[c.def].faces[0] || {}).oracle || '')) out.push(c);
    }
  }
  return out;
}

// modified: a counter on it, equipped, or enchanted by an Aura its controller controls
function isWorn(c, how) {
  if (how === 'modified' && Object.values(c.counters || {}).some((v) => v > 0)) return true;
  return seats().some((p) => G.s.players[p].zones.battlefield.some((i) => {
    const y = G.s.cards[i];
    if (!y || y.attachedTo !== c.iid || y.phasedOut) return false;
    const tl = DB[y.def].typeLine || '';
    return (how !== 'enchanted' && /\bEquipment\b/.test(tl)) || (how !== 'equipped' && /\bAura\b/.test(tl) && (how === 'enchanted' || y.controller === c.controller));
  }));
}
function matchesFilter(c, f, helpers) {
  const d = DB[c.def], cols = (f.color || f.multicolored || f.colorless || f.not) && helpers.colorsOf && c.zone === 'battlefield' ? helpers.colorsOf(c) : d.colors || [];
  const tl = helpers.typeLine(c);
  if (f.anyOf && !f.anyOf.some((g) => matchesFilter(c, g, helpers))) return false;
  if (f.nontoken && c.token) return false;
  if (f.token && !c.token) return false;
  if (f.commander && !c.isCommander) return false;
  if (f.legendary && !/Legendary/.test(tl)) return false;
  if (f.supers && !f.supers.every((w) => new RegExp(`\\b${w}\\b`, 'i').test(tl))) return false;
  if (f.worn && !isWorn(c, f.worn)) return false;
  if (f.attacking && !c.attacking) return false;
  if (f.blocking && !c.blocking) return false;
  if (f.tapped && !c.tapped) return false;
  if (f.untapped && c.tapped) return false;
  // a crewed Vehicle or a stationed Spacecraft is a creature without "Creature" on its type line
  if (f.creature && !/\bCreature\b/.test(tl) && !(helpers.isCreature && helpers.isCreature(c))) return false;
  if (f.artifact && !/Artifact/.test(tl)) return false;
  if (f.enchantment && !/Enchantment/.test(tl)) return false;
  if (f.color && !cols.includes(f.color)) return false;
  if (f.multicolored && cols.length < 2) return false;
  if (f.historic && !/Legendary|Artifact|Saga/.test(tl)) return false;
  if (f.colorless && cols.length) return false;
  if (f.not) for (const w of f.not) if (new RegExp('\\b' + w + '\\b', 'i').test(tl) || (COLOR_WORDS[w] && cols.includes(COLOR_WORDS[w]))) return false;
  if (f.subtypes && !f.subtypes.some((st) => helpers.hasSubtype(c, st))) return false;
  if (f.withKw === 'no abilities') { if (hasOwnAbilities(c)) return false; } else if (f.withKw && !printedKw(c, f.withKw)) return false;
  if (f.notOwned && c.owner === c.controller) return false;
  if (f.withCounters && !Object.entries(c.counters || {}).some(([k, v]) => v > 0 && (f.withCounters === 'any' || k === f.withCounters))) return false;
  return true;
}
// keyword check that doesn't consult anthems (avoids recursion): printed text, aura/equipment grants, until-end-of-turn grants
// Ruxa, Muraganda Petroglyphs: "creatures with no abilities" (reminder text aside, nothing printed and nothing given)
function hasOwnAbilities(c) {
  if (c.lostAbilities) return false;
  const d = DB[c.def], f = d.faces[c.face || 0] || d.faces[0];
  return !!(f.oracle || '').replace(/\([^)]*\)/g, '').trim() || !!(c.extraText || c.eotText || (c.grants || []).length || (c.eotGrants || []).length) || Object.values(c.auraBuffs || {}).some((b) => (b.grants || []).length || (b.texts || []).length);
}
function printedKw(c, kw) {
  const k = kw.toLowerCase();
  const d = DB[c.def];
  const o = ((d.faces[c.face || 0] || d.faces[0]).oracle || '').toLowerCase().replace(/\([^)]*\)/g, '');
  if (o.split('\n').some((l) => l.split(/,\s*/).map((x) => x.trim()).includes(k))) return true;
  if ((d.keywords || []).some((x) => x.toLowerCase() === k)) return true;
  if ((c.eotGrants || []).includes(k) || (c.grants || []).includes(k)) return true;
  for (const b of Object.values(c.auraBuffs || {})) if ((b.grants || []).map((g) => String(g).toLowerCase()).includes(k)) return true;
  return false;
}

// Sum of anthem effects on a creature: {p, t, grants[]}
export function staticMods(c, helpers) {
  if (readCache.on && G.s) {
    // a temporary copy ({...c, tapped: false}) can share the real card's answer unless some anthem cares about tapped/attacking
    let key = G.s.cards[c.iid] === c ? c : null;
    if (!key) {
      const twin = cacheTwin(c);
      if (twin && twin.auraBuffs === c.auraBuffs && !anthemSources().some(([, st]) => st.anthems.some((a) => (a.thing && /attacking|block|tapped/.test(a.thing)) || a.f && (a.f.attacking || a.f.blocking || a.f.tapped || a.f.untapped)))) key = twin;
      if (!key && c.fixed) key = c;
    }
    if (key) {
      const hit = readCache.mods.get(key);
      if (hit) return hit;
      const v = staticModsRaw(c, helpers);
      readCache.mods.set(key, v);
      return v;
    }
  }
  return staticModsRaw(c, helpers);
}
// "Creatures without flying", "Creatures attacking you", "Knights your team controls": is c one of them? (keywords from printed text and Auras only,
// so an anthem that asks about flying never has to ask the other anthems first)
function anthemThing(c, phrase, src) {
  if (/^the chosen creature$/i.test(phrase)) return !!src.chosenCreature && src.chosenCreature === c.iid; // Tyrannical Pitlord
  if (/ (?:you control|creatures) and (?:other )?[a-z ]+ (?:you control|creatures)$/.test(phrase)) return phrase.split(/(?<= you control| creatures) and /).some((x) => anthemThing(c, x, src)); // Death Baron: "Skeletons you control and other Zombies you control"
  let p = ` ${phrase} `;
  if (/ enchanted player controls $/.test(p)) { if ((src.enchantedPlayer || src.attachedPlayer) !== c.controller) return false; p = p.replace(/ enchanted player controls $/, ' '); } // Curse of Death's Hold
  const cut = (re) => { const q = p.match(re); if (q) p = p.replace(re, ' '); return q; };
  let q;
  if (/\bcreatures?\b/.test(p) && !/\bcreature (?:tokens?|and)\b/.test(p) && !rulesHelpersObj.isCreature(c)) return false;
  if ((q = cut(/ (with|without) (flying|defender|reach|trample|deathtouch|first strike|vigilance|haste|horsemanship|shadow|infect|menace|toxic)(?: or ([a-z]+))?(?= )/))) { const has = printedKw(c, q[2]) || (!!q[3] && printedKw(c, q[3])); if (has !== (q[1] === 'with')) return false; }
  if ((q = cut(/ attacking (your opponents|you|enchanted player|the last chosen player|a player)(?: or planeswalkers? (?:you|they) controls?)?(?= )/))) {
    if (!c.attacking) return false;
    const t = ((G.s.combat || {}).targets || {})[c.iid], pl = G.s.players[t] ? t : G.s.cards[t] ? null : (G.s.combat || {}).by ? oppOf(G.s.combat.by) : null;
    if (!pl || (q[1] === 'you' ? pl !== src.controller : q[1] === 'your opponents' ? !opponents(src.controller).includes(pl) : q[1] === 'enchanted player' ? ![src.enchantedPlayer, src.attachedPlayer, src.attachedTo].includes(pl) : q[1] === 'the last chosen player' ? src.chosenPlayer !== pl : false)) return false;
  }
  if (cut(/ that share a color with that card(?= )/)) { const lib = G.s.players[src.controller].zones.library, h = G.s.cards[lib[lib.length - 1]]; if (!h || !(DB[h.def].colors || []).some((k) => (rulesHelpersObj.colorsOf(c)).includes(k))) return false; } // Crown of Convergence
  if (cut(/ blocking or blocked by (?:~|this creature)(?= )/)) { const bl = (G.s.combat || {}).blocks || {}; if (!(bl[src.iid] || []).includes(c.iid) && !(bl[c.iid] || []).includes(src.iid)) return false; }
  if (cut(/ your team controls(?= )/) && opponents(src.controller).includes(c.controller)) return false;
  const cs = c.counters || {}, d = DB[c.def], bf = () => seats().flatMap((s) => G.s.players[s].zones.battlefield).map((i) => G.s.cards[i]).filter((y) => y && !y.phasedOut);
  const worn = (kind) => bf().some((y) => y.attachedTo === c.iid && new RegExp(`\\b${kind}\\b`).test(DB[y.def].typeLine || ''));
  if ((q = cut(/ that(?:'s| are| is) (enchanted or equipped|enchanted|equipped|attacking one of your opponents)(?= )/))) {
    if (/one of/.test(q[1])) { const t = ((G.s.combat || {}).targets || {})[c.iid]; if (!c.attacking || !(t ? opponents(src.controller).includes(G.s.cards[t] ? G.s.cards[t].controller : t) : true)) return false; } else if (!((/enchanted/.test(q[1]) && worn('Aura')) || (/equipped/.test(q[1]) && worn('Equipment')))) return false;
  }
  if ((q = cut(/ with (one|two|three|four|five) or more (\S+) counters on (?:it|them)(?= )/))) if (!((cs[q[2]] || 0) >= { one: 1, two: 2, three: 3, four: 4, five: 5 }[q[1]])) return false;
  if ((q = cut(/ with (power|toughness|mana value) (\d+) or (less|greater)(?= )/))) { const b = rulesHelpersObj.basePT ? rulesHelpersObj.basePT(c) : { p: +d.power || 0, t: +d.toughness || 0 }, v = q[1] === 'mana value' ? d.cmc || 0 : (q[1] === 'power' ? b.p : b.t) + (cs['+1/+1'] || 0) - (cs['-1/-1'] || 0); if (q[3] === 'less' ? v > +q[2] : v < +q[2]) return false; }
  if (cut(/ with mana value of the chosen quality(?= )/) && !(src.chosenMode || src.chosenQuality ? ((d.cmc || 0) % 2 === 1) === /odd/i.test(src.chosenMode || src.chosenQuality) : false)) return false;
  if (cut(/ with the greatest mana value(?= )/) && !bf().filter((y) => rulesHelpersObj.isCreature(y)).every((y) => (DB[y.def].cmc || 0) <= (d.cmc || 0))) return false;
  if (cut(/ with no abilities(?= )/) && (abilitiesGone(c) ? false : ((d.faces[c.face || 0] || d.faces[0]).oracle || '').replace(/\([^)]*\)/g, '').trim() || c.faceDown === undefined && (c.grants || []).length)) return false;
  if (cut(/ with a mana ability(?= )/) && !(/(?:^|\n)[^\n"]*: Add /.test((d.faces[c.face || 0] || d.faces[0]).oracle || ''))) return false;
  if ((q = cut(/ that share a (color|creature type) with equipped creature(?= )/))) { const h = src.attachedTo && G.s.cards[src.attachedTo]; if (!h) return false; const of = (y) => (q[1] === 'color' ? DB[y.def].colors || [] : (DB[y.def].typeLine.split('—')[1] || '').trim().split(/\s+/).filter(Boolean)); if (!of(h).some((k) => of(c).includes(k))) return false; }
  if (cut(/ other than ~(?= )/) && c.iid === src.iid) return false;
  if (cut(/ but don't own(?= )/) && c.owner === src.controller) return false; // Garland, Royal Kidnapper
  if ((q = cut(/ named (.+?)(?= $)/))) { const nm = d.name.split(' // ')[0].toLowerCase(), want = q[1].split(/,? and |, /).map((w) => (w === '~' ? DB[src.def].name.toLowerCase() : w)); if (!want.some((w) => w === nm)) return false; }
  if ((q = cut(/^ (each |all )?(other )?commanders?(?: creatures)?(?= )/))) { if (!c.isCommander || (q[2] && c.iid === src.iid)) return false; if (cut(/ you own(?= )/)) return c.owner === src.controller; p = p.trim() ? ` permanents ${p.trim()} ` : ' permanents '; }
  cut(/ each player controls(?= )/);
  if ((q = p.match(/ that(?:'s| are| is) (?:an? )?(.+?) $/))) p = ` ${p.slice(0, q.index).trim().replace(/^(each )?(other )?.*?( you control)?$/, '$2')}${q[1].replace(/\ban? /g, '').replace(/ and\/or /g, ' or ')}${/ you control/.test(p.slice(0, q.index)) ? ' you control' : ''} `;
  p = p.trim();
  if (/^~$/.test(p)) return c.iid === src.iid;
  if (/^~ and /.test(p)) { if (c.iid === src.iid) return true; p = p.slice(6); }
  return thing(c, p, src, src.controller);
}
// "for each …" counted on the creature itself: "+1/+1 counter on it", "Equipment attached to it", "white mana symbol in its mana cost"
export function eachFor(c, each, src, helpers, x = false) {
  if (x) return /number of other /.test(each) ? eachFor(c, each.replace(/^number of /, '').replace(/s you control$/, ' you control'), src, helpers) : countPhrase(src.controller, each, helpers, src.iid);
  const e = each.replace(/ and can't .*$/, '').trim(), bf = seats().flatMap((s) => G.s.players[s].zones.battlefield).map((i) => G.s.cards[i]).filter((y) => y && !y.phasedOut), d = DB[c.def];
  let q;
  if ((q = e.match(/^(\S+) counters? on (?:it|them)$/))) return (c.counters || {})[q[1]] || 0;
  if (/^attack of its own$/.test(e)) return c.attackCount && c.attackCount.turn === G.s.turn ? c.attackCount.n : 0; // Moraug
  if (/^counters? on (?:it|them)$/.test(e)) return Object.values(c.counters || {}).reduce((a, v) => a + Math.max(0, v), 0);
  if (/^equipment attached to it$/.test(e)) return bf.filter((y) => y.attachedTo === c.iid && /\bEquipment\b/.test(DB[y.def].typeLine || '')).length;
  if (/^of its colors$/.test(e)) return (helpers.colorsOf ? helpers.colorsOf(c) : d.colors || []).length;
  if (/^of its creature types/.test(e)) return Math.min(10, isChangelingDef(d) ? 10 : (helpers.typeLine ? helpers.typeLine(c) : d.typeLine).split('—').slice(1).join(' ').trim().split(/\s+/).filter(Boolean).length);
  if ((q = e.match(/^(white|blue|black|red|green) mana symbol in its mana cost$/))) return ((((d.faces[c.face || 0] || d.faces[0]).manaCost || '').match(/\{[^}]+\}/g)) || []).filter((k) => k.includes(COLOR_WORDS[q[1]])).length;
  if (/^point of bushido it has$/.test(e)) { const b = ((d.faces[0] || {}).oracle || '').match(/Bushido (\d+)/i); return b ? +b[1] : 0; }
  if (/^other creature on the battlefield that shares at least one creature type with it$/.test(e)) {
    const types = (y) => (rulesHelpersObj.typeLine ? rulesHelpersObj.typeLine(y) : DB[y.def].typeLine).split('—').slice(1).join(' ').trim().split(/\s+/).filter(Boolean), mine = types(c), any = isChangelingDef(d);
    return bf.filter((y) => y.iid !== c.iid && rulesHelpersObj.isCreature(y) && (any || isChangelingDef(DB[y.def]) ? (any || mine.length) && (types(y).length || isChangelingDef(DB[y.def])) : types(y).some((k) => mine.includes(k)))).length;
  }
  if (/^other creature you control with the same name as that creature$/.test(e)) return bf.filter((y) => y.iid !== c.iid && y.controller === src.controller && rulesHelpersObj.isCreature(y) && DB[y.def].name === d.name).length;
  if ((q = e.match(/^other (.+) you control$/))) return bf.filter((y) => y.iid !== c.iid && thing(y, `${q[1]} you control`, src, src.controller)).length;
  if ((q = e.match(/^time you've cast your commander from the command zone/))) return Object.values(G.s.players[src.controller].tax || {}).reduce((a, v) => a + (+v || 0), 0);
  if ((q = e.match(/^([a-z]+) you control and each ([a-z]+) card in your graveyard$/))) return bf.filter((y) => thing(y, `${q[1]} you control`, src, src.controller)).length + G.s.players[src.controller].zones.graveyard.filter((i) => new RegExp(`\\b${q[2]}\\b`, 'i').test(DB[G.s.cards[i].def].typeLine)).length;
  return null;
}
function staticModsRaw(c, helpers) {
  const out = { p: 0, t: 0, grants: [], timed: [] };
  if (!G.s || c.zone !== 'battlefield') return out;
  for (const [src, st] of anthemSources()) {
    for (const a of st.anthems) {
      if (a.other && src.iid === c.iid) continue;
      if (a.who === 'mine' && src.controller !== c.controller) continue;
      if (a.who === 'theirs' && src.controller === c.controller) continue;
      if (a.thing ? !anthemThing(c, a.thing, src) : !matchesFilter(c, a.f, helpers)) continue;
      if (a.f && a.f.chosenColorOf && !(src.chosenColor && (DB[c.def].colors || []).includes(src.chosenColor))) continue;
      if (a.cond) {
        let ok = false;
        try {
          ok = a.thing && !/^~/.test(a.thing) && /^it(?:'s| is| has)\b(?! your| not your)/.test(a.cond) ? evalCond(a.cond, { me: c.controller, src: c, did: [], unknown: [] }) === true || (/^it's a creature$/.test(a.cond) && rulesHelpersObj.isCreature(c)) : /^that player controls three or fewer lands$/.test(a.cond) ? G.s.players[c.controller].zones.battlefield.filter((i) => /\bLand\b/.test(helpers.typeLine ? helpers.typeLine(G.s.cards[i]) : DB[G.s.cards[i].def].typeLine)).length <= 3 : a.cond.split(" and it's your turn")[0] !== a.cond ? src.controller === G.s.active && evalCond(a.cond.split(" and it's your turn")[0], { me: src.controller, src }) : evalCond(a.cond, { me: src.controller, src });
        } catch (e) {
          ok = false;
        }
        if (!ok) continue;
      }
      let k = 1;
      if (a.each) {
        const own = a.thing || a.eachX ? eachFor(c, a.each, src, helpers, a.eachX) : null, v = own !== null ? own : countPhrase(src.controller, a.each, helpers, src.iid);
        k = v === null ? 1 : v; // a count it can't work out: as before, once
        if (a.every) k = Math.floor((v || 0) / a.every);
      }
      out.p += a.p * k;
      out.t += a.t * k;
      // "protection from the chosen color": the color chosen for that source (nothing until one is chosen)
      const cols = helpers.colorsOf ? helpers.colorsOf(c) : DB[c.def].colors || [];
      const gs = a.grants.flatMap((kw) => (kw === 'hexproof from each of its colors' ? cols.map((k0) => `hexproof from ${CHOSEN_NAME[k0]}`) : kw === 'protection from each of its colors' ? cols.map((k0) => `protection from ${CHOSEN_NAME[k0]}`) : kw === 'protection from each color' ? Object.values(CHOSEN_NAME).filter((v, i0, l0) => l0.indexOf(v) === i0).map((v) => `protection from ${v}`) : [kw])).map((kw) => (/\bthe chosen color\b/.test(kw) ? (src.chosenColor ? kw.replace(/\bthe chosen color\b/, CHOSEN_NAME[src.chosenColor]) : null) : kw)).filter(Boolean);
      out.grants.push(...gs);
      for (const kw of gs) out.timed.push({ kw, ts: src.ts || 0 });
    }
  }
  // "… are 1/1 creatures with first strike", "have base power and toughness 4/4, have flying, and are Angels …" (typefx.js)
  for (const g of globalLayerFx()) if (g.k === 'are' && g.r.kws.length && covers(g.r, c, helpers.typeLine(c), g.src)) for (const kw of g.r.kws) { out.grants.push(kw); out.timed.push({ kw, ts: g.ts }); }
  // Archangel of Strife: +3/+0 for the creatures of players who chose war, +0/+3 for peace
  if (G.s.strife) for (const p of Object.keys(G.s.players)) for (const i of G.s.players[p].zones.battlefield) { const x = G.s.cards[i], side = x && x.sides && !x.phasedOut && !abilitiesGone(x) && x.sides[c.controller]; if (side === 'war') out.p += 3; else if (side) out.t += 3; }
  selfBuffs(c, helpers, out);
  return out;
}

let inSelf = 0;
function selfBuffs(c, helpers, out) {
  if (c.phasedOut || c.faceDown || abilitiesGone(c) || inSelf > 2) return;
  const list = staticsOf(c).self;
  if (!list || !list.length) return;
  inSelf++;
  try {
    for (const b of list) {
      let k = 1;
      if (b.each) k = countPhrase(c.controller, b.each, helpers, c.iid) || 0;
      if (b.every) k = Math.floor(k / b.every);
      if (b.unless && evalCond(b.unless, { me: c.controller, src: c, did: [], unknown: [] }) !== false) continue;
      if (b.cond) {
        let ok = null;
        try {
          ok = evalCond(b.cond.replace(/\byou control\b/, 'you control'), { me: c.controller, src: c });
        } catch (e) {
          ok = null;
        }
        if (!ok) continue;
      }
      out.p += b.p * k;
      out.t += b.t * k;
      if (k > 0) out.grants.push(...b.grants);
    }
  } finally {
    inSelf--;
  }
}

const NOT_CREATURE_TYPE = /^(creature|artifact|enchantment|land|planeswalker|battle|kindred|tribal|legendary|snow|basic|permanent|card|aura|equipment|vehicle|saga|class|case|room|food|treasure|clue|spell|nonland|token)s?$/;
function isChangelingDef(d) {
  return (d.keywords || []).includes('changeling') || /(?:^|\n)Changeling\b/.test((d.faces[0] || {}).oracle || '');
}
// "Artifact and enchantment spells your opponents cast cost {2} more to cast", "Creature spells with flying you cast cost {1} less to cast",
// "Red creature spells and green creature spells cost {1} more to cast", "Spells of the chosen type you cast cost {W}{U}{B}{R}{G} less to cast"
export function parseSpellCost(line) {
  line = line.replace(/\. this effect (?:reduces only the amount of|can't reduce)[^.]*\.?$/, '').replace(/^(?:max speed|[a-z][a-z' ]+?) — /, '');
  if (/ \(or \{\d\}\) | costs? \{[a-z]\}  /.test(line)) line = line.replace(/ \(or \{\d\}\)/, '').replace(/ {2,}/g, ' '); // Eluge: "costs {U} (or {1}) less"
  line = line.replace(/^(the (?:first|second|third) [^{]*?spell(?:[^{]|\{x\})*?) costs (\{)/i, '$1 cost $2');
  // "Each spell you cast that's red or green costs {1} less to cast" → "red or green spells you cast cost …"
  { const e = line.match(/^each ((?:[a-z' -]+ )??)spell( you cast| your opponents cast| a player casts| an opponent casts|)(?: that's (?:an? )?([a-z', -]+?))?( with [^{]+?)? costs (\{.*)$/);
    if (e) line = `${e[3] ? `${e[3]} ` : ''}${e[1].replace(/ and $/, ' ')}spells${{ ' a player casts': '', ' an opponent casts': ' your opponents cast' }[e[2]] ?? e[2]}${e[4] || ''} cost ${e[5]}`; }
  let when = null;
  { const w = !/command zone/.test(line) && line.match(/^as long as ([^,]+), (.+ cost \{.+)$/); if (w) { when = w[1]; line = w[2]; } }
  let m = line.match(/^(?:(during your turn|during turns other than yours|during each opponent's turn), )?([^,.]*(?:, [^,.]+)*?spells?\b[^,.]*?|spells\b[^,.]*?) cost ((?:\{[^}]+\})+) (less|more) to cast(.*)$/);
  if (!m) return null;
  let subj = ` ${m[2]} `, tail = m[5].replace(/\.$/, '').trim();
  const c = { alts: [], who: 'all', from: '', filter: '', sign: m[4] === 'less' ? -1 : 1 };
  if (m[1]) c.turn = m[1];
  const cut = (re) => { const q = subj.match(re); if (q) subj = subj.replace(re, ' '); return q; };
  let q;
  if ((q = subj.match(/^ (?:the )?(first|second|third) (.*?)spells?( with flying)? you cast( with \{x\} in its mana cost)? (each turn|during each of your turns) /i))) { c.nth = { first: 0, second: 1, third: 2 }[q[1].toLowerCase()]; if (q[4]) c.hasX = true; if (/each of your/.test(q[5])) c.turn = 'during your turn'; subj = ` ${q[2]}spells${q[3] || ''} you cast `; } // Conduit of Ruin
  if (cut(/ that share a card type with the exiled card(?= )/)) c.shares = true; // Semblance Anvil
  if (cut(/ with the chosen name(?= )/)) c.named = true; // Disruptor Flute
  if (cut(/ enchanted player casts(?= )/)) c.who = 'enchanted'; // Curse of Silence
  if (/ that target | that shares? | this way | chosen name | enchanted player |\bcommander/.test(subj)) return null;
  if (cut(/ you cast(?= )/)) c.who = 'mine'; else if (cut(/ your opponents cast(?= )/)) c.who = 'theirs'; else if (cut(/ (?:each opponent|players?) casts?(?= )/)) return null;
  if (cut(/ during your turn(?= )/)) c.turn = 'during your turn';
  if ((q = cut(/ from (your graveyard(?: or from exile)?|graveyards(?: or from exile)?|exile|anywhere other than (?:your|their) hands?)(?= )/))) c.from = q[1];
  if ((q = cut(/ with (power|toughness|mana value) (\d+) or (greater|less)(?= )/))) Object.assign(c, { stat: q[1], statN: +q[2], statDir: q[3] });
  if ((q = cut(/ with (flying|flash|defender|haste|cascade|convoke|trample|deathtouch|infect|toxic|devoid)(?= )/))) c.kw = q[1];
  if (cut(/ with toughness greater than (?:its|their) power(?= )/)) c.toughOverPow = true;
  if (cut(/ that have an adventure(?= )/)) c.adventure = true;
  if (cut(/ but don't own(?= )/)) c.notOwn = true;
  if (cut(/ of the chosen type(?= )/)) c.chosen = true;
  if (cut(/ of the chosen color(?= )/)) c.chosenColor = true;
  c.alts = subj.trim().replace(/\band\/or\b/g, 'and').split(/,? (?:and|or) |, /).map((x) => x.replace(/\bspells?\b/g, '').trim().split(/\s+/).filter(Boolean)).filter((x) => x.length || !/ (?:and|or) |, /.test(subj));
  if (!c.alts.length) c.alts = [[]];
  if (c.alts.flat().some((w) => !/^[a-z][a-z'-]*$/.test(w) || /^(?:with|that|target|each|the|other|during|first|next|you|these|those|this|cast|from|of|if|a|an|face-down|it|which|instead)$/.test(w))) {
    if (!c.alts.flat().every((w) => /^[a-z][a-z'-]*$/.test(w) && (w === 'other' || !/^(?:with|that|target|each|the|during|first|next|you|these|those|this|cast|from|of|if|a|an|face-down|it|which|instead)$/.test(w)))) return null;
    c.other = true; c.alts = c.alts.map((a) => a.filter((w) => w !== 'other'));
  }
  const syms = m[3].match(/\{[^}]+\}/g).map((x) => x.slice(1, -1));
  c.pips = syms.filter((x) => /^[wubrgc]$/i.test(x)).map((x) => x.toUpperCase());
  const n = syms.filter((x) => /^\d+$/.test(x)).reduce((a, x) => a + +x, 0);
  tail = tail.replace(/^and can be cast as though (?:it|they) had flash\b/, '').replace(/^and can't be countered\b|^and abilities your opponents activate cost .*$/, '').trim();
  if (syms.some((x) => x.toLowerCase() === 'x')) {
    if (!(q = tail.match(/^, where x is (.+)$/))) return null;
    c.xIs = q[1];
  } else if ((q = tail.match(/^for each (.+)$/))) c.each = q[1];
  else if ((q = tail.match(/^as long as (.+)$/))) c.cond = q[1];
  else if (/^except during (?:its|their) controller's turn$/.test(tail)) c.offTurn = true; // Defense Grid
  else if ((q = tail.match(/^if (?:it has|they have) ([a-z]+)$/))) c.kw = q[1]; // Pollywog Symbiote
  else if (tail) return null;
  if (when) c.cond = when;
  c.delta = c.sign * (c.xIs ? 1 : n);
  return c;
}
export function costWord(w, d, c, tl) {
  if (/^non-?(?=[a-z])/.test(w)) return !costWord(w.replace(/^non-?/, ''), d, c, tl);
  if (COLOR_WORDS[w]) return (d.colors || []).includes(COLOR_WORDS[w]);
  if (w === 'multicolored') return (d.colors || []).length > 1;
  if (w === 'colorless') return !(d.colors || []).length;
  if (w === 'monocolored') return (d.colors || []).length === 1;
  if (w === 'historic') return /Legendary|Artifact|Saga/.test(tl);
  if (w === 'permanent') return !/Instant|Sorcery/.test(tl);
  if (new RegExp('\\b' + w.replace(/s$/, '') + 's?\\b', 'i').test(tl)) return true;
  return isChangelingDef(d) && /Creature|Kindred|Tribal/.test(tl.split('—')[0]) && !NOT_CREATURE_TYPE.test(w);
}
// does this cost change apply to this spell?
function costApplies(cm, src, pid, c, fromZone, faceIdx) {
  if (cm.other && src.iid === c.iid) return false;
  const d = DB[c.def], f = d.faces[faceIdx] || d.faces[0], tl = f.typeLine || d.faces[0].typeLine || '', from = fromZone || 'hand';
  if (cm.named) { const nm = String(src.chosenName || src.namedCard || '').toLowerCase(); if (!nm || !(d.name.toLowerCase() === nm || d.faces.some((x) => (x.name || '').toLowerCase() === nm))) return false; }
  if (cm.who === 'enchanted') { if ((src.enchantedPlayer || src.attachedPlayer) !== pid) return false; } else if (cm.who === 'mine' ? src.controller !== pid : cm.who === 'theirs' && !opponents(src.controller).includes(pid)) return false;
  if (cm.turn && (cm.turn === 'during your turn' ? G.s.active !== src.controller : G.s.active === src.controller)) return false;
  if (cm.from) {
    if (/^(?:your graveyard|graveyards)/.test(cm.from) && !(from === 'graveyard' || (/exile/.test(cm.from) && from === 'exile'))) return false;
    if (cm.from === 'exile' && from !== 'exile') return false;
    if (/^anywhere other/.test(cm.from) && from === 'hand') return false;
  }
  if (!cm.alts.some((ws) => ws.every((w) => costWord(w, d, c, tl)))) return false;
  if (cm.kw && !((d.keywords || []).some((k) => k.toLowerCase() === cm.kw) || new RegExp('(?:^|\\n|, )' + cm.kw + '\\b', 'im').test(f.oracle || ''))) return false;
  if (cm.hasX && !/\{X\}/.test(f.manaCost || d.faces[0].manaCost || '')) return false; // Zimone
  if (cm.nth !== undefined) { // that many earlier spells of the kind this turn, no more
    const before = (((G.s.ts || {})[pid] || {}).castIids || []).map((i) => G.s.cards[i]).filter((x) => x && x.iid !== c.iid);
    if (before.filter((x) => costApplies({ alts: cm.alts, kw: cm.kw, hasX: cm.hasX, who: 'all', from: '' }, src, pid, x, 'hand', x.castFace || 0)).length !== cm.nth) return false;
  }
  if (cm.shares) { const ty = (x) => ((DB[x.def].faces[0] || {}).typeLine || '').split('—')[0].match(/Artifact|Battle|Creature|Enchantment|Instant|Kindred|Land|Planeswalker|Sorcery/g) || [], mine = ty(c); if (!Object.values(G.s.cards).some((x) => x.zone === 'exile' && (x.exiledWith === src.iid || x.exiledLinked === src.iid) && ty(x).some((t) => mine.includes(t)))) return false; }
  if (cm.offTurn && G.s.active === pid) return false;
  if (cm.toughOverPow) { const pw = parseInt(f.power, 10), tg = parseInt(f.toughness, 10); if (!Number.isFinite(pw) || !Number.isFinite(tg) || tg <= pw) return false; }
  if (cm.adventure && !d.faces.some((x) => /\bAdventure\b/.test(x.typeLine || ''))) return false;
  if (cm.notOwn && c.owner === pid) return false;
  if (cm.chosen) {
    const t = src.chosenCardType || src.chosenType;
    if (!t || !(new RegExp('\\b' + t + '\\b', 'i').test(tl) || (isChangelingDef(d) && !src.chosenCardType))) return false;
  }
  if (cm.chosenColor && !(d.colors || []).includes(COLOR_WORDS[String(src.chosenColor || '').toLowerCase()] || src.chosenColor)) return false;
  if (cm.stat) {
    const v = cm.stat === 'mana value' ? (faceIdx && f.manaCost ? manaValueOfCost(f.manaCost) : d.cmc || 0) : parseInt(cm.stat === 'power' ? f.power : f.toughness, 10);
    if (!Number.isFinite(v) || (cm.statDir === 'greater' ? v < cm.statN : v > cm.statN)) return false;
  }
  if (cm.cond) { try { if (evalCond(cm.cond, { me: src.controller, src, did: [], unknown: [] }) !== true) return false; } catch (e) { return false; } }
  return true;
}
// how many creatures an instant or sorcery is going to target, as printed ("target creature", "two target creatures"); optional ones aren't counted on
function targetsCreatures(o) {
  return [...o.replace(/\([^)]*\)/g, '').matchAll(/(up to |any number of )?(?:(two|three|four|five) )?(?:other )?target (?:[a-z-]+ )*creatures?\b/gi)].reduce((a, x) => a + (x[1] ? 0 : { two: 2, three: 3, four: 4, five: 5 }[(x[2] || '').toLowerCase()] || 1), 0);
}
// how many times it counts ("for each target", "for each Ally you control"), or what X is
function costTimes(cm, src, pid, c, faceIdx) {
  let phrase = cm.each || cm.xIs;
  if (phrase) { const nm = DB[src.def].name.split(' // ')[0].toLowerCase(); for (const w of [nm, nm.split(',')[0]]) if (w.length > 3 && phrase.includes(w)) phrase = phrase.split(w).join('~'); } // The Scarlet Witch, The Kenriths' Royal Funeral
  if (!phrase) return 1;
  const d = DB[c.def], f = d.faces[faceIdx] || d.faces[0];
  let q;
  if (/^target$/i.test(phrase)) {
    if (!/Instant|Sorcery/.test(f.typeLine || '')) return /\bAura\b/.test(f.typeLine || '') ? 1 : 0; // Hinata: only the spell's own targets, not its abilities'
    return [...(f.oracle || '').replace(/\([^)]*\)/g, '').matchAll(/\b(?:(two|three|four|five) (?:other )?)?target\b(?! of|s)/gi)].reduce((a, x) => a + ({ two: 2, three: 3, four: 4, five: 5 }[(x[1] || '').toLowerCase()] || 1), 0);
  }
  if (/^card with the same name as that spell in your graveyard$/i.test(phrase)) return G.s.players[pid].zones.graveyard.map((i) => G.s.cards[i]).filter((x) => x.iid !== c.iid && DB[x.def].name === d.name).length; // Locket of Yesterdays
  if (/^card type (?:they share|it shares) with cards exiled with /i.test(phrase)) { // Cemetery Prowler
    const CT = ['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Kindred', 'Land', 'Planeswalker', 'Sorcery', 'Tribal'];
    const types = (tl) => CT.filter((t) => new RegExp('\\b' + t + '\\b').test((tl || '').split('—')[0]));
    const ex = new Set(Object.values(G.s.cards).filter((x) => x.zone === 'exile' && x.exiledWith === src.iid).flatMap((x) => types((DB[x.def].faces[0] || {}).typeLine || DB[x.def].typeLine)));
    return types(f.typeLine || d.typeLine).filter((t) => ex.has(t)).length;
  }
  if ((q = phrase.match(/^(?!your |the )(?:~|[a-z][\w' -]*?)'s (power|toughness)$/))) { const w = /^equipped/.test(phrase) ? src.attachedTo && G.s.cards[src.attachedTo] : src; return w && w.def ? Math.max(0, q[1] === 'power' ? rulesHelpersObj.power(w) : rulesHelpersObj.toughness(w)) : 0; }
  if (/^other spell (?:that player has|they've|you've) cast this turn$/.test(phrase)) return ((G.s.ts || {})[pid] || {}).spells || 0; // Damping Sphere
  if (/^of the chosen colors it is$/.test(phrase)) return (src.chosenColors || []).filter((k) => (d.colors || []).includes(k)).length; // Seal of the Guildpact
  if ((q = phrase.match(/^([a-z]+) its controller controls$/))) return Math.max(0, countPhrase(pid, `${q[1]}s you control`, rulesHelpersObj, null) || 0); // Hum of the Radix
  if (/^creature it targets$/.test(phrase)) return c.aimedCreatures !== undefined ? c.aimedCreatures : /Instant|Sorcery/.test(f.typeLine || '') ? targetsCreatures(f.oracle || '') : 0; // Battlefield Thaumaturge
  if (/^your speed$/.test(phrase)) return (G.s.players[src.controller] || {}).speed || 0;
  return Math.max(0, countPhrase(src.controller, phrase.replace(/^the number of /, ''), rulesHelpersObj, src.iid) || 0);
}
// colored mana added to or taken off a spell's cost: Morophon, Ragemonger, the Leeches
export function costPips(pid, c, fromZone, faceIdx = 0) {
  const less = [], more = [];
  for (const src of field()) for (const cm of staticsOf(src).costs) {
    if (!cm.pips || !cm.pips.length || !costApplies(cm, src, pid, c, fromZone, faceIdx)) continue;
    for (let k = costTimes(cm, src, pid, c, faceIdx); k > 0; k--) (cm.sign < 0 ? less : more).push(...cm.pips);
  }
  return { less, more };
}
function spellFits(filter, d, faceIdx = 0) {
  if (!filter) return true;
  // the half being cast: an Omen or Adventure half is an instant/sorcery, not a Dragon spell (The Ur-Dragon)
  const tl = (d.faces[faceIdx] || d.faces[0]).typeLine || d.faces[0].typeLine;
  return filter.replace(/\b(?:other|another)\b/g, '').split(/\s+(?:and|or)\s+|\s+/).filter(Boolean).every((w) => {
    if (/-or-/.test(w)) return w.split('-or-').some((x) => spellFits(x, d, faceIdx));
    if (w === 'noncreature') return !/Creature/.test(tl);
    if (w === 'nonartifact') return !/Artifact/.test(tl);
    if (/^non/.test(w)) return !new RegExp(w.slice(3), 'i').test(tl);
    if (COLOR_WORDS[w]) return d.colors.includes(COLOR_WORDS[w]);
    if (w === 'multicolored') return d.colors.length > 1;
    if (w === 'colorless') return !(d.colors || []).length;
    if (w === 'monocolored') return (d.colors || []).length === 1;
    if ((w === 'instant' || w === 'sorcery') && /\binstant\b.*\bsorcery\b/.test(filter)) return /Instant|Sorcery/.test(tl);
    if (w === 'historic') return /Legendary|Artifact|Saga/.test(tl);
    if (w === 'commander') return true;
    if (new RegExp('\\b' + w.replace(/s$/, ''), 'i').test(tl)) return true;
    // changelings (Firdoch Core, Mirror Entity…) are every creature type
    return isChangelingDef(d) && /Creature|Kindred|Tribal/.test(tl.split('—')[0]) && !NOT_CREATURE_TYPE.test(w);
  });
}

const manaValueOfCost = (mc) => (mc.match(/\{[^}]+\}/g) || []).reduce((a, x) => a + (/^\{\d+\}$/.test(x) ? +x.slice(1, -1) : x === '{X}' ? 0 : 1), 0);
// Generic mana added to (or taken off) a spell's cost by permanents on the battlefield.
export function costDelta(pid, c, fromZone, faceIdx = 0) {
  const d = DB[c.def];
  let delta = 0;
  for (const src of field()) {
    // Myth Unbound: "Your commander costs {1} less to cast for each time it's been cast from the command zone this game."
    if (c.isCommander && c.owner === pid && src.controller === pid && /(?:^|\n)Your commander costs \{1\} less to cast for each time it's been cast from the command zone this game/.test((DB[src.def].faces[0] || {}).oracle || '')) delta -= (G.s.players[pid].tax || {})[c.iid] || 0;
    for (const cm of staticsOf(src).costs) {
      if (src.iid === c.iid && (cm.other || /\bother\b/.test(cm.filter || ''))) continue; // The Ur-Dragon: "other Dragon spells", so never itself
      if (cm.alts) { if (cm.delta && costApplies(cm, src, pid, c, fromZone, faceIdx)) delta += cm.delta * costTimes(cm, src, pid, c, faceIdx); continue; }
      if (cm.who === 'mine' && src.controller !== pid) continue;
      if (cm.who === 'theirs' && src.controller === pid) continue;
      if (cm.from === 'your graveyard' && fromZone !== 'graveyard') continue;
      if (cm.from === 'exile' && fromZone !== 'exile') continue;
      if (cm.from === 'anywhere other than your hand' && (!fromZone || fromZone === 'hand')) continue; // Advanced Reconstruction
      if (/commander/.test(cm.filter) && !c.isCommander) continue;
      if (!spellFits(cm.filter.replace(/commander/, '').trim(), d, faceIdx)) continue;
      if (cm.yourTurn && G.s.active !== pid) continue;
      if (cm.chosen && !(src.chosenCardType && new RegExp('\\b' + src.chosenCardType + '\\b', 'i').test((d.faces[0].typeLine || '').split('—')[0]))) continue;
      // Cemetery Prowler: "for each card type they share with cards exiled with ~"
      if (cm.each && /^card type (?:they share|it shares) with cards exiled with (?:~|this creature|this permanent|[^.]+)$/i.test(cm.each)) {
        const CT = ['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Kindred', 'Land', 'Planeswalker', 'Sorcery', 'Tribal'];
        const types = (tl) => CT.filter((t) => new RegExp('\\b' + t + '\\b').test((tl || '').split('—')[0]));
        const mine = new Set(types((d.faces[faceIdx] || d.faces[0]).typeLine || d.typeLine));
        const ex = new Set(Object.values(G.s.cards).filter((x) => x.zone === 'exile' && x.exiledWith === src.iid).flatMap((x) => types((DB[x.def].faces[0] || {}).typeLine || DB[x.def].typeLine)));
        delta += cm.delta * [...mine].filter((t) => ex.has(t)).length;
        continue;
      }
      if (cm.each) {
        let k;
        if (/^card with the same name as that spell in your graveyard$/i.test(cm.each)) k = G.s.players[pid].zones.graveyard.map((i) => G.s.cards[i]).filter((x) => x.iid !== c.iid && DB[x.def].name === DB[c.def].name).length; // Locket of Yesterdays
        else if (/^target$/i.test(cm.each)) k = [...((DB[c.def].faces[faceIdx] || DB[c.def].faces[0]).oracle || '').replace(/\([^)]*\)/g, '').matchAll(/\b(?:(two|three|four|five) (?:other )?)?target\b(?! of|s)/gi)].reduce((a, x) => a + ({ two: 2, three: 3, four: 4, five: 5 }[(x[1] || '').toLowerCase()] || 1), 0); // Hinata: read from the spell's own words
        else k = countPhrase(src.controller, cm.each, rulesHelpersObj, src.iid) || 0;
        delta += cm.delta * k;
        continue;
      }
      if (cm.toughOverPow) { // Doran, Besieged by Time: "with toughness greater than its power"
        const f = d.faces[c.face || 0] || d.faces[0];
        const pw = parseInt(f.power, 10), tg = parseInt(f.toughness, 10);
        if (!Number.isFinite(pw) || !Number.isFinite(tg) || tg <= pw) continue;
      }
      if (cm.stat) {
        const f = d.faces[c.face || 0] || d.faces[0];
        const v = cm.stat === 'mana value' ? (faceIdx && d.faces[faceIdx] && d.faces[faceIdx].manaCost ? manaValueOfCost(d.faces[faceIdx].manaCost) : d.cmc || 0) : parseInt(cm.stat === 'power' ? f.power : f.toughness, 10);
        if (!Number.isFinite(v) || (cm.statDir === 'greater' ? v < cm.statN : v > cm.statN)) continue;
      }
      delta += cm.delta;
    }
  }
  // temporary ones (Elspeth Conquers Death: "… cost {2} more to cast until your next turn")
  for (const t of (G.s && G.s.tempCosts) || []) {
    if (t.until <= G.s.turn || t.owner === pid) continue;
    if (spellFits(t.filter, d, faceIdx)) delta += t.delta;
  }
  return delta;
}

// Replacement effects that matter for `pid` (or anyone when pid is null).
// permanents with any replacement effect, cached like anthemSources (same board version, same synchronous run)
function replSources() {
  const tc = tick();
  if (tc.repl) return tc.repl;
  const res = [];
  for (const src of field()) {
    const r = staticsOf(src).repl;
    for (const k in r) { res.push([src, r]); break; }
  }
  tc.repl = res;
  return res;
}
export function repl(kind, pid) {
  let v = 0;
  for (const [src, rs] of replSources()) {
    const r = rs[kind];
    if (!r) continue;
    if (kind === 'gyExile' || kind === 'gyVoid') {
      if (r === 'all' || (r === 'opponents' && pid && src.controller !== pid)) return true;
      continue;
    }
    if (kind === 'oppEnterTapped' || kind === 'oppPermsTapped') {
      if (pid && src.controller !== pid) return true;
      continue;
    }
    if (pid && src.controller !== pid) continue;
    if (kind === 'damageMult') v = (v || 1) * r;
    else v = typeof r === 'number' ? v + r : 1;
  }
  return v;
}

export function playerFlag(pid, flag) {
  // Roiling Vortex: "Your opponents can't gain life this turn."
  if (flag === 'noLifeGain' && G.s && (G.s.noLifeGainTurn || []).some((x) => x.turn === G.s.turn && x.by !== pid)) return true;
  if (flag === 'noLifeGain' && G.s && G.s.players[pid] && G.s.players[pid].noLifeGainEver) return true; // Screaming Nemesis
  for (const src of field()) {
    const v = staticsOf(src).player[flag];
    if (!v) continue;
    if (flag === 'noLifeGain') {
      if (v === 'all' || src.controller !== pid) return true;
      continue;
    }
    if (src.controller === pid) return v;
  }
  return false;
}

// ------------------------------------------------------------ counting phrases
// "the number of creatures you control", "cards in your hand", "your devotion to black"…
countHook((pid, phrase, srcIid) => countPhrase(pid, phrase, rulesHelpersObj, srcIid));
// "creature with defender you control" (Wingmantle Chaplain) reads the same as "creature you control with defender"
// effects.js counts a few more things (parties, stickers, "of its colors"…) and plugs them in here
var moreCounts; // var: effects.js may plug in before this file has run
export function plugCounts(f) { moreCounts = f; }
export function countPhrase(pid, phrase, helpers, srcIid) {
  if (/\bnamed ~/.test(phrase || '') && G.s && G.s.cards[srcIid]) phrase = String(phrase).replace(/\bnamed ~/, `named ${DB[G.s.cards[srcIid].def].name.split(' // ')[0].toLowerCase()}`); // Kindle, Flame Burst: "cards named ~ in all graveyards"
  phrase = String(phrase || '').replace(/^((?:the )?(?:number of )?)([a-z -]*?[a-rt-z]) you control with (an? [^ ]+) counter on it$/i, '$1$2s you control with $3 counter on them'); // "for each land you control with a flood counter on it"
  { // "noncreature token you control", "creature tokens you control", "Blood tokens you control"
    const tk = phrase.trim().match(/^(?:the )?(?:number of )?((?:(?!differently|named|of|other|that)[a-z-]+ )*?)tokens? you control$/i);
    if (tk && G.s) { const h = helpers || rulesHelpersObj, f = { ...filterFrom(tk[1]), token: true, ...(/\bcreature\b/i.test(tk[1]) ? { creature: true } : {}) }; return G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut && matchesFilter(c, f, h)).length; }
    if (/^cards? exiled with (?:~|this \w+)$/i.test(phrase.trim()) && G.s && srcIid) return Object.values(G.s.cards).filter((c) => c.zone === 'exile' && (c.exiledWith === srcIid || c.exiledLinked === srcIid)).length; // The Kenriths' Royal Funeral
  }
  { const ao = phrase.match(/^((?:the )?(?:number of )?)([a-z]+?)s? and\/or ([a-z]+?)s? you control$/i); if (ao && G.s) return G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut && [ao[2], ao[3]].some((w) => matchesFilter(c, /^creature$/i.test(w) ? { creature: true } : filterFrom(w.toLowerCase()), helpers || rulesHelpersObj))).length; } // Born to Drive: "creature and/or Vehicle you control"
  // Abomination of Llanowar, Soulless One: "the number of Elves you control plus the number of Elf cards in your graveyard"
  {
    const [one, two, ...more] = String(phrase || '').split(/ plus (?=the (?:total )?number of )/i);
    if (two && !more.length && one && !/^(?:one|two|three|\d+|that many|x)$/i.test(one.trim())) {
      const x = countPhrase(pid, one, helpers, srcIid), y = countPhrase(pid, two, helpers, srcIid);
      if (typeof x === 'number' && typeof y === 'number') return x + y;
    }
  }
  if (moreCounts && G.s && /^(?:the number of )?(?:other )?(?:creature|permanent)s? you control with (?:an? )?\S+ counters? on (?:it|them)$/i.test(phrase)) return moreCounts(pid, String(phrase).toLowerCase().replace(/^the number of /, ''), srcIid) || 0;
  const r = countPhraseTop(pid, phrase, helpers, srcIid);
  if (r !== null && r !== undefined) return r;
  const k = moreCounts && G.s ? moreCounts(pid, String(phrase || '').toLowerCase().replace(/^(?:the )?(?:total )?number of /, '').replace(/\.$/, '').trim(), srcIid) : null;
  if (k === null && globalThis.__staticMiss) globalThis.__staticMiss(phrase);
  return k === null || k === undefined ? r : k;
}
function countPhraseTop(pid, phrase, helpers, srcIid) {
  const r = countPhraseRaw(pid, phrase, helpers, srcIid);
  if (r) return r;
  const p = String(phrase || '').trim();
  const m = p.match(/^((?:the )?(?:total )?(?:number of )?(?:other )?[a-z -]+?) ((?:with|without) (?:(?!number of|equal to|greatest|you control|controls?\b).)+?) (you control|your opponents control|an opponent controls|you don't control|you own)$/i);
  if (!m) return r;
  const r2 = countPhraseRaw(pid, `${m[1]} ${m[3]} ${m[2]}`, helpers, srcIid);
  return r2 == null ? r : r2;
}
function countPhraseRaw(pid, phrase, helpers, srcIid) {
  let p = String(phrase || '').toLowerCase().replace(/^(?:the )?(?:total )?number of /, '').replace(/\.$/, '').trim()
    .replace(/\b(?:defending player|that player|the defending player) controls$/, 'an opponent controls') // two players: the only one it can be
    .replace(/\b(el|dwar|wol|werewol)ves\b/g, '$1f') // Jagged-Scar Archers, Timberwatch Elf: "the number of Elves you control"
    .replace(/^basic (plains|island|swamp|mountain|forest)s? you control$/, 'basic $1 you control');
  { const bm = p.match(/^basic (plains|island|swamp|mountain|forest) you control$/); if (bm && G.s) return G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut && /\bBasic\b/.test(helpers.typeLine ? helpers.typeLine(c) : '') && new RegExp(bm[1], 'i').test(helpers.typeLine(c))).length; } // Tempest Djinn
  // Aven Heartstabber: "five or more mana values among cards in your graveyard"; Matzalantli: "permanent types among cards in your graveyard"
  { const am = p.match(/^(mana values?|permanent types?) among cards in (your graveyard|all graveyards|graveyards)$/);
    if (am && G.s) {
      const defs = (am[2] === 'your graveyard' ? [pid] : Object.keys(G.s.players)).flatMap((q) => G.s.players[q].zones.graveyard.map((i) => DB[G.s.cards[i].def])).filter(Boolean);
      if (/^mana/.test(am[1])) return new Set(defs.map((d) => d.cmc || 0)).size;
      return new Set(defs.flatMap((d) => String(d.typeLine || '').split(' // ')[0].split('—')[0].match(/Artifact|Creature|Enchantment|Land|Planeswalker|Battle/g) || [])).size;
    } }
  // Field of the Dead: "lands with different names"; Maze's End: "Gates with different names"
  { const nm = p.match(/^(?:differently named ([a-z]+?)s? you control|([a-z]+?)s? with different names you control|([a-z]+?)s? you control with different names)$/);
    if (nm && G.s) { const w = nm[1] || nm[2] || nm[3]; return new Set(G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut && (/^(?:creature|land|artifact|enchantment|permanent)$/.test(w) ? w === 'permanent' || new RegExp('\\b' + w + '\\b', 'i').test(helpers.typeLine(c)) : helpers.hasSubtype(c, w[0].toUpperCase() + w.slice(1)))).map((c) => (DB[c.def] || {}).name)).size; } }
  // Indominus Rex: "draw a card for each counter on it"; Ixidron: "face-down creatures on the battlefield"
  if (/^counters? on (?:it|~|this creature|this artifact|this enchantment)$/.test(p) && srcIid && G.s && G.s.cards[srcIid] && !G.s.cards[srcIid].attachedTo) return Object.values(G.s.cards[srcIid].counters || {}).reduce((a, v) => a + (v || 0), 0);
  if (/^face-down creatures on the battlefield$/.test(p) && G.s) return Object.values(G.s.cards).filter((c) => c.zone === 'battlefield' && c.faceDown && !c.phasedOut).length;
  if (/^(?:your )?life total$/.test(p) && G.s) return Math.max(0, G.s.players[pid].life);
  // Jeleva: "the amount of mana spent to cast ~" (0 when it was put onto the battlefield or cast for free)
  if (/^the amount of mana spent to cast (?:~|this creature|this spell|it|[a-z][a-z' ,-]*)$/.test(p) && srcIid && G.s && G.s.cards[srcIid]) return G.s.cards[srcIid].manaSpent || 0;
  // Chong and Lily, Tom Bombadil: "lore counter among Sagas you control"
  { const lm = p.match(/^(?:each )?(\w+) counters? among (sagas|permanents|creatures|artifacts|enchantments) you control$/);
    if (lm && G.s) return G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut && (lm[2] === 'sagas' ? /\bSaga\b/.test(helpers.typeLine(c)) : lm[2] === 'permanents' || new RegExp(lm[2].replace(/s$/, ''), 'i').test(helpers.typeLine(c)))).reduce((a, c) => a + ((c.counters || {})[lm[1]] || 0), 0); }
  // Blazing Sunsteel, Hellkite Tyrant-style "for each opponent you have" (players still in the game)
  if (/^opponents? you have$/.test(p) && G.s) return opponents(pid).length;
  // Sage's Reverie: "Aura you control that's attached to a creature" (singular after "for each")
  p = p.replace(/^auras? you control that's attached to a creature$/, 'auras you control that are attached to creatures');
  // Bane of Progress, Whiptongue Hydra, Kaya's Wrath, Deadly Tempest: "permanents / creatures (you|they) controlled (that were) destroyed this way"
  {
    const dm = p.match(/^(nontoken |token )?(nonartifact creature|creature with flying|creature|permanent|artifact|enchantment|land)s?(?: (you|they|your opponents) controlled)?(?: that were)? destroyed this way$/);
    if (dm && G.s) {
      const rec = G.s.thisWayDestroyed;
      if (!rec || rec.turn !== G.s.turn) return 0;
      return rec.list.filter((x) => (!dm[1] || (dm[1] === 'token ' ? x.token : !x.token))
        && (dm[2] === 'permanent' || (dm[2] === 'creature' ? x.creature : dm[2] === 'nonartifact creature' ? x.creature && !x.artifact : dm[2] === 'creature with flying' ? x.creature && x.flying : x.def && new RegExp('\\b' + dm[2], 'i').test(DB[x.def].typeLine || '')))
        && (!dm[3] || (dm[3] === 'your opponents' ? x.controller !== pid : x.controller === pid))).length;
    }
  }
  // Converge (Crystalline Crawler): "color of mana spent to cast it"
  if (/^colou?rs? of mana spent to cast (?:it|~|this (?:spell|creature|card))$/.test(p) && G.s) {
    const c = srcIid && G.s.cards[srcIid];
    return c ? c.colorsSpent || 0 : 0;
  }
  // Commander's Insignia, Jeska: "time you've cast your commander (a commander) from the command zone this game"
  if (/^times? you've cast (?:your|a) commanders? from the command zone this game$/.test(p) && G.s) {
    return Object.values(G.s.players[pid].tax || {}).reduce((a, b) => a + (b || 0), 0);
  }
  // Anzrag's Rampage: "artifacts that were put into graveyards from the battlefield this turn"
  if (/^artifacts? (?:that were )?put into graveyards from the battlefield this turn$/.test(p) && G.s) return G.s.artToGy && G.s.artToGy.turn === G.s.turn ? G.s.artToGy.n : 0;
  // Battlefront (Star Trek): "the number of opponents you attacked this turn"
  if (/^opponents? you attacked(?: this turn)?$/.test(p)) {
    const al = G.s && (G.s.attackLog || {})[pid];
    return al && al.turn === G.s.turn ? al.targets.filter((t) => t && t !== pid && G.s.players[t]).length : 0;
  }
  // Strange new worlds (Star Trek): "the number of differently named lands you control"
  // Gimbal, Gremlin Prodigy: "differently named artifact tokens you control"; Neriv: "differently named tokens you control"
  {
    const dm = p.match(/^differently named ((?:artifact |creature |land |enchantment )?)(lands|tokens|creatures|artifacts|permanents) you control$/);
    if (dm && G.s) {
      const kind = (dm[1] || '').trim(), what = dm[2];
      const fits = (c) => {
        const tl = helpers.typeLine(c).split('—')[0];
        if (what === 'tokens' && !c.token) return false;
        const need = kind || (what === 'tokens' || what === 'permanents' ? '' : what.replace(/s$/, ''));
        return !need || new RegExp('\\b' + need[0].toUpperCase() + need.slice(1) + '\\b').test(tl);
      };
      return new Set(G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut && fits(c)).map((c) => (c.faceDown ? '' : helpers.cardName ? helpers.cardName(c) : DB[c.def].name))).size;
    }
  }
  // Tesak: "add {R} for each attacking creature"; "for each other attacking creature"
  {
    // Cloud, Ex-SOLDIER: "for each equipped attacking creature you control"
    const am = p.match(/^(other )?(equipped |enchanted )?attacking (creature|[a-z-]+)s?( you control)?$/);
    if (am && G.s) {
      const all = Object.values(G.s.cards);
      const has = (c, kind) => all.some((x) => x.zone === 'battlefield' && x.attachedTo === c.iid && new RegExp('\\b' + kind + '\\b').test(helpers.typeLine(x)));
      return all.filter((c) => c.zone === 'battlefield' && c.attacking && (am[3] === 'creature' ? true : helpers.hasSubtype(c, am[3][0].toUpperCase() + am[3].slice(1))) && (!am[4] || c.controller === pid) && (!am[1] || c.iid !== srcIid)
        && (!am[2] || has(c, am[2] === 'equipped ' ? 'Equipment' : 'Aura'))).length;
    }
  }
  // Crackling Drake: "the total number of instant and sorcery cards you own in exile and in your graveyard"
  {
    const em = p.match(/^([a-z]+(?: and(?:\/or)? [a-z]+)?) cards you own in exile and in your graveyard$/) || p.match(/^([a-z]+(?: and(?:\/or)? [a-z]+)?) cards in your graveyard and(?: cards you own)? in exile$/);
    if (em && G.s) {
      const kinds = em[1].split(/ and(?:\/or)? /).map((w) => w.replace(/s$/, ''));
      return Object.values(G.s.cards).filter((c) => c.owner === pid && (c.zone === 'graveyard' || c.zone === 'exile') && !c.token && kinds.some((k) => new RegExp('\\b' + k + '\\b', 'i').test((DB[c.def].faces[0] || {}).typeLine || DB[c.def].typeLine || ''))).length;
    }
  }
  // Metalwork Colossus: "the total mana value of noncreature artifacts you control"
  {
    const tm = p.match(/^(?:the )?(?:total )?mana value of ((?:non)?[a-z]+(?: (?:non)?[a-z]+)?) (you control|on the battlefield)$/);
    if (tm && G.s) {
      const words = tm[1].replace(/s$/, '').split(' ');
      const fits = (c) => {
        const tl = helpers.typeLine(c).split('—')[0];
        return words.every((w) => {
          const neg = /^non/.test(w);
          const t = (neg ? w.slice(3) : w).replace(/s$/, '');
          if (t === 'permanent') return true;
          if (t === 'other') return c.iid !== srcIid;
          const has = new RegExp('\\b' + t + '\\b', 'i').test(tl);
          return neg ? !has : has;
        });
      };
      return Object.values(G.s.cards).filter((c) => c.zone === 'battlefield' && !c.phasedOut && (tm[2] === 'on the battlefield' || c.controller === pid) && fits(c)).reduce((a, c) => a + (DB[c.def].cmc || 0), 0);
    }
  }
  // Celebrate the Harvest: "the number of different powers among creatures you control"
  if (/^different powers among creatures you control$/.test(p) && G.s) return new Set(G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && helpers.isCreature(c)).map((c) => helpers.power(c))).size;
  // Nettlecyst, Cranial Plating-likes: "artifact and/or enchantment you control", "artifact or creature you control"
  {
    const om = p.match(/^((?:artifact|creature|enchantment|land|planeswalker|battle)s?)(?:, (artifact|creature|enchantment|land|planeswalker|battle)s?,?)? (?:and\/or|or) ((?:artifact|creature|enchantment|land|planeswalker|battle)s?) (you control|your opponents control|an opponent controls|on the battlefield)$/);
    if (om && G.s) {
      const types = [om[1], om[2], om[3]].filter(Boolean).map((t) => t.replace(/s$/, '')).map((t) => t[0].toUpperCase() + t.slice(1));
      const ctl = om[4];
      return Object.values(G.s.cards).filter((c) => c.zone === 'battlefield' && !c.phasedOut && (ctl === 'on the battlefield' || (ctl === 'you control' ? c.controller === pid : c.controller !== pid)) && types.some((t) => new RegExp('\\b' + t + '\\b').test(helpers.typeLine(c).split('—')[0]))).length;
    }
  }
  // Lifestream's Blessing: "creatures you controlled as you cast this spell" — near enough, the ones you control now
  p = p.replace(/\byou controlled as you cast (?:this spell|~)$/, 'you control');
  // "for each tapped land your opponents control", "for each Goblin on the battlefield", "creature card in your graveyard"
  p = p.replace(/^((?:[\w-]+ ){0,3}?)([\w-]*[^s\s]) (you control|your opponents control|an opponent controls|on the battlefield)$/, '$1$2s $3')
    .replace(/\bcard (in|from) /, 'cards $1 ');
  // Omnath, Locus of the Void: "for each unspent mana you have"
  if (/^(?:unspent mana you have|mana in your mana pool|unspent mana in your mana pool)$/.test(p)) return G.s && G.s.pool ? (G.s.pool[pid] || []).length : 0;
  // Coram: "greatest power among creature cards in all graveyards"; Tangleweave Armor: "greatest mana value among your commanders"
  {
    const gg = p.match(/^(?:the )?greatest (power|toughness|mana value) among (creature )?cards in (all graveyards|your graveyard|graveyards)$/);
    if (gg && G.s) {
      const pids = /your/.test(gg[3]) ? [pid] : seats();
      const vals = pids.flatMap((w) => G.s.players[w].zones.graveyard.map((i) => G.s.cards[i])).filter((c) => c && (!gg[2] || /Creature/.test(DB[c.def].faces[0].typeLine || '')))
        .map((c) => (gg[1] === 'mana value' ? DB[c.def].cmc || 0 : parseInt(gg[1] === 'power' ? DB[c.def].faces[0].power : DB[c.def].faces[0].toughness, 10) || 0));
      return vals.length ? Math.max(0, ...vals) : 0;
    }
    { const rm = p.match(/^(?:the )?(greatest |total )?mana value among (instant and sorcery|instant|sorcery|creature|noncreature|artifact) spells you've cast this turn$/);
      if (rm && G.s) {
        const ts0 = (G.s.ts && G.s.ts[pid]) || {};
        const want = rm[2] === 'instant and sorcery' ? /\b(?:Instant|Sorcery)\b/ : rm[2] === 'noncreature' ? null : new RegExp(`\\b${rm[2][0].toUpperCase() + rm[2].slice(1)}\\b`);
        const mvs = (ts0.castSpells || []).filter((x) => (want ? want.test(x.tl) : !/\bCreature\b/.test(x.tl))).map((x) => x.mv);
        return rm[1] === 'total ' ? mvs.reduce((a, b) => a + b, 0) : Math.max(0, ...mvs); // "where X is the greatest …" arrives without "the greatest"
      }
    }
    if (/^(?:the )?greatest mana value among equipment attached to (?:it|~)$/.test(p) && G.s && srcIid) return Math.max(0, ...Object.values(G.s.cards).filter((c) => c.zone === 'battlefield' && c.attachedTo === srcIid && /\bEquipment\b/.test(DB[c.def].faces[0].typeLine || '')).map((c) => DB[c.def].cmc || 0)); // Tetsuo
    if (/^(?:the )?greatest mana value among (?:your commanders|commanders you own)$/.test(p) && G.s) {
      const vals = Object.values(G.s.cards).filter((c) => c.isCommander && c.owner === pid).map((c) => DB[c.def].cmc || 0);
      return vals.length ? Math.max(...vals) : 0;
    }
  }
  // Mantle of the Ancients: "for each Aura and Equipment attached to it" (it = the creature this is attached to)
  {
    const am = p.match(/^(auras?(?: and(?:\/or)? equipment)?|equipment) attached to (it|enchanted creature|equipped creature|~)$/);
    if (am && G.s && srcIid) {
      const me = G.s.cards[srcIid];
      const host = me ? (am[2] === '~' ? me.iid : me.attachedTo || me.iid) : null;
      if (!host) return 0;
      const wantA = /aura/.test(am[1]), wantE = /equipment/.test(am[1]);
      return Object.values(G.s.cards).filter((x) => x.zone === 'battlefield' && x.attachedTo === host && ((wantA && /\bAura\b/.test(DB[x.def].typeLine || '')) || (wantE && /\bEquipment\b/.test(DB[x.def].typeLine || '')))).length;
    }
  }
  // Reaper's Scythe: "for each player who lost life this turn"
  if (/^(?:players?|opponents?|of your opponents) who lost life this turn$/.test(p) && G.s && G.s.ts) return seats().filter((q) => (/opponent/.test(p) ? q !== pid : true) && G.s.ts[q] && G.s.ts[q].lifeLost > 0).length;
  // Butch DeLoria: "for each other Rogue and/or Snake you control"
  {
    const am = p.match(/^(other )?([a-z]+?)s? and\/or ([a-z]+?)s? you control$/);
    if (am && G.s && helpers && helpers.hasSubtype) {
      const k1 = am[2][0].toUpperCase() + am[2].slice(1), k2 = am[3][0].toUpperCase() + am[3].slice(1);
      return G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && !c.phasedOut && (!am[1] || c.iid !== srcIid) && (helpers.hasSubtype(c, k1) || helpers.hasSubtype(c, k2))).length;
    }
  }
  // Zinnia, Valley's Voice: "other creatures you control with base power 1"
  {
    const bm = p.match(/^(other )?creatures? (you control|your opponents control|on the battlefield) with base power (\d+)(?: or (greater|less))?$/);
    if (bm && G.s) {
      const h = helpers || rulesHelpersObj;
      const who = bm[2] === 'you control' ? [pid] : bm[2] === 'on the battlefield' ? seats() : opponents(pid);
      return who.flatMap((w) => G.s.players[w].zones.battlefield.map((i) => G.s.cards[i]))
        .filter((c) => c && !c.phasedOut && h.isCreature(c) && (!bm[1] || c.iid !== srcIid))
        .filter((c) => {
          const f = DB[c.def].faces[c.face || 0] || DB[c.def].faces[0];
          const bp = c.setPT && c.setPT.p != null ? +c.setPT.p : c.animated && c.animated.setsPT && c.animated.p != null ? +c.animated.p : +(f.power ?? DB[c.def].power ?? 0) || 0;
          return bm[4] === 'greater' ? bp >= +bm[3] : bm[4] === 'less' ? bp <= +bm[3] : bp === +bm[3];
        }).length;
    }
  }
  // Overgrown Battlement: "for each creature you control with defender"
  {
    const km = p.match(/^((?:other |nontoken |untapped |tapped )*(?:[\w-]+ )?)creatures? (you control|your opponents control|an opponent controls|on the battlefield) with (defender|flying|reach|trample|haste|vigilance|deathtouch|lifelink|menace|first strike|double strike|hexproof|indestructible)$/);
    if (km && G.s) {
      const h = helpers && helpers.hasKw ? helpers : rulesHelpersObj;
      const who = km[2] === 'you control' ? [pid] : km[2] === 'on the battlefield' ? seats() : opponents(pid);
      const f = filterFrom(km[1]);
      return who.flatMap((w) => G.s.players[w].zones.battlefield.map((i) => G.s.cards[i]))
        .filter((c) => c && !c.phasedOut && h.isCreature(c) && (!/other/.test(km[1]) || c.iid !== srcIid) && matchesFilter(c, f, h) && h.hasKw(c, km[3])).length;
    }
  }
  // Temur Battlecrier: "for each creature you control with power 4 or greater"
  {
    const wm = p.match(/^((?:other |nontoken |untapped |tapped )*(?:[\w-]+ )?)creatures? (you control|your opponents control|an opponent controls|on the battlefield) with (power|toughness|mana value) (\d+) or (greater|less)$/);
    if (wm && G.s && helpers) {
      const who = wm[2] === 'you control' ? [pid] : wm[2] === 'on the battlefield' ? seats() : opponents(pid);
      const f = filterFrom(wm[1]);
      return who.flatMap((w) => G.s.players[w].zones.battlefield.map((i) => G.s.cards[i]))
        .filter((c) => c && !c.phasedOut && helpers.isCreature(c) && (!/other/.test(wm[1]) || c.iid !== srcIid) && matchesFilter(c, f, helpers))
        .filter((c) => {
          const v = wm[3] === 'power' ? helpers.power(c) : wm[3] === 'toughness' ? helpers.toughness(c) : DB[c.def].cmc || 0;
          return wm[5] === 'greater' ? v >= +wm[4] : v <= +wm[4];
        }).length;
    }
  }
  // Garruk, Primal Hunter / Return of the Wildspeaker: "the greatest power among (non-Human) creatures you control"
  {
    // ("where X is the greatest …" arrives here without "the greatest")
    const gm0 = p.match(/^(?:the )?(?:greatest )?(power|toughness|mana value) among ((?:other )?(?:[\w-]+ ){0,2}?)(creatures|[\w-]+s) (you control|your opponents control|on the battlefield)$/);
    const gm = gm0 && [gm0[0], gm0[1], gm0[2] + (/^(?:creatures|permanents)$/.test(gm0[3]) ? '' : gm0[3].replace(/s$/, '') + ' '), gm0[4]];
    if (gm && G.s && helpers) {
      const who = gm[3] === 'you control' ? [pid] : gm[3] === 'on the battlefield' ? seats() : opponents(pid);
      const words = gm[2].trim();
      const f = filterFrom(words);
      const vals = who.flatMap((w) => G.s.players[w].zones.battlefield.map((i) => G.s.cards[i]))
        .filter((c) => c && !c.phasedOut && (gm0[3] !== "creatures" && gm[1] === "mana value" || helpers.isCreature(c)) && (!/other/.test(words) || c.iid !== srcIid) && matchesFilter(c, f, helpers))
        .map((c) => (gm[1] === 'power' ? helpers.power(c) : gm[1] === 'toughness' ? helpers.toughness(c) : DB[c.def].cmc || 0));
      return vals.length ? Math.max(0, ...vals) : 0;
    }
  }
  // Ghalta: "the total power of creatures you control"; also "greatest power among creatures you control"
  {
    const pm = p.match(/^(?:total |the total )?(power|toughness) of ((?:other )?(?:[\w-]+ ){0,2}?creatures) (you control|your opponents control|on the battlefield)$/);
    if (pm && G.s && helpers) {
      const who = pm[3] === 'you control' ? [pid] : pm[3] === 'on the battlefield' ? seats() : opponents(pid);
      const words = pm[2].replace(/creatures$/, '').trim();
      const f = filterFrom(words);
      return who.flatMap((w) => G.s.players[w].zones.battlefield.map((i) => G.s.cards[i]))
        .filter((c) => c && !c.phasedOut && helpers.isCreature(c) && (!/other/.test(words) || c.iid !== srcIid) && matchesFilter(c, f, helpers))
        .reduce((a, c) => a + Math.max(0, pm[1] === 'power' ? helpers.power(c) : helpers.toughness(c)), 0);
    }
    const gm = p.match(/^(?:the )?greatest (power|toughness|mana value) among (?:other )?creatures you control$/);
    if (gm && G.s && helpers) {
      const cs = G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((c) => c && helpers.isCreature(c));
      return cs.reduce((a, c) => Math.max(a, gm[1] === 'power' ? helpers.power(c) : gm[1] === 'toughness' ? helpers.toughness(c) : DB[c.def].cmc || 0), 0);
    }
  }
  {
    const nm = p.match(/^cards? named (.+?) in (?:each|all) graveyards?$/);
    if (nm && G.s) return seats().flatMap((w) => G.s.players[w].zones.graveyard).filter((i) => G.s.cards[i] && (DB[G.s.cards[i].def].name.toLowerCase() === nm[1] || (/effects from spells named/.test((DB[G.s.cards[i].def].faces[0] || {}).oracle || '') && nm[1] === 'flame burst'))).length; // (Pardic Firecat)
  }
  const s = G.s;
  const opp = oppOf(pid);
  const bf = (who) => s.players[who].zones.battlefield.map((i) => s.cards[i]).filter((c) => c && !c.phasedOut);
  const gy = (who) => s.players[who].zones.graveyard.map((i) => s.cards[i]);
  let m;
  if ((m = p.match(/^(?:your )?devotion to (white|blue|black|red|green)(?: and (white|blue|black|red|green))?/))) {
    const syms = [COLOR_WORDS[m[1]], m[2] && COLOR_WORDS[m[2]]].filter(Boolean);
    let k = 0;
    for (const c of bf(pid)) for (const mm of ((DB[c.def].faces[c.face || 0] || {}).manaCost || DB[c.def].manaCost).matchAll(/\{([^}]+)\}/g)) if (syms.some((y) => mm[1].includes(y))) k++;
    k += bf(pid).filter((c) => /(?:^|\n)Your devotion to each color and each combination of colors is increased by one/i.test((DB[c.def].faces[c.face || 0] || {}).oracle || '')).length; // Altar of the Pantheon
    return k;
  }
  const inHand = (w) => s.players[w].zones.hand.filter((i) => !((s.stack && s.stack.iid === i) || (s.pstack && s.pstack.iid === i) || (s.resolving || []).includes(i))).length;
  if (/^cards? in your hand/.test(p)) return inHand(pid);
  // Intrepid Adversary, Call for Unity: "for each valor counter on ~"; Armament Master: "for each Equipment attached to ~"
  if (srcIid && s.cards[srcIid]) {
    const self = s.cards[srcIid];
    if ((m = p.match(/^([a-z+\/0-9-]+) counters? on (?!target|each|a |an |another|creatures|permanents|all )(?!.*\byou control\b)[^,]+$/))) return (self.counters || {})[m[1]] || 0;
    if ((m = p.match(/^(aura and equipment|auras? and\/or equipment|equipment|auras?) attached to (?!target)[^,]+$/)))
      return Object.values(s.cards).filter((a) => a.zone === 'battlefield' && a.attachedTo === srcIid && (/equipment/.test(m[1]) && helpers && helpers.typeLine(a).includes('Equipment') || /aura/.test(m[1]) && helpers && helpers.typeLine(a).includes('Aura'))).length;
  }
  // "experience counter you have", "energy counters you have"
  if ((m = p.match(/^(\w+) counters? you have$/))) return m[1] === 'poison' ? s.players[pid].poison || 0 : (s.players[pid].counters || {})[m[1]] || 0;
  if (/^cards? in each opponent's hand/.test(p)) return opponents(pid).reduce((a, o) => a + inHand(o), 0);
  if (/^cards? in (?:target opponent's|an opponent's) hand/.test(p)) return inHand(opp);
  if (/^cards? in all graveyards/.test(p)) return seats().reduce((a, k) => a + gy(k).length, 0);
  if (/^creature cards in all graveyards/.test(p)) return seats().flatMap(gy).filter((c) => /Creature/.test(DB[c.def].typeLine)).length;
  // Sewer Nemesis: "the number of cards in the chosen player's graveyard"
  if (/^cards in the chosen player's graveyard$/.test(p)) { const me = srcIid && G.s && G.s.cards[srcIid]; const cp = me && (me.chosenPlayers || [])[0]; return cp ? gy(cp).length : 0; }
  { const q = p.match(/^([a-z]+) creature cards in the chosen player's graveyard$/), me = q && srcIid && G.s && G.s.cards[srcIid], cp = me && (me.chosenPlayer || (me.chosenPlayers || [])[0]); if (q) return cp ? gy(cp).filter((c) => /\bCreature\b/.test((DB[c.def].faces[0] || {}).typeLine || '') && (DB[c.def].colors || []).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[q[1]])).length : 0; } // Haunting Apparition
  if (/^creature cards in your graveyard/.test(p)) return gy(pid).filter((c) => /Creature/.test(DB[c.def].typeLine)).length;
  if (/^(?:instant and sorcery|instant or sorcery) cards in your graveyard/.test(p)) return gy(pid).filter((c) => /Instant|Sorcery/.test(DB[c.def].typeLine)).length;
  if (/^land cards in your graveyard/.test(p)) return gy(pid).filter((c) => /Land/.test(DB[c.def].typeLine)).length;
  if (/^cards? in your graveyard/.test(p)) return gy(pid).length;
  // Diregraf Colossus: "Zombie card in your graveyard" (after the plural fix-up: "zombie cards in your graveyard")
  {
    const tm = p.match(/^([a-z-]+) cards in your graveyard$/);
    if (tm && G.s && !/^(?:creature|land|artifact|enchantment|instant|sorcery|planeswalker|battle|legendary|nonland|noncreature)$/.test(tm[1])) {
      if (/^permanent$/.test(tm[1])) return gy(pid).filter((c) => !/\b(?:Instant|Sorcery)\b/.test((DB[c.def].typeLine || '').split('//')[0])).length;
      if (/^historic$/.test(tm[1])) return gy(pid).filter((c) => /\b(?:Artifact|Legendary|Saga)\b/.test(DB[c.def].typeLine || '')).length;
      const re = new RegExp('\\b' + tm[1] + 's?\\b', 'i');
      return gy(pid).filter((c) => re.test((DB[c.def].faces[c.face || 0] || DB[c.def].faces[0]).typeLine || '')).length;
    }
  }
  if (/^card types among cards in (?:your opponents'|your|all) graveyards?/.test(p)) {
    const types = new Set();
    for (const c of /all/.test(p) ? seats().flatMap(gy) : /opponents'/.test(p) ? opponents(pid).flatMap(gy) : gy(pid))
      for (const t of ['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Kindred', 'Land', 'Planeswalker', 'Sorcery'])
        if (new RegExp(t).test(DB[c.def].typeLine.split('—')[0])) types.add(t);
    return types.size;
  }
  if (/^basic land types? among lands you control/.test(p)) {
    const types = new Set();
    for (const c of bf(pid)) for (const t of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) if (helpers.typeLine(c).includes(t)) types.add(t);
    return types.size;
  }
  if (/^opponents you have|^opponents/.test(p)) return opponents(pid).length;
  if (/^\+1\/\+1 counters on (?:creatures|permanents) you control/.test(p)) return bf(pid).reduce((a, c) => a + (c.counters['+1/+1'] || 0), 0);
  if (/^colou?rs? among permanents you control/.test(p)) return new Set(bf(pid).flatMap((c) => (helpers.colorsOf ? helpers.colorsOf(c) : DB[c.def].colors))).size;
  if ((m = p.match(/^(other )?((?:[\w-]+ ){0,3}?)(creatures|artifacts|enchantments|lands|planeswalkers|permanents|[\w-]+s) (you control|your opponents control|an opponent controls|on the battlefield)/))) {
    const who = m[4] === 'you control' ? [pid] : m[4] === 'on the battlefield' ? seats() : opponents(pid);
    const kind = m[3].replace(/s$/, '');
    const f = filterFrom(m[2]);
    return who
      .flatMap(bf)
      .filter((c) => {
        if (m[1] && c.iid === srcIid) return false;
        if (kind === 'creature' && !helpers.isCreature(c)) return false;
        else if (kind === 'permanent') void 0;
        else if (['artifact', 'enchantment', 'land', 'planeswalker'].includes(kind)) {
          if (!new RegExp(kind, 'i').test(helpers.typeLine(c))) return false;
        } else if (kind !== 'creature' && !helpers.hasSubtype(c, kind)) return false;
        return matchesFilter(c, f, helpers);
      }).length;
  }
  return null;
}

// Maximum hand size: 7, "no maximum" (Reliquary Tower, Thought Vessel…), "+N"/"-N" from either side.
export function maxHandSize(pid) {
  if (!G.s) return 7;
  if (G.s.players[pid] && G.s.players[pid].noMaxHand) return Infinity;
  if (G.s.players[pid] && (G.s.players[pid].noMaxHandUntil || 0) > G.s.turn) return Infinity; // Enter the Infinite: until your next turn // Sea Gate Restoration, Ancient Silver Dragon: "for the rest of the game"
  if (((G.s.players[pid] || {}).emblems || []).some((e) => /You have no maximum hand size/i.test(e))) return Infinity;
  let max = Math.max(0, 7 - ((G.s.players[pid] || {}).handMinus || 0));
  for (const src of field()) {
    const o = String((textFn ? textFn(src) : '') || '');
    const mine = src.controller === pid;
    { const eq = mine && o.match(/Your maximum hand size is equal to the number of ([^.\n]+)/i); if (eq) { max = countPhrase(pid, eq[1], rulesHelpersObj, src.iid) || 0; continue; } } // Midnight Oil
    if (mine ? /(?:^|\n)(?:[A-Z][\w' ]+ — )?You have no maximum hand size/i.test(o) : false) return Infinity;
    if (/(?:^|\n)Players have no maximum hand size/i.test(o)) return Infinity; // Folio of Fancies, The Second Doctor
    let m;
    if (mine && (m = o.match(/Your maximum hand size is (increased|reduced) by (\w+)/i))) max += (m[1] === 'increased' ? 1 : -1) * (WORDS[m[2].toLowerCase()] || +m[2] || 0);
    if (!mine && (m = o.match(/Each opponent's maximum hand size is (increased|reduced) by (\w+)/i))) max += (m[1] === 'increased' ? 1 : -1) * (WORDS[m[2].toLowerCase()] || +m[2] || 0);
    if (mine && (m = o.match(/Your maximum hand size is (\w+)\b/i)) && !/increased|reduced/.test(m[0])) max = WORDS[m[1].toLowerCase()] ?? (+m[1] || max);
  }
  for (const src of field()) { // Cursed Rack: "The chosen player's maximum hand size is four"; Winter: "each opponent's maximum hand size is equal to seven minus the number of those card types"
    const o = String((textFn ? textFn(src) : '') || '');
    let m = o.match(/The chosen player's maximum hand size is (\w+)/i);
    if (m && (src.chosenPlayer || (src.chosenPlayers || [])[0]) === pid) max = WORDS[m[1].toLowerCase()] ?? max;
    if (/each opponent's maximum hand size is equal to seven minus the number of those card types/i.test(o) && opponents(src.controller).includes(pid)) { const k = countPhrase(src.controller, 'card types among cards in your graveyard', rulesHelpersObj, src.iid) || 0; if (k >= 4) max = Math.min(max, 7 - k); }
  }
  return Math.max(0, max);
}
const WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20 };

