// Other ways to pay for spells, and casting from the top of your library, read from the permanents that allow it:
// "You may pay {W}{U}{B}{R}{G} rather than pay the mana cost for spells you cast" (Fist of Suns), "Once each turn, you may pay {0} rather than …"
// (As Foretold), "You may cast instant and sorcery spells from the top of your library" (Melek), "You may play lands and cast Bird spells …".
import { DB } from './data.js';
import { G, card, cardsIn, zoneOf, seats, opponents, cardName } from './state.js';
import { oracle, abilitiesGone, helpers } from './rules.js';
import { costWord, countPhrase } from './statics.js';
import { evalCond, stripName } from './effects.js';

const num = (v) => { const n = parseInt(v, 10); return Number.isNaN(n) ? 0 : n; };
const holds = (cond, src) => evalCond(cond.toLowerCase(), { me: src.controller, src, did: [], unknown: [] }) === true;
// "creature spells with power 2 or less", "an instant or sorcery spell", "Mutant, Ninja, or Turtle spells", "Dragon spells", "spells": is this card one?
export function spellFits(phrase, c, src) {
  const d = DB[c.def], f = d.faces[0] || {}, tl = f.typeLine || d.typeLine || '';
  let p = ` ${phrase.toLowerCase().replace(/\bspell\b/g, 'spells')} `, m;
  const cut = (re) => { m = p.match(re); if (m) p = p.replace(re, ' '); return m; };
  if (/\bLand\b/.test(tl.split('—')[0])) return false;
  if (cut(/ with (power|toughness|mana value) (\d+) or (less|greater)(?= )/)) { const v = m[1] === 'mana value' ? d.cmc || 0 : num(f[m[1]]); if (m[1] !== 'mana value' && !/\bCreature\b/.test(tl)) return false; if (m[3] === 'less' ? v > +m[2] : v < +m[2]) return false; }
  if (cut(/ with mana value (\d+) or (\d+)(?= )/) && ![+m[1], +m[2]].includes(d.cmc || 0)) return false;
  if (cut(/ with mana value (?:less than or equal to|x or less, where x is) (?:the )?(.+?) $/) && (d.cmc || 0) > (countPhrase(src.controller, m[1].replace(/\b(?:this enchantment|this artifact|this creature)\b/, '~'), helpers, src.iid) || 0)) return false;
  if (cut(/ with (flash|flying)(?: or (flash|flying))?(?= )/)) { const o = f.oracle || ''; if (![m[1], m[2]].filter(Boolean).some((k) => (d.keywords || []).includes(k) && new RegExp(`(?:^|\\n|, )${k}`, 'i').test(o))) return false; }
  if (cut(/ of the chosen type(?= )/) && !(src.chosenType && new RegExp(`\\b${src.chosenType}\\b`).test(tl))) return false;
  if (cut(/ if it shares a card type with a card exiled with ~(?= )/)) { const t = (x) => ((DB[x.def].faces[0] || {}).typeLine || '').split('—')[0].split(/\s+/).filter((w) => /^(?:Artifact|Battle|Creature|Enchantment|Instant|Planeswalker|Sorcery|Kindred)$/.test(w)); if (!Object.values(G.s.cards).some((x) => x.zone === 'exile' && (x.exiledWith === src.iid || x.exiledLinked === src.iid || x.exiledWithSrc === src.iid || x.exiledBy === src.iid) && t(x).some((w) => t(c).includes(w)))) return false; }
  if (/ with | that | if /.test(p)) return false; // a limit it can't read: don't allow it
  p = p.trim().replace(/^(?:an?|any number of) /, '');
  const parts = p.split(/,? (?:and|or) |, /).map((x) => x.replace(/\bspells\b/g, '').trim());
  // "Zombie creature": every word; "a noncreature or Robot": either
  return parts.some((x) => x.split(/\s+/).filter(Boolean).every((w) => (w === 'permanent' ? !/Instant|Sorcery/.test(tl) : costWord(w, d, c, tl))));
}
const linesOf = (src) => stripName(oracle(src), src).replace(/\([^)]*\)/g, '').replace(/"[^"]*"/g, '""').split('\n').map((l) => l.replace(/^(?!Max speed|Solved)[A-Z][\w' .?!-]* — /, '').trim()).map((l) => (/^Solved — /.test(l) ? (src.solved ? l.slice(9) : '') : l)).filter(Boolean);
// "As long as …, ", "During your turn, ", "Once each turn, " taken off the front: { rest, once } or null when it doesn't apply now
function opened(line, src) {
  let rest = line, once = false, m;
  for (;;) {
    if ((m = rest.match(/^As long as ([^,]+), /))) { if (!holds(m[1], src)) return null; } else if ((m = rest.match(/^During (your turn|each of your turns), /))) { if (G.s.active !== src.controller) return null; } else if ((m = rest.match(/^Once (each turn|during each of your turns), /))) { once = true; if (/your/.test(m[1]) && G.s.active !== src.controller) return null; } else break;
    rest = rest.slice(m[0].length);
  }
  return { rest: rest[0] ? rest[0].toUpperCase() + rest.slice(1) : rest, once };
}
const used = (src) => (G.s.handPermit || {})[src.iid] === G.s.turn;

// ---- the top card of the library
export function topAccess(pid) {
  const a = { look: false, reveal: false, lands: false, filters: [], casts: [] };
  if (!G.s) return a;
  const lib = zoneOf(pid, 'library'), top = lib.length ? card(lib[lib.length - 1]) : null, tl = top ? (DB[top.def].faces[0] || {}).typeLine || '' : '';
  for (const src of cardsIn(pid, 'battlefield')) {
    if (src.phasedOut || src.faceDown || abilitiesGone(src)) continue;
    const o = oracle(src);
    if (!/top (?:card )?of your library/i.test(o)) continue;
    for (const line of linesOf(src)) {
      if (/^(?:When|Whenever|At |\{|Until|If |[+−-]?[\dX]+:|•)|^[^"]*: /.test(line)) continue;
      const op = opened(line, src);
      if (!op) continue;
      if (/^You may look at the top card of your library (?:any time|at any time)/i.test(op.rest)) a.look = true;
      if (/Play with the top card of your library revealed/i.test(op.rest)) a.reveal = a.look = true;
      const m = op.rest.replace(/^You may look at the top card of your library any time, and you may /i, 'You may ').match(/^You may ((?:play|cast)(?: .+?)?)(?: from the top of your library(?! without)|(?<=play) the top card of your library)([^.]*)\.?(.*)$/i);
      if (!m || (op.once && used(src))) continue;
      const what = m[1], tail = m[2], after = m[3];
      let q;
      if ((q = what.match(/\bplay (?:an? )?(?:([a-z]+) )?lands?\b/i))) { if (!q[1] || (top && (q[1].toLowerCase() === 'historic' ? /\b(?:Legendary|Artifact|Saga)\b/ : new RegExp(`\\b${q[1]}\\b`, 'i')).test(tl))) a.lands = true; }
      if (/^play(?: cards)?$/i.test(what)) a.lands = true;
      const phrase = /^play(?: cards)?$/i.test(what) ? 'spells' : (what.match(/\bcast (.+)$/i) || [])[1];
      if (!phrase) continue;
      const other = (tail.match(/ by (sacrificing|removing|discarding|paying) (.+?) in addition to paying (?:its|their) other costs/i) || []).slice(1);
      const cast = { phrase: phrase + (/^ if it shares/.test(tail) ? tail : ''), src, once: op.once, ...(other.length ? { other: `${{ sacrificing: 'Sacrifice', removing: 'Remove', discarding: 'Discard', paying: 'Pay' }[other[0].toLowerCase()]} ${other[1]}` } : {}), payLife: /pay life equal to its mana value rather than pay its mana cost/i.test(after), flash: /cast it as though it had flash/i.test(after) };
      a.casts.push(cast); a.filters.push(phrase.toLowerCase());
      if (/If you cast a creature spell this way, it gains haste/i.test(after)) a.haste = true;
    }
  }
  if (a.lands || a.casts.length) a.look = true; // you may look at a card you may play
  return a;
}
// the ways to cast the top card of your library
export function topOptions(pid, c, f0, cost) {
  const out = [];
  for (const t of topAccess(pid).casts) {
    if (!spellFits(t.phrase, c, t.src)) continue;
    const base = { mode: t.once ? 'handPermit' : 'normal', label: 'Cast from the top of your library', cost, ...(t.once ? { permitSrc: t.src.iid } : {}), ...(t.flash ? { quick: true } : {}) };
    if (t.payLife) { const lv = DB[c.def].cmc || 0; if (G.s.players[pid].life >= lv) out.push({ ...base, label: `Cast from the top of your library (pay ${lv} life)`, cost: '', free: true, payLife: lv }); } else if (t.other) out.push({ ...base, mode: 'altcost', label: `Cast from the top of your library: ${t.other.toLowerCase()}`, other: t.other });
    else out.push(base);
  }
  // the plainest way first; one of a kind
  return out.filter((x, i) => out.findIndex((y) => y.mode === x.mode && y.cost === x.cost && y.other === x.other && y.payLife === x.payLife) === i);
}

// ---- cards exiled with a permanent: "You may play lands and cast spells from among cards exiled with ~" (Nightveil Specter, Valgavoth, Theater of
// Horrors, Rogue Class …), and "… from among cards in your graveyard you've surveilled this turn" (Eye of Duskmantle)
const LINKED = /^(?:[^".:]*, |(?:Each|That) player may [^".]*?, and )?(?:You|Each player|that player|they) may [^".:]*?\b(?:play|cast)\b[^".:]*?(?:exiled with (?:~|it\b|this [A-Za-z]+)|they exiled with|surveilled this turn)/i;
const linkText = new Map();
// the lines of a card that let someone play linked cards (emblems too: Tibalt)
const COUNTED = /^(?:During your turn, )?(?:you may play cards you don't own with (\w+) counters on them from exile|you may play lands and cast spells from among cards you own in exile with (\w+) counters on them|you may cast spells from among cards in exile your opponents own with (\w+) counters on them|you may play lands and cast noncreature spells from among cards you exiled that have (\w+) counters on them)/i; // Tinybones, Bauble Burglar
function linkLines(text0, x) {
  const text = text0.replace(/you may cast the exiled card, and mana of any type can be spent to cast that spell/, 'you may cast spells from among cards exiled with ~, and mana of any type can be spent to cast them'); // Null Summoner
  let v = linkText.get(text);
  if (!v) linkText.set(text, (v = /exiled with|surveilled this turn|counters on them from exile|in exile with \w+ counters on them|opponents own with \w+ counters|that have \w+ counters on them/.test(text) ? (x ? linesOf(x) : [text]).map((l) => l.replace(/you may cast the exiled card, and mana of any type can be spent to cast that spell/, 'you may cast spells from among cards exiled with ~, and mana of any type can be spent to cast them').replace(/^You may look at (?:the )?cards exiled with (~|this [a-z]+), and you may (.+?) from among those cards/i, 'You may $2 from among cards exiled with $1').replace(/^Each player may look at cards they exiled with (~|this [a-z]+), and they may (.+?) from among those cards/i, 'Each player may $2 from among cards they exiled with $1')).filter((l) => (LINKED.test(l) || COUNTED.test(l)) && !/^(?:When|Whenever|At |Until|•|[IVX]+(?:, [IVX]+)* — |\{)/.test(l)) : []));
  return v;
}
const linkedTo = (c, x) => [c.exiledWith, c.exiledLinked, c.exiledWithSrc, c.exiledBy].includes(x.iid) || (c.exiledBySrcId === x.iid && /you may cast the exiled card/.test(oracleOf(x)));
// Is this card only playable through the permanent that exiled it? (then an older "may play" mark on it doesn't count by itself)
export const viaSource = (c) => { const x = c.zone === 'exile' && c.exiledWith && card(c.exiledWith); return !!x && linkLines(oracleOf(x), x).length > 0; };
const oracleOf = (x) => (DB[x.def].faces[x.face || 0] || DB[x.def].faces[0]).oracle || '';
export function linkedPermits(pid, c) {
  if (!G.s || !['exile', 'graveyard'].includes(c.zone)) return [];
  const out = [], mv = DB[c.def].cmc || 0;
  if (c.zone === 'exile' && c.owner === pid && !c.faceDown && /(?:^|\n)You may cast this card from exile\.?(?:$|\n)/i.test(DB[c.def].faces[0].oracle || '')) out.push({ src: c.iid, name: '', land: false, spell: true }); // Eternal Scourge, Misthollow Griffin
  for (const owner of seats()) {
    const from = [...cardsIn(owner, 'battlefield').filter((x) => !x.phasedOut && !x.faceDown && !abilitiesGone(x)).map((x) => ({ x, lines: linkLines(oracle(x), x) })),
      ...(G.s.players[owner].emblems || []).filter((e) => /exiled with/.test(e)).map((e) => ({ x: null, lines: linkLines(e, null) }))];
    for (const { x, lines } of from) for (const line0 of lines) {
      let line = line0, m;
      const any = /^During each player's turn, that player may|\bEach player may\b/i.test(line);
      if (/^During each player's turn, /i.test(line) && G.s.active !== pid) continue;
      if (!any && owner !== pid) continue;
      line = line.replace(/^During each player's turn, that player may/i, 'You may').replace(/^Each player may look at [^,]*, and they may/i, 'You may').replace(/^Each player may/i, 'You may');
      const src = x || { iid: `emblem-${owner}`, controller: owner, def: c.def };
      const op = x ? opened(line, x) : { rest: line, once: false };
      if (!op) continue;
      if ((m = op.rest.match(/^If ([^,]+), /i))) { if (!holds(m[1], src)) continue; op.rest = op.rest.slice(m[0].length); }
      const ck = op.rest.match(COUNTED);
      if (ck) {
        if (c.zone === 'exile' && (ck[2] ? c.owner === pid : ck[3] ? opponents(pid).includes(c.owner) && !/\bLand\b/.test(DB[c.def].faces[0].typeLine || '') : ck[4] ? (c.exiledByPid || c.exiledBy || pid) === pid && !/\bCreature\b/.test(DB[c.def].faces[0].typeLine || '') : c.owner !== pid) && ((c.counters || {})[ck[1] || ck[2] || ck[3] || ck[4]] || 0) > 0) { const isL = /\bLand\b/.test((DB[c.def].faces[0].typeLine || '').split('—')[0]); out.push({ src: src.iid, name: cardName(x), land: isL, spell: !isL, anyMana: /mana of any (?:type|color)/i.test(op.rest) }); }
        continue;
      }
      const first = op.rest.split(/\. /)[0], here = first.match(/\b(play|cast)\b(.*?)(?:from among |cards exiled with|cards? they exiled)(.*)$/i);
      if (!here) continue;
      const grave = /surveilled this turn/.test(first);
      if (grave !== (c.zone === 'graveyard')) continue;
      if (grave) { if (c.owner !== pid || !(((G.s.ts || {})[pid] || {}).surveilledCards || []).includes(c.iid)) continue; } else if (x ? !linkedTo(c, x) : !Object.values(G.s.cards).some((y) => linkedTo(c, y) && first.includes(DB[y.def].name.split(',')[0]))) continue;
      if (/\byou own\b/.test(first) && c.owner !== pid) continue;
      if (/\bthey don't own\b/.test(first) && c.owner === pid) continue;
      if (/\bthey exiled\b/.test(first) && (c.exiledByPid || c.owner) !== pid) continue;
      if (/exiled with [^.,]*? this turn/.test(first) && c.exiledOnTurn !== G.s.turn) continue;
      if ((m = first.match(/ as long as (you attacked this turn)$/)) && !holds(m[1], src)) continue;
      const words = first.slice(first.search(/\b(?:play|cast)\b/i)), one = op.once || /^play a land or cast a spell|^cast a spell\b/i.test(words) || /can't cast more than one spell this way each turn/i.test(op.rest);
      if (one && used(src)) continue;
      const p = { src: src.iid, name: x ? cardName(x) : 'an emblem', land: /\bplay (?:an? )?(?:lands?|cards?)\b/i.test(words), once: one };
      const what = (words.match(/\bcast (?:an? )?(.+?) from among/i) || [])[1] || (/\b(?:play|cast) (?:a )?cards?\b/i.test(words) ? 'spells' : null);
      if (what && spellFits(what, c, src)) p.spell = true;
      if (/without paying (?:its|their) mana costs?/.test(op.rest)) p.free = true;
      if (/mana of any (?:color|type)/i.test(op.rest)) p.anyMana = true;
      if (/life equal to its mana value rather than pay/i.test(op.rest)) { p.payLife = mv; if (G.s.players[pid].life < mv) p.spell = false; }
      if (/as though they had flash/.test(op.rest)) p.quick = true;
      if (/enters with a finality counter/.test(op.rest)) p.finality = true;
      if ((m = op.rest.match(/by removing (\w+) counters from among creatures you control/))) {
        p.removeCounters = { two: 2, three: 3, four: 4 }[m[1]] || 1;
        if (cardsIn(pid, 'battlefield').filter((y) => helpers.isCreature(y)).reduce((a, y) => a + Object.values(y.counters || {}).reduce((b, v) => b + Math.max(0, v), 0), 0) < p.removeCounters) p.spell = false;
      }
      if ((m = op.rest.match(/When they do, ([^.]+)/))) p.after = m[1].replace(/\btheir\b/g, 'your');
      if (p.land || p.spell) out.push(p);
    }
  }
  return out;
}
// ---- playing cards from your graveyard: "Once during each of your turns, you may cast a permanent spell with mana value 2 or less from your
// graveyard" (Lurrus), Muldrotha, Karador, Kess, Hades … and what a card says about itself ("You may cast this card from your graveyard as long as
// you control a Zombie", "… by discarding a card in addition to paying its other costs").
const PTYPES = ['Creature', 'Artifact', 'Enchantment', 'Planeswalker', 'Battle', 'Land'];
const verb = (t) => t.replace(/^(sacrific|remov|exil|discard|pay|return|reveal)ing\b/i, (_, v) => ({ sacrific: 'Sacrifice', remov: 'Remove', exil: 'Exile', discard: 'Discard', pay: 'Pay', return: 'Return', reveal: 'Reveal' })[v.toLowerCase()]).replace(/ and (sacrific|remov|exil|discard|pay|return|reveal)ing\b/gi, (_, v) => ` and ${({ sacrific: 'sacrifice', remov: 'remove', exil: 'exile', discard: 'discard', pay: 'pay', return: 'return', reveal: 'reveal' })[v.toLowerCase()]}`);
// "by paying {3}{R} and exiling four other cards from your graveyard rather than paying its mana cost" → { cost, other }
function howPaid(text) {
  const out = {};
  let m = text.match(/ by (.+?) (in addition to paying (?:its|their) other costs|in addition to their other costs|rather than paying its mana cost)/i);
  if (!m) return out;
  let how = m[1];
  const mana = how.match(/^paying ((?:\{[^}]+\})+)(?: and )?/i);
  if (/^rather/.test(m[2])) { out.cost = mana ? mana[1] : '{0}'; }
  if (mana) how = how.slice(mana[0].length);
  if ((m = how.match(/^removing (\w+) counters from among creatures you control/i))) out.removeCounters = { two: 2, three: 3, four: 4, five: 5, six: 6 }[m[1].toLowerCase()] || 1;
  else if (how) out.other = verb(how).replace(/^[a-z]/, (x) => x.toUpperCase());
  return out;
}
function ridersOf(text) {
  const o = {}; let m;
  if (/enters with a finality counter/.test(text)) o.finality = true;
  if (/enters tapped/.test(text)) o.enterTapped = true;
  if ((m = text.match(/enters with (a|two|three) \+1\/\+1 counters?/))) o.enterPlus = { a: 1, two: 2, three: 3 }[m[1]];
  if (/would be put into your graveyard, exile it instead/.test(text)) o.exileAfter = true;
  if ((m = text.match(/it gains "([^"]+)"/))) o.gains = m[1];
  return o;
}
export function gravePermits(pid, c) {
  if (!G.s || c.zone !== 'graveyard' || c.owner !== pid) return [];
  const d = DB[c.def], f = d.faces[0], tl = f.typeLine || '', isL = /\bLand\b/.test(tl.split('—')[0]), out = [];
  // its own words
  if (!abilitiesGone(c)) for (const l0 of stripName(oracle(c), c).replace(/\([^)]*\)/g, '').split('\n')) {
    let l = l0.trim(), m;
    if (/^Max speed — /.test(l)) { if (((G.s.players[pid] || {}).speed || 0) < 4) continue; l = l.slice(12); }
    l = l.replace(/^[A-Z][\w' -]* — /, '');
    if ((m = l.match(/^As long as ([^,]+), (you may cast .+)$/i))) { if (!holds(m[1], { ...c, controller: pid })) continue; l = m[2][0].toUpperCase() + m[2].slice(1); }
    if (!(m = l.match(/^You may cast (?:~|this card|this creature) from your graveyard\b(.*)$/i)) || /^ for its/.test(m[1])) continue;
    const rest = m[1], cond = rest.split(/\. /)[0].match(/^ (?:as long as|if) (?!you pay)(.+?)\.?$/i);
    if (cond && !holds(cond[1], { ...c, controller: pid })) continue;
    const kw = rest.match(/^ using its (\w+) ability/i);
    if (kw) { out.push({ self: true, spell: true, using: kw[1].toLowerCase() }); continue; }
    const more = /^ if you pay \{1\} more to cast it for each other creature card in your graveyard/i.test(rest) ? cardsIn(pid, 'graveyard').filter((x) => x.iid !== c.iid && /\bCreature\b/.test((DB[x.def].faces[0] || {}).typeLine || '')).length : 0;
    out.push({ self: true, spell: true, name: '', ...howPaid(rest), ...ridersOf(rest), ...(more ? { more } : {}) });
  }
  for (const src of cardsIn(pid, 'battlefield')) {
    if (src.phasedOut || src.faceDown || abilitiesGone(src) || !/from your graveyard|from among cards in your graveyard/.test(oracle(src))) continue;
    // Scotty, Miracle Worker: "During your main phase, each card in your graveyard has beam me up." (its mana cost, and return another creature you control; then it's exiled)
    if (/each card in your graveyard has beam me up/.test(oracle(src)) && G.s.active === pid && /^main/.test(G.s.step) && /\b(?:Instant|Sorcery)\b/.test(tl)) out.push({ src: src.iid, name: 'Beam me up', spell: true, exileAfter: true, other: `Return a creature you control other than ${cardName(src).split(/[ ,]/)[0]} to its owner's hand` });
    for (const line0 of linesOf(src)) {
      // Raul, Kagha, Banon: "… from among cards in your graveyard that were milled this turn"
      const am = line0.match(/ from among cards in your graveyard that were (milled this turn|put there from your library this turn|put there from anywhere other than the battlefield this turn)/i), line = am ? line0.replace(am[0], ' from your graveyard') : line0.replace('play a permanent card you own from outside the game or from your graveyard', 'play a land or cast a permanent spell from your graveyard'); // (The Holodeck: nothing is outside the game here)
      if (am && !(/battlefield/i.test(am[1]) ? c.gyTurn === G.s.turn && c.fromBfTurn !== G.s.turn : c.milledTurn === G.s.turn)) continue;
      if (/^(?:When|Whenever|At |Until|•|\{|[+−-]?[\dX]+:|[IVX]+(?:, [IVX]+)* — )|^[^"]*: |outside the game/.test(line) || !/\bmay (?:play|cast)\b[^.]*from your graveyard/i.test(line)) continue;
      const op = opened(line, src);
      if (!op) continue;
      const [first, ...tail] = op.rest.split(/(?<=\.) /), after = tail.join(' '), base = { src: src.iid, name: cardName(src), once: op.once, ...ridersOf(after), ...(/it gains ""/.test(after) ? { gains: (oracle(src).match(/from your graveyard\. If you do, it gains "([^"]+)"/) || [])[1] } : {}) };
      if (op.once && (G.s.gyPermit || {})[src.iid] === G.s.turn) continue;
      let m;
      // Muldrotha: one of each permanent type, each turn
      if (/you may play a land and cast a permanent spell of each permanent type from your graveyard/i.test(first)) {
        if (G.s.active !== pid) continue;
        const u = (G.s.typePermit || {})[src.iid], done = u && u.turn === G.s.turn ? u.types : [], t = PTYPES.filter((x) => new RegExp(`\\b${x}\\b`).test(tl.split('—')[0]) && !done.includes(x));
        if (t.length) out.push({ ...base, land: isL && t.includes('Land'), spell: !isL, ptype: isL ? 'Land' : t.sort((a, b) => rarer(pid, c, a) - rarer(pid, c, b))[0] });
        continue;
      }
      if (/^You may play cards from your graveyard/i.test(first)) { out.push({ ...base, land: isL, spell: !isL }); continue; }
      const lm = first.match(/\bplay (?:an? )?([A-Za-z]+ )?(lands?|Forests|Islands|Swamps|Plains|Mountains)\b/i);
      if (lm && isL) { const w = `${lm[1] || ''}`.trim(), b = /^lands?$/i.test(lm[2]) ? '' : lm[2].replace(/(?<=[a-z])s$/, '').replace(/^Plain$/, 'Plains'); if ((!w || (w === 'historic' ? /\b(?:Legendary|Artifact|Saga)\b/.test(tl) : new RegExp(`\\b${w}\\b`, 'i').test(tl))) && (!b || new RegExp(`\\b${b}\\b`).test(tl))) out.push({ ...base, land: true }); continue; }
      if (isL || !(m = first.match(/\bcast (.+?) from your graveyard\b(.*)$/i)) || /using their/.test(m[2])) continue;
      let what = m[1]; const lim = m[2].match(/^ with mana value less than or equal to (.+?)\.?$/i);
      if (/ that have a cycling ability/.test(what)) { if (!/(?:^|\n)(?:[A-Z]\w* ?)?[Cc]ycling\b/.test(f.oracle || '')) continue; what = what.replace(/ that have a cycling ability/, ''); }
      const pt = what.match(/ with power or toughness (\d+) or less/);
      if (pt) { if (!(num(f.power) <= +pt[1] || num(f.toughness) <= +pt[1])) continue; what = what.replace(pt[0], ''); }
      if (lim && (d.cmc || 0) > (countPhrase(pid, lim[1].replace(/^the number of /, ''), helpers, src.iid) || 0)) continue;
      if (spellFits(what, c, src)) out.push({ ...base, spell: true, ...howPaid(m[2]) });
    }
  }
  return out;
}
// Muldrotha: of a card's types, use the one the fewest other cards in the graveyard need
const rarer = (pid, c, t) => cardsIn(pid, 'graveyard').filter((x) => x.iid !== c.iid && new RegExp(`\\b${t}\\b`).test((DB[x.def].faces[0] || {}).typeLine || '')).length;
export function useGrave(p) {
  const s = G.s;
  if (p.ptype) { const u = (s.typePermit || {})[p.src]; s.typePermit = { ...(s.typePermit || {}), [p.src]: { turn: s.turn, types: [...(u && u.turn === s.turn ? u.types : []), p.ptype] } }; } else if (p.once) s.gyPermit = { ...(s.gyPermit || {}), [p.src]: s.turn };
}
export function usePermit(src, turn) { G.s.handPermit = { ...(G.s.handPermit || {}), [src]: turn }; }

// ---- another way to pay
const PAY = /^You may (pay (?:(?:\{[^}]+\})+|[a-z]+ \{E\})|collect evidence \d+) rather than pay the mana cost for (.+?)(?: from (your hand|exile))?\.?$/i;
const FREE = /^You may cast (.+?)(?: from (your hand)(?: or the top of your library)?)? without paying (?:their|its) mana costs?\.?$/i;
const LIFE = /^You may cast (.+?)(?: from (your hand))? by paying life equal to its mana value rather than paying its mana cost\.?$/i;
// more ways to cast this card, made from one it already has (base): [{ …option }]
export function payOptions(pid, c, base) {
  const out = [], mv = DB[c.def].cmc || 0;
  for (const owner of seats()) for (const src of cardsIn(owner, 'battlefield')) {
    if (src.phasedOut || src.faceDown || abilitiesGone(src) || !/rather than pay|without paying (?:its|their) mana cost/i.test(oracle(src))) continue;
    for (const line of linesOf(src)) {
      // Dream Halls: "Rather than pay the mana cost for a spell, its controller may discard a card that shares a color with that spell."
      if (/^Rather than pay the mana cost for a spell, its controller may discard a card that shares a color with that spell/i.test(line)) {
        const cols = DB[c.def].colors || [];
        if (cardsIn(pid, 'hand').some((x) => x.iid !== c.iid && (DB[x.def].colors || []).some((k) => cols.includes(k)))) out.push({ ...base, mode: 'altcost', label: `Discard a card that shares a color (${cardName(src)})`, cost: '', other: 'Discard a card that shares a color with that spell' });
        continue;
      }
      if (owner !== pid) continue;
      const op = opened(line, src);
      if (!op || (op.once && used(src))) continue;
      const tag = ` (${cardName(src)})`, once = op.once ? { permitSrc: src.iid } : {};
      const from = (z) => !z || (z.toLowerCase() === 'exile' ? c.zone === 'exile' : c.zone === 'hand');
      let m;
      const text = op.rest.replace(/ (?:an?) ((?:[\w-]+ )*)spell you cast\b/, ' $1spells you cast').replace(/ with mana value X or less, where X is /, ' with mana value x or less, where x is ');
      if ((m = text.match(/^You may pay \{X\} rather than pay the mana cost for (.+?) you cast, where X is that spell's mana value\.?$/i))) { if (spellFits(m[1], c, src)) out.push({ ...base, mode: 'altcost', permit: true, label: `Pay {${mv}}${tag}`, cost: `{${mv}}`, ...once }); continue; }
      if ((m = text.match(PAY))) {
        const w = m[2].replace(/ you cast\b/, '').replace(/ from (your hand|exile)$/, '');
        if (!from(m[3] || (m[2].match(/ from (your hand|exile)\b/) || [])[1]) || !spellFits(w, c, src)) continue;
        const pay = m[1].replace(/^pay /i, '');
        if (pay === '{0}') out.push({ ...base, mode: op.once ? 'handPermit' : 'normal', label: `Cast for {0}${tag}`, cost: '', free: true, ...once });
        else if (/^\{/.test(pay)) out.push({ ...base, mode: 'altcost', permit: true, label: `Pay ${pay}${tag}`, cost: pay, ...once });
        else out.push({ ...base, mode: 'altcost', label: `${m[1][0].toUpperCase()}${m[1].slice(1)}${tag}`, cost: '', other: /evidence/i.test(m[1]) ? m[1].toLowerCase() : `Pay ${pay}`, ...once });
        continue;
      }
      if ((m = text.match(FREE)) && !/exiled? |among|graveyard|this card|equip/i.test(m[1])) { if (from(m[2]) && spellFits(m[1], c, src)) out.push({ ...base, mode: op.once ? 'handPermit' : 'normal', label: `Cast without paying its mana cost${tag}`, cost: '', free: true, ...once }); continue; }
      if ((m = text.match(LIFE)) && from(m[2]) && spellFits(m[1], c, src) && G.s.players[pid].life >= mv) out.push({ ...base, mode: op.once ? 'handPermit' : 'normal', label: `Pay ${mv} life${tag}`, cost: '', free: true, payLife: mv, ...once });
    }
  }
  return out;
}

// "Flashback costs you pay cost {2} less" (Catalyst Stone), "Dash costs you pay cost {2} less", "Buyback costs cost {2} less", "Blitz costs you pay cost
// {1} less for each time you've cast your commander …" (Henzie), "Unlock costs you pay cost {1} less", "All morph costs cost {2} more"
export function kwCostChange(pid, kw) {
  if (!kw) return 0;
  let n = 0;
  for (const src of seats().flatMap((p) => cardsIn(p, 'battlefield'))) {
    if (src.phasedOut || abilitiesGone(src) || !/ costs (?:you pay |your opponents pay )?cost \{\d+\} (?:less|more)/.test(oracle(src))) continue;
    for (const m of oracle(src).matchAll(/(?:^|\n)(?:All )?([A-Za-z-]+) costs (you pay |your opponents pay |)cost \{(\d+)\} (less|more)(?: for each ([^.\n(]+))?/g)) {
      if (m[1].toLowerCase() !== kw || (/^you/.test(m[2]) && src.controller !== pid) || (/^your opp/.test(m[2]) && !opponents(src.controller).includes(pid))) continue;
      const k = !m[5] ? 1 : /cast your commander/.test(m[5]) ? commanderCasts(pid) : countPhrase(src.controller, m[5], helpers, src.iid) || 0;
      n += (m[4] === 'less' ? -1 : 1) * +m[3] * k;
    }
  }
  return n;
}
export function cheaper(cost, k) { // a {generic} part made smaller or bigger
  const syms = String(cost).match(/\{[^}]+\}/g) || [], gen = syms.filter((x) => /^\{\d+\}$/.test(x)).reduce((a, x) => a + +x.slice(1, -1), 0), g = Math.max(0, gen + k);
  return (g ? `{${g}}` : '') + syms.filter((x) => !/^\{\d+\}$/.test(x)).join('') || '{0}';
}
// how often this player has cast a commander from the command zone this game
export const commanderCasts = (pid) => Object.values(G.s.players[pid].tax || {}).reduce((a, v) => a + (v || 0), 0);
// K'rrik: "For each {B} in a cost, you may pay 2 life rather than pay that mana."
export const krrik = (pid, cost) => (cost && cost.includes('{B}') && cardsIn(pid, 'battlefield').some((x) => !x.phasedOut && /For each \{B\} in a cost, you may pay 2 life rather than pay that mana/.test((DB[x.def].faces[x.face || 0] || {}).oracle || '') && !abilitiesGone(x)) ? cost.replace(/\{B\}/g, '{B/P}') : cost);

// "This spell can't be countered", "Creature spells you control can't be countered", "Spells can't be countered" (Lier), "Creature and enchantment
// spells you control …" (Destiny Spinner), "Spells with flash you cast cost {1} less to cast and can't be countered" (Cunning Nightbonder)
const SAFE = /^(?:if ([^,]+), )?(.+?)(?: cost \{\d+\} less to cast and)? can't be countered\b/i;
export function uncounterable(c, by) {
  const s = G.s, me = c.controller || c.owner;
  if (!s) return false;
  if (s.uncounterTurn && s.uncounterTurn[me] === s.turn) return true; // Determined
  if ((s.uncounterable || []).includes(c.iid)) return true; // Savage Summoning
  if ((s.noCounter || []).some((x) => x.turn === s.turn && x.pid === me && (!x.next || x.iid === c.iid))) return true; // Veil of Summer, Mistrise Village
  if (by && (s.veil || []).some((v) => v.turn === s.turn && v.pid === me && helpers.colorsOf(by).some((k) => v.colors.includes(k)))) return true; // Autumn's Veil
  const f = DB[c.def].faces[c.castFace || c.face || 0] || DB[c.def].faces[0];
  if (/can't be countered/i.test(f.oracle || '')) for (const l of stripName(f.oracle, c).split('\n')) {
    const m = l.replace(/^[A-Z][\w' -]* — /, '').match(SAFE);
    if (!m || !/^(?:this spell|~)(?: can't be copied and)?$/i.test(m[2])) continue;
    if (!m[1] || /revealed a Dragon/.test(m[1]) || (/^X is (\d+) or more$/i.test(m[1]) ? (c.xPaid || 0) >= +m[1].match(/\d+/)[0] : evalCond(m[1].toLowerCase(), { me, src: c, did: [], unknown: [], x: c.xPaid }) === true)) return true;
  }
  for (const owner of seats()) for (const src of cardsIn(owner, 'battlefield')) {
    if (src.phasedOut || src.faceDown || !/spells\b[^\n]*can't be countered/i.test(oracle(src)) || abilitiesGone(src)) continue;
    for (const line of linesOf(src)) {
      if (/^(?:When|Whenever|At |\{|•|[+−-]?[\dX]+:)/.test(line)) continue;
      const op = opened(line, src), m = op && op.rest.match(SAFE);
      if (!m || !/\bspells\b/i.test(m[2]) || m[1]) continue;
      if (/\byou (?:control|cast)\b/i.test(m[2]) && src.controller !== me) continue;
      const p = m[2].replace(/ you (?:control|cast)\b/i, '').replace(/ and abilities$/i, '').trim();
      if (/^spells$/i.test(p) || spellFits(p, c, src)) return true;
    }
  }
  return false;
}
// Spider-Punk: "Spells and abilities can't be countered."
export const abilitySafe = () => seats().some((p) => cardsIn(p, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)(?:[A-Z][\w' -]* — )?Spells and abilities can't be countered/.test(oracle(x))));
