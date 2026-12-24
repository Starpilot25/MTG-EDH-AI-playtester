// Standing replacement and prevention effects: "If … would …, instead …", "Prevent all … damage that would be dealt to …", "Double all damage …".
// Everything is read from the card's own line, so cards that share a wording work the same way.
import { DB } from './data.js';
import { G, card, cardsIn, zoneOf, seats, opponents, queueEvent, genericTokenDef, addCounters, changeLife, log, nameTag, move } from './state.js';
import { typeLine, isCreature, isType, hasSubtype, hasKw, power, colorsOf, SELF_PREVENT, helpers } from './rules.js';
import { costWord, countPhrase } from './statics.js';
import { evalCond, stripName, subtypeWords } from './effects.js';
import { rules } from './bans.js';
import { hostCond } from './worn.js';

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const num = (w) => NUM[String(w).toLowerCase()] ?? +w;
const COL = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const foes = (a, b) => opponents(a).includes(b);
const ctlOf = (c) => (c.zone === 'battlefield' ? c.controller : c.controller || c.owner);
const holds = (cond, ctl, x) => evalCond(cond.trim().toLowerCase(), { me: ctl, src: x, did: [], unknown: [] }) === true;

// "a red instant or sorcery spell you control", "another Dinosaur you control", "attacking creatures you control", "enchanted creature": is c one?
export function thing(c, phrase, x, ctl) {
  let p = String(phrase).trim(), q;
  if (!c || !c.def) return false;
  if (/^(?:~|this (?:creature|land|artifact|enchantment|permanent|aura|equipment))$/i.test(p)) return c.iid === x.iid;
  if (/^(?:enchanted|equipped) (?:creature|permanent|land|artifact)$/i.test(p)) return x.attachedTo === c.iid;
  p = p.replace(/^(?:an?|any|each|all) /i, '');
  if (/^(?:another|other) /i.test(p)) { if (c.iid === x.iid) return false; p = p.replace(/^(?:another|other) /i, ''); }
  const field = c.zone === 'battlefield';
  const eat = (re, ok) => { const m = p.match(re); if (!m) return true; p = (p.slice(0, m.index) + p.slice(m.index + m[0].length)).trim(); return ok(m); };
  if (!eat(/ that entered this turn/i, () => c.enteredTurn === G.s.turn)) return false;
  if (!eat(/ that's enchanted/i, () => cardsAttached(c, 'Aura'))) return false;
  if (!eat(/ with (an? |)(\S+ )?counters? on (?:it|them)/i, (m) => (m[2] && !/^(?:a|an|one)$/i.test(m[2].trim()) ? (c.counters || {})[m[2].trim()] > 0 : Object.values(c.counters || {}).some((v) => v > 0)))) return false;
  if (!eat(/ with an (odd|even) mana value/i, (m) => ((DB[c.def].cmc || 0) % 2 === 1) === (m[1].toLowerCase() === 'odd'))) return false;
  if (!eat(/ with (flying|first strike|deathtouch|trample|reach|defender)/i, (m) => hasKw(c, m[1].toLowerCase()))) return false;
  if (!eat(/ with the chosen name/i, () => DB[c.def].name === x.chosenName)) return false;
  if (!eat(/ of the (?:last )?chosen color/i, () => (field ? colorsOf(c) : DB[c.def].colors || []).includes(COL[String(x.chosenColor || '').toLowerCase()] || x.chosenColor))) return false;
  if (!eat(/ of the chosen type/i, () => !!(x.chosenType || x.chosenCardType) && (hasSubtype(c, x.chosenType || '') || new RegExp('\\b' + (x.chosenCardType || x.chosenType) + '\\b').test(typeLine(c))))) return false;
  if (!eat(/ you control$/i, () => ctlOf(c) === ctl)) return false;
  if (!eat(/ (?:an opponent controls|your opponents control)$/i, () => foes(ctl, ctlOf(c)))) return false;
  if (!eat(/ (?:an opponent owns)$/i, () => foes(ctl, c.owner))) return false;
  if (!eat(/ you don't control$/i, () => ctlOf(c) !== ctl)) return false;
  const tl = typeLine(c), d = DB[c.def], isWord = (w0) => {
    const w = w0.replace(/s$/, '');
    if (/^(?:source|permanent|card)$/.test(w)) return w !== 'permanent' || field;
    if (w === 'spell') return !field;
    if (w === 'token') return !!c.token;
    if (w === 'nontoken') return !c.token;
    if (w === 'attacking') return !!c.attacking;
    if (w === 'unblocked') return !!c.attacking && !(((G.s.combat || {}).blocks || {})[c.iid] || []).length;
    if (w === 'tapped' || w === 'untapped') return field && !!c.tapped === (w === 'tapped');
    if (w === 'blocking') return Object.values((G.s.combat || {}).blocks || {}).some((v) => v.includes(c.iid));
    if (w === 'equipped') return cardsAttached(c, 'Equipment');
    if (w === 'commander') return !!c.isCommander;
    if (w === 'outlaw') return ['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'].some((t) => hasSubtype(c, t));
    if (w === 'enchanted') return cardsAttached(c, 'Aura');
    if (w === 'legendary') return /\bLegendary\b/.test(tl);
    if (w === 'modified') return Object.values(c.counters || {}).some((v) => v > 0) || cardsAttached(c, 'Equipment') || seats().some((p) => cardsIn(p, 'battlefield').some((a) => a.attachedTo === c.iid && a.controller === c.controller && /\bAura\b/.test(DB[a.def].typeLine || '')));
    if (COL[w]) return (field ? colorsOf(c) : d.colors || []).includes(COL[w]);
    if (/^non/.test(w) && COL[w.slice(3)]) return !(field ? colorsOf(c) : d.colors || []).includes(COL[w.slice(3)]);
    if (/^non-/.test(w0)) return !isWord(w0.slice(4));
    return costWord(w0, d, c, tl) || (!/^non/.test(w0) && subtypeWords(w0).some((t) => hasSubtype(c, t)));
  };
  const alts = p.toLowerCase().split(/,? (?:and\/or|or|and) |, /).map((s) => s.trim()).filter(Boolean);
  if (!alts.length) return true;
  q = alts[0].match(/^(white|blue|black|red|green) \w/); // "red instant or sorcery spell": red counts for both
  return alts.some((a, i) => (i && q && !/^(?:white|blue|black|red|green|artifact)\b/.test(a) ? `${q[1]} ${a}` : a).split(/\s+/).every(isWord));
}
const cardsAttached = (c, kind) => seats().some((p) => cardsIn(p, 'battlefield').some((a) => a.attachedTo === c.iid && hasSubtype(a, kind)));

// who or what is dealt the damage: "an opponent or a permanent an opponent controls", "you or a Hero you control", "you and creatures you control"
function hit(phrase, x, ctl, victimPid, victim) {
  return phrase.replace(/^the (?=chosen player)/i, '').split(/ or (?=an?\b|another |player|opponent|one of)| and (?=creatures|other |permanents|a )|, (?=battle|or )| and\/or /i).some((a0) => {
    const a = a0.replace(/^or /i, '').trim().toLowerCase();
    if (a === 'you') return !victim && victimPid === ctl;
    if (/^(?:an )?opponent$/.test(a)) return !victim && foes(ctl, victimPid);
    if (/^(?:an? |that )?player$/.test(a)) return !victim;
    if (a === 'enchanted player') return !victim && (x.enchantedPlayer === victimPid || x.attachedTo === victimPid);
    if (a === 'chosen player') return !victim && x.chosenPlayer === victimPid;
    if (a === 'a permanent they control') return !!victim && victim.controller === x.chosenPlayer;
    return !!victim && thing({ ...victim, zone: 'battlefield' }, a, x, ctl);
  });
}
const amount = (words, x, ctl) => {
  const w = words.toLowerCase().trim();
  if (/^\d+$/.test(w)) return +w;
  if (/~'s power/.test(w)) return Math.max(0, power(x));
  const m = w.match(/number of (\w+) counters on (?:this|~)/);
  if (m) return (x.counters || {})[m[1]] || 0;
  return countPhrase(ctl, w.replace(/^(?:an amount of damage )?(?:equal to )?(?:the number of )?/, ''), helpers, x.iid) || 0;
};

// ------------------------------------------------------------ damage
const DMG = /\bdamage\b.*\bwould\b|\bwould\b.*\bdamage\b/i;
// what the damage from src to a player (victim null) or a permanent becomes. opts: combat, victim, real (it is really happening)
export function damageInstead(amt, src, victimPid, opts = {}) {
  if (!G.s || amt <= 0) return amt;
  const list = rules(DMG);
  if (!list.length) return amt;
  const v = opts.victim || null, less = [], times = [], plus = [], last = [], notes = [];
  const from = (p, x, ctl) => !!src && !!src.def && thing(src, p, x, ctl);
  const to = (p, x, ctl) => hit(p, x, ctl, victimPid, v);
  for (const { x, ctl, line } of list) {
    if (!x) continue;
    let l = line, q;
    if ((q = l.match(/^(.*) while ((?:there are|it has|you have|you're|you control) [^,]+?)(,.*)$/i))) { if (!holds(q[2].replace(/^it has/i, '~ has'), ctl, x)) continue; l = q[1] + q[3]; }
    if ((q = l.match(/^(.*?) during your turn$/i))) { if (G.s.active !== ctl) continue; l = q[1]; }
    if ((q = l.match(/ as long as (.+?)\. otherwise, (prevent .+)$/i))) { if (!x.attachedTo || hostCond(q[1], x, card(x.attachedTo)) !== false) continue; l = q[2]; } // Armament of Nyx
    if (/^prevent all damage that would be dealt to a creature by another creature if they share a color$/i.test(l)) { if (v && isCreature(v) && src && src.zone === 'battlefield' && isCreature(src) && src.iid !== v.iid && colorsOf(src).some((k) => colorsOf(v).includes(k))) last.push(() => 0); continue; } // Well-Laid Plans
    if (/^if an instant or sorcery spell of the chosen color would deal damage to you, it deals that damage to its controller instead$/i.test(l)) { if (!v && victimPid === ctl && src && src.zone !== 'battlefield' && /\b(?:Instant|Sorcery)\b/.test((DB[src.def].faces[src.face || 0] || {}).typeLine || '') && colorsOf(src).includes(x.chosenColor)) last.push((n) => { notes.push(['harsh judgment', x, ctl, n]); return 0; }); continue; }
    // Rock Hydra: a +1/+1 counter comes off for each 1 damage prevented
    if (/^for each 1 damage that would be dealt to (?:~|this creature), if it has a \+1\/\+1 counter on it, remove/i.test(l)) { if (v && v.iid === x.iid) last.push((n) => { const k = Math.min(n, (x.counters || {})['+1/+1'] || 0); if (k) notes.push(['remove that many +1/+1 counters from ~', x, ctl, k]); return n - k; }); continue; }
    if (/^as long as ~ is attacking, prevent all damage deserts would deal to ~/i.test(l) || (x.attacking && /^prevent all damage deserts would deal to (?:~|this creature)/i.test(l))) { if (v && v.iid === x.iid && x.attacking && src && hasSubtype(src, 'Desert')) last.push(() => 0); continue; } // Camel
    // "Prevent all combat damage that would be dealt to and dealt by enchanted creature"
    if ((q = l.match(/^prevent all (combat |noncombat )?damage that (?:would be dealt to and dealt by|would be dealt to|would be dealt by|this creature would deal to|~ would deal to) (.+)$/i))) {
      const kind = (q[1] || '').trim().toLowerCase();
      if (kind && (kind === 'combat') !== !!opts.combat) continue;
      let rest = q[2], both = /dealt to and dealt by/i.test(l), by = /would be dealt by/i.test(l), own = /would deal to/i.test(l), bySrc = null;
      const bm = !by && rest.match(/^(.+?) by (.+)$/i); if (bm) { rest = bm[1]; bySrc = bm[2]; }
      if (own) { if (src && src.iid === x.iid && to(rest, x, ctl)) last.push(() => 0); continue; }
      if (both) { if (from(rest, x, ctl) || to(rest, x, ctl)) last.push(() => 0); continue; }
      if (by) { if (from(rest, x, ctl)) last.push(() => 0); continue; }
      if (bySrc && /^spells that target it$/i.test(bySrc)) { if (!src || src.zone === 'battlefield' || !/\b(?:any )?target\b/i.test((DB[src.def].faces[src.face || 0] || DB[src.def].faces[0]).oracle || '')) continue; } // Bronze Horse
      else if (bySrc && /^creatures (?:it's blocking|blocking it)$/i.test(bySrc)) { const bl = (G.s.combat || {}).blocks || {}; if (!src || !(/it's blocking/.test(bySrc) ? (bl[src.iid] || []).includes(x.iid) : (bl[x.iid] || []).includes(src.iid))) continue; }
      else if (bySrc && !from(bySrc, x, ctl)) continue;
      if (to(rest, x, ctl)) last.push(() => 0);
      continue;
    }
    if ((q = l.match(/^prevent all (combat )?damage (it|~|this creature) would deal\b/i))) { if (src && src.iid === x.iid && (!q[1] || opts.combat)) last.push(() => 0); continue; } // Woolly Razorback
    // "Double all damage equipped creature would deal", "Double all damage that sources you control of the chosen type would deal"
    if ((q = l.match(/^double all (combat |noncombat )?damage (?:that )?(.+?) would deal$/i))) { if ((!q[1] || (q[1].trim().toLowerCase() === 'combat') === !!opts.combat) && from(q[2], x, ctl)) times.push(2); continue; }
    if ((q = l.match(/^if (?:an? )?red source you control would deal an amount of noncombat damage less than ~'s power to an opponent, that source deals damage equal to ~'s power instead/i))) { if (!opts.combat && !v && foes(ctl, victimPid) && from('a red source you control', x, ctl) && amt < power(x)) last.push((n) => Math.max(n, power(x))); continue; }
    // "If damage would be dealt to you, prevent that damage …" (creatures protecting themselves are read by selfPreventDamage)
    if ((q = l.match(/^if (combat |noncombat )?damage would be dealt to (.+?), (?:prevent that damage(?:(?: and |\. |, )(.+))?|(?:instead )?(.+?)(?: instead)?)$/i)) || (q = (l.match(/^if (.+?) would be dealt damage, prevent that damage(?: and (.+))?$/i) || []).length ? ((m) => [m[0], '', m[1], m[2]])(l.match(/^if (.+?) would be dealt damage, prevent that damage(?: and (.+))?$/i)) : null)) {
      const kind = (q[1] || '').trim().toLowerCase();
      if (kind && (kind === 'combat') !== !!opts.combat) continue;
      if (!to(q[2], x, ctl)) continue;
      const side = q[3] || q[4];
      if (q[4] && !/^(?:put that many|exile that many|sacrifice that many|that player exiles that many)/i.test(q[4])) continue;
      if (v && v.iid === x.iid && SELF_PREVENT.test(line.replace(/$/, '.').replace(/^if/i, 'If'))) continue; // it protects itself: selfPreventDamage
      last.push((n) => { notes.push([side, x, ctl, n]); return 0; });
      continue;
    }
    if (!(q = l.match(/^if (.+?) would deal (\d+ or (?:more|less) )?(combat |noncombat )?damage( to .+?)?(?:, | while you)(.+)$/i))) continue;
    const [, who, size, kind0, target, does0] = q, kind = (kind0 || '').trim().toLowerCase(), does = does0.trim();
    if (kind && (kind === 'combat') !== !!opts.combat) continue;
    if (size) { const [, n, dir] = size.match(/(\d+) or (more|less)/i); if (dir.toLowerCase() === 'more' ? amt < +n : amt > +n) continue; }
    if (!from(who, x, ctl) || (target && !to(target.slice(4), x, ctl))) continue;
    let m;
    if ((m = does.match(/\b(double|twice|triple) that (?:much )?damage/i))) times.push(/triple/i.test(m[1]) ? 3 : 2);
    else if ((m = does.match(/that much damage plus (\d+)/i))) plus.push(+m[1]);
    else if ((m = does.match(/that much damage plus X, where X is (.+?)(?: instead)?$/i)) || (m = does.match(/that much damage plus an amount of damage (equal to .+?)(?: instead)?$/i))) plus.push(amount(m[1], x, ctl));
    else if ((m = does.match(/that much damage minus (\d+)/i))) less.push(+m[1]);
    else if (/half that damage, rounded down/i.test(does)) last.push((n) => Math.floor(n / 2));
    else if (/^prevent half that damage, rounded up/i.test(does)) last.push((n) => Math.floor(n / 2));
    else if ((m = does.match(/^(?:you may )?prevent (?:all but (\d+)|(\d+)|X) (?:of that damage|damage that spell would deal)(?:.*where X is (.+))?/i))) { if (m[1]) last.push((n) => Math.min(n, +m[1])); else less.push(m[2] ? +m[2] : amount(m[3] || '0', x, ctl)); }
    else if ((m = does.match(/^that source deals (\d+) damage/i)) || (m = does.match(/^it deals (\d+) damage to you instead/i))) last.push(() => +m[1]);
    else if ((m = does.match(/^prevent that damage(?:(?: and |\. )(.+))?$/i))) last.push((n) => { notes.push([m[1], x, ctl, n]); return 0; });
    else if ((m = does.match(/^instead that player (mills that many cards)/i))) last.push((n) => { notes.push(['that player ' + m[1], x, ctl, n]); return 0; });
    else if (/^instead put that many \+1\/\+1 counters on ~ and that player mills that many cards/i.test(does)) last.push((n) => { notes.push(['put that many +1/+1 counters on ~', x, ctl, n], ['that player mills that many cards', x, ctl, n]); return 0; });
    else if (/^put that many -1\/-1 counters on that creature instead/i.test(does) && v) last.push((n) => { notes.push(['put that many -1/-1 counters on that creature', x, ctl, n]); return 0; });
  }
  let n = amt;
  for (const k of less) n = Math.max(0, n - k);
  for (const k of times) n *= k;
  if (n > 0) for (const k of plus) n += k;
  for (const f of last) if (n > 0) n = f(n);
  if (opts.real) for (const [side, x, ctl, k] of notes) if (side) aside(side, x, ctl, k, v, victimPid, src);
  return n;
}
// "… and put that many +1/+1 counters on it", "You gain life equal to the damage prevented this way"
function aside(side, x, ctl, k, victim, victimPid, src) {
  let q;
  let s = side.trim().replace(/\.$/, '');
  if (s === 'harsh judgment') return queueEvent({ type: 'runText', iid: src.iid, pid: ctlOf(src), why: 'Harsh Judgment', text: `~ deals ${k} damage to you.` });
  if ((q = s.match(/^(remove that many .+?), then give each player a rad counter for each .+$/i))) { s = q[1]; queueEvent({ type: 'runText', iid: x.iid, pid: ctl, why: 'instead of damage', text: `each player gets ${k} rad counters` }); } // Bloatfly Swarm
  if ((q = s.match(/^(?:instead )?(put|remove) (that many|an?|one) (\S+) counters? (?:on|from) (.+?)(?: for each 1 damage prevented this way)?$/i))) {
    const each = / for each 1 damage/i.test(s), c = /^(?:~|this |him|her)/i.test(q[4]) ? x : /^(?:that creature|it)$/i.test(q[4]) ? victim || x : x;
    const n = /that many/i.test(q[2]) || each ? k : 1, have = (c.counters || {})[q[3]] || 0;
    return addCounters(card(c.iid) || c, q[3], /^put/i.test(q[1]) ? n : -Math.min(n, have));
  }
  if (/^you gain life equal to the damage prevented this way$/i.test(s)) return changeLife(ctl, k);
  if (/^that creature's owner shuffles it into their library$/i.test(s) && victim) return queueEvent({ type: 'runText', iid: x.iid, pid: ctl, why: 'instead of damage', it: victim.iid, text: "that creature's owner shuffles it into their library" });
  let text = s.replace(/twice that many/gi, String(2 * k)).replace(/that many/gi, String(k)).replace(/^the source's controller draws cards equal to the damage prevented this way$/i, `draw ${k} cards`).replace(/^(create an? .+?) token( with [^.]+?)? for each 1 damage prevented this way$/i, (m, a, b) => `${a.replace(/^create an? /i, `create ${k} `)} tokens${b || ''}`).replace(/^exile a card from your graveyard for each 1 damage prevented this way$/i, `exile ${k} cards from your graveyard`);
  const pid = /^the source's controller/i.test(s) && src ? ctlOf(src) : /^that player (?:mills|exiles)/i.test(s) ? victimPid : ctl;
  text = text.replace(/^that player mills/i, 'you mill').replace(/^that player exiles/i, 'exile').replace(/\btheir library\b/i, 'your library').replace(/^exile (\d+) cards from the top of/i, 'exile the top $1 cards of');
  queueEvent({ type: 'runText', iid: x.iid, pid, why: 'instead of damage', text });
}
// "All damage that would be dealt to you [and other permanents you control] is dealt to this creature instead" (Pariah, Palisade Giant)
export function damageTaker(victimPid, victimIid, src, combat) {
  if (!G.s) return null;
  for (const { x, ctl, m } of rules(/^all (combat )?damage that would be dealt to (you(?: and other permanents you control)?|enchanted creature)( by unblocked creatures| by artifacts)? is dealt to (this creature|~|enchanted creature|equipped creature|its controller) instead/i)) {
    if (!x || (m[1] && !combat) || /^its controller/i.test(m[4])) continue;
    if (m[3] && !(src && (/artifacts/i.test(m[3]) ? isType(src, 'Artifact') : thing(src, 'an unblocked creature', x, ctl)))) continue;
    if (victimPid !== ctl || (victimIid && !/and other permanents/i.test(m[2]))) continue;
    const t = /^(?:this|~)/i.test(m[4]) ? x : x.attachedTo && card(x.attachedTo);
    if (t && t.zone === 'battlefield' && t.iid !== victimIid && !t.phasedOut) return t;
  }
  return null;
}
// "All damage that would be dealt to enchanted creature is dealt to its controller instead" (Treacherous Link): the player who takes it
export function damagePid(c) {
  if (!G.s || !c || c.zone !== 'battlefield') return null;
  return rules(/^all damage that would be dealt to enchanted creature is dealt to its controller instead/i).some(({ x }) => x && x.attachedTo === c.iid) ? c.controller : null;
}
// "Damage that would reduce your life total to less than 1 reduces it to 1 instead" (Worship, Elderscale Wurm)
export function lifeFloor(pid) {
  let floor = null;
  for (const { ctl, x, m } of rules(/^(?:if (.+?), )?damage that would reduce your life total to less than (\d+) reduces it to \d+ instead/i)) if (ctl === pid && (!m[1] || holds(m[1], ctl, x)) && G.s.players[pid].life >= +m[2]) floor = Math.max(floor || 0, +m[2]);
  return floor;
}

// ------------------------------------------------------------ life
export function lifeInstead(pid, delta) {
  if (!G.s || !delta) return delta;
  for (const { ctl, x, line } of rules(/\bwould (?:gain|lose|cause its controller to gain) life\b/i)) {
    let q;
    if (delta > 0) {
      if (/^if an opponent would gain life, that player loses that much life instead/i.test(line)) { if (foes(ctl, pid)) return -delta; } else if (/^if a player would gain life, that player gains no life instead/i.test(line)) return 0;
      else if (/^if a spell or ability would cause its controller to gain life, that player loses that much life instead/i.test(line)) { if (G.s.effectCtl === pid) return -delta; } else if (ctl === pid && /^if you would gain life, draw that many cards instead/i.test(line)) { queueEvent({ type: 'runText', iid: x && x.iid, pid, why: 'instead of gaining life', text: `draw ${delta} cards` }); return 0; } else if (ctl === pid && (q = line.match(/^if you would gain life while you have (\d+) or less life, you gain twice that much life instead/i))) { if (G.s.players[pid].life <= +q[1]) delta *= 2; }
    } else if ((q = line.match(/^if an opponent would lose life( during your turn)?, they lose twice that much life instead/i))) { if (foes(ctl, pid) && (!q[1] || G.s.active === ctl)) delta *= 2; }
  }
  return delta;
}

// ------------------------------------------------------------ counters
// how many counters really go on c: "that many plus one", "twice that many", Vorinclex's half
export function countersInstead(c, kind, n, by) {
  if (!G.s || n <= 0) return n;
  let plus = 0, times = 1, half = 0;
  for (const { x, ctl, line } of rules(/\bcounters? (?:would be put|on )|would put one or more/i)) {
    if (!x) continue;
    let q;
    if ((q = line.match(/^if (you|an opponent|an effect) would put one or more (\S+ )?counters on (.+?), ((?:put|it puts|they put|that many|twice) .+)$/i))) {
      const who = q[1].toLowerCase(), putter = by || c.controller;
      if (q[2] && q[2].trim() !== kind) continue;
      if (who === 'you' ? putter !== ctl : who === 'an opponent' && !foes(ctl, putter)) continue;
      const on = q[3].replace(/ or (?:on yourself|player)$/i, '');
      if (!thing({ ...c, zone: 'battlefield' }, on, x, ctl)) continue;
      if (/half that many/i.test(q[4])) half++; else if (/twice that many/i.test(q[4])) times *= 2; else if (/that many plus (\w+)/i.test(q[4])) plus += num(q[4].match(/that many plus (\w+)/i)[1]);
      continue;
    }
    if ((q = line.match(/^if one or more (\S+ )?counters would be put on (.+?), ((?:that many|twice|it puts|those) .+)$/i))) {
      if (q[1] && q[1].trim() !== kind) continue;
      const on = q[2].replace(/ your team controls/i, ' you control');
      if (!thing({ ...c, zone: 'battlefield' }, on, x, ctl)) continue;
      if (/twice that many/i.test(q[3])) times *= 2; else if (/minus one/i.test(q[3])) plus -= 1; else if (/that many plus (\w+)/i.test(q[3])) plus += num(q[3].match(/that many plus (\w+)/i)[1]);
    }
  }
  n = Math.max(0, n + plus) * times;
  for (let i = 0; i < half; i++) n = Math.floor(n / 2);
  return n;
}
// energy, poison, experience: Aether Refinery, Izzet Generatorium, Winding Constrictor, Vorinclex, Lae'zel, Melira the Living Cure
export function playerCountersInstead(pid, kind, n, by) {
  if (!G.s || n <= 0) return n;
  let plus = 0, times = 1, half = 0;
  for (const { ctl, line } of rules(/counters|\{E\}/i)) {
    let q;
    if (ctl === pid && (q = line.match(/^if you would get one or more (\{E\}|counters) ?, you get (.+)$/i))) { if (/\{E\}/i.test(q[1]) && kind !== 'energy') continue; if (/twice/i.test(q[2])) times *= 2; else plus++; } else if (ctl === pid && kind === 'poison' && /^if you would get one or more poison counters, instead you get one poison counter/i.test(line)) return (G.s.poisonOnce || {})[pid] === G.s.turn ? 0 : ((G.s.poisonOnce = { ...(G.s.poisonOnce || {}), [pid]: G.s.turn }), 1);
    else if ((q = line.match(/^if (you|an opponent) would put one or more counters on .*(?:or player|or on yourself), (.+)$/i))) {
      const putter = by || pid;
      if (/^you/i.test(q[1]) ? putter !== ctl || (/yourself/i.test(line) && pid !== ctl) : !foes(ctl, putter)) continue;
      if (/half/i.test(q[2])) half++; else if (/twice/i.test(q[2])) times *= 2; else plus++;
    }
  }
  n = (n + plus) * times;
  for (let i = 0; i < half; i++) n = Math.floor(n / 2);
  return n;
}

// ------------------------------------------------------------ tokens
const TOKEN_LINE = /\btokens? would be created\b|\bwould create (?:one or more|an?) (?:\w+ )?tokens?\b/i;
// what is made instead: { defId, times, extra: [{ def, n }] }
export function tokensInstead(defId, pid, n) {
  const out = { defId, times: 1, extra: [], same: 0 };
  if (!G.s || !DB[defId]) return out;
  const list = rules(TOKEN_LINE);
  if (!list.length) return out;
  const tlOf = (id) => DB[id].faces[0].typeLine || DB[id].typeLine || '';
  const kindOk = (w, id) => { const k = (w || '').trim().toLowerCase(); return !k || (k === 'creature' || k === 'artifact' ? new RegExp('\\b' + k + '\\b', 'i').test(tlOf(id).split('—')[0]) : new RegExp('\\b' + k + '\\b', 'i').test(DB[id].name + ' ' + tlOf(id))); };
  const mine = (ctl, line) => ctl === pid || /tokens would be created, /i.test(line);
  const made = (words) => {
    const m = words.match(/^(\d+)\/(\d+) (colorless|white|blue|black|red|green) ([A-Z][\w' ]*?)( artifact)? (?:artifact )?creature/);
    if (!m) { const w = words.trim().match(/^([A-Z]\w+)$/); return w ? genericTokenDef(0, 0, w[1]) : null; }
    const kws = (words.match(/ with ([a-z ,]+)$/) || [])[1];
    return genericTokenDef(+m[1], +m[2], m[4].trim(), m[3] === 'colorless' ? [] : [COL[m[3]]], { keywords: (kws || '').split(/,? and |, /).map((k) => k.trim()).filter(Boolean), ...(/ artifact creature/.test(words) ? { types: 'Artifact' } : {}) });
  };
  let q;
  // first what they become (Divine Visitation, Draconic Visitor, Holo-Engineer, Fisher's Talent), then the extras, then the doubling
  for (const { ctl, line } of list) {
    if (!mine(ctl, line)) continue;
    if ((q = line.match(/^if one or more (\w+ )?tokens would be created under your control, that many (.+?) tokens(?: with ([a-z ,]+))? are created instead/i)) && kindOk(q[1], out.defId)) out.defId = made(q[2] + (q[3] ? ' with ' + q[3] : '')) || out.defId;
    else if ((q = line.match(/^if you would create an? (\w+) token, create an? (.+?) token instead/i)) && kindOk(q[1], out.defId)) { out.defId = made(q[2]) || out.defId; break; }
  }
  for (const { ctl, line } of list) {
    if (!mine(ctl, line)) continue;
    if ((q = line.match(/^if (?:one or more (\w+ )?tokens would be created under your control, those|you would create one or more (\w+ )?tokens, instead create those) tokens plus (.+)$/i))) {
      if (!kindOk(q[1] || q[2], out.defId)) continue;
      const e = q[3].match(/^(that many|an additional|an?) (.+?) tokens?(?: with ([a-z ,]+?))?(?: are created instead| instead)?$/i);
      const def = e && made(e[2] + (e[3] ? ' with ' + e[3] : ''));
      if (!def) continue;
      if (/^an/i.test(e[1]) && DB[def].name === DB[out.defId].name && !DB[def].faces[0].power) out.same++; else out.extra.push({ def, n: /^that many/i.test(e[1]) ? n : 1 });
    } else if ((q = line.match(/^if you would create an? (\w+) token, instead create an? (\w+) token and an? (\w+) token/i)) && kindOk(q[1], out.defId)) out.extra.push({ def: genericTokenDef(0, 0, q[3]), n });
  }
  for (const { ctl, line } of list) {
    if (!mine(ctl, line)) continue;
    if (((q = line.match(/^if one or more (\w+ )?tokens would be created(?: under your control)?, (twice|three times) that many of those tokens are created instead/i)) || (q = line.match(/^if an effect would create one or more (\w+ )?tokens under your control, it creates (twice|three times) that many of those tokens instead/i))) && kindOk(q[1], out.defId)) out.times *= /three/i.test(q[2]) ? 3 : 2;
  }
  return out;
}
// "you may instead create that many tokens that are copies of …" / "… that many 2/2 green Cat creature tokens … or …": the choices pid has now
export function tokenChoices(pid) {
  const out = [];
  if (!G.s) return out;
  for (const { x, ctl, line } of rules(TOKEN_LINE)) {
    if (ctl !== pid || !x) continue;
    let q;
    const first = /^the first time you would create one or more tokens (?:each turn|during each of your turns)/i.test(line);
    if (first && (((G.s.tokenFirst || {})[pid] || {}).turn === G.s.turn || (/during each of your turns/i.test(line) && G.s.active !== pid))) continue;
    if ((q = line.match(/that many tokens that are copies of (enchanted|equipped) (?:creature|permanent)/i))) { const h = x.attachedTo && card(x.attachedTo); if (h && h.zone === 'battlefield') out.push({ src: x, label: `copies of ${DB[h.def].name}`, copy: h.iid }); } else if (/choose a creature other than ~ and create that many tokens that are copies of that creature/i.test(line)) out.push({ src: x, label: 'copies of a creature', pick: true });
    else if (/^if you would create one or more tokens, you may create that many Clue tokens instead$/i.test(line)) out.push({ src: x, label: 'Clue tokens', def: genericTokenDef(0, 0, 'Clue'), val: 2.5 }); // Flitwing
    else if ((q = line.match(/^if you would create one or more tokens, you may instead create that many (.+?) creature tokens(?: with (\w+))? or that many (.+?) creature tokens(?: with (\w+))?$/i))) for (const [w, k] of [[q[1], q[2]], [q[3], q[4]]]) { const m = w.match(/^(\d+)\/(\d+) (\w+) (.+)$/); if (m) out.push({ src: x, label: `${m[1]}/${m[2]} ${m[4]}${k ? ` with ${k}` : ''}`, def: genericTokenDef(+m[1], +m[2], m[4], [COL[m[3].toLowerCase()]], { keywords: k ? [k] : [] }), val: +m[1] + +m[2] }); } else if (/^if you would create one or more tokens, you may create that many Clue tokens instead/i.test(line)) out.push({ src: x, label: 'Clues', def: genericTokenDef(0, 0, 'Clue'), val: 2 });
  }
  return out;
}

// ------------------------------------------------------------ dying, and cards going to a graveyard
// where a card that would go to a graveyard goes instead: { zone, side } or null
export function graveyardInstead(c, from) {
  if (!G.s) return null;
  const field = from === 'battlefield', dies = field && isCreature(c), f = DB[c.def].faces[c.face || 0] || DB[c.def].faces[0], o = f.oracle || '';
  const inGy = (words) => { const tl = f.typeLine || DB[c.def].typeLine || ''; return thing({ ...c, zone: c.zone, controller: c.owner }, words, c, c.owner) || new RegExp(words).test(tl); };
  // its own words: Blightsteel Colossus, the disturb creatures, Nissa's Chosen, Darigaaz
  if (/\bwould (?:die|be put into a graveyard)\b/.test(o) && !(field && G.s && c.lostAbilities)) {
    const own = stripName(o.split(f.name).join('~'), c);
    let q;
    if ((q = own.match(/(?:^|\n)If (?:~|this [a-z]+) would (die|be put into a graveyard from (?:anywhere|the battlefield)), (instead )?([^\n]+)/i))) {
      const when = q[1].toLowerCase(), what = q[3].toLowerCase();
      if (when === 'die' ? dies : /anywhere/.test(when) || field) {
        if (/^reveal ~ and shuffle it into its owner's library instead/.test(what)) return { zone: 'library', shuffle: true };
        if (/^put it on the bottom of its owner's library instead/.test(what)) return { zone: 'library', bottom: true };
        if (/^put it on top of its owner's library instead/.test(what)) return { zone: 'library' };
        if (/^return it to its owner's hand instead/.test(what)) return { zone: 'hand' };
        if ((q = what.match(/^exile it with (\w+) (\w+) counters on it/))) return { zone: 'exile', counters: [q[2], num(q[1])] };
        if (/^exile it and take an extra turn after this one/.test(what)) return { zone: 'exile', side: 'take an extra turn after this one', me: c.controller, x: c };
        if (/^exile it/.test(what)) return { zone: 'exile' };
      }
    }
  }
  // damage it was dealt this turn: "If a creature dealt damage by this creature this turn would die, exile it instead" (Kumano)
  for (const { x, ctl, line } of rules(/\bwould die\b|\bwould be put into (?:a|an|your|enchanted)\b/i)) {
    if (!x) continue;
    let q;
    if ((q = line.match(/^if (.+?) would die(?: or a creature card not on the battlefield would be put into an opponent's graveyard)?, (?:instead )?(.+)$/i))) {
      const who = q[1], what = q[2].replace(/ instead$/i, '').replace(/ instead\. /i, '. ');
      const off = /or a creature card not on the battlefield/i.test(line) && !field && foes(ctl, c.owner) && /\bCreature\b/.test(f.typeLine || '');
      if (!off) {
        if (!dies) continue;
        let m;
        if ((m = who.match(/^a creature dealt damage (?:this turn )?by (a source you controlled|this creature|~|enchanted creature|equipped creature)(?: this turn)?$/i)) || (m = who.match(/^a creature dealt damage this turn by (a source you controlled)$/i))) {
          const by = c.dmgByTurn === G.s.turn ? c.dmgBy || [] : [];
          if (!by.some((i) => (/^a source/i.test(m[1]) ? card(i) && ctlOf(card(i)) === ctl : /^(?:this|~)/i.test(m[1]) ? i === x.iid : i === x.attachedTo))) continue;
        } else if (!thing(c, who, x, ctl)) continue;
      }
      let m;
      if (/^return it to its owner's hand/i.test(what)) return { zone: 'hand', x };
      if ((m = what.match(/^exile (?:it|that card|that creature)(?: with an? (\w+) counter on it)?(?:(?:,? and |\. When you do, )(.+))?$/i))) {
        let side = m[2] || null; const hc = side && side.match(/^put an? (\w+) counter on it$/i);
        if (hc) side = null;
        if (side && /equal to that creature's power/i.test(side)) side = `put ${Math.max(0, power(c))} +1/+1 counters on ~`;
        return { zone: 'exile', counters: m[1] || hc ? [m[1] || hc[1], 1] : null, side, me: ctl, x };
      }
      continue;
    }
    if ((q = line.match(/^if (.+?) would be put into (a|your|an opponent's|enchanted player's) graveyard(?: from anywhere)?(?: and it wasn't cycled)?, (.+)$/i))) {
      const [, what, whose, then] = q;
      if (whose === 'your' ? c.owner !== ctl : /opponent/.test(whose) ? !foes(ctl, c.owner) : /enchanted/.test(whose) && x.enchantedPlayer !== c.owner && x.attachedTo !== c.owner) continue;
      if (/^a card or token$/i.test(what)) { /* anything */ } else if (/^a card$/i.test(what)) { if (c.token) continue; } else if (/^a permanent$/i.test(what)) { if (!field) continue; } else if (/^a card you didn't control$/i.test(what)) { if (c.token || (field && c.controller === ctl) || (!field && c.owner === ctl)) continue; } else if (/^a card that has a cycling ability$/i.test(what)) { if (c.token || !/\bcycling\b/i.test(o) || c.cycledTurn === G.s.turn) continue; } else if (/^an? (.+?) permanent, spell, or card not on the battlefield$/i.test(what)) { if (!what.match(/\b(?:white|blue|black|red|green)\b/gi).some((k) => (field ? colorsOf(c) : DB[c.def].colors || []).includes(COL[k.toLowerCase()]))) continue; } else if (/^an? ([a-z ]+) card$/i.test(what)) { if (c.token || !what.replace(/^an? | card$/gi, '').split(' or ').some((k) => inGy(k[0].toUpperCase() + k.slice(1)))) continue; } else continue;
      if (/put on the bottom of that player's library/i.test(then)) return { zone: 'library', bottom: true, x };
      if (/^(?:instead )?exile (?:it|that card)/i.test(then)) return { zone: 'exile', x, ...(/with an? (\w+) counter on it/i.test(then) ? { counters: [then.match(/with an? (\w+) counter on it/i)[1], 1] } : {}) };
    }
  }
  return null;
}
// "If a nontoken creature would enter and it wasn't cast, exile it instead" (Containment Priest)
export const uncastExiled = (c) => !c.token && /\bCreature\b/.test((DB[c.def].faces[c.face || 0] || DB[c.def].faces[0]).typeLine || '') && (rules(/^if a nontoken creature would enter and it wasn't cast, exile it instead/i)[0] || {}).x;

// Deification: "if damage dealt to a planeswalker you control of the chosen type would result in all loyalty counters on it being removed, instead all but one of those counters are removed"
export function loyaltyAfter(c, amt) {
  const had = (c.counters || {}).loyalty || 0, left = Math.max(0, had - amt);
  if (left > 0 || had < 1) return left;
  return rules(/^if damage dealt to an? .{0,40}?planeswalker you control(?: of the chosen type)? would result in all loyalty counters/i)
    .some(({ x, ctl }) => x && x.chosenType && c.controller === ctl && hasSubtype(c, x.chosenType) && cardsIn(ctl, 'battlefield').some((y) => isCreature(y))) ? 1 : left;
}
// ------------------------------------------------------------ everything else that happens "instead"
// mill: Bruvac (twice), The Water Crystal (plus four)
export function millInstead(pid, n) {
  if (n <= 0) return n;
  for (const { ctl, line } of rules(/\bwould mill\b/i)) {
    let q;
    if (!(q = line.match(/^if (an opponent|you|a player) would mill one or more cards, (?:they|you|that player) mills? (.+?)(?: instead)?$/i))) continue;
    if (/^you/i.test(q[1]) ? ctl !== pid : /^an/i.test(q[1]) && !foes(ctl, pid)) continue;
    if (/twice that many/i.test(q[2])) n *= 2; else { const m = q[2].match(/that many cards plus (\w+)/i); if (m) n += num(m[1]); }
  }
  return n;
}
export const scryInstead = (pid) => ({ plus: rules(/^if you would scry a number of cards, scry that many cards plus one instead/i).filter((r) => r.ctl === pid).length, draw: rules(/^if you would scry a number of cards, draw that many cards instead/i).some((r) => r.ctl === pid) });
export const proliferateTimes = (pid) => 2 ** rules(/^if you would proliferate, proliferate twice instead/i).filter((r) => r.ctl === pid).length;
export const exploreInstead = (pid) => ({ again: rules(/^if a creature you control would explore, instead it explores, then it explores again/i).filter((r) => r.ctl === pid).length, scry: rules(/^if a creature you control would explore, instead you scry 1, then that creature explores/i).filter((r) => r.ctl === pid).length });
export const extraDice = (pid) => rules(/^if you would roll one or more dice, instead roll that many dice plus one and ignore the lowest roll/i).filter((r) => r.ctl === pid).length;
export const extraCoins = (pid) => rules(/^if you would flip a coin, instead flip two coins and ignore one/i).filter((r) => r.ctl === pid).length;
export const extraCopies = (pid) => rules(/^if you would copy a spell one or more times, instead copy it that many times plus an additional time/i).filter((r) => r.ctl === pid).length;
export const extraTurnSkipped = (pid) => (rules(/^if (an opponent|a player) would begin an extra turn, that player skips that turn instead/i).find((r) => /^a player/i.test(r.m[1]) || foes(r.ctl, pid)) || {}).x || null;
export const searchTop = (pid) => rules(/^if an opponent would search a library, that player searches the top (\w+) cards of that library instead/i).filter((r) => foes(r.ctl, pid)).reduce((a, r) => Math.min(a, num(r.m[1])), Infinity);
export const spellFloor = () => rules(/^each spell that would cost less than (\w+) mana to cast costs \w+ mana to cast/i).reduce((a, r) => Math.max(a, num(r.m[1])), 0);
export const enterAttacking = (pid, c) => rules(/^if a creature you control would enter while you control an attacking creature, instead it enters tapped and attacking/i).some((r) => r.ctl === pid) && isCreature(c) && cardsIn(pid, 'battlefield').some((y) => y.attacking && y.iid !== c.iid);
// "If you would lose the game, instead …" (Exquisite Archangel, The Golden Throne, Lich's Mirror)
export const loseInstead = (pid) => rules(/^if you would lose the game, instead (.+)$/i).find((r) => r.ctl === pid && r.x) || null;
export const zoneCount = (pid, z) => zoneOf(pid, z).length;

// ------------------------------------------------------------ draws
// what one draw becomes (null: an ordinary draw). exempt: the first card of the player's own draw step
export function drawInstead(pid, exempt, ts) {
  const list = rules(/\bwould draw (?:a card|one or more|two or more)\b/i);
  if (!list.length) return null;
  const empty = !zoneOf(pid, 'library').length, hand = zoneOf(pid, 'hand').length;
  for (const { x, ctl, line } of list) {
    if (!x) continue;
    let l = line, q;
    const all = /^if a player would draw a card/i.test(l);
    if (!all && ctl !== pid) continue;
    if (/^if a player would draw a card, that player skips that draw instead/i.test(l)) return { skipQuietly: true };
    if (/^if a player would draw a card, that player exiles that card face up instead/i.test(l)) return empty ? null : { exileTop: 1, by: x };
    if (/^if a player would draw a card, that player exiles the top card of one of their opponents' libraries face down instead/i.test(l)) { return opponents(pid).some((p) => zoneOf(p, 'library').length) ? { by: x, text: "exile the top card of target opponent's library. you may play that card for as long as it remains exiled", say: "exile the top card of an opponent's library" } : null; }
    if (/^if a player would draw a card, they reveal it instead\. Then any other player may pay 2 life/i.test(l)) { if (empty) continue; return { deferred: 'zur', by: x }; } // Zur's Weirding
    if (/^if a player would draw a card, instead they draw a card and reveal it\. If it's a creature card, that player discards it unless they pay 3 life/i.test(l)) { if (empty) continue; return { deferred: 'crypt', by: x }; } // Breathstealer's Crypt
    if (all) continue;
    if (/^if you would draw a card during your draw step, instead you may skip that draw/i.test(l)) { if (G.s.step !== 'draw' || G.s.active !== pid) continue; return { deferred: 'sanctuary', by: x }; } // Island Sanctuary
    if (/^if you would draw a card while your library has no cards in it, (.+)$/i.test(l)) {
      if (!empty) continue;
      const what = l.match(/no cards in it, (?:instead )?(.+)$/i)[1];
      if (/^skip that draw/i.test(what)) return { skipQuietly: true };
      if (/^you win the game/i.test(what)) continue; // Laboratory Maniac: read in draw()
      if (/^return a creature card from your graveyard/i.test(what)) return cardsIn(pid, 'graveyard').some((c) => /\bCreature\b/.test(DB[c.def].faces[0].typeLine || '')) ? { text: 'return a creature card from your graveyard to the battlefield', by: x, say: 'return a creature card from the graveyard' } : { lose: true, by: x };
      return { text: what.replace(/ instead$/i, ''), by: x, say: what.replace(/ instead$/i, '') };
    }
    if ((q = l.match(/^if you would draw a card while you have no cards in hand, (?:instead )?(?:you )?draw two cards(?: and you lose (\d+) life)?/i))) { if (hand) continue; if (q[1]) changeLife(pid, -q[1], false); return { mult: 2, why: [x] }; }
    if (/^if you would draw a card, reveal the top card of your library instead\. If it's a creature card, put it into your graveyard\. Otherwise, draw a card/i.test(l)) { // Enduring Renewal
      const top = empty ? null : G.s.cards[zoneOf(pid, 'library').slice(-1)[0]];
      if (!top || !/\bCreature\b/.test(DB[top.def].faces[0].typeLine || '')) continue;
      log(pid, `${nameTag(x)}: ${nameTag(top)} is a creature card, so it goes to the graveyard.`); move(top.iid, 'graveyard'); return { skipQuietly: true };
    }
    if (/^if you would draw a card, exile the top two cards of your library instead\. You may play those cards this turn/i.test(l)) return { exileTop: 2, by: x };
    if (/^if you would draw a card, exile the top card of your library face down instead/i.test(l)) return { exileTop: 1, faceDown: true, by: x };
    if (/^if you would draw a card, you may instead choose land or nonland and reveal cards from the top of your library until/i.test(l)) return empty ? null : { text: 'choose land or nonland. reveal cards from the top of your library until you reveal a card of the chosen kind. put that card into your hand and the rest on the bottom of your library in a random order', by: x, say: 'choose land or nonland and dig for one' };
    if (/^if you would draw a card, return a card from your graveyard to your hand instead\. If you can't, you lose the game/i.test(l)) return zoneOf(pid, 'graveyard').length ? { text: 'return a card from your graveyard to your hand', by: x, say: 'return a card from the graveyard' } : { lose: true, by: x };
    if (/^the first time you would draw a card each turn except the first card you draw during each of your draw steps, you draw four cards instead/i.test(l)) { if (exempt || (ts.reed === true)) continue; ts.reed = true; return { mult: 4, why: [x] }; }
    if (/^if you would draw a card, (?:instead )?reveal the top three cards of your library\. Put all creature cards/i.test(l)) return empty ? null : { text: 'reveal the top three cards of your library. put all creature cards revealed this way into your hand and the rest on the bottom of your library in any order', by: x, say: 'reveal the top three cards' };
    if (/^if you would draw a card, look at the top three cards of your library instead\. Put one of those cards into your hand/i.test(l)) return empty ? null : { text: 'look at the top three cards of your library. put one of those cards into your hand and the rest on the bottom of your library in any order', by: x, say: 'look at the top three cards' };
    if (/^if you would draw a card, you may instead search your library for a card, put that card into your hand, then shuffle/i.test(l)) return empty ? null : { text: 'search your library for a card, put that card into your hand, then shuffle', by: x, say: 'search the library for a card' };
    if (/^if you would draw a card, you may instead put the top card of the pile you exiled into your hand/i.test(l)) { const pile = Object.values(G.s.cards).filter((c) => c.zone === 'exile' && (c.exiledWith === x.iid || c.exiledWithSrc === x.iid)); if (pile.length) return { fromPile: pile[0].iid, by: x }; }
  }
  return null;
}
export function drawCollector(pid, n) {
  for (const { x, ctl, line } of rules(/\bwould draw (?:one|two) or more cards\b/i)) {
    if (n >= 2 && /^if an opponent would draw two or more cards, instead you and that player each draw a card/i.test(line) && opponents(ctl).includes(pid)) return { by: ctl, src: x, n };
    if (ctl === pid && /^if you would draw one or more cards, you draw that many cards plus one instead/i.test(line)) n += 1;
  }
  return { n };
}

// "If your life total would be reduced to 0 or less, instead transform this creature and your life total becomes 3" (Enduring Angel)
export const angelSaves = (pid) => (rules(/^if your life total would be reduced to 0 or less, instead transform (?:this creature|~) and your life total becomes (\d+)/i).filter((r) => r.ctl === pid && r.x && DB[r.x.def].faces.length > 1 && !(r.x.face > 0)).map((r) => ({ x: r.x, life: +r.m[1] }))[0]) || null;
// "If this creature would be destroyed, regenerate it" (Mossbridge Troll); "If enchanted land would be destroyed, instead sacrifice this Aura and that land gains indestructible …"
export function destroyInstead(c) {
  for (const { x, m } of rules(/^if (~|this creature|enchanted land) would be destroyed, (regenerate it|instead sacrifice (?:this aura|~) and that land gains indestructible)/i)) {
    if (/^enchanted/i.test(m[1]) ? x && x.attachedTo === c.iid : x && x.iid === c.iid) return /regenerate/i.test(m[2]) ? { regen: true } : { aura: x };
  }
  return null;
}
