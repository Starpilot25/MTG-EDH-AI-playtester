// A fallback reader for triggered abilities. parseTriggerLines (triggers.js) has a rule for most printed wordings; when none of them
// reads a line, this reads it from its parts instead: "Whenever [some object] [does something], [effect]". Each part is a small
// predicate, so a new combination ("Whenever a Forest an opponent controls becomes tapped") needs no rule of its own.
import { DB } from './data.js';
import { G, card, opponents, isPlayer } from './state.js';
import { isCreature, isType, hasKw, hasSubtype, power, toughness, typeLine } from './rules.js';

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const num = (w) => NUM[String(w).toLowerCase()] || +w || 0;
const COLOR = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const KW = ['flying', 'defender', 'deathtouch', 'trample', 'haste', 'vigilance', 'lifelink', 'menace', 'reach', 'first strike', 'double strike', 'hexproof', 'indestructible', 'shadow', 'horsemanship', 'infect', 'toxic', 'wither', 'ward', 'flash'];
const TYPES = { creature: 'Creature', artifact: 'Artifact', enchantment: 'Enchantment', land: 'Land', planeswalker: 'Planeswalker', battle: 'Battle', instant: 'Instant', sorcery: 'Sorcery' };
const isOpp = (me, pid) => !!pid && pid !== me && opponents(me).includes(pid);

// what we know about the object an event is about: the card now, or what it was when it left the battlefield
function look(ev, iid) {
  const t = card(iid);
  const gone = ev.iid === iid && ev.def && (!t || t.zone !== 'battlefield');
  const d = DB[(gone ? ev.def : t && t.def)] || null;
  if (!d) return null;
  const f = d.faces[(gone ? ev.face : t && t.face) || 0] || d.faces[0];
  const live = t && !gone && t.zone === 'battlefield';
  return {
    iid, t, d, live,
    tl: live ? typeLine(t) : f.typeLine || d.typeLine || '',
    name: f.name || d.name,
    colors: (f.colors && f.colors.length ? f.colors : d.colors) || [],
    controller: gone ? ev.controller || ev.owner : t ? t.controller : ev.controller,
    owner: (t && t.owner) || ev.owner || ev.controller,
    token: gone ? !!(ev.token || (t && t.token)) : !!(t && t.token),
    power: live && isCreature(t) ? power(t) : ev.power !== undefined && gone ? ev.power : +f.power || 0,
    toughness: live && isCreature(t) ? toughness(t) : ev.toughness !== undefined && gone ? ev.toughness : +f.toughness || 0,
    counters: (gone ? ev.counters : t && t.counters) || {},
    attached: gone ? ev.attached || [] : Object.values(G.s.cards).filter((a) => a.attachedTo === iid && a.zone === 'battlefield').map((a) => a.iid),
    attacking: gone ? !!ev.wasAttacking : !!(t && t.attacking),
    tapped: !!(t && t.tapped), faceDown: !!(t && t.faceDown),
    kw: (k) => (live ? hasKw(t, k) : new RegExp('\\b' + k + '\\b', 'i').test((f.oracle || '').split('\n')[0]) || (f.keywords || d.keywords || []).some((x) => String(x).toLowerCase() === k)),
  };
}
const typeTest = (word) => {
  const w = word.trim();
  if (COLOR[w.toLowerCase()]) return (o) => o.colors.includes(COLOR[w.toLowerCase()]);
  if (/^(?:snow|basic|nonbasic|legendary)$/i.test(w)) return (o) => (/^nonbasic$/i.test(w) ? !/\bBasic\b/.test(o.tl) : new RegExp('\\b' + w + '\\b', 'i').test(o.tl));
  if (/^permanents?$/i.test(w) || /^cards?$/i.test(w)) return () => true;
  const non = w.match(/^non-?([A-Za-z]+)$/);
  if (non) { const inner = typeTest(non[1][0].toUpperCase() === non[1][0] ? non[1] : non[1].toLowerCase()); return inner && ((o) => !inner(o)); }
  const base = TYPES[w.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '')];
  if (base) return (o) => new RegExp('\\b' + base + '\\b').test(o.tl.split('—')[0]);
  if (/^[A-Z][a-z]+(?:-[A-Z]?[a-z]+)?$/.test(w)) { // a subtype
    const one = { Elves: 'Elf', Wolves: 'Wolf', Dwarves: 'Dwarf', Mice: 'Mouse' }[w] || w;
    return (o) => (o.live ? hasSubtype(o.t, one) || hasSubtype(o.t, one.replace(/s$/, '')) : new RegExp('\\b' + one.replace(/s$/, '') + 's?\\b').test(o.tl.split('—')[1] || '') || o.kw('changeling'));
  }
  return null;
};
// "nontoken Goblin or artifact creature with flying you control" -> (c, ev, o) => boolean, or null when some word isn't known
export function subject(phrase) {
  let p = phrase.trim();
  const tests = [];
  const add = (f) => { tests.push(f); };
  if (p === '~') return (c, ev, o) => o.iid === c.iid;
  let m;
  if ((m = p.match(/^~ or (another .+|(?:enchanted|equipped|fortified) .+)$/))) {
    const rest = subject(m[1]);
    return rest && ((c, ev, o) => o.iid === c.iid || rest(c, ev, o));
  }
  // "another creature you control or a land you control"
  if ((m = p.match(/^((?:a|an|another) .+?) or ((?:a|an|another) .+)$/i))) {
    const a = subject(m[1]), b = subject(m[2]);
    if (a && b) return (c, ev, o) => a(c, ev, o) || b(c, ev, o);
  }
  if ((m = p.match(/^(enchanted|equipped|fortified) (.+)$/i))) {
    const t = subject('a ' + m[2]);
    if (!t) return null;
    return (c, ev, o) => (c.attachedTo === o.iid || (o.attached || []).includes(c.iid)) && t(c, ev, o);
  }
  if ((m = p.match(/^(a|an|another|one or more other|one or more|other|the)\s+/i))) {
    if (/other/i.test(m[1])) add((c, ev, o) => o.iid !== c.iid);
    p = p.slice(m[0].length);
  } else return null;
  // tails, from the end
  for (let again = true; again;) {
    again = false;
    const cut = (re, f) => { const k = p.match(re); if (k) { const r = f(k); if (r === null) return; if (r) add(r); p = p.slice(0, k.index).trim(); again = true; } };
    cut(/ (?:with the greatest power among creatures that player controls)$/i, () => (c, ev, o) => !Object.values(G.s.cards).some((x) => x.zone === 'battlefield' && !x.phasedOut && x.iid !== o.iid && x.controller === o.controller && isCreature(x) && power(x) > o.power));
    cut(/ of the chosen (color|type)$/i, (k) => (c, ev, o) => (/color/i.test(k[1]) ? !!c.chosenColor && o.colors.includes(c.chosenColor) : !!c.chosenType && !!o.t && hasSubtype(o.t, c.chosenType)));
    cut(/ other than ~$/i, () => (c, ev, o) => o.iid !== c.iid);
    cut(/ (?:that )?(?:you control|your team controls)$/i, () => (c, ev, o) => o.controller === c.controller);
    cut(/ you own$/i, () => (c, ev, o) => o.owner === c.controller);
    cut(/ (?:an opponent controls|your opponents control)$/i, () => (c, ev, o) => isOpp(c.controller, o.controller));
    cut(/ you don't control$/i, () => (c, ev, o) => o.controller !== c.controller);
    cut(/ defending player controls$/i, () => (c, ev, o) => o.controller === ev.defender);
    cut(/ with (?:an?|one or more) ([a-z+\/0-9-]+) counters? on (?:it|them)$/i, (k) => (c, ev, o) => (o.counters[k[1]] || 0) > 0);
    cut(/ with one or more counters on (?:it|them)$/i, () => (c, ev, o) => Object.values(o.counters).some((v) => v > 0));
    cut(/ with (power|toughness|mana value) (\d+) or (greater|less)$/i, (k) => (c, ev, o) => { const v = /power/i.test(k[1]) ? o.power : /tough/i.test(k[1]) ? o.toughness : o.d.cmc || 0; return k[3] === 'greater' ? v >= +k[2] : v <= +k[2]; });
    cut(/ with ([a-z ]+)$/i, (k) => (KW.includes(k[1].toLowerCase()) ? (c, ev, o) => o.kw(k[1].toLowerCase()) : null));
    cut(/ without ([a-z ]+)$/i, (k) => (KW.includes(k[1].toLowerCase()) ? (c, ev, o) => !o.kw(k[1].toLowerCase()) : null));
    cut(/ named (~|[A-Z][^,]+)$/, (k) => (c, ev, o) => (k[1] === '~' ? (!!o.t && o.t.def === c.def) : o.name === k[1]));
    cut(/ that's enchanted$/i, () => (c, ev, o) => o.attached.some((a) => card(a) && /\bAura\b/.test(typeLine(card(a)))));
  }
  // leading adjectives
  for (let again = true; again;) {
    again = false;
    const lead = (re, f) => { const k = p.match(re); if (k && k[0].length < p.length) { add(f(k)); p = p.slice(k[0].length); again = true; } };
    lead(/^nontoken,? /i, () => (c, ev, o) => !o.token);
    lead(/^token /i, () => (c, ev, o) => o.token);
    lead(/^legendary /i, () => (c, ev, o) => /\bLegendary\b/.test(o.tl));
    lead(/^nonlegendary /i, () => (c, ev, o) => !/\bLegendary\b/.test(o.tl));
    lead(/^attacking /i, () => (c, ev, o) => o.attacking);
    lead(/^tapped /i, () => (c, ev, o) => o.tapped);
    lead(/^untapped /i, () => (c, ev, o) => !o.tapped);
    lead(/^face-down /i, () => (c, ev, o) => o.faceDown);
    lead(/^enchanted /i, () => (c, ev, o) => o.attached.some((a) => card(a) && /\bAura\b/.test(typeLine(card(a)))));
    lead(/^equipped /i, () => (c, ev, o) => o.attached.some((a) => card(a) && /\bEquipment\b/.test(typeLine(card(a)))));
    lead(/^colorless /i, () => (c, ev, o) => !o.colors.length);
    lead(/^(non)?(white|blue|black|red|green) /i, (k) => (c, ev, o) => o.colors.includes(COLOR[k[2].toLowerCase()]) !== !!k[1]);
    lead(/^(non-?[A-Za-z]+),? /, (k) => { const t = typeTest(k[1]); return t ? (c, ev, o) => t(o) : () => false; });
  }
  // the noun: "Goblin or Orc", "artifact, creature, or enchantment", "artifact creature", "Cleric creature"
  const alts = p.split(/,? and\/or |, or |, | or /).map((x) => x.trim()).filter(Boolean);
  const ors = [];
  for (const a of alts) {
    const words = a.split(' ');
    if (words.length > 3) return null;
    const ts = words.map(typeTest);
    if (ts.some((t) => !t)) return null;
    ors.push((o) => ts.every((t) => t(o)));
  }
  if (!ors.length) return null;
  add((c, ev, o) => ors.some((f) => f(o)));
  return (c, ev, o) => tests.every((f) => f(c, ev, o));
}

// a player phrase: "you" / "an opponent" / "a player" / "one or more opponents"
const player = (w) => (/^you$/i.test(w) ? (c, pid) => pid === c.controller : /opponents?$/i.test(w) ? (c, pid) => isOpp(c.controller, pid) : /^(?:a|one or more) players?$/i.test(w) ? (c, pid) => !!pid && isPlayer(pid) : null);
const once = (c, k) => { const key = `${G.s.turn}:${G.s.step}:${G.s.evBatch || 0}`; c.batchKeys = c.batchKeys || {}; if (c.batchKeys[k] === key) return false; c.batchKeys[k] = key; return true; };
const attackedPlayer = (ev) => { const t = ev.target || ev.defender; if (!t) return null; if (isPlayer(t)) return t; const x = card(t); return x ? x.protector || x.controller : null; };

// a predicate for one "[object] [verb]" (or "[player] [verb]") clause: [{ type, pred }] or null
function clause(cond, key) {
  let m;
  const out = [];
  const many = /^one or more /i.test(cond);
  // objOf: the iid the subject is; hit: extra fields for the effect
  const obj = (type, subj, objOf, extra) => {
    const t = subject(subj);
    if (!t) return false;
    out.push({ type, pred: (c, ev) => {
      const ids = [].concat(objOf ? objOf(ev, c) : ev.iid).filter(Boolean);
      const hits = [];
      for (const iid of ids) {
        const o = look(ev, iid);
        if (!o || !t(c, ev, o)) continue;
        const x = extra ? extra(c, ev, o) : {};
        if (!x) continue;
        hits.push({ it: { iid }, ...(o.controller ? { thatPlayer: o.controller } : {}), ...x });
        if (many) break;
      }
      if (!hits.length || (many && !once(c, 'tg:' + key))) return false;
      return hits;
    } });
    return true;
  };
  const dmg = (ev) => ({ amount: ev.amount, x: ev.amount });
  const S = '(.+?)';
  if (/^an opponent is dealt damage by a red instant or sorcery spell you control or by a red planeswalker you control$/i.test(cond)) return [{ type: 'dealsDamage', pred: (c, ev) => { const o = look(ev, ev.iid); return isOpp(c.controller, ev.player) && !!o && o.controller === c.controller && o.colors.includes('R') && (/Instant|Sorcery/.test(o.tl) || /Planeswalker/.test(o.tl)); } }];
  if (/^a source you control deals noncombat damage to a creature equal to that creature's toughness$/i.test(cond)) return [{ type: 'dealtDamage', pred: (c, ev) => { const s = look(ev, ev.other), t = card(ev.iid); return !ev.combat && !!s && s.controller === c.controller && !!t && isCreature(t) && ev.amount === toughness(t); } }];
  if (/^an instant or sorcery spell you control that targets only a single creature deals damage to that creature$/i.test(cond)) return [{ type: 'dealtDamage', pred: (c, ev) => { const s = ev.other && card(ev.other); return !!s && s.controller === c.controller && /Instant|Sorcery/.test((DB[s.def] || {}).typeLine || '') && !!G.s.targetedBy && G.s.targetedBy.src === s.iid && G.s.targetedBy.n === 1 && G.s.targetedBy.iid === ev.iid && dmg(ev); } }];
  if ((m = cond.match(new RegExp(`^${S} (?:enters?|enters? the battlefield)( under your control)?( from your graveyard)?$`, 'i'))) && obj('enters', m[1], null, (c, ev, o) => (!m[2] || o.controller === c.controller) && (!m[3] || (o.t && o.t.enteredFrom === 'graveyard' && o.owner === c.controller)) && {})) return out;
  if (!/ dealt damage /i.test(cond) && (m = cond.match(new RegExp(`^(?!you )${S} dies?$`, 'i'))) && obj('dies', m[1])) return out;
  if ((m = cond.match(new RegExp(`^${S} leaves? the battlefield$`, 'i'))) && obj('leaves', m[1])) return out;
  if ((m = cond.match(new RegExp(`^${S} (?:is|are) put into (a|your|an opponent's|a player's) graveyard( from the battlefield| from anywhere)?$`, 'i')))) {
    const whose = m[2].toLowerCase(), bf = /battlefield/.test(m[3] || '');
    const isPerm = /^(?:enchanted|equipped|fortified)|permanent|creature|artifact|enchantment|land\b|[A-Z][a-z]+ you control/.test(m[1]) && !/\bcards?\b/.test(m[1]);
    const left = bf || isPerm;
    return obj(left ? 'leaves' : 'toGraveyard', m[1], null, (c, ev, o) => (!left || ev.to === 'graveyard') && !(o.token && /card/.test(m[1])) && (whose === 'your' ? ev.owner === c.controller : /opponent/.test(whose) ? isOpp(c.controller, ev.owner) : true) && { thatPlayer: ev.owner }) ? out : null;
  }
  if ((m = cond.match(new RegExp(`^${S} (?:is|are) returned to (?:its owner's|your|a player's|their owners?'?s?|their owner's) hand(?: from the battlefield)?$`, 'i'))) && obj('leaves', m[1], null, (c, ev) => ev.to === 'hand' && (!/ your hand/.test(cond) || ev.owner === c.controller) && { thatPlayer: ev.owner })) return out;
  if ((m = cond.match(new RegExp(`^${S} attacks?( you| you or a planeswalker you control| a player| one of your opponents| enchanted player| alone)?$`, 'i')))) {
    const to = (m[2] || '').trim().toLowerCase();
    return obj(to === 'alone' ? 'attacksAlone' : 'attacks', m[1], null, (c, ev) => {
      const d = attackedPlayer(ev);
      if (/^you/.test(to) && (d !== c.controller || (to === 'you' && ev.target && ev.target !== c.controller))) return false;
      if (/one of your opponents/.test(to) && !isOpp(c.controller, d)) return false;
      if (/enchanted player/.test(to) && d !== (c.enchantedPlayer || c.attachedTo)) return false;
      return d && /player|opponents/.test(to) ? { thatPlayer: d, defPlayer: d } : d ? { defPlayer: d } : {};
    }) ? out : null;
  }
  if ((m = cond.match(new RegExp(`^${S} attacks? (?:and isn't|and aren't|is unblocked)? ?blocked$`, 'i'))) && obj('unblocked', m[1])) return out;
  if ((m = cond.match(new RegExp(`^${S} blocks?(?: a creature)?$`, 'i'))) && obj('blocks', m[1])) return out;
  if ((m = cond.match(new RegExp(`^${S} becomes? blocked$`, 'i'))) && obj('blocked', m[1], null, (c, ev) => ({ x: (ev.blockers || []).length }))) return out;
  if ((m = cond.match(new RegExp(`^${S} becomes? tapped$`, 'i'))) && obj('tapped', m[1])) return out;
  if ((m = !/ for mana$/i.test(cond) && cond.match(new RegExp(`^you tap (an untapped|an|a) ${S}$`, 'i'))) && obj('tapped', 'a ' + m[2], null, (c, ev, o) => (ev.by ? ev.by === c.controller : o.controller === c.controller) && {})) return out;
  if ((m = cond.match(new RegExp(`^${S} becomes? untapped$`, 'i'))) && obj('untapped', m[1], (ev) => ev.ids)) return out;
  if ((m = cond.match(new RegExp(`^${S} (?:is|are) turned face up$`, 'i'))) && obj('turnedFaceUp', m[1])) return out;
  if ((m = cond.match(new RegExp(`^${S} phases (in|out)$`, 'i'))) && obj(/in$/i.test(cond) ? 'phasedIn' : 'phasedOut', m[1])) return out;
  if ((m = cond.match(new RegExp(`^${S} transforms?$`, 'i'))) && obj('transformed', m[1])) return out;
  if ((m = cond.match(new RegExp(`^${S} (?:is|are) dealt (combat |noncombat |excess )?(?:(\\d+) or more )?damage$`, 'i'))) && !/^(?:you|an opponent|a player|one or more opponents|enchanted player)$/i.test(m[1])) {
    if (/excess/i.test(m[2] || '')) return null;
    return obj('dealtDamage', m[1], null, (c, ev) => ev.amount >= +(m[3] || 1) && (!m[2] || (/^combat/i.test(m[2]) ? !!ev.combat : !ev.combat)) && dmg(ev)) ? out : null;
  }
  // a player is dealt damage
  if ((m = cond.match(/^(you|an opponent|a player|one or more opponents)(?:'re| is| are) dealt (combat |noncombat )?(?:(\d+) or more )?damage(?: by a single source)?$/i))) {
    const who = player(m[1].replace(/^one or more opponents$/i, 'an opponent'));
    out.push({ type: 'dealsDamage', pred: (c, ev) => !!ev.player && who(c, ev.player) && ev.amount >= +(m[3] || 1) && (!m[2] || (/^combat/i.test(m[2]) ? !!ev.combat : !ev.combat)) && (!/one or more/i.test(m[1]) || once(c, 'tg:' + key)) && { ...dmg(ev), thatPlayer: ev.player } });
    return out;
  }
  // "[source] deals [N or more|combat|noncombat] damage [to …]"
  if ((m = cond.match(new RegExp(`^${S} deals? (combat |noncombat )?(?:(\\d+) or more )?(combat |noncombat )?damage(?: to (.+))?$`, 'i')))) {
    const kind = (m[2] || m[4] || '').trim().toLowerCase();
    let src;
    const sm = m[1].match(/^(~ or )?(?:an? )?(?:(white|blue|black|red|green|noncreature) )?(instant or sorcery spell|spell|source|creature or spell)(?: (you control|an opponent controls))?( other than ~)?$/i);
    if (sm) {
      const kind2 = sm[3].toLowerCase(), col = COLOR[(sm[2] || '').toLowerCase()], who = (sm[4] || '').toLowerCase();
      src = (c, ev, o) => {
        if (sm[1] && o.iid === c.iid) return true;
        if (sm[5] && o.iid === c.iid) return false;
        if (who && (who === 'you control' ? o.controller !== c.controller : !isOpp(c.controller, o.controller))) return false;
        if (col && !o.colors.includes(col)) return false;
        if (/noncreature/i.test(sm[2] || '') && o.live && isCreature(o.t)) return false;
        if (kind2 === 'spell' || kind2 === 'instant or sorcery spell') return !o.live && (kind2 === 'spell' || /Instant|Sorcery/.test(o.tl));
        return kind2 === 'source' || !o.live || isCreature(o.t);
      };
    } else src = subject(m[1]);
    if (!src) return null;
    const to = (m[5] || '').trim();
    let victim = null; // (c, ev) => extra hit fields | false
    if (!to) victim = (c, ev) => (ev.other ? { it: { iid: ev.other } } : { thatPlayer: ev.player });
    else {
      const alts = to.replace(/^(an? (?:player|opponent)) or (planeswalker|battle)$/i, '$1 or a $2').split(/ or (?=a |an |you\b|the )/i).map((x) => x.trim());
      const vs = alts.map((x) => {
        if (/^defending player$/i.test(x)) return (c, ev) => !!ev.player && { thatPlayer: ev.player };
        if (/^another player$/i.test(x)) return (c, ev) => !!ev.player && ev.player !== c.controller && { thatPlayer: ev.player };
        const pl = player(x);
        if (pl) return (c, ev) => !!ev.player && pl(c, ev.player) && { thatPlayer: ev.player };
        const t = subject(/^one or more /i.test(x) ? 'a ' + x.replace(/^one or more /i, '').replace(/s$/, '').replace(/^blocking /, '') : x);
        return t && ((c, ev) => { if (!ev.other) return false; const o = look(ev, ev.other); return !!o && t(c, ev, o) && { it: { iid: ev.other }, thatPlayer: o.controller }; });
      });
      if (vs.some((v) => !v)) return null;
      victim = (c, ev) => { for (const v of vs) { const r = v(c, ev); if (r) return r; } return false; };
    }
    out.push({ type: 'dealsDamage', pred: (c, ev) => {
      if (!(ev.amount >= +(m[3] || 1)) || (kind && (kind === 'combat' ? !ev.combat : ev.combat))) return false;
      const o = look(ev, ev.iid);
      if (!o || !src(c, ev, o)) return false;
      const v = victim(c, ev);
      if (!v || ((many || /^one or more/i.test(to)) && !once(c, 'tg:' + key))) return false;
      // "Whenever a creature … deals damage to a player, put a counter on that creature": 'that creature' is the dealer
      return { ...dmg(ev), ...(ev.other ? {} : { it: { iid: ev.iid } }), ...v, ...(key.includes("that source's controller") || key.includes("that spell's controller") ? { thatPlayer: o.controller } : {}) };
    } });
    return out;
  }
  if ((m = cond.match(new RegExp(`^${S} becomes? the target of (a spell or ability|a spell|an instant or sorcery spell|an Aura spell|an ability)( an opponent controls| you control)?$`, 'i')))) {
    const what = m[2].toLowerCase();
    const byOk = (c, ev) => {
      if (/opponent/.test(m[3] || '') && !isOpp(c.controller, ev.controller)) return false;
      if (/you control/.test(m[3] || '') && ev.controller !== c.controller) return false;
      if (what === 'an ability') return !ev.bySpell;
      if (what === 'a spell or ability') return true;
      if (!ev.bySpell) return false;
      const sp = card(ev.spell);
      const tl = sp ? DB[sp.def].typeLine || '' : '';
      return what === 'a spell' || (what === 'an aura spell' ? /\bAura\b/.test(tl) : /Instant|Sorcery/.test(tl));
    };
    const both = m[1].match(/^you or (.+)$/i);
    if (both || /^you$/i.test(m[1])) out.push({ type: 'playerTargeted', pred: (c, ev) => ev.pid === c.controller && (!/opponent/.test(m[3] || '') || isOpp(c.controller, ev.controller)) && { thatPlayer: ev.controller } });
    if (/^you$/i.test(m[1])) return out;
    return obj('becomesTarget', both ? both[1] : m[1], null, (c, ev) => byOk(c, ev) && { thatPlayer: ev.controller }) ? out : null;
  }
  // "during combat"
  if ((m = cond.match(/^(.+) during combat$/i))) { const r = clause(m[1], key); return r && r.map((x) => ({ ...x, selfGone: true, pred: (c, ev) => (G.s.combat || G.s.step === 'combat' ? x.pred(c, ev) : false) })); }
  // "a player puts a nontoken creature onto the battlefield"
  if ((m = cond.match(/^(a player|an opponent) puts (.+) onto the battlefield$/i)) && obj('enters', /^an? /i.test(m[2]) ? m[2] : 'a ' + m[2], null, (c, ev, o) => (/^a player/i.test(m[1]) || isOpp(c.controller, o.controller)) && {})) return out;
  if ((m = cond.match(/^you turn (an? .+) face up$/i))) { const t = subject(m[1]); return t && [{ type: 'turnedFaceUp', pred: (c, ev) => { const o = look(ev, ev.iid); return !!o && o.controller === c.controller && t(c, ev, o) && { it: { iid: ev.iid } }; } }]; }
  if ((m = cond.match(/^(.+?) transforms into (an? .+)$/i))) { const a = subject(m[1]), b = subject(m[2]); return a && b && [{ type: 'transformed', pred: (c, ev) => { const o = look(ev, ev.iid); return !!o && a(c, ev, o) && b(c, ev, o) && { it: { iid: ev.iid } }; } }]; }
  if ((m = cond.match(/^~ attacks? the player with the most life or tied for most life$/i)) || (m = cond.match(/^(equipped creature|enchanted creature) attacks the player with the most life or tied for most life$/i))) {
    const t = subject(m[1] || '~');
    return [{ type: 'attacks', pred: (c, ev) => { const o = look(ev, ev.iid), d = attackedPlayer(ev); return !!o && t(c, ev, o) && !!d && Object.values(G.s.players).every((x) => x.lost || x.life <= G.s.players[d].life) && { it: { iid: ev.iid }, thatPlayer: d, defPlayer: d }; } }];
  }
  if (/^an opponent attacks a planeswalker you control with one or more creatures$/i.test(cond)) return [{ type: 'attacks', pred: (c, ev) => { const t = card(ev.target); return !!t && t.controller === c.controller && isType(t, 'Planeswalker') && isOpp(c.controller, ev.controller) && once(c, 'tg:' + key) && { thatPlayer: ev.controller }; } }];
  if ((m = cond.match(/^(~|you) (?:and|attack with ~ and) at least (one|two|three) other (.+?)s?(?: attack)?$/i)) && /attack/i.test(cond)) {
    const t = m[3].toLowerCase() === 'creature' ? () => true : subject('a ' + m[3].replace(/^Merfolk$/, 'Merfolk'));
    return t && [{ type: 'attacks', pred: (c, ev) => ev.iid === c.iid && ((G.s.combat || {}).attackers || []).filter((i) => i !== c.iid && t(c, ev, look({}, i))).length >= num(m[2]) }];
  }
  if ((m = cond.match(/^(two|three|four|five) or more creatures (you control|your opponents control)( with [a-z ]+)? attack$/i))) {
    const t = subject('a creature' + (m[3] || ''));
    return t && [{ type: 'youAttack', pred: (c, ev) => (/^you control/i.test(m[2]) ? ev.controller === c.controller : isOpp(c.controller, ev.controller)) && ((G.s.combat || {}).attackers || []).filter((i) => t(c, ev, look({}, i))).length >= num(m[1]) }];
  }
  if (/^you attack with your commander$/i.test(cond)) return [{ type: 'youAttack', pred: (c, ev) => ev.controller === c.controller && ((G.s.combat || {}).attackers || []).some((i) => (card(i) || {}).isCommander && card(i).owner === c.controller) }];
  if ((m = cond.match(/^you cast your (first|second|third|fourth) (instant|sorcery|creature|artifact|enchantment|noncreature|instant or sorcery) spell each turn$/i))) return [{ type: 'cast', pred: (c, ev) => {
    const is = (d) => { const tl = ((DB[d] || {}).faces || [{}])[0].typeLine || ''; return /^noncreature$/i.test(m[2]) ? !/Creature/.test(tl) : new RegExp(m[2].replace(' or ', '|'), 'i').test(tl); };
    if (ev.controller !== c.controller || !is(ev.def)) return false;
    const k = 'nth:' + m[2].toLowerCase(), rec = c[k] && c[k].turn === G.s.turn ? c[k] : { turn: G.s.turn, n: 0 };
    c[k] = { turn: G.s.turn, n: rec.n + 1 };
    return c[k].n === { first: 1, second: 2, third: 3, fourth: 4 }[m[1].toLowerCase()] && { it: { iid: ev.iid } };
  } }];
  if (/^you cast an instant or sorcery spell that has the same name as a card in your graveyard$/i.test(cond)) return [{ type: 'cast', pred: (c, ev) => ev.controller === c.controller && /Instant|Sorcery/.test((DB[ev.def] || {}).typeLine || '') && G.s.players[c.controller].zones.graveyard.some((i) => i !== ev.iid && card(i) && DB[card(i).def].name === DB[ev.def].name) }];
  if (/^an opponent casts or copies an instant or sorcery spell$/i.test(cond)) { const is = (d) => /Instant|Sorcery/.test((DB[d] || {}).typeLine || ''); return [{ type: 'cast', pred: (c, ev) => isOpp(c.controller, ev.controller) && is(ev.def) && { thatPlayer: ev.controller } }, { type: 'copySpell', pred: (c, ev) => isOpp(c.controller, ev.controller) && { thatPlayer: ev.controller } }]; }
  if (/^you cycle another card for the first time each turn$/i.test(cond)) return [{ type: 'cycle', pred: (c, ev) => ev.pid === c.controller && ev.iid !== c.iid && c.cycTurn !== G.s.turn && !!(c.cycTurn = G.s.turn) }];
  if (/^you cycle (?:~|this card) or cycle another card while (?:~|this enchantment|this artifact|this creature) is on the battlefield$/i.test(cond)) return [{ type: 'cycle', own: true, pred: (c, ev) => (ev.iid === c.iid || (ev.pid === c.controller && (card(c.iid) || {}).zone === 'battlefield')) && { it: null } }];
  if (/^one or more players discard one or more cards$/i.test(cond)) return [{ type: 'discard', pred: (c) => once(c, 'tg:' + key) }];
  if ((m = cond.match(/^a spell or ability an opponent controls causes you to discard (~|a card)$/i))) return [{ type: 'discard', ...(m[1] === '~' ? { own: true } : {}), pred: (c, ev) => ev.pid === c.controller && (m[1] !== '~' || ev.iid === c.iid) && isOpp(c.controller, ev.by) && { thatPlayer: ev.by, it: { iid: ev.iid } } }];
  if ((m = cond.match(/^a spell or ability an opponent controls causes (a land|a permanent|a creature) to be put into your graveyard from the battlefield$/i))) { const t = subject(m[1]); return [{ type: 'leaves', pred: (c, ev) => { const o = look(ev, ev.iid); return ev.to === 'graveyard' && ev.owner === c.controller && isOpp(c.controller, ev.by) && !!o && t(c, ev, o) && { it: { iid: ev.iid } }; } }]; }
  if (/^an aura you control becomes attached to a nonland permanent an opponent controls with mana value less than or equal to that aura's mana value$/i.test(cond)) return [{ type: 'attached', pred: (c, ev) => { const a = card(ev.iid), t = card(ev.to); return !!a && !!t && a.controller === c.controller && /\bAura\b/.test(typeLine(a)) && !/\bLand\b/.test(typeLine(t)) && isOpp(c.controller, t.controller) && (DB[t.def].cmc || 0) <= (DB[a.def].cmc || 0) && { it: { iid: t.iid } }; } }];
  if (/^you untap one or more permanents during your untap step$/i.test(cond)) return [{ type: 'untapped', pred: (c, ev) => ev.untapStep && ev.pid === c.controller && ev.ids.length > 0 && { amount: ev.ids.length, x: ev.ids.length } }];
  // players doing things
  if ((m = cond.match(/^(you|an opponent|a player) (gains?|loses?) life(?: for the first time (?:each turn|during each of (?:your|their) turns))?$/i))) {
    const who = player(m[1]), first = /first time/i.test(cond), gain = /^gain/i.test(m[2]);
    out.push({ type: gain ? 'lifeGained' : 'lifeLost', pred: (c, ev) => {
      if (!who(c, ev.pid)) return false;
      if (first && (G.s.ts[ev.pid][gain ? 'lifeGained' : 'lifeLost'] || 0) > ev.amount) return false;
      return { amount: ev.amount, x: ev.amount, thatPlayer: ev.pid };
    } });
    return out;
  }
  if (/^day becomes night or night becomes day$/i.test(cond)) return [{ type: 'dayNight', pred: () => true }];
  if ((m = cond.match(/^(?:an opponent|a player|a spell or ability causes a player to) shuffles? their library$/i))) return [{ type: 'shuffled', pred: (c, ev) => (!/^an opponent/i.test(cond) || isOpp(c.controller, ev.pid)) && { thatPlayer: ev.pid } }];
  if (/^you roll (?:a die|one or more dice)$/i.test(cond)) return [{ type: 'dieRolled', pred: (c, ev) => ev.pid === c.controller && { amount: ev.result, x: ev.result } }];
  if (/^you roll a 1 or 2$/i.test(cond)) return [{ type: 'dieRolled', pred: (c, ev) => ev.pid === c.controller && ev.result <= 2 && { amount: ev.result, x: ev.result } }];
  if (/^you pay life$/i.test(cond)) return [{ type: 'paidLife', pred: (c, ev) => ev.pid === c.controller && ev.amount > 0 && { amount: ev.amount, x: ev.amount } }];
  if (/^you activate an exhaust ability$/i.test(cond)) return [{ type: 'activated', pred: (c, ev) => ev.controller === c.controller && !!ev.exhaust && { it: { iid: ev.iid } } }];
  if ((m = cond.match(/^(you|a player|an opponent) activates? (an ability|an ability of an artifact or creature|a loyalty ability|an ability of an? ([A-Z][a-z]+) planeswalker)(?: that isn't a mana ability)?$/i))) {
    const who = player(m[1]);
    const loyal = /loyalty/i.test(m[2]), sub = m[3];
    return [{ type: loyal ? 'loyaltyActivated' : 'activated', pred: (c, ev) => { const t = card(ev.iid); return who(c, ev.controller) && (!/artifact or creature/i.test(m[2]) || (!!t && (isType(t, 'Artifact') || isCreature(t)))) && (!sub || (!!t && hasSubtype(t, sub))) && { thatPlayer: ev.controller, it: { iid: ev.iid } }; } }];
  }
  if ((m = cond.match(/^you play (a card|an? ([A-Z][a-z]+))$/))) {
    out.push({ type: 'landfall', pred: (c, ev) => { const t = card(ev.iid); return ev.controller === c.controller && !!t && !!G.s.lastLandPlay && G.s.lastLandPlay.iid === ev.iid && ev.from === G.s.lastLandPlay.from && (!m[2] || hasSubtype(t, m[2])); } });
    if (/card/.test(m[1])) out.push({ type: 'cast', pred: (c, ev) => ev.controller === c.controller });
    return out;
  }
  if ((m = cond.match(/^you cast (your commander|a (white|blue|black|red|green) spell|a spell that's both (white|blue|black|red|green) and (white|blue|black|red|green))$/i))) {
    return [{ type: 'cast', pred: (c, ev) => { if (ev.controller !== c.controller) return false; const t = card(ev.iid), cs = (DB[ev.def] || {}).colors || []; return /commander/i.test(m[1]) ? !!t && !!t.isCommander && t.owner === c.controller : m[2] ? cs.includes(COLOR[m[2].toLowerCase()]) : cs.includes(COLOR[m[3].toLowerCase()]) && cs.includes(COLOR[m[4].toLowerCase()]); } }];
  }
  if ((m = cond.match(/^you (?:cast or )?cycle (?:this card|~)$/i))) return [{ type: 'cycle', pred: (c, ev) => ev.iid === c.iid, own: true }, ...(/cast/i.test(cond) ? [{ type: 'castSelf', self: true }] : [])];
  if (/^you discard (?:this card|~)$/i.test(cond)) return [{ type: 'discard', pred: (c, ev) => ev.iid === c.iid, own: true }];
  if ((m = cond.match(/^you sacrifice (?:an? )(.+)$/i))) { const t = subject('a ' + m[1]); return t && [{ type: 'sacrificed', pred: (c, ev) => { const o = look(ev, ev.iid); return ev.controller === c.controller && !!o && t(c, ev, o) && { it: { iid: ev.iid } }; } }]; }
  if ((m = cond.match(/^you attack with exactly (two|three|four|\d+) creatures$/i))) return [{ type: 'youAttack', pred: (c, ev) => ev.controller === c.controller && ((G.s.combat || {}).attackers || []).length === num(m[1]) }];
  if ((m = cond.match(/^a player attacks enchanted player with one or more creatures$/i))) return [{ type: 'attacks', pred: (c, ev) => attackedPlayer(ev) === (c.enchantedPlayer || c.attachedTo) && once(c, 'tg:' + key) && { thatPlayer: ev.controller } }];
  if ((m = cond.match(/^you put (?:a|one or more) ([+-]\d+\/[+-]\d+|[a-z]+) counters? on (.+)$/i))) { const t = subject(m[2]); return t && [{ type: 'counterPut', pred: (c, ev) => { const o = look(ev, ev.iid); return ev.kind === m[1] && (ev.by || (o && o.controller)) === c.controller && !!o && t(c, ev, o) && { it: { iid: ev.iid }, amount: ev.n, x: ev.n }; } }]; }
  // ---- the rarer ones
  // "a creature dealt damage by ~ this turn dies"
  if ((m = cond.match(/^(.+?) dealt damage (?:by (~|equipped creature|enchanted creature) this turn|this turn by (~|equipped creature|enchanted creature|an? .+?)(?: you controlled)?) dies$/i))) {
    const by = (m[2] || m[3]).toLowerCase(), t = subject(m[1]);
    const other = m[3] && !/^(?:~|equipped|enchanted)/i.test(m[3]) ? subject(m[3]) : null;
    if (!t || (m[3] && !/^(?:~|equipped|enchanted)/i.test(m[3]) && !other)) return null;
    return [{ type: 'dies', pred: (c, ev) => {
      const o = look(ev, ev.iid), ds = ev.dmgBy || [];
      const hit = other ? ds.some((i) => { const x = look({}, i); return !!x && x.controller === c.controller && other(c, ev, x); }) : ds.includes(by === '~' ? c.iid : c.attachedTo);
      return hit && !!o && t(c, ev, o) && { it: { iid: ev.iid }, thatPlayer: ev.owner };
    } }];
  }
  if ((m = cond.match(/^combat damage is dealt to you or a planeswalker you control$/i))) return [{ type: 'dealsDamage', pred: (c, ev) => { const x = ev.other && card(ev.other); return !!ev.combat && (ev.player === c.controller || (!!x && x.controller === c.controller && isType(x, 'Planeswalker'))) && once(c, 'tg:' + key) && { ...dmg(ev), it: { iid: ev.iid } }; } }];
  // tapping lands for mana
  if ((m = cond.match(/^(you|a player|an opponent) taps? (.+?) for mana$/i)) || (m = cond.match(/^()(.+?) is tapped for mana$/i))) {
    const t = subject(m[2]), who = m[1] ? player(m[1]) : null;
    return t && [{ type: 'manaTapped', pred: (c, ev) => { const o = look(ev, ev.iid); return !!o && (!who || who(c, ev.pid)) && t(c, ev, o) && { it: { iid: ev.iid }, thatPlayer: ev.pid }; } }];
  }
  // cards changing zones
  if ((m = cond.match(/^~ is put into (?:your|a) graveyard from your library$/i))) return [{ type: 'toGraveyard', gy: true, pred: (c, ev) => ev.iid === c.iid && ev.from === 'library' && { it: { iid: c.iid } } }];
  if ((m = cond.match(/^(an?|one or more) (.+? )?cards? leaves? (your|an opponent's|a) graveyard$/i))) {
    const t = m[2] ? subject('a ' + m[2].trim()) : () => true;
    return t && [{ type: 'leftGraveyard', pred: (c, ev) => {
      if (/^your$/i.test(m[3]) ? ev.owner !== c.controller : /opponent/i.test(m[3]) && !isOpp(c.controller, ev.owner)) return false;
      const hits = (ev.defs || [ev.def]).filter((d) => t(c, ev, look({ iid: 0, def: d }, 0)));
      return hits.length > 0 && (many ? {} : hits.map(() => ({ thatPlayer: ev.owner })));
    } }];
  }
  if ((m = cond.match(/^(an?|one or more) cards? (?:is|are) put into exile(?: from (your graveyard|your library|the battlefield))?$/i))) return [{ type: 'exiledBatch', pred: (c, ev) => {
    const hits = (ev.items || []).filter((x) => !m[2] || (/graveyard/i.test(m[2]) ? x.from === 'graveyard' && x.owner === c.controller : /library/i.test(m[2]) ? x.from === 'library' && x.owner === c.controller : x.from === 'battlefield'));
    return hits.length > 0 && (many ? { amount: hits.length, x: hits.length } : hits.map((x) => ({ it: { iid: x.iid } })));
  } }];
  if ((m = cond.match(/^one or more noncreature permanents are returned to hand$/i))) return [{ type: 'leaves', pred: (c, ev) => { const o = look(ev, ev.iid); return ev.to === 'hand' && !!o && !/Creature/.test(o.tl) && once(c, 'tg:' + key); } }];
  // casting
  if ((m = cond.match(/^you cast (a|an)( creature| instant| sorcery| artifact| enchantment)? spell$/i))) return [{ type: 'cast', pred: (c, ev) => ev.controller === c.controller && ev.iid !== c.iid && (!m[2] || new RegExp(m[2].trim(), 'i').test(((DB[ev.def] || {}).faces || [{}])[(card(ev.iid) || {}).castFace || 0].typeLine || '')) }];
  if ((m = cond.match(/^(you|a player|an opponent) kicks? a spell$/i))) { const who = player(m[1]); return [{ type: 'cast', pred: (c, ev) => { const t = card(ev.iid); return who(c, ev.controller) && !!t && !!t.kicked && { thatPlayer: ev.controller }; } }]; }
  if ((m = cond.match(/^a player casts a spell$/i))) return [{ type: 'cast', pred: (c, ev) => ({ thatPlayer: ev.controller, it: { iid: ev.iid } }) }];
  if (/^the first noncreature spell of a turn is cast$/i.test(cond)) return [{ type: 'cast', pred: (c, ev) => { if (/Creature/.test((DB[ev.def] || {}).typeLine || '') || (G.s.firstNC && G.s.firstNC.turn === G.s.turn && G.s.firstNC.iid !== ev.iid)) return false; G.s.firstNC = { turn: G.s.turn, iid: ev.iid }; return { thatPlayer: ev.controller, it: { iid: ev.iid } }; } }];
  if (/^a spell you've cast is countered$/i.test(cond)) return [{ type: 'spellCountered', pred: (c, ev) => ev.owner === c.controller }];
  // keyword actions
  const ACT = { 'you face a dilemma': 'dilemma', 'you forage': 'foraged', 'you collect evidence': 'evidence', 'you discover': 'discovered', 'you clash': 'clashed', 'you create one or more tokens for the first time each turn': 'tokensCreated', 'you create one or more tokens': 'tokensCreated' };
  const act = ACT[cond.toLowerCase()];
  if (act) return [{ type: act, pred: (c, ev) => ev.pid === c.controller && (!/first time/.test(cond) || (c['first:' + act] !== G.s.turn && !!(c['first:' + act] = G.s.turn))) && { x: ev.n, amount: ev.n } }];
  if (/^you clash and win$/i.test(cond)) return [{ type: 'clashed', pred: (c, ev) => ev.pid === c.controller && !!ev.won }];
  if (/^you roll your third die each turn$/i.test(cond)) return [{ type: 'dieRolled', pred: (c, ev) => { if (ev.pid !== c.controller) return false; const k = c.dieN && c.dieN.turn === G.s.turn ? c.dieN.n + 1 : 1; c.dieN = { turn: G.s.turn, n: k }; return k === 3; } }];
  // "Whenever this Vehicle becomes crewed [for the first time each turn]", "… becomes saddled …"
  if ((m = cond.match(/^~ becomes (crewed|saddled)( for the first time each turn)?$/i))) return [{ type: 'crewed', pred: (c, ev) => ev.iid === c.iid && !!ev.saddle === /saddled/i.test(m[1]) && (!m[2] || (card(c.iid) || {}).crewSaidTurn !== G.s.turn) && (!m[2] || !!((card(c.iid) || {}).crewSaidTurn = G.s.turn)) && { it: { iid: c.iid } } }];
  if (/^~ becomes attached to a creature$/i.test(cond)) return [{ type: 'attached', pred: (c, ev) => ev.iid === c.iid && isCreature(card(ev.to)) && { it: { iid: ev.to } } }];
  if (/^~ becomes plotted$/i.test(cond)) return [{ type: 'plotted', own: true, pred: (c, ev) => ev.iid === c.iid }];
  if (/^~ becomes tapped while it has a -1\/-1 counter on it$/i.test(cond)) return [{ type: 'tapped', pred: (c, ev) => ev.iid === c.iid && ((card(c.iid) || {}).counters || {})['-1/-1'] > 0 }];
  if (/^~ becomes tapped to pay a teamwork cost$/i.test(cond)) return [{ type: 'teamworked', pred: (c, ev) => (ev.iids || []).includes(c.iid) }];
  if (/^~ becomes untapped during your untap step$/i.test(cond)) return [{ type: 'untapped', pred: (c, ev) => ev.untapStep && ev.pid === c.controller && ev.ids.includes(c.iid) }];
  if (/^~ becomes the target of an ability that targets only it$/i.test(cond)) return [{ type: 'becomesTarget', pred: (c, ev) => ev.iid === c.iid && !ev.bySpell && !!G.s.lastAbility && (ev.tlog || []).length < 2 }]; // Agrus Kos
  if ((m = cond.match(/^~ (saddles a mount or crews a vehicle|crews a vehicle)( during your main phase)?$/i))) return [{ type: 'crewed', pred: (c, ev) => (ev.by || []).includes(c.iid) && (/saddle/i.test(m[1]) || !ev.saddle) && (!m[2] || (G.s.active === c.controller && /main/i.test(G.s.step || ''))) && { it: { iid: ev.iid } } }];
  if ((m = cond.match(/^an aura (you control )?becomes attached to (~|a creature you control)$/i))) return [{ type: 'attached', pred: (c, ev) => { const a = card(ev.iid), t = card(ev.to); return !!a && !!t && /\bAura\b/.test(typeLine(a)) && (!m[1] || a.controller === c.controller) && (m[2] === '~' ? t.iid === c.iid : isCreature(t) && t.controller === c.controller) && { it: { iid: t.iid } }; } }];
  if ((m = cond.match(/^you activate an ability of (an? .+)$/i))) { const t = subject(m[1]); return t && [{ type: 'activated', pred: (c, ev) => { const o = look(ev, ev.iid); return ev.controller === c.controller && !!o && t(c, ev, o) && { it: { iid: ev.iid } }; } }]; }
  if ((m = cond.match(/^you activate (?:an?|~'s) (boast|outlast) ability$/i))) return [{ type: 'activated', pred: (c, ev) => ev.controller === c.controller && (!/~/.test(cond) || ev.iid === c.iid) && String(ev.label || '').toLowerCase() === m[1].toLowerCase() }];
  if ((m = cond.match(/^one or more loyalty counters are put on planeswalkers you control$/i))) return [{ type: 'counterPut', pred: (c, ev) => ev.kind === 'loyalty' && ev.controller === c.controller && { amount: ev.n, x: ev.n } }];
  if ((m = cond.match(/^one or more counters are put on (.+)$/i))) { const t = subject(m[1]); return t && [{ type: 'counterPut', pred: (c, ev) => { const o = look(ev, ev.iid); return !!o && t(c, ev, o) && { it: { iid: ev.iid }, amount: ev.n }; } }]; }
  // blocking with a condition on the other creature: "that creature" is the other one
  if ((m = cond.match(/^(~|enchanted creature|equipped creature) blocks or becomes blocked by (.+)$/i))) {
    const me = subject(m[1]), t = subject(m[2].replace(/^one or more (.+)s$/i, 'a $1'));
    if (!me || !t) return null;
    const other = (c, ev, i) => { const o = look(ev, i); return !!o && t(c, ev, o) && { it: { iid: i }, thatPlayer: o.controller }; };
    return [{ type: 'blocks', pred: (c, ev) => { const o = look(ev, ev.iid); return !!o && me(c, ev, o) && other(c, ev, ev.attacker); } },
      { type: 'blocked', pred: (c, ev) => { const o = look(ev, ev.iid); return !!o && me(c, ev, o) && (ev.blockers || []).map((i) => other(c, ev, i)).filter(Boolean); } }];
  }
  if ((m = cond.match(/^(.+?) blocks (a (?!creature$).+)$/i))) { const me = subject(m[1]), t = subject(m[2]); return me && t && [{ type: 'blocks', pred: (c, ev) => { const o = look(ev, ev.iid), a = look(ev, ev.attacker); return !!o && !!a && me(c, ev, o) && t(c, ev, a) && { it: { iid: ev.iid } }; } }]; }
  return null;
}
// "When you have 30 or more life, …", "When you control a Dwarf, …": watched all the time, fires when it becomes true
export const STATE_COND = /^(?:you (?:have|control)|an opponent has|a player has|~'s (?:power|toughness) is|~ has (?!no |\w+ or more)|there are|a player other than ~'s owner controls it|you don't control)\b/i;
// phases other than your own
function phase(line) {
  let m;
  const of = (w) => (c, ev) => { const a = card(c.attachedTo); return !!a && a.controller === ev.active && { thatPlayer: ev.active, it: { iid: a.iid } }; };
  if ((m = line.match(/^At the beginning of the (upkeep|draw step|end step) of enchanted (?:creature|land|permanent|artifact|enchantment)'s controller, (.+)$/i))) return { type: { upkeep: 'upkeep', 'draw step': 'drawStep', 'end step': 'endStep' }[m[1].toLowerCase()], pred: of(), text: m[2] };
  if ((m = line.match(/^At the beginning of each upkeep, (.+)$/i))) return { type: 'upkeep', pred: (c, ev) => ({ thatPlayer: ev.active }), text: m[1] };
  if ((m = line.match(/^At the beginning of each player's (upkeep|draw step|end step), (.+)$/i))) return { type: { upkeep: 'upkeep', 'draw step': 'drawStep', 'end step': 'endStep' }[m[1].toLowerCase()], pred: (c, ev) => ({ thatPlayer: ev.active }), text: m[2] };
  if ((m = line.match(/^At the beginning of your (upkeep|end step) and (when|whenever) (.+)$/i))) return { type: m[1].toLowerCase() === 'upkeep' ? 'upkeep' : 'endStep', pred: (c, ev) => ev.active === c.controller, also: `${m[2][0].toUpperCase()}${m[2].slice(1)} ${m[3]}` };
  return null;
}

// one printed line -> trigger records ({ event: 'p:<type>', pred, text, … }) or [] when it can't be read
export function grammarTriggers(line, finish) {
  line = line.replace(/^[A-Z~][A-Za-z0-9',.!?&\-:/ ~]{1,40} — (?=When|At|Whenever)/, '');
  const ph = phase(line);
  if (ph) {
    if (!ph.also) return [finish('p:' + ph.type, ph.text, { byParts: true, pred: ph.pred })];
    const more = grammarTriggers(ph.also, finish);
    const eff = ph.also.replace(/^[^,]+, /, '');
    return more.length ? [finish('p:' + ph.type, eff, { byParts: true, pred: ph.pred }), ...more] : [];
  }
  const m = line.match(/^(When|Whenever) (.+)$/);
  if (!m) return [];
  const body = m[2];
  // the first comma that leaves a readable condition before it
  for (let i = body.indexOf(', '); i > 0; i = body.indexOf(', ', i + 1)) {
    const cond = body.slice(0, i).replace(/ while (?:~|this card) is in your graveyard$/i, '');
    const eff = body.slice(i + 2).replace(/that source's controller|that spell or ability's controller|that spell's controller/gi, 'that player');
    // "A and when/whenever B, …": both conditions share the effect
    const parts = cond.split(/ and (?=whenever |when )/i).map((x) => x.replace(/^(?:whenever|when) /i, ''));
    const recs = [];
    let ok = true;
    for (const p of parts) {
      let r = clause(p, line);
      if (!r) {
        // "[subject] enters or becomes the target of …": the same subject with two verbs
        const v = p.match(/^(~(?: or [^ ]+ [^ ]+)?|(?:enchanted|equipped) [a-z]+|(?:a|an|another) .+?) (enters|attacks|blocks|dies|becomes [a-z ]+?|is turned face up|is dealt damage) or ((?:enters|attacks|blocks|dies|becomes|is|leaves) ?.*)$/i);
        if (v) { const a = clause(`${v[1]} ${v[2]}`, line), b = clause(`${v[1]} ${v[3]}`, line); if (a && b) r = [...a, ...b]; }
      }
      if (!r) {
        const v = p.match(/^(you .+?) or (you .+|(?:an|a) .+)$/i);
        if (v) { const a = clause(v[1], line), b = clause(v[2], line); if (a && b) r = [...a, ...b]; }
      }
      // "~ enters or another nontoken Human you control dies": two whole conditions
      for (let k = p.indexOf(' or '); !r && k > 0; k = p.indexOf(' or ', k + 1)) { const a = clause(p.slice(0, k), line), b = clause(p.slice(k + 4), line); if (a && b) r = [...a, ...b]; }
      if (!r) { ok = false; break; }
      recs.push(...r);
    }
    if (!ok && i === body.indexOf(', ') && STATE_COND.test(cond) && (m[1] === 'When' || /^there are /.test(cond))) return [finish('stateCond', eff, { self: true, byParts: true, cond })];
    if (!ok) continue;
    return recs.map((r) => (r.self ? finish(r.type, eff, { self: true }) : finish('p:' + r.type, eff, { byParts: true, pred: r.pred, ...(r.own || r.selfGone ? { selfGone: true } : {}), ...(r.gy ? { fromGy: true } : {}), ...(/^(?:dies|leaves|sacrificed|toGraveyard)$/.test(r.type) ? { selfGone: true } : {}) })));
  }
  return [];
}
