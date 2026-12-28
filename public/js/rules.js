// Rules helpers: card faces, types, keywords, power/toughness, mana, evasion, combat damage.
import { DB } from './data.js';
import { G, readCache, cacheTwin, queueEvent, nextStamp, ringLevel, addCounters as addCountersFn } from './state.js';
import { staticMods, setTextFn, countPhrase, playerFlag } from './statics.js';
import { seats, opponents, isPlayer, condHook } from './state.js';
import { covers, readTypeLine, BASICS, sing } from './typefx.js';
import { hostCondOk, hostCount, hostLock, wornBanned } from './worn.js';
import { grantedLines, cardLines, anyCardGiver, anyGiver, sharedKws, depth as grantDepth } from './grants.js';
import { damageInstead, damageTaker, damagePid } from './replace.js';
import { rules as standing, manaBanned, costBan, keywordBan, noPreventing, treasureKept } from './bans.js';

export const COLORS = ['W', 'U', 'B', 'R', 'G', 'C'];
const COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

export function def(inst) {
  return DB[inst.def];
}
export function face(inst) {
  const d = DB[inst.def];
  if (d.fieldFace && !inst.face && inst.zone === 'battlefield') return d.fieldFace; // Grist is only a creature elsewhere
  return d.faces[inst.face || 0] || d.faces[0];
}
// ============================================================ layers 4–7b: timestamped continuous effects
// Board-wide ones come from the permanents on the battlefield (their timestamp is when they entered);
// ones on a single permanent live in inst.layerFx: [{ ts, until, types, colors, loseAll, base, grants, mana }].
const LAYER_RE = [
  ['humility', /All creatures lose all abilities and have base power and toughness (\d+)\/(\d+)/i],
  ['dressDown', /(?:^|\n)Creatures lose all abilities\./],
  ['opal', /Each other non-Aura enchantment is a creature in addition to its other types and has base power and base toughness each equal to its mana value/i],
  ['march', /Each noncreature artifact (loses all abilities and becomes|is) an artifact creature with power and toughness each equal to its mana value/i], // March of the Machines, Titania's Song
  ['bloodMoon', /(?:^|\n)Nonbasic lands are Mountains\./],
  ['lattice', /All permanents are artifacts in addition to their other types/i],
  ['latticeColor', /spells, and permanents are colorless/i],
  ['painter', /spells, and permanents are the chosen color in addition to their other colors/i],
  ['shifting', /All nonland permanents are the chosen color/i],
  ['frost', /(?:^|\n)As long as enchanted creature is (white|blue|black|red|green), it loses all abilities\./], // Ray of Frost
  ['jailer', /(?:^|\n)Cards in graveyards lose all abilities\./],
  // Kudo, King Among Bears: "Other creatures have base power and toughness 2/2 and are Bears in addition to their other types."
  ['baseAll', /(?:^|\n)(Other creatures you control|Creatures you control|Other creatures|All other creatures|Creatures your opponents control|All creatures|Creatures|Non-[A-Z][a-z]+ creatures) have base power and toughness (\d+)\/(\d+)(?: and are (?:an? )?([A-Z][a-z]+?)s? in addition to their other (?:creature )?types)?\./],
];
// whose creatures a board-wide "baseAll" effect covers
function baseAllCovers(g, inst) {
  const who = g.m[1].toLowerCase();
  if (/other/.test(who) && g.src.iid === inst.iid) return false;
  const non = g.m[1].match(/^Non-([A-Z][a-z]+)/); // Harmonious Archon: "Non-Archon creatures"
  if (non && new RegExp('\\b' + non[1] + '\\b').test(typeLine(inst).split('—')[1] || '')) return false;
  if (/you control/.test(who)) return g.src.controller === inst.controller;
  if (/your opponents control/.test(who)) return g.src.controller !== inst.controller;
  return true;
}
function layerFlags(def) {
  const d = DB[def];
  if (!d) return null;
  if (d._lf === undefined) {
    const txt = d.faces.map((f) => f.oracle || '').join('\n');
    const out = [];
    for (const [k, re] of LAYER_RE) {
      const m = txt.match(re);
      if (m) out.push([k, m]);
    }
    for (const [i, f] of d.faces.entries()) if (/\b(?:is|are|isn't|aren't|have base|has base|loses? all)\b|, (?:it|he|she)'s an? /.test(f.oracle || '')) for (const l of f.oracle.split(f.name).join('~').split(String(f.name || '\u0000').split(',')[0]).join('~').split('\n')) {
      if (LAYER_RE.some(([k, re]) => k !== 'baseAll' && re.test(l)) || (/ have base power/.test(l) && LAYER_RE.find(([k]) => k === 'baseAll')[1].test(l) && !/, have |lose/.test(l)) || /^(?:~|This creature) is the chosen type in addition|every creature type\. The same|with an everything counter/.test(l)) continue; // read above, or further down
      const solved = /^Solved — /.test(l), r = readTypeLine(l.replace(/^Solved — /, ''));
      if (r) out.push(['are', null, solved ? { ...r, solved: true } : r, i]);
    }
    d._lf = out.length ? out : null;
  }
  return d._lf;
}
// Short-lived cache: valid for the same game, the same board version and the same synchronous run of code
// (cleared on the next microtask), so a big board (Scute Swarm making 100+ copies) doesn't rescan every permanent
// for every type check.
let glfCache = null;
export function globalLayerFx() {
  if (!G.s) return [];
  if (readCache.on && readCache.layerFx) return readCache.layerFx;
  if (glfCache && glfCache.s === G.s && glfCache.v === (G.s.bfv || 0)) return glfCache.out;
  const out = computeGlobalLayerFx();
  glfCache = { s: G.s, v: G.s.bfv || 0, out };
  queueMicrotask(() => { glfCache = null; });
  if (readCache.on) readCache.layerFx = out;
  return out;
}
function computeGlobalLayerFx() {
  const out = [];
  for (const pid of seats())
    for (const iid of G.s.players[pid].zones.battlefield) {
      const x = G.s.cards[iid];
      if (!x || x.phasedOut || x.faceDown) continue;
      const f = layerFlags(x.def);
      if (f) for (const [k, m, r, face] of f) if ((!r || face === (x.face || 0) || (x.unlocked && x.unlocked[face])) && !(r && r.solved && !x.solved)) out.push({ k, m, r, src: x, ts: x.ts || 0 });
    }
  // Blood Moon turns Urborg into a Mountain with no other abilities, so its own sentence stops counting
  const moon = out.find((g) => g.k === 'bloodMoon' || (g.k === 'are' && g.r.landSet && /^nonbasic lands$/i.test(g.r.subj)));
  if (moon) for (let i = out.length - 1; i >= 0; i--) if (out[i].k === 'are' && out[i] !== moon && /\bLand\b/.test(printedTypes(out[i].src)) && !/\bBasic\b/.test(printedTypes(out[i].src))) out.splice(i, 1);
  // "As long as …" / "During your turn, …": looked at once per pass (what's asked meanwhile sees the effects without a condition)
  if (out.some((g) => g.r && g.r.cond)) {
    const old = glfCache;
    glfCache = { s: G.s, v: G.s.bfv || 0, out: out.filter((g) => !(g.r && g.r.cond)) };
    const was = readCache.on; readCache.on = false;
    try { for (let i = out.length - 1; i >= 0; i--) { const g = out[i]; if (g.r && g.r.cond && !(condHook() && condHook()(g.r.cond.toLowerCase(), { me: g.src.controller, src: g.src, did: [], unknown: [] }) === true)) out.splice(i, 1); } } finally { glfCache = old; readCache.on = was; }
  }
  if (readCache.on) readCache.layerFx = out;
  return out;
}
const printedTypes = (inst) => (face(inst).typeLine || DB[inst.def].typeLine || '').split(' // ')[0];
const BASIC_COLOR = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
// apply one type change to a type line ("Legendary Creature — Elf Druid")
function applyTypes(t, ty) {
  let [main, sub = ''] = t.split(' — ');
  main = main.trim();
  sub = sub.trim();
  if (ty.set) {
    // "is a blue Frog creature" / "is a colorless Forest land": loses its other card types and creature types (keeps supertypes)
    const sup = (main.match(/\b(?:Legendary|Basic|Snow|World)\b/g) || []).filter((x) => !ty.dropSuper);
    main = [...sup, ty.set].join(' ').trim();
    sub = ty.sub || '';
  } else {
    if (ty.add && !new RegExp('\\b' + ty.add + '\\b').test(main)) main = (main.replace(/\bCreature\b/, '').trim() + ' ' + ty.add + (/\bCreature\b/.test(main) && ty.add !== 'Creature' ? ' Creature' : '')).replace(/\s+/g, ' ').trim();
    for (const a of ty.adds || []) if (!new RegExp('\\b' + a + '\\b').test(main)) main = a === 'Creature' ? `${main} Creature` : /\bCreature\b/.test(main) ? main.replace(/\bCreature\b/, `${a} Creature`) : `${main} ${a}`;
    if (ty.subSet !== undefined) sub = ty.subSet;
    if (ty.remove) main = main.replace(new RegExp('\\b' + ty.remove + '\\b'), '').replace(/\s+/g, ' ').trim(); // Weeping Angel: "isn't a creature until end of turn"
    if (ty.legendary && !/\bLegendary\b/.test(main)) main = 'Legendary ' + main;
    if (ty.noSnow) main = main.replace(/\bSnow\b/, '').replace(/\s+/g, ' ').trim(); // Melting
    if (ty.snow && !/\bSnow\b/.test(main)) main = 'Snow ' + main; // Thermal Flux
    if (ty.subAdd) for (const w of ty.subAdd.split(' ')) if (w && !new RegExp('\\b' + w + '\\b').test(sub)) sub = (sub + ' ' + w).trim();
  }
  return sub ? `${main} — ${sub}` : main;
}
// "X are Y" (typefx.js): what it does to this one's type line
function areTypes(g, inst, fx) {
  const r = g.r, when = (t) => covers(r, inst, t, g.src), put = (ty) => fx.push({ ts: g.ts, ty, when });
  const chosen = g.src.chosenType || g.src.chosenLandType;
  if (r.notCreature) put({ remove: 'Creature' });
  if (r.noSubs) put({ subSet: '' });
  if (r.chosen === 'set' && chosen) put({ subSet: chosen });
  if (r.chosen === 'second' && g.src.chosenType2) put({ subSet: g.src.chosenType2 }); // Illusionary Terrain
  if (r.subSet !== undefined) put({ subSet: r.subSet });
  if (r.snow) put({ snow: true });
  if (r.noSnow) put({ noSnow: true });
  // all in one step: after "becomes a creature" the sentence may no longer describe it ("noncreature artifacts …")
  if (r.add.length || r.subAdd.length || r.legendary || (r.chosen === 'add' && chosen)) put({ add: r.add[0], adds: r.add.slice(1), subAdd: [...r.subAdd, ...(r.chosen === 'add' && chosen ? [chosen] : [])].join(' '), legendary: r.legendary });
}
const areCovers = (g, inst, tl) => g.k === 'are' && covers(g.r, inst, tl, g.src);
function typeFxOf(inst, base) {
  const fx = [];
  // a crewed Vehicle or a Spacecraft stationed past its "It's an artifact creature at N+" is a creature: say so in its type line,
  // so "artifact creature", "creature card"-style checks that read the type line see it too
  if (inst.zone === 'battlefield' && !/Creature/.test(base.split('—')[0]) && !inst.animated) {
    const f = face(inst);
    const at = (f.oracle || '').match(/It's an artifact creature at (\d+)\+/i);
    if ((G.s && inst.crewedTurn === G.s.turn) || inst.stationCreature || (at && ((inst.counters || {}).charge || 0) >= +at[1] && f.power !== undefined && f.power !== null && f.power !== ''))
      fx.push({ ts: 0, ty: { add: 'Creature' } });
  }
  if (inst.animated && !/Creature/.test(base.split('—')[0])) fx.push({ ts: stampOf(inst.animated), ty: { add: 'Creature', subAdd: inst.animated.types && inst.animated.types !== 'Creature' ? inst.animated.types : '' } });
  if (inst.auraType && G.s && G.s.cards[inst.auraType.src] && G.s.cards[inst.auraType.src].attachedTo === inst.iid) fx.push({ ts: stampOf((inst.auraBuffs || {})[inst.auraType.src] || inst.auraType), ty: { subSet: inst.auraType.type } });
  if (inst.addTypes) {
    if (!inst.addTypesTs) inst.addTypesTs = nextStamp();
    const sup = /\bLegendary\b/.test(inst.addTypes);
    const rest = inst.addTypes.replace(/\bLegendary\b/, '').replace(/^—\s*/, '').trim();
    fx.push({ ts: inst.addTypesTs, ty: { legendary: sup, subAdd: rest } });
  }
  for (const e of inst.layerFx || []) if (e.types) fx.push({ ts: e.ts, ty: e.types });
  // Imposter Mech (a copy of a creature that is only a Vehicle artifact): crewing makes it a creature again
  if (inst.zone === 'battlefield' && G.s && inst.crewedTurn === G.s.turn && (inst.layerFx || []).some((e) => e.types && e.types.set)) fx.push({ ts: 1e15, ty: { add: 'Creature' }, when: (t) => /\bVehicle\b/.test(t) && !/\bCreature\b/.test(t.split('—')[0]) });
  if (inst.typeWhileCounter && ((inst.counters || {})[inst.typeWhileCounter.counter] || 0) > 0) fx.push({ ts: 0, ty: { subAdd: inst.typeWhileCounter.type } }); // Xolatoyac
  // Metallic Mimic, Adaptive Automaton, Roaming Throne: "~ is the chosen type in addition to its other types."
  if (inst.chosenType && /(?:^|\n)(?:[^\n]*?) is the chosen type in addition to its other types/i.test(DB[inst.def].faces[inst.face || 0].oracle || ''))
    fx.push({ ts: 0, ty: { subAdd: inst.chosenType } });
  // Ashes of the Fallen: "Each creature card in your graveyard has the chosen creature type in addition to its other types."
  if (inst.zone === 'graveyard' && G.s && G.s.players[inst.owner]) for (const i of G.s.players[inst.owner].zones.battlefield) { const x = G.s.cards[i]; if (x && x.chosenType && !x.phasedOut && DB[x.def].name === 'Ashes of the Fallen' && /\bCreature\b/.test(face(inst).typeLine || '')) fx.push({ ts: x.ts || 0, ty: { subAdd: x.chosenType } }); }
  if (inst.zone === 'battlefield')
    for (const g of globalLayerFx()) {
      if (g.k === 'opal' && g.src.iid !== inst.iid) fx.push({ ts: g.ts, ty: { add: 'Creature' }, when: (t) => /\bEnchantment\b/.test(t.split('—')[0]) && !/\bAura\b/.test(t) });
      else if (g.k === 'march') fx.push({ ts: g.ts, ty: { add: 'Creature' }, when: (t) => /\bArtifact\b/.test(t.split('—')[0]) && !/\bCreature\b/.test(t.split('—')[0]) });
      else if (g.k === 'bloodMoon') fx.push({ ts: g.ts, ty: { subSet: 'Mountain' }, when: (t) => /\bLand\b/.test(t.split('—')[0]) && !/\bBasic\b/.test(t.split('—')[0]) });
      else if (g.k === 'baseAll' && g.m[4] && baseAllCovers(g, inst)) fx.push({ ts: g.ts, ty: { subAdd: g.m[4] }, when: (t) => /\bCreature\b/.test(t.split('—')[0]) });
      else if (g.k === 'lattice') fx.push({ ts: g.ts, ty: { add: 'Artifact' } });
      else if (g.k === 'are') areTypes(g, inst, fx);
    }
  // "The same is true for creature spells you control and creature cards you own that aren't on the battlefield"
  if (inst.zone !== 'battlefield' && G.s && inst.zone) for (const g of globalLayerFx()) if (g.k === 'are' && g.r.elsewhere) areTypes(g, inst, fx);
  return fx.sort((a, b) => a.ts - b.ts);
}
// Ultima, Origin of Oblivion: "For as long as that land has a blight counter on it, it loses all land types and abilities and has "{T}: Add {C}.""
export const blighted = (inst) => !!(inst && inst.blightLand && ((inst.counters || {}).blight || 0) > 0);
// Minimus Containment: "Enchanted permanent is a Treasure artifact with "{T}, Sacrifice this artifact: Add one mana of any color," and it loses all other abilities."
export function treasured(inst) {
  if (!inst) return false;
  if (inst.becameTreasure) return true;
  // Kitesail Larcenist: a Treasure for as long as the Larcenist stays on the battlefield
  if (inst.larcenistBy && G.s) { const l = G.s.cards[inst.larcenistBy]; if (l && l.zone === 'battlefield') return true; }
  if (!inst.minimusBy || !G.s) return false;
  const a = G.s.cards[inst.minimusBy];
  return !!a && a.zone === 'battlefield' && a.attachedTo === inst.iid;
}
// who has "Lands you control and land cards in your library are basic" (kept until the board changes: typeLine is asked for all the time)
let pure = {};
function purified() {
  const s = G.s, k = `${s.turn}:${s.bfv || 0}:${seats().map((p) => s.players[p].zones.battlefield.length).join()}`;
  if (pure.s !== s || pure.k !== k) pure = { s, k, by: seats().filter((p) => s.players[p].zones.battlefield.some((i) => { const x = s.cards[i]; return x && !x.phasedOut && !x.faceDown && !x.lostAbilities && /(?:^|\n)Lands you control and land cards in your library are basic/.test((DB[x.def].faces[0] || {}).oracle || ''); })) };
  return pure.by;
}
export function typeLine(inst) {
  if (inst.faceDown) return inst.faceDownTypes || 'Creature'; // Doctor Who: "It's a 2/2 Cyberman artifact creature"
  if (treasured(inst)) return 'Artifact — Treasure'; // Vraska, Betrayal's Sting
  if (inst.becomeAs && inst.zone === 'battlefield') return inst.becomeAs.type; // The Irencrag → Everflame, Heroes' Legacy
  if (inst.bestowed && inst.zone === 'battlefield') return 'Enchantment — Aura'; // bestowed: an Aura, not a creature (702.103)
  let t = printedTypes(inst);
  if (inst.becameLand && inst.zone === 'battlefield') t = /^Legendary/.test(t) ? 'Legendary Land' : 'Land'; // Princess Yue as Moon
  if (blighted(inst)) t = t.split(' — ')[0];
  if (inst.notLegendary) t = t.replace(/^Legendary /, '');
  if ((inst.makeLegendary || (inst.ringBearer && inst.zone === 'battlefield')) && !/\bLegendary\b/.test(t)) t = 'Legendary ' + t; // Adagia: "except it's legendary"
  if ((inst.zone === 'battlefield' || inst.zone === 'library') && G.s && /\bLand\b/.test(t) && !/\bBasic\b/.test(t) && purified().includes(inst.zone === 'library' ? inst.owner : inst.controller)) t = 'Basic ' + t; // Rootpath Purifier
  // Layer 4, in timestamp order (each one sees the result of the ones before it: Opalescence after March of the Machines…)
  for (const f of typeFxOf(inst, t)) {
    if (f.when && !f.when(t)) continue;
    if (f.ty.legendary && !/^Legendary/.test(t)) t = 'Legendary ' + t;
    t = applyTypes(t, f.ty);
  }
  return t;
}
// Layer 5: colors, in timestamp order
function colorFx(inst) {
  const fx = [];
  for (const e of inst.layerFx || []) if (e.colors) fx.push({ ts: e.ts, c: e.colors });
  // Mycosynth Lattice: cards that aren't on the battlefield, spells and permanents are colorless (every zone)
  if (G.s) for (const g of globalLayerFx()) if (g.k === 'latticeColor') fx.push({ ts: g.ts, c: { set: [] } });
  if (inst.zone === 'battlefield')
    for (const g of globalLayerFx()) {
      if (g.k === 'latticeColor') continue;
      else if (g.k === 'painter' && g.src.chosenColor) fx.push({ ts: g.ts, c: { add: [g.src.chosenColor] } });
      else if (g.k === 'are' && g.r.colors && areCovers(g, inst, typeLine(inst))) fx.push({ ts: g.ts, c: { set: g.r.colors } });
      else if (g.k === 'shifting' && g.src.chosenColor && !isLand(inst)) fx.push({ ts: g.ts, c: { set: [g.src.chosenColor] } });
    }
  return fx.sort((a, b) => a.ts - b.ts);
}
// Immovable Rod: held for as long as the Rod stays tapped
export const held = (inst) => !!(inst && inst.heldBy && inst.zone === 'battlefield' && G.s && inst.heldBy.some((i) => { const x = G.s.cards[i]; return x && x.zone === 'battlefield' && x.tapped; }));
// Layer 6: when (if at all) it lost all its abilities — its own effects, Auras, Humility / Dress Down, Blood Moon
export function lostAbilitiesAt(inst) {
  if (!inst) return 0;
  let lt = inst.lostAbilities ? inst.lostAt || 1 : 0;
  if (held(inst)) lt = Math.max(lt, 1); // Immovable Rod
  if (blighted(inst)) lt = Math.max(lt, 1); // Ultima's blight counter
  for (const e of inst.layerFx || []) if (e.loseAll) lt = Math.max(lt, e.ts);
  if (inst.zone === 'battlefield' && G.s) {
    const fx = globalLayerFx();
    if (fx.length) {
      const creature = fx.some((g) => g.k === 'humility' || g.k === 'dressDown') && isCreature(inst);
      for (const g of fx) {
        if ((g.k === 'humility' || g.k === 'dressDown') && creature) lt = Math.max(lt, g.ts || 1);
        if (g.k === 'are' && (!g.r.chosen || g.src.chosenType) && (g.r.loseAll || g.r.landSet) && !(g.r.landSet && g.r.subAdd.length) && areCovers(g, inst, g.r.landSet ? printedTypes(inst) : typeLine(inst))) lt = Math.max(lt, g.ts || 1);
        if (g.k === 'frost' && g.src.attachedTo === inst.iid && colorsOf(inst).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[g.m[1]])) lt = Math.max(lt, g.ts || 1);
        if (g.k === 'march' && /loses/i.test(g.m[1]) && /\bArtifact\b/.test(printedTypes(inst).split('—')[0]) && !/\bCreature\b/.test(printedTypes(inst).split('—')[0])) lt = Math.max(lt, g.ts || 1);
        if (g.k === 'bloodMoon' && /\bLand\b/.test(printedTypes(inst).split('—')[0]) && !/\bBasic\b/.test(printedTypes(inst))) lt = Math.max(lt, g.ts || 1);
      }
    }
  }
  return lt;
}
export const abilitiesGone = (inst) => lostAbilitiesAt(inst) > 0;
const typeRe = new Map();
export function isType(inst, t) {
  let re = typeRe.get(t);
  if (!re) typeRe.set(t, (re = new RegExp('\\b' + t + '\\b', 'i')));
  return re.test(typeLine(inst).split('—')[0]);
}
// Subtypes live after the dash: "Enchantment — Aura", "Artifact — Equipment". Changelings have them all.
// Omo, Queen of Vesuva: "Each land with an everything counter on it is every land type … Each nonland creature with an everything counter on it is every creature type."
function omoOut() {
  if (!G.s) return false;
  return Object.values(G.s.cards).some((x) => x.zone === 'battlefield' && !x.phasedOut && /with an everything counter on it is every (?:land|creature) type/i.test((DB[x.def].faces[x.face || 0] || {}).oracle || ''));
}
export function everythingCounter(inst) {
  return !!(inst && inst.zone === 'battlefield' && inst.counters && inst.counters.everything > 0 && omoOut());
}
// what "every creature type" doesn't cover
const NOT_CREATURE_TYPE = /^(aura|equipment|vehicle|saga|class|case|room|food|treasure|clue|attraction|blood|map|powerstone|gold|junk|incubator|fortification|contraption|spacecraft|planet|book|cartouche|curse|rune|shard|role|background|shrine|lesson|trap|arcane|adventure|omen|chorus|siege|lander|mutagen|bobblehead|communicator|jace|chandra|liliana|garruk|ajani|plains|island|swamp|mountain|forest|desert|gate|cave|lair|locus|mine|power-plant|tower|urza's|sphere|town|cloud)$/i;
const LAND_TYPES = /^(plains|island|swamp|mountain|forest|desert|gate|cave|lair|locus|mine|power-plant|tower|urza's|sphere|town|cloud)$/i;
const lanternCache = { v: -1, s: null, m: {} };
function landsAnyColor(pid) {
  if (!G.s || !pid || !G.s.players[pid]) return false;
  if (lanternCache.s !== G.s || lanternCache.v !== G.s.bfv) Object.assign(lanternCache, { s: G.s, v: G.s.bfv, m: {} });
  if (lanternCache.m[pid] === undefined) {
    lanternCache.m[pid] = G.s.players[pid].zones.battlefield.some((i) => {
      const x = G.s.cards[i];
      return x && !x.phasedOut && /Lands you control have "\{T\}: Add one mana of any color\."/.test((DB[x.def].faces[x.face || 0] || {}).oracle || '') && !abilitiesGone(x);
    });
  }
  return lanternCache.m[pid];
}
// Maskwood Nexus: "Creatures you control are every creature type. The same is true for creature spells you control and
// creature cards you own that aren't on the battlefield."
const maskCache = { v: -1, s: null, m: {} };
function allTypesFor(pid) {
  if (!G.s || !pid || !G.s.players[pid]) return false;
  // rebuilt when this player's battlefield changes (array, length or newest permanent) or the board version moves
  const bf = G.s.players[pid].zones.battlefield;
  if (maskCache.s !== G.s || maskCache.v !== G.s.bfv) Object.assign(maskCache, { s: G.s, v: G.s.bfv, m: {} });
  const e = maskCache.m[pid];
  if (!e || e.bf !== bf || e.n !== bf.length || e.last !== bf[bf.length - 1]) {
    maskCache.m[pid] = { bf, n: bf.length, last: bf[bf.length - 1], v: bf.some((i) => {
      const x = G.s.cards[i];
      return x && !x.phasedOut && !x.faceDown && /(?:^|\n)Creatures you control are every creature type\b/.test((DB[x.def].faces[x.face || 0] || {}).oracle || '') && !abilitiesGone(x);
    }) };
  }
  return maskCache.m[pid].v;
}
function maskwood(inst) {
  if (!G.s || !inst || inst.faceDown) return false;
  const pid = inst.zone === 'battlefield' || inst.zone === 'stack' ? inst.controller : inst.owner;
  if (!allTypesFor(pid)) return false;
  return inst.zone === 'battlefield' ? isCreature(inst) : /\bCreature\b/.test(((DB[inst.def].faces[inst.face || 0] || DB[inst.def].faces[0]).typeLine || '').split('—')[0]);
}
const alsoSeen = new Map();
function alsoTypes(def) {
  let v = alsoSeen.get(def);
  if (!v) {
    const m = (((DB[def] || {}).faces || [{}])[0].oracle || '').match(/ is also an? ([A-Z][a-z]+(?:, [A-Z][a-z]+)*,? and [A-Z][a-z]+)\./);
    alsoSeen.set(def, (v = m ? m[1].toLowerCase().split(/,? and |, /) : []));
  }
  return v;
}
export function hasSubtype(inst, t) {
  if (maskwood(inst) && /^[A-Za-z][\w' -]*$/.test(t) && !NOT_CREATURE_TYPE.test(t) && !LAND_TYPES.test(t)) {
    if (!/^(creature|artifact|enchantment|land|planeswalker|instant|sorcery|battle|kindred|tribal|legendary|token|basic|snow|nonland|noncreature|card|spell|permanent)$/i.test(t)) return true;
  }
  if (inst.zone === 'battlefield' && G.s && isCreature(inst) && !NOT_CREATURE_TYPE.test(t) && !LAND_TYPES.test(t) && globalLayerFx().some((g) => g.k === 'are' && g.r.allTypes && areCovers(g, inst, typeLine(inst)))) return true;
  if (everythingCounter(inst)) {
    if (isLand(inst) && LAND_TYPES.test(t)) return true;
    if (!isLand(inst) && isCreature(inst) && !NOT_CREATURE_TYPE.test(t) && !LAND_TYPES.test(t)) return true;
  }
  const parts = typeLine(inst).split('—');
  if (!/^[A-Za-z][\w' -]*$/.test(t)) return false; // "+1/+3" from a grant line is not a type (and would break the RegExp)
  if (parts.length > 1 && new RegExp('\\b' + t + 's?\\b', 'i').test(parts.slice(1).join(' '))) return true;
  // Burakos: "~ is also a Cleric, Rogue, Warrior, and Wizard"
  if (!inst.faceDown && alsoTypes(inst.def).includes(String(t).toLowerCase())) return true;
  // changeling (intrinsic only, so lords can't loop back into themselves)
  if (!inst.faceDown && (isCreature(inst) || /\b(?:Kindred|Tribal)\b/.test(typeLine(inst).split('—')[0])) && (DB[inst.def].keywords.includes('changeling') || (inst.grants || []).includes('changeling') || (inst.eotGrants || []).includes('changeling') || (inst.allTypesTurn != null && G.s && inst.allTypesTurn === G.s.turn) || /(?:^|\n)Changeling\b/.test((DB[inst.def].faces[inst.face || 0] || {}).oracle || '')) &&
      !NOT_CREATURE_TYPE.test(t)) return true;
  // Don Andres ("…is a Pirate in addition to its other types"), Laughing Jasper Flint ("…are Mercenaries…"):
  // creatures you control but don't own gain a creature type
  if (G.s && inst.zone === 'battlefield' && inst.owner && inst.controller && inst.owner !== inst.controller && !inst.token && isCreature(inst)) {
    for (const iid of G.s.players[inst.controller].zones.battlefield) {
      const x = G.s.cards[iid];
      if (!x || x.phasedOut || abilitiesGone(x) || x === inst) continue;
      const m = (face(x).oracle || '').match(/(?:Each creature|Creatures) you control but don't own[^.\n]*?(?:is an?|are) ([A-Z][a-z]+) in addition to (?:its|their) other types/);
      const sing = (w) => String(w).toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');
      if (m && sing(m[1]) === sing(t)) return true;
    }
  }
  return false;
}
export const isLand = (i) => isType(i, 'Land');

// Enkira, Hostile Scavenger: "As long as ~ is equipped, it must be blocked if able." (and "~ must be blocked if able")
export function mustBeBlockedNow(c) {
  if (!c || !G.s) return false;
  const o = oracle(c);
  if (/(?:^|\n)(?:~|This creature) must be blocked by exactly one creature if able/i.test(o)) return true; // Nacatl War-Pride
  if (!/must be blocked if able/i.test(o)) return false;
  if (/As long as [^,]+ is equipped, it must be blocked if able/i.test(o)) return Object.values(G.s.cards).some((x) => x.zone === 'battlefield' && x.attachedTo === c.iid && /\bEquipment\b/.test(typeLine(x)));
  return /(?:^|\n)(?:~|[A-Z][^.\n]*?) must be blocked if able\./.test(o) && !/ each combat/.test(o);
}
export function isCreature(i) {
  if (!i) return false;
  if (i.faceDown) return !i.faceDownTypes || /\bCreature\b/.test(i.faceDownTypes); // morph / manifest / disguise / cloak: a 2/2 creature (Yedora's face-down Forests aren't)
  if (i.bestowed && i.zone === 'battlefield') return false; // bestowed: an Aura until what it enchants leaves
  if (i.becameLand && i.zone === 'battlefield') return false; // Princess Yue as Moon
  if (i.becomeAs && i.zone === 'battlefield' && !/\bCreature\b/.test(i.becomeAs.type)) return false; // a Licid that became an Aura
  // Arvinox: "isn't a creature unless you control three or more permanents you don't own"
  if (i.zone === 'battlefield' && G.s && /isn't a creature unless you control three or more permanents you don't own/.test((DB[i.def].faces[i.face || 0] || DB[i.def].faces[0]).oracle || '') && G.s.players[i.controller] && G.s.players[i.controller].zones.battlefield.filter((x) => G.s.cards[x] && G.s.cards[x].owner !== i.controller).length < 3) return false;
  if (i.zone === 'battlefield' && treasured(i)) return false; // Vraska / Minimus Containment: a Treasure artifact, nothing else
  if (i.impending && (i.counters || {}).time > 0) return false;
  if (i.attachedTo && i.zone === 'battlefield' && /(?:^|\n)Reconfigure\b/.test(face(i).oracle || '')) return false; // reconfigure: not a creature while it's attached
  // layer 4: Opalescence, March of the Machines, Song of the Dryads, Darksteel Mutation… can make it a creature or stop it being one
  const layered = (i.layerFx && i.layerFx.some((e) => e.types)) || (i.zone === 'battlefield' && globalLayerFx().some((g) => g.k === 'opal' || g.k === 'march' || (g.k === 'are' && (g.r.notCreature || g.r.add.includes('Creature')))));
  if (layered) {
    if (/\bCreature\b/.test(typeLine(i).split('—')[0])) return true;
    if ((i.layerFx || []).some((e) => e.types && e.types.set)) return false;
    if (globalLayerFx().some((g) => g.k === 'are' && g.r.notCreature && areCovers(g, i, printedTypes(i)))) return false;
    if ((i.layerFx || []).some((e) => e.types && e.types.remove === 'Creature')) return false; // Weeping Angel
  }
  const base = (face(i).typeLine || DB[i.def].typeLine).split('—')[0];
  if (/\bCreature\b/.test(base)) return true;
  if (i.animated) return true;
  if (G.s && i.crewedTurn === G.s.turn) return true; // crewed Vehicle / saddled? (crew only)
  if (i.stationCreature) return true;
  // Spacecraft: "It's an artifact creature at 8+." (charge counters)
  {
    const raw = face(i).oracle || '';
    const at = raw.match(/It's an artifact creature at (\d+)\+/i);
    if (at && ((i.counters || {}).charge || 0) >= +at[1] && face(i).power !== undefined && face(i).power !== null && face(i).power !== '') return true;
  }
  if (/\bVehicle\b/.test(face(i).typeLine || '') && /Living metal/i.test(face(i).oracle || '') && G.s && G.s.active === i.controller) return true;
  return false;
}
export const isPermanentCard = (d) => !/\b(Instant|Sorcery)\b/.test(d.faces[0].typeLine.split('—')[0]);

// ------------------------------------------------------------ the text that is "on" right now
// Levelers, Classes and Spacecraft only have the abilities of the level they've reached;
// a mutated creature has the abilities of every card in it.
export function sections(text, kind) {
  const ls = String(text || '').split('\n');
  const out = { base: [], parts: [] };
  let cur = null;
  for (const l of ls) {
    let m;
    if (kind === 'level' && (m = l.match(/^LEVEL (\d+)(?:-(\d+)|\+)/))) {
      cur = { min: +m[1], max: m[2] ? +m[2] : 999, lines: [], pt: null };
      out.parts.push(cur);
      continue;
    }
    if (kind === 'station' && (m = l.match(/^STATION (\d+)\+/))) {
      cur = { min: +m[1], max: 999, lines: [], pt: null };
      out.parts.push(cur);
      continue;
    }
    if (kind === 'class' && (m = l.match(/^((?:\{[^}]+\})+): Level (\d+)/))) {
      cur = { min: +m[2], max: 999, lines: [], pt: null, cost: m[1] };
      out.parts.push(cur);
      continue;
    }
    if (cur && /^\d+\/\d+$/.test(l.trim()) && !cur.pt) {
      const [p, t] = l.trim().split('/');
      cur.pt = { p: +p, t: +t };
      continue;
    }
    (cur ? cur.lines : out.base).push(l);
  }
  return out;
}

// Rules text of ordinary permanents (most of a big board: tokens, plain creatures) only depends on a few fields, so it
// is remembered per card and reused while those fields stay the same. Anything unusual skips this and is rebuilt.
const plainCache = new Map();
let plainCacheGame = null;
function plainKey(inst) {
  if (inst.unlocked || (inst.merged && inst.merged.length) || inst.kohChosen || inst.pairedWith || inst.grantedText || inst.craftedFrom || inst.isCommander
    || inst.chosenCardType || inst.chosenMode || inst.chosenType || inst.chosenAbilities || inst.becameTreasure || inst.minimusBy || inst.larcenistBy || inst.becomeAs || inst.chosenName) return null;
  if (inst.auraBuffs) for (const k in inst.auraBuffs) return null;
  const s = G.s;
  const ctl = inst.controller || inst.owner;
  const P = ctl && s.players[ctl];
  if (!P) return null;
  // permanents that grant abilities to others make the text depend on the whole board
  if (inst.zone !== 'battlefield' && anyCardGiver()) return null;
  if (globalLayerFx().some((g) => g.k === 'jailer' || (g.k === 'are' && g.r.keepMana))) return null;
  if (inst.zone === 'battlefield' && (anyGrantSource(ctl) || anyGiver())) return null;
  const cs = inst.counters || {};
  return { def: inst.def, face: inst.face || 0, zone: inst.zone, ctl, spd: (P.speed || 0) >= 4, lv: cs.level || 0, ch: cs.charge || 0, cl: inst.classLevel || 0, sv: !!inst.solved, x: inst.extraText || '', e: inst.eotText || '' };
}
function plainOracle(inst) {
  if (!G.s || !inst.iid) return null;
  if (plainCacheGame !== G.s) { plainCache.clear(); plainCacheGame = G.s; }
  const k = plainKey(inst);
  if (!k) return null;
  const hit = plainCache.get(inst.iid);
  if (hit && hit.def === k.def && hit.face === k.face && hit.zone === k.zone && hit.ctl === k.ctl && hit.spd === k.spd && hit.lv === k.lv && hit.ch === k.ch && hit.cl === k.cl && hit.sv === k.sv && hit.x === k.x && hit.e === k.e) return hit.v;
  k.v = oracleRaw(inst);
  plainCache.set(inst.iid, k);
  return k.v;
}
// Mind Bend, Magical Hack, Artificial Evolution: one word in the text replaced by another ({ from, to, turn? })
export function swapWords(inst, text) {
  let v = String(text || '');
  for (const w of inst.textSwap || []) if (!w.turn || w.turn === G.s.turn) v = v.replace(new RegExp('\\b' + w.from + '(s?)\\b', 'g'), w.to + '$1').replace(new RegExp('\\b' + w.from.toLowerCase() + '(s?)\\b', 'g'), (/^(?:White|Blue|Black|Red|Green)$/.test(w.to) ? w.to.toLowerCase() : w.to) + '$1');
  return v;
}
export function oracle(inst) {
  if (!inst || inst.faceDown) return '';
  if (inst.textIs != null) return inst.textIs; // Exchange of Words
  if (inst.textSwap && G.s) return swapWords(inst, oracle({ ...inst, textSwap: null }));
  { const v = plainOracle(inst); if (v !== null) return v; }
  const twin = readCache.on ? cacheTwin(inst) : null;
  if (twin) {
    const hit = readCache.oracle.get(twin);
    if (hit !== undefined) return hit;
    const v = oracleRaw(twin);
    if (grantDepth === 0) readCache.oracle.set(twin, v);
    return v;
  }
  return oracleRaw(inst);
}
// "Max speed — …" abilities exist only while their controller's speed is 4
export function maxSpeedText(text, pid) {
  if (!/(?:^|\n)Max speed — /.test(text || '')) return text;
  const on = !!(G.s && pid && G.s.players[pid] && (G.s.players[pid].speed || 0) >= 4);
  return text.split('\n').map((l) => (/^Max speed — /.test(l) ? (on ? l.replace(/^Max speed — /, '') : null) : l)).filter((l) => l !== null).join('\n');
}
export const isRoomCard = (d) => !!d && d.faces && d.faces.length === 2 && /Room/.test(d.faces[0].typeLine || '') && /Room/.test(d.faces[1].typeLine || '');
// soulbond: what the pair gives each of its creatures ("each of those creatures has "…"")
export function pairGrantText(inst) {
  if (!inst || !inst.pairedWith || !G.s) return '';
  const mate = G.s.cards[inst.pairedWith];
  if (!mate || mate.zone !== 'battlefield' || mate.controller !== inst.controller || mate.pairedWith !== inst.iid) return '';
  const out = [];
  for (const x of [inst, mate]) {
    const fo = (DB[x.def].faces[x.face || 0] || DB[x.def].faces[0]).oracle || '';
    const gm = fo.match(/As long as [^\n]*? is paired with another creature, (?:each of those creatures has|both creatures have) "([^"]+)"/i);
    if (gm) out.push(gm[1]);
    // Wolfir Silverheart: "each of those creatures gets +4/+4" / Silverblade Paladin: "both creatures have double strike"
    else {
      const gs = fo.match(/As long as [^\n]*? is paired with another creature, (?:each of those creatures|both creatures) ((?:gets?|ha(?:s|ve)) [^"\n]+?)\.?(?:\n|$)/i);
      if (gs) out.push('This creature ' + gs[1].replace(/^get /i, 'gets ').replace(/^have /i, 'has ').replace(/ and have /i, ' and has ') + '.');
    }
  }
  return out.join('\n');
}
// does this card's printed text (current face) grant abilities to others? Cached per card face, so the scans over a
// player's whole battlefield in oracleRaw stay cheap on big boards (a pile of 100 tokens).
const PRINTED_RE = {
  grantTrig: /you control have "(?:When|Whenever|At)\b/,
  allGrant: /(?:^|\n)All [A-Z][a-z]+(?: creature)?s have "/,
  actGrant: /(?:^|\n)(?:Other )?(?:[A-Z][a-z]+ )?creatures you control have "[^"]*:/,
  landGrant: /(?:^|\n)Lands you control have "/,
  pwGrant: /Planeswalkers you control have "/,
  cmdGrant: /Commander creatures you own have "/,
  latticeMana: /(?:Players|You) may spend mana as though it were mana of any color\./i,
};
// any face of the card could grant it (so a transform doesn't change who is a candidate; the loop reads the current face)
const printedCache = new Map();
function anyFaceHas(def, k) {
  let e = printedCache.get(def);
  if (!e) printedCache.set(def, (e = {}));
  let v = e[k];
  if (v === undefined) v = e[k] = !!DB[def] && DB[def].faces.some((f) => PRINTED_RE[k].test(f.oracle || ''));
  return v;
}
// the permanents on `pid`'s battlefield that might grant abilities of kind k; rebuilt only when that battlefield changes
// (new permanents are pushed on the end, so array, length and last id together notice any change)
const grantSrcCache = new WeakMap(); // player object -> { bf, n, last, ids: { kind: [...] } }
function grantSources(pid, k) {
  const P = G.s.players[pid];
  const bf = P.zones.battlefield;
  let e = grantSrcCache.get(P);
  if (!e || e.bf !== bf || e.n !== bf.length || e.last !== bf[bf.length - 1]) grantSrcCache.set(P, (e = { bf, n: bf.length, last: bf[bf.length - 1], ids: {} }));
  let ids = e.ids[k];
  if (!ids) ids = e.ids[k] = bf.filter((iid) => G.s.cards[iid] && anyFaceHas(G.s.cards[iid].def, k));
  return ids;
}
function anyGrantSource(pid) {
  return grantSources(pid, 'grantTrig').length > 0 || grantSources(pid, 'landGrant').length > 0 || grantSources(pid, 'pwGrant').length > 0;
}
const printedHas = (src, k) => PRINTED_RE[k].test(face(src).oracle || '');
function oracleRaw(inst) {
  const f = face(inst);
  if (treasured(inst)) return inst.becameTreasure ? inst.extraText || '' : '{T}, Sacrifice this artifact: Add one mana of any color.';
  if (inst.becomeAs && inst.zone === 'battlefield') return inst.becomeAs.text;
  let text = f.oracle || '';
  // a Room on the battlefield has the abilities of its unlocked doors ("this door" → which one)
  if (inst.zone === 'battlefield' && inst.unlocked && isRoomCard(DB[inst.def])) {
    text = DB[inst.def].faces.map((x, k) => (inst.unlocked[k] ? (x.oracle || '').replace(/\([^)]*\)/g, '').replace(/\bthis door\b/gi, `door ${k + 1}`) : '')).filter((t) => t.trim()).join('\n');
  }
  // Spacecraft written as "2+ | {1}, {T}: …" instead of "STATION 2+" sections
  if (/(?:^|\n)Station\b/i.test(text) && /^\d+\+ \| /m.test(text)) text = text.replace(/^(\d+)\+ \| /gm, 'STATION $1+\n');
  if (/^STATION \d+\+ ?[|:—–-] ?\S/m.test(text)) text = text.replace(/^STATION (\d+)\+ ?[|:—–-] ?/gm, 'STATION $1+\n');
  if (/^LEVEL \d/m.test(text)) {
    const sec = sections(text, 'level');
    const lv = (inst.counters || {}).level || 0;
    text = [...sec.base, ...sec.parts.filter((p) => lv >= p.min && lv <= p.max).flatMap((p) => p.lines)].join('\n');
  } else if (/^((?:\{[^}]+\})+): Level \d/m.test(text)) {
    const sec = sections(text, 'class');
    const lv = inst.classLevel || 1;
    text = [...sec.base, ...sec.parts.filter((p) => lv >= p.min).flatMap((p) => p.lines)].join('\n');
  } else if (/^STATION \d+\+/m.test(text)) {
    const sec = sections(text, 'station');
    const ch = (inst.counters || {}).charge || 0;
    text = [...sec.base, ...sec.parts.filter((p) => ch >= p.min).flatMap((p) => p.lines)].join('\n');
  }
  if (inst.merged && inst.merged.length && G.s) {
    for (const iid of inst.merged) {
      const m = G.s.cards[iid];
      if (m) text += '\n' + (face(m).oracle || '');
    }
  }
  text = maxSpeedText(text, inst.controller || inst.owner);
  // Cases: "Solved — …" is there once the Case is solved, and not before
  if (/(?:^|\n)Solved — /.test(text)) text = text.split('\n').filter((l) => inst.solved || !/^Solved — /.test(l)).map((l) => l.replace(/^Solved — /, '').replace(/^This Case is a /, 'This enchantment is a ')).join('\n');
  if (G.s && inst.zone === 'graveyard' && globalLayerFx().some((g) => g.k === 'jailer')) return ''; // Yixlid Jailer
  if (G.s && inst.zone === 'battlefield' && globalLayerFx().some((g) => g.k === 'are' && g.r.keepMana && areCovers(g, inst, typeLine(inst)))) text = text.split('\n').filter((l) => /: Add\b/.test(l)).join('\n'); // Blood Sun
  if (inst.extraText) text += '\n' + inst.extraText;
  // Koh, the Face Stealer: "Koh has all activated and triggered abilities of the last chosen card."
  if (inst.kohChosen && DB[inst.kohChosen] && inst.zone === 'battlefield') {
    const kd = DB[inst.kohChosen];
    const kn = kd.name.split(' // ')[0];
    const lines = ((kd.faces[0] || {}).oracle || '').replace(/\([^)]*\)/g, '').split('\n').map((l) => l.trim()).filter((l) => /^(?:[A-Z][\w' ]{1,30} — )?(?:When|Whenever|At)\b/.test(l) || /^[^"\n]*?(?:\{[^}]+\}|Pay [^:]+|Sacrifice [^:]+|Discard [^:]+|Exile [^:]+|Tap [^:]+)[^"\n:]*:/.test(l));
    const own = face(inst).name;
    if (lines.length) text += '\n' + lines.join('\n').split(kn).join(own).split(kn.split(',')[0]).join(own.split(',')[0]);
  }
  // soulbond: "As long as ~ is paired with another creature, each of those creatures has "…"" (both halves of the pair)
  if (inst.pairedWith && inst.zone === 'battlefield') { const pg = pairGrantText(inst); if (pg) text += '\n' + pg; }
  // Harold and Bob: "Enchanted Forest has '…'" — only while that Aura is still attached
  if (inst.grantedText && G.s && G.s.cards[inst.grantedBy] && G.s.cards[inst.grantedBy].zone === 'battlefield' && G.s.cards[inst.grantedBy].attachedTo === inst.iid) text += '\n' + inst.grantedText;
  if (inst.eotText) text += '\n' + inst.eotText; // "until end of turn, it gains \"…\"" (Trash the Town)
  for (const [src, b] of Object.entries(inst.auraBuffs || {})) {
    if (b.text) text += '\n' + b.text;
    for (const c of b.conds || []) if (c.text && auraCondOk(inst, c, src)) text += '\n' + c.text;
  }
  // Locus of Enlightenment: "has each activated ability of the exiled cards used to craft it" (once each turn)
  if (inst.craftedFrom && /has each activated ability of the exiled cards used to craft it/i.test(text)) {
    for (const u of inst.craftedFrom) {
      const fd = (DB[u.def] || { faces: [] }).faces[u.face || 0];
      if (!fd) continue;
      const nm = fd.name;
      for (const l of (fd.oracle || '').split('\n')) {
        const line = l.replace(/\([^)]*\)/g, '').trim();
        if (!/^[^"]*(?:\{[^}]+\}|Sacrifice|Discard|Pay|Remove|Exile)[^"]*:/.test(line) || /^(?:Equip|Craft|Crew|Ninjutsu|Cycling|[+−-]?\d+:)/.test(line)) continue;
        text += '\n' + line.split(nm).join('this artifact') + (/once each turn/i.test(line) ? '' : ' Activate only once each turn.');
      }
    }
  }
  // Bootleggers' Stash: 'Lands you control have "{T}: Create a Treasure token."' (non-mana activated abilities; mana ones come from grantedManaText)
  if (inst.zone === 'battlefield' && G.s && /\bLand\b/.test(typeLine(inst).split('—')[0])) {
    for (const iid of grantSources(inst.controller, 'landGrant')) {
      const src = G.s.cards[iid];
      if (!src || src.phasedOut || src.faceDown || !printedHas(src, 'landGrant') || abilitiesGone(src)) continue;
      for (const m of (face(src).oracle || '').matchAll(/(?:^|\n)Lands you control have "([^"]+)"/g)) if (/:/.test(m[1]) && !/: Add /.test(m[1])) text += '\n' + m[1].replace(/\bthis land\b/gi, '~');
    }
  }
  // Kotori, Pilot Prodigy: "Vehicles you control have crew 2." (an extra crew ability)
  if (inst.zone === 'battlefield' && G.s && /\bVehicle\b/.test(DB[inst.def].typeLine || '') && G.s.players[inst.controller]) {
    for (const iid of G.s.players[inst.controller].zones.battlefield) {
      const src = G.s.cards[iid];
      if (!src || src.phasedOut || src.faceDown || src.iid === inst.iid) continue;
      const fo = (DB[src.def].faces[src.face || 0] || DB[src.def].faces[0]).oracle || '';
      if (!/Vehicles you control have crew/.test(fo) || abilitiesGone(src)) continue;
      const mm = fo.match(/Vehicles you control have crew (\d+)/);
      if (mm) text += `\nCrew ${mm[1]}`;
    }
  }
  // Locutus of Borg, Co-Option Adjutant: 'Artifact creatures you control have "Whenever this creature deals combat damage to a player, …"'
  // (granted triggered abilities; keyword and mana grants are handled elsewhere)
  if (inst.zone === 'battlefield' && G.s && isCreature(inst)) {
    for (const iid of grantSources(inst.controller, 'grantTrig')) {
      const src = G.s.cards[iid];
      if (!src || src.phasedOut || src.faceDown || !printedHas(src, 'grantTrig') || abilitiesGone(src)) continue;
      const raw = face(src).oracle || '';
      for (const m of raw.matchAll(/(?:^|\n)(Other )?((?:[A-Z][a-z]+ )?(?:creatures|creature tokens)|[A-Z][a-z]+s) you control have "((?:When|Whenever|At)\b[^"]+)"/g)) {
        if (m[1] && src.iid === inst.iid) continue;
        const cls = m[2].toLowerCase();
        let ok;
        if (cls === 'creatures') ok = true;
        else if (cls === 'creature tokens') ok = !!inst.token;
        else if (/ creatures$/.test(cls)) { const w = cls.replace(/ creatures$/, ''); ok = w === 'artifact' ? /\bArtifact\b/.test(typeLine(inst).split('—')[0]) : w === 'legendary' ? /Legendary/.test(typeLine(inst)) : w === 'token' ? !!inst.token : hasSubtype(inst, w[0].toUpperCase() + w.slice(1)); }
        else ok = hasSubtype(inst, m[2].replace(/s$/, '')) || hasSubtype(inst, m[2].replace(/ves$/, 'f')) || hasSubtype(inst, m[2].replace(/(?:ch|sh|x)es$/, (e) => e.slice(0, -2)));
        if (ok) text += '\n' + m[3].replace(/\bthis creature\b/gi, '~');
      }
    }
  }
  // Harmonic Sliver & co.: 'All Slivers have "When this permanent enters, …"' — every Sliver on the battlefield, whoever controls the source.
  // Also 'Sliver creatures you control have "{2}: Untap this creature."' (activated; mana abilities come from grantedManaText)
  if (inst.zone === 'battlefield' && G.s) {
    const add = (ab) => {
      const parts = ab.split(':');
      if (parts.length > 1 && /\bAdd\b/.test(parts.slice(1).join(':')) && !/\{T\}, Sacrifice|Sacrifice this/i.test(parts[0]) && /^\s*Add\b/.test(parts[1])) return; // a plain mana ability: grantedManaText has it
      text += '\n' + ab.replace(/\bthis (?:permanent|creature)\b/gi, '~').replace(/^This (?:permanent|creature)\b/, '~');
    };
    for (const pid of seats()) {
      for (const iid of grantSources(pid, 'allGrant')) {
        const src = G.s.cards[iid];
        if (!src || src.phasedOut || src.faceDown || !printedHas(src, 'allGrant') || abilitiesGone(src)) continue;
        for (const m of (face(src).oracle || '').matchAll(/(?:^|\n)All ([A-Z][a-z]+)( creature)?s have "([^"]+)"/g)) {
          if (!hasSubtype(inst, m[1]) || (m[2] && !isCreature(inst))) continue;
          add(m[3]);
        }
      }
    }
    if (isCreature(inst) && G.s.players[inst.controller]) {
      for (const iid of grantSources(inst.controller, 'actGrant')) {
        const src = G.s.cards[iid];
        if (!src || src.phasedOut || src.faceDown || !printedHas(src, 'actGrant') || abilitiesGone(src)) continue;
        for (const m of (face(src).oracle || '').matchAll(/(?:^|\n)(Other )?(?:([A-Z][a-z]+) )?creatures you control have "([^"]*:[^"]+)"/g)) {
          if (m[1] && src.iid === inst.iid) continue;
          if (/^(?:When|Whenever|At)\b/.test(m[3])) continue; // triggered: the grantTrig block above
          const w = m[2];
          if (w && !(w === 'Artifact' ? /\bArtifact\b/.test(typeLine(inst).split('—')[0]) : w === 'Legendary' ? /Legendary/.test(typeLine(inst)) : hasSubtype(inst, w))) continue;
          add(m[3]);
        }
      }
    }
  }
  // Way of the Pyromancer and friends: "Planeswalkers you control have "[+1]: Add {R}.""
  if (inst.zone === 'battlefield' && G.s && /Planeswalker/.test(typeLine(inst).split('—')[0])) {
    for (const iid of grantSources(inst.controller, 'pwGrant')) {
      const src = G.s.cards[iid];
      if (!src || src.phasedOut || src.faceDown || !printedHas(src, 'pwGrant')) continue;
      const raw = face(src).oracle || '';
      for (const m of raw.matchAll(/Planeswalkers you control have "([^"]+)"(?: and "([^"]+)")?/g)) {
        for (const ab of [m[1], m[2]].filter(Boolean)) text += '\n' + ab.replace(/^\[([+−-]?\d+|[+−-]?X)\]:/, '$1:').replace(/\bthis planeswalker\b/gi, '~');
      }
    }
  }
  // Folk Hero & co.: "Commander creatures you own have "…""
  if (inst.isCommander && inst.zone === 'battlefield' && G.s && /Creature/.test(typeLine(inst).split('—')[0])) {
    const owner = inst.owner || inst.controller;
    for (const iid of grantSources(owner, 'cmdGrant')) {
      const src = G.s.cards[iid];
      if (!src || src.phasedOut || src.faceDown || src.iid === inst.iid || !printedHas(src, 'cmdGrant')) continue;
      const raw = face(src).oracle || '';
      for (const m of raw.matchAll(/Commander creatures you own have "([^"]+)"/g)) text += '\n' + m[1].replace(/\bthis creature\b/gi, '~');
    }
  }
  if (inst.zone !== 'battlefield' && G.s && anyCardGiver()) text += cardLines(inst, text); // "Artifact spells you cast have convoke"
  if (inst.zone === 'battlefield' && G.s) text += grantedLines(inst, text); // everything else one permanent gives another (grants.js)
  // Serra's Emissary: "As ~ enters, choose a card type. You and creatures you control have protection from the chosen type."
  if (inst.chosenCardType) text = text.replace(/protection from the chosen (?:card )?type/gi, `protection from ${inst.chosenCardType.toLowerCase()}s`);
  // Sieges: keep only the chosen bullet
  if (inst.chosenMode) {
    text = text.split('\n').map((l) => {
      const bm = l.match(/^• ([A-Z][A-Za-z]+) — (.+)$/);
      if (!bm) return l;
      return bm[1] === inst.chosenMode ? bm[2] : null;
    }).filter((l) => l !== null).join('\n');
  } else if (/(?:^|\n)As [^,\n]+ enters(?: the battlefield)?, choose ([A-Z][A-Za-z]+) or ([A-Z][A-Za-z]+)\./.test(text)) {
    text = text.split('\n').filter((l) => !/^• [A-Z][A-Za-z]+ — /.test(l)).join('\n'); // nothing chosen yet
  }
  if (inst.chosenAbilities) text = text.replace(/each of the chosen abilities/g, inst.chosenAbilities.join(' and ')); // Greymond
  if (inst.chosenType && BASICS.concat(['Desert', 'Gate', 'Cave', 'Town']).includes(inst.chosenType)) text = text.replace(/landwalk of the chosen type/gi, `${inst.chosenType.toLowerCase()}walk`); // Traveler's Cloak
  // "As ~ enters, choose a creature type" (Herald's Horn, Vanquisher's Banner…): write the choice into the text
  if (inst.chosenType) {
    const T = inst.chosenType;
    text = text
      .replace(/\b(creature spells?|creatures?|creature cards?|planeswalkers?|permanents?|spells?|cards?)( you (?:control|cast))? of the chosen type/gi, `${T} $1$2`)
      .replace(/\bthe chosen type\b/gi, T);
  }
  return text;
}
setTextFn(oracle);

// "Flying, trample" lines and keywords from Scryfall's list, limited to the active text.
const KW_LINE = /^[A-Za-z][A-Za-z' -]*(?: \d+| \{[^}]+\}+| from [a-z ]+)?(?:, [A-Za-z][A-Za-z' -]*(?: \d+| \{[^}]+\}+| from [a-z ]+)?)*$/;
// keyword lookups in rules text are pure, so remember them (texts repeat a lot: tokens, copies)
const kwMemo = new Map();
function kwInText(text, kw) {
  const key = kw + '\u0000' + text;
  let v = kwMemo.get(key);
  if (v === undefined) {
    if (kwMemo.size > 20000) kwMemo.clear();
    v = kwInTextRaw(text, kw);
    kwMemo.set(key, v);
  }
  return v;
}
function kwInTextRaw(text, kw) {
  for (const l of text.split('\n')) {
    const line = l.replace(/\([^)]*\)/g, '').trim();
    if (!KW_LINE.test(line)) continue;
    for (const part of line.toLowerCase().split(/, /)) if (part === kw || (kw !== 'hexproof' && part.startsWith(kw + ' '))) return true;
  }
  return false;
}

// "Ward—Pay 2 life.", "Flying; swampwalk", "Ward {X}, where X is …": a keyword line with a cost or an unusual list. (The card database also lists
// keywords a card only mentions, so "creature token with haste" or "has hexproof as long as it's untapped" mustn't count.)
function kwListed(text, kw) {
  for (const l of text.split('\n')) {
    const line = l.replace(/\([^)]*\)/g, '').trim().toLowerCase();
    if (!line.includes(kw)) continue;
    if (kw === 'ward' && /^[^.,:"]+? has ward \{[^}]+\}/.test(line) && !/ as long as |^(?:enchanted|equipped|other|each) /.test(line)) return true; // Minthara
    const head = line.split('—')[0];
    if (/[":.•]/.test(head.replace(/\.$/, '')) && !/^ward /.test(line)) continue;
    if (/\b(?:has|have|had|gains?|gets?|when|whenever|until|enters?|create|is|are|may|target|choose|put|with|if|as long)\b/.test(head.replace(/, where x is .*$/, ''))) continue;
    for (const part of head.split(/[,;] */)) { const p = part.trim(); if (p === kw || (kw !== 'hexproof' && p.startsWith(kw + ' '))) return true; }
  }
  return false;
}
// Keywords a permanent has that aren't printed on it (from Auras, Equipment, anthems, counters, spells, its own "as long as …"),
// and printed ones it has lost — for the badges on the card
const KW_SHOW = ['flying', 'first strike', 'double strike', 'deathtouch', 'lifelink', 'trample', 'vigilance', 'haste', 'reach', 'menace', 'hexproof', 'indestructible',
  'shroud', 'defender', 'infect', 'wither', 'prowess', 'skulk', 'fear', 'intimidate', 'shadow', 'horsemanship', 'decayed', 'ward', 'flanking', 'banding', 'changeling'];
export function keywordChanges(inst) {
  if (!inst || inst.faceDown || inst.zone !== 'battlefield') return { gained: [], lost: [] };
  const printed = ((DB[inst.def].faces[inst.face || 0] || DB[inst.def].faces[0]).oracle || '');
  const gained = [];
  const lost = [];
  for (const kw of KW_SHOW) {
    const has = hasKw(inst, kw);
    const onCard = kwInText(printed, kw);
    if (has && !onCard) gained.push(kw);
    else if (!has && onCard) lost.push(kw);
  }
  // "protection from red", "hexproof from black", "landwalk"
  for (const g of grantsOf(inst)) {
    const x = String(g).toLowerCase();
    if (/^(?:protection|hexproof) from |walk$/.test(x) && !gained.includes(x) && !kwInText(printed, x)) gained.push(x);
  }
  return { gained, lost };
}

export function grantsOf(inst) {
  const g = [...(inst.grants || []), ...(inst.eotGrants || [])];
  for (const [src, b] of Object.entries(inst.auraBuffs || {})) {
    g.push(...b.grants);
    for (const c of b.conds || []) if (c.kws.length && auraCondOk(inst, c, src)) g.push(...c.kws);
  }
  if (inst.zone === 'battlefield') g.push(...staticMods(inst, helpers).grants, ...sharedKws(inst));
  return g;
}

export function hasKw(inst, kw) {
  if (!inst) return false;
  kw = kw.toLowerCase();
  if (kw === 'wither' && G.s && standing(/^all damage is dealt as though its source had wither/i).length) return true; // Everlasting Torment
  if (kw === 'indestructible' && G.s && inst.loseIndestructibleTurn === G.s.turn) return false; // Exterminatus, Smite the Deathless
  if (inst.textIs != null) return inst.textIs.split('\n').some((l) => !/[.:"]/.test(l.replace(/\([^)]*\)/g, '')) && new RegExp('\\b' + kw.replace(/[^a-z ]/g, '') + '\\b', 'i').test(l.replace(/\([^)]*\)/g, ''))) || (inst.grants || []).includes(kw) || (inst.eotGrants || []).includes(kw);
  if (G.s && inst.losesUntil && inst.losesUntil.until > G.s.turn && inst.losesUntil.kws.includes(kw)) return false;
  if (inst.lostKws && inst.lostKws.includes(kw)) return false;
  if (G.s && keywordBan(inst, kw)) return false; // the Archetypes
  if (inst.auraBuffs) for (const k in inst.auraBuffs) if (inst.auraBuffs[k].loses && inst.auraBuffs[k].loses.includes(kw)) return false; // Colossus Hammer
  if (inst.auraBuffs && G.s) for (const k in inst.auraBuffs) for (const c of inst.auraBuffs[k].conds || []) if (c.loses === kw && auraCondOk(inst, c, k)) return false; // Short Circuit
  if (kw === 'defender' && inst.lostDefender) return false; // Guardian of the Ages
  if (G.s && inst.eotLoses && inst.eotLoses.turn === G.s.turn && inst.eotLoses.kws.includes(kw)) return false; // "target creature loses flying until end of turn"
  // Shadowspear / Arcane Lighthouse: "Permanents your opponents control lose hexproof and indestructible until end of turn"
  if ((kw === 'hexproof' || kw === 'indestructible' || kw === 'shroud' || kw === 'ward') && G.s && (G.s.loseKw || []).some((x) => x.turn === G.s.turn && x.kws.includes(kw) && inst.controller && inst.controller !== x.by && (!x.creatures || isCreature(inst) || (x.vehicles && hasSubtype(inst, 'Vehicle'))))) return false;
  if (readCache.on) {
    const twin = cacheTwin(inst);
    if (twin && twin.grants === inst.grants && twin.eotGrants === inst.eotGrants && twin.ntGrants === inst.ntGrants && twin.auraBuffs === inst.auraBuffs) {
      let m = readCache.kw;
      if (!m) m = readCache.kw = new WeakMap();
      let per = m.get(twin);
      if (!per) m.set(twin, (per = new Map()));
      let v = per.get(kw);
      if (v === undefined) per.set(kw, (v = hasKwRaw(inst, kw)));
      return v;
    }
    if (inst.fixed) {
      const m = readCache.kw || (readCache.kw = new WeakMap());
      let per = m.get(inst);
      if (!per) m.set(inst, (per = new Map()));
      let v = per.get(kw);
      if (v === undefined) per.set(kw, (v = hasKwRaw(inst, kw)));
      return v;
    }
  }
  return hasKwRaw(inst, kw);
}
// Keyword counters (Ikoria and later): a deathtouch counter gives deathtouch, and so on
const KEYWORD_COUNTERS = new Set(['flying', 'first strike', 'double strike', 'deathtouch', 'decayed', 'hexproof', 'indestructible', 'lifelink', 'menace', 'reach', 'shadow', 'trample', 'vigilance', 'haste']);
function hasKwRaw(inst, kw) {
  const gone = lostAbilitiesAt(inst);
  // "until your next turn" keywords (Vivien's reach and vigilance)
  if ((inst.ntGrants || []).some((g) => g.kw === kw && g.until > (G.s ? G.s.turn : 0))) return true;
  // Aegis Angel: "for as long as you control ~"
  if ((inst.whileGrants || []).some((g) => g.kw === kw && G.s && G.s.cards[g.src] && G.s.cards[g.src].zone === 'battlefield' && G.s.cards[g.src].controller === g.ctl)) return true;
  if (KEYWORD_COUNTERS.has(kw) && ((inst.counters || {})[kw] || 0) > 0 && !gone) return true;
  // keywords given by the same effect that took the rest away (Darksteel Mutation's indestructible, Deep Freeze's defender)
  for (const e of inst.layerFx || []) if ((e.grants || []).includes(kw)) return true;
  if (gone && !inst.lostAbilities) {
    // Humility / Dress Down / an Aura: abilities granted after it still apply
    const is = (g) => g === kw || (kw !== 'hexproof' && String(g).startsWith(kw + ' ')); // "hexproof from black" isn't hexproof
    if ((inst.eotGrants || []).some(is)) return true;
    for (const b of Object.values(inst.auraBuffs || {})) if (stampOf(b) > gone && (b.grants || []).some(is)) return true;
    if (inst.zone === 'battlefield' && G.s) for (const x of staticMods(inst, helpers).timed || []) if (x.ts > gone && is(x.kw)) return true;
    return false;
  }
  if (inst.lostAbilities) {
    // Layer 6 by timestamp: abilities granted after it lost its abilities still apply
    const is = (g) => g === kw || (kw !== 'hexproof' && String(g).startsWith(kw + ' ')); // "hexproof from black" isn't hexproof
    // an Aura that says "it has defender and loses all other abilities" still grants its own keywords
    if (String(inst.lostAbilities).startsWith('aura:')) {
      const b = (inst.auraBuffs || {})[inst.lostAbilities.slice(5)];
      if (b && (b.grants || []).some(is)) return true;
    }
    const lt = inst.lostAt || 0;
    if ((inst.grants || []).slice(inst.lostGrantsN || 0).some(is)) return true;
    if ((inst.eotGrants || []).slice(inst.lostEotN || 0).some(is)) return true;
    for (const b of Object.values(inst.auraBuffs || {})) if (stampOf(b) > lt && (b.grants || []).some(is)) return true;
    if (inst.zone === 'battlefield' && G.s) for (const x of staticMods(inst, helpers).timed || []) if (x.ts > lt && is(x.kw)) return true;
    return false;
  }
  for (const g of grantsOf(inst)) if (g === kw || (kw !== 'hexproof' && g.startsWith(kw + ' '))) return true;
  if (inst.faceDown) return false;
  const text = oracle(inst);
  const d = DB[inst.def];
  return kwInText(text, kw) || (d.keywords.includes(kw) && kwListed(text, kw));
}

// "Annihilator 2", "Bushido 1", "Toxic 3" → the number (summing every instance)
export function kwNum(inst, name) {
  if (!inst || inst.faceDown) return 0;
  let n = 0;
  const re = new RegExp('(?:^|\\n|, )' + name + ' (\\d+|X)\\b', 'gi');
  for (const m of oracle(inst).matchAll(re)) n += m[1] === 'X' ? inst.xPaid || 0 : +m[1];
  for (const g of grantsOf(inst)) {
    const m = g.match(new RegExp('^' + name.toLowerCase() + ' (\\d+)'));
    if (m) n += +m[1];
  }
  // Ulamog, the Defiler: "Ulamog has annihilator X, where X is the number of +1/+1 counters on it."
  const w = !n && inst.zone === 'battlefield' && oracle(inst).match(new RegExp('(?:^|\\n)[^\\n".]*? has ' + name + ' X, where X is (?:the number of )?([^.\\n]+)', 'i'));
  // Idol of False Gods: "As long as this artifact has eight or more +1/+1 counters on it, it's a 0/0 creature … and it has annihilator 2."
  if (!n && inst.zone === 'battlefield') { const q = oracle(inst).match(new RegExp('(?:^|\\n)(?:~|This creature|[A-Z][^.\\n]{0,40}) has ' + name + ' (\\d+) as long as ([^.\\n(]+)', 'i')); if (q && condHook.fn && condHook.fn(q[2].trim().toLowerCase(), { me: inst.controller, src: inst, did: [], unknown: [] }) === true) n += +q[1]; } // Fire Nation Cadets
  if (!n && inst.zone === 'battlefield') { const q = oracle(inst).match(new RegExp('(?:^|\\n)As long as ([^,\\n]+), [^\\n".]*\\bhas ' + name + ' (\\d+)', 'i')); if (q && condHook.fn && condHook.fn(q[1].toLowerCase(), { me: inst.controller, src: inst, did: [], unknown: [] }) === true) n += +q[2]; }
  if (w) n += countPhrase(inst.controller, w[1].replace(/ \(.*$/, ''), helpers, inst.iid) || 0;
  return n;
}
// "Ward {2}", "Echo {2}{R}", "Flashback—Sacrifice a creature." → the cost text
export function kwCost(inst, name, text) {
  const t = text || oracle(inst);
  const m = t.match(new RegExp('(?:^|\\n)' + name + '(?: (\\d+))?(?: ((?:\\{[^}]+\\})+))?(?:—([^\\n(]+))?', 'i'));
  if (!m) return null;
  return { n: m[1] ? +m[1] : 0, mana: m[2] || '', other: (m[3] || '').trim().replace(/\.$/, '') };
}

export function colorsOf(inst) {
  if (inst.faceDown) return [];
  // Alloy Golem: "This creature is the chosen color."
  let cols = inst.chosenColor && inst.zone === 'battlefield' && /(?:^|\n)(?:~|This creature|[A-Z][\w' ]+) is the chosen color\./.test(face(inst).oracle || '') ? [COLOR_WORDS[String(inst.chosenColor).toLowerCase()] || inst.chosenColor] : inst.proto && inst.proto.cost && inst.proto.def === inst.def ? ['W', 'U', 'B', 'R', 'G'].filter((x) => inst.proto.cost.includes(x)) : /\bDevoid\b/.test(face(inst).oracle || '') ? [] : /^(?:~|[^\n.]+?) is all colors\.?$/m.test(face(inst).oracle || '') ? ['W', 'U', 'B', 'R', 'G'] : (inst.face && DB[inst.def].faces[inst.face] && DB[inst.def].faces[inst.face].colors) || DB[inst.def].colors || []; // O-Kagachi Made Manifest: "is all colors"
  for (const f of colorFx(inst)) {
    if (f.c.set) cols = [...f.c.set];
    if (f.c.add) cols = [...new Set([...cols, ...f.c.add])];
  }
  return cols;
}

// ------------------------------------------------------------ protection
// Shay Cormac: "Permanents your opponents control lose hexproof, indestructible, protection, shroud, and ward until end of turn."
export function lostKw(inst, kw) {
  return !!(G.s && inst && (G.s.loseKw || []).some((x) => x.turn === G.s.turn && x.kws.includes(kw) && inst.controller && inst.controller !== x.by && (!x.creatures || isCreature(inst))));
}
export function protections(inst) {
  const out = [];
  if (lostKw(inst, 'protection')) return out;
  // its own keyword lines only ("Flying, protection from black (…)"), not lines that mention protection ("… token with protection from white")
  for (const l of oracle(inst).split('\n')) {
    const m = /[Pp]rotection from/.test(l) && l.replace(/\([^)]*\)/g, '').trim().match(/^(?:[A-Za-z ,;]+?[,;] )?[Pp]rotection from ([\w' ,;-]+?)\.?$/);
    if (m && !/\b(?:has|have|gains?|gets?|with|until|enters?|as long as)\b/.test(l.replace(/\([^)]*\)/g, '').replace(/with (?:the most life|(?:power|toughness|mana value|flying)[^,]*)/g, ''))) out.push(...m[1].replace(/;.*/, '').split(/,? and from |, from | from /).flatMap((x) => { const p = x.trim().split(/, (?=(?:flying|trample|haste|vigilance|menace|first strike|double strike|deathtouch|lifelink|indestructible|reach|ward|hexproof)\b)/i)[0]; return p; }).filter(Boolean));
  }
  if (/each mana value/.test(oracle(inst))) { // Lavabrink Venturer, Haktos
    if (/protection from each mana value of the chosen quality/i.test(oracle(inst)) && inst.chosenMode) out.push(`mana value ${String(inst.chosenMode).toLowerCase()}`);
    if (/protection from each mana value other than the chosen number/i.test(oracle(inst)) && inst.chosenNumber != null) out.push(`mana value not ${inst.chosenNumber}`);
  }
  // Mirror Golem: "protection from each of the exiled card's card types"
  if (/protection from each of the exiled card's card types/i.test(oracle(inst)) && G.s) for (const x of Object.values(G.s.cards)) if (x.zone === 'exile' && [x.exiledWith, x.exiledLinked, x.exiledWithSrc].includes(inst.iid)) for (const w of ((DB[x.def].faces[0] || {}).typeLine || '').split('—')[0].match(/Artifact|Battle|Creature|Enchantment|Instant|Kindred|Land|Planeswalker|Sorcery/g) || []) out.push({ Instant: 'instants', Sorcery: 'sorceries' }[w] || `${w.toLowerCase()}s`);
  for (const g of grantsOf(inst)) {
    const m = g.match(/^protection from (.+)$/);
    if (m) out.push(m[1]);
  }
  // "protection from the last chosen color": the color chosen for what it wears (Sanctuary Blade), or for itself
  if (out.some((x) => /^the (?:last )?chosen color$/.test(x)) && G.s) {
    const from = Object.values(G.s.cards).find((x) => x.zone === 'battlefield' && x.attachedTo === inst.iid && x.chosenColor && /protection from the (?:last )?chosen color/i.test(face(x).oracle || '')) || inst;
    if (from.chosenColor) out.push({ W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' }[from.chosenColor] || String(from.chosenColor).toLowerCase());
  }
  if (inst.lostProt && G.s && inst.lostProt.turn === G.s.turn) return out.filter((x) => x !== inst.lostProt.from);
  return out;
}

// "Hexproof from artifacts, creatures, and enchantments", "hexproof from each of its colors": what it can't be targeted by, for its opponents
export function hexproofFrom(inst, src) {
  if (!src || lostKw(inst, 'hexproof') || (G.s && inst.losesUntil && inst.losesUntil.until > G.s.turn && inst.losesUntil.kws.includes('hexproof'))) return false;
  const list = [], put = (t) => list.push(...t.split(/,? and (?:from )?|, (?:from )?/).map((x) => x.trim()).filter(Boolean));
  for (const l of oracle(inst).split('\n')) {
    const m = /hexproof from/i.test(l) && l.replace(/\([^)]*\)/g, '').trim().match(/^(?:[A-Za-z ,;]+?[,;] )?[Hh]exproof from ([\w' ,-]+?)\.?$/);
    if (m && !/\b(?:has|have|gains?|until|as long as)\b/.test(l.replace(/\([^)]*\)/g, ''))) /activated and triggered abilities/.test(m[1]) ? list.push('abilities') : put(m[1]);
  }
  for (const g of grantsOf(inst)) { const m = g.match(/^hexproof from (.+)$/); if (m) /activated and triggered abilities/.test(m[1]) ? list.push('abilities') : put(m[1]); }
  if (list.includes('abilities') && src.zone === 'battlefield') return true;
  return list.length > 0 && protectedByList(list, src);
}
export function isProtectedFrom(inst, src) {
  if (!src) return false;
  if (inst.protPlayer && G.s && inst.protPlayer.turn === G.s.turn && inst.protPlayer.pid === (src.controller || src.owner)) return true; // Guardian Archon: protection from a player
  return protectedByList(protections(inst), src);
}
// Serra's Emissary: "You … have protection from the chosen type"
// Phyrexian Unlife: "As long as you have 0 or less life, all damage is dealt to you as though its source had infect."
export const infectedTo = (pid) => !!(G.s && G.s.players[pid] && G.s.players[pid].life <= 0 && standing(/all damage is dealt to you as though its source had infect/i).some((r) => r.ctl === pid));
export function playerProtectedFrom(pid, src) {
  if (!src || !G.s) return false;
  // Seht's Tiger: "you gain protection from the color of your choice until end of turn"
  if ((G.s.playerProt || []).some((x) => x.pid === pid && x.until > G.s.turn && x.from && x.from === (src.controller || src.owner))) return true;
  if ((G.s.playerProt || []).some((x) => x.pid === pid && x.until > G.s.turn && x.colors && colorsOf(src).some((k) => x.colors.includes(k)))) return true;
  // Absolute Virtue: "You have protection from each of your opponents."
  { const by = src.controller || src.owner; if (by && by !== pid && opponents(pid).includes(by) && standing(/^you have protection from each of your opponents/i).some((r) => r.ctl === pid)) return true; }
  const list = playerFlag(pid, 'protection');
  return !!(list && list.length && protectedByList(list, src));
}
function protectedByList(list, src) {
  for (const p of list) {
    if (p === 'everything') return true;
    { const mv = p.match(/^mana value (odd|even|\d+|not \d+)$/); if (mv) { const v = DB[src.def] ? DB[src.def].cmc || 0 : 0; if (mv[1] === 'odd' ? v % 2 === 1 : mv[1] === 'even' ? v % 2 === 0 : /^not/.test(mv[1]) ? v !== +mv[1].slice(4) : v === +mv[1]) return true; continue; } }
    const cols = colorsOf(src);
    if (COLOR_WORDS[p.replace(/s$/, '')] && cols.includes(COLOR_WORDS[p.replace(/s$/, '')])) return true;
    if (p === 'each color' || p === 'all colors') if (cols.length) return true;
    if (p === 'multicolored' && cols.length > 1) return true;
    if (p === 'monocolored' && cols.length === 1) return true;
    if (p === 'colorless' && !cols.length && !isLand(src)) return true;
    if (/^creatures?$/.test(p) && isCreature(src)) return true;
    if (/^artifacts?$/.test(p) && isType(src, 'Artifact')) return true;
    if (/^enchantments?$/.test(p) && isType(src, 'Enchantment')) return true;
    if (/^instants?$/.test(p) && isType(src, 'Instant')) return true;
    if (/^sorcer(?:y|ies)$/.test(p) && isType(src, 'Sorcery')) return true;
    if (/^planeswalkers?$/.test(p) && isType(src, 'Planeswalker')) return true;
    if (/^(land|battle|kindred)s?$/.test(p) && isType(src, p.replace(/s$/, '')[0].toUpperCase() + p.replace(/s$/, '').slice(1))) return true;
    const sub = p.replace(/s$/, '');
    if (/^[a-z]+$/.test(sub) && !COLOR_WORDS[sub] && hasSubtype(src, sub)) return true;
    // "Demons", "Elves", "Arcane", "legendary creatures", "non-Spirit creatures", "permanents with corruption counters on them", "snow", "mana value 3 or greater"
    let q;
    if ((q = p.match(/^mana value (\d+) or (greater|less)$/))) { const v = DB[src.def] ? DB[src.def].cmc || 0 : 0; if (q[2] === 'greater' ? v >= +q[1] : v <= +q[1]) return true; continue; }
    if ((q = p.match(/^permanents with (\w+) counters on them$/))) { if (src.zone === 'battlefield' && ((src.counters || {})[q[1]] || 0) > 0) return true; continue; }
    if (p === 'permanents that were cast this turn') { if (src.zone === 'battlefield' && src.castTurn === G.s.turn) return true; continue; }
    if (p === 'spells') { if (src.zone !== 'battlefield' && !src.token && !isLand(src)) return true; continue; }
    if (/^(?:snow|legendary)$/.test(p)) { if (new RegExp(`\\b${p}\\b`, 'i').test(typeLine(src))) return true; continue; }
    if (/^[A-Z][\w'-]+$/.test(p)) { if (hasSubtype(src, sing(p))) return true; continue; }
    if ((q = p.match(/^(non-)?([A-Za-z]+) creatures$/)) && isCreature(src)) { const has = /^legendary$/i.test(q[2]) ? /\bLegendary\b/.test(typeLine(src)) : hasSubtype(src, q[2]); if (has === !q[1]) return true; }
  }
  return false;
}

// ------------------------------------------------------------ power / toughness
function num(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

// Characteristic-defining abilities: "~'s power and toughness are each equal to the number of …"
function cda(inst) {
  const nm = DB[inst.def].faces[inst.face || 0].name;
  const short = nm.split(',')[0];
  const first = (nm.match(/^([A-Z][\w'-]{2,}) (?:of|the|from|and)\b/) || [])[1];
  let o = ((face(inst).oracle || '') + (inst.extraText ? '\n' + inst.extraText : '')).split(nm).join('~'); // Colossal Clone Master grants one in quotes
  if (short !== nm && short.length > 2) o = o.split(short + "'s").join("~'s");
  if (first) o = o.split(first + "'s").join("~'s");
  o = o.replace(/\bthis (?:creature|vehicle|artifact)'s\b/gi, "~'s");
  // "equal to 1 plus the number of …" → "… plus 1" (Nighthawk Scavenger, Allosaurus Rider)
  o = o.replace(/(~'s (?:power|toughness|power and toughness)(?: is| are each)) equal to (\d+) plus (twice )?((?:the number of )?[^.]+?)\./gi, (x, a, n, tw, w) => `${a} equal to ${tw ? 'twice ' : ''}${w} plus ${n}.`);
  let m;
  // Gaea's Liege: "As long as ~ isn't attacking, its power and toughness are each equal to the number of Forests you control. As long as ~ is attacking, … defending player controls."
  if ((m = o.match(/As long as (?:~|this creature) isn't attacking, its power and toughness are each equal to the number of ([A-Z]\w+?)s you control\. As long as (?:~|this creature) is attacking/i))) {
    const at = inst.attacking && G.s && G.s.combat && (G.s.combat.targets || {})[inst.iid], tc = at && G.s.cards[at], who = !at ? inst.controller : tc ? tc.protector || tc.controller : at;
    const k = G.s && G.s.players[who] ? G.s.players[who].zones.battlefield.filter((i) => G.s.cards[i] && hasSubtype(G.s.cards[i], m[1])).length : 0;
    return { p: k, t: k };
  }
  if ((m = o.match(/~'s power and toughness are each equal to (?:the number of |your )?([^.]+?)(?: plus (\d+))?\./i))) {
    const v = countPhrase(inst.controller, m[1], helpers, inst.iid);
    if (v !== null) return { p: v + (+m[2] || 0), t: v + (+m[2] || 0) };
  }
  // "~'s power is equal to X and its toughness is equal to that number plus 1 / 7 minus that number / their total toughness"
  if ((m = o.match(/~'s power is equal to (?:the (?:total )?number of |your )?([^.]+?) and its toughness is equal to (that number plus (\d+)|(\d+) minus that number|their total toughness)\./i))) {
    const v = countPhrase(inst.controller, m[1], helpers, inst.iid);
    if (v !== null && v !== undefined) return { p: v, t: m[3] ? v + +m[3] : m[4] ? +m[4] - v : countPhrase(inst.controller, m[1].replace('power', 'toughness'), helpers, inst.iid) || 0 };
  }
  if ((m = o.match(/~'s power is equal to (?:the (?:total )?number of |your )?([^.]+?)(?: plus (\d+))?\./i))) {
    const v = countPhrase(inst.controller, m[1], helpers, inst.iid);
    // Yavimaya Kavu: a second sentence for its toughness
    const q = o.match(/~'s toughness is equal to (?:the number of |your )?([^.]+?)(?: plus (\d+))?\./i), w = q ? countPhrase(inst.controller, q[1], helpers, inst.iid) : null;
    if (v !== null) return { p: v + (+m[2] || 0), t: w === null || w === undefined ? null : w + (+q[2] || 0) };
  }
  if ((m = o.match(/~'s toughness is equal to (?:the number of |your )?([^.]+?)(?: plus (\d+))?\./i))) {
    const v = countPhrase(inst.controller, m[1], helpers, inst.iid);
    if (v !== null) return { p: null, t: v + (+m[2] || 0) };
  }
  return null;
}

// an effect's timestamp, given the first time the game sees it (effects are seen as they start: the board is redrawn after each action)
export function stampOf(o) {
  if (!o) return 0;
  if (!o.ts) o.ts = nextStamp();
  return o.ts;
}
// Maha, Its Feathers Night: "Creatures your opponents control have base toughness 1."
function baseT(inst, t) {
  if (inst.zone !== 'battlefield' || !G.s) return t;
  for (const g of globalLayerFx()) if (g.k === 'are' && g.r.baseT !== undefined && areCovers(g, inst, typeLine(inst))) t = g.r.baseT;
  return t;
}
export function basePT(inst) {
  const v = basePTRaw(inst);
  return v && !inst.faceDown ? { ...v, t: baseT(inst, v.t) } : v;
}
function basePTRaw(inst) {
  if (inst.faceDown) return { p: 2, t: 2 };
  // Layer 7b: effects that set base power and toughness — the latest one wins
  {
    let best = null;
    const consider = (v, ts) => {
      if (!best || ts >= best.ts) best = { v, ts };
    };
    if (inst.setPT) consider(inst.setPT, stampOf(inst.setPT));
    for (const [src, b] of Object.entries(inst.auraBuffs || {})) { if (b.base) consider(b.base, stampOf(b)); for (const c of b.conds || []) if (c.base && auraCondOk(inst, c, src)) consider(c.base, stampOf(b)); }
    if (inst.animated && inst.animated.p !== undefined && (!/Creature/.test((face(inst).typeLine || '').split('—')[0]) || inst.animated.setsPT)) consider({ p: inst.animated.p, t: inst.animated.t }, stampOf(inst.animated));
    for (const e of inst.layerFx || []) if (e.base) consider(e.base, e.ts);
    if (inst.zone === 'battlefield' && G.s) {
      const fx = globalLayerFx();
      if (fx.length) {
        const tl = typeLine(inst);
        const mv = DB[inst.def].cmc || 0;
        for (const g of fx) {
          if (g.k === 'humility' && /\bCreature\b/.test(tl.split('—')[0])) consider({ p: +g.m[1], t: +g.m[2] }, g.ts);
          else if (g.k === 'opal' && g.src.iid !== inst.iid && /\bEnchantment\b/.test(printedTypes(inst).split('—')[0]) && !/\bAura\b/.test(tl)) consider({ p: mv, t: mv }, g.ts);
          else if (g.k === 'march' && /\bArtifact\b/.test(printedTypes(inst).split('—')[0]) && !/\bCreature\b/.test(printedTypes(inst).split('—')[0])) consider({ p: mv, t: mv }, g.ts);
          else if (g.k === 'are' && (g.r.base || g.r.baseMv || g.r.baseLoyalty) && (areCovers(g, inst, tl) || areCovers(g, inst, printedTypes(inst)))) consider(g.r.base || (g.r.baseMv ? { p: mv, t: mv } : { p: (inst.counters || {}).loyalty || 0, t: (inst.counters || {}).loyalty || 0 }), g.ts);
          else if (g.k === 'baseAll' && /\bCreature\b/.test(tl.split('—')[0]) && baseAllCovers(g, inst)) consider({ p: +g.m[2], t: +g.m[3] }, g.ts);
        }
      }
    }
    if (best) return { p: best.v.p, t: best.v.t };
  }
  if (inst.proto && (!inst.proto.def || inst.proto.def === inst.def)) return { p: inst.proto.p, t: inst.proto.t };
  const f = face(inst);
  const text = f.oracle || '';
  // leveler / spacecraft sections carry their own P/T
  if (/^LEVEL \d/m.test(text) || /^STATION \d+\+/m.test(text)) {
    const lev = /^LEVEL/m.test(text);
    const sec = sections(text, lev ? 'level' : 'station');
    const v = lev ? (inst.counters || {}).level || 0 : (inst.counters || {}).charge || 0;
    const hit = sec.parts.filter((p) => v >= p.min && v <= p.max && p.pt).pop();
    if (hit) return { ...hit.pt };
  }
  let p = num(f.power);
  let t = num(f.toughness);
  const loose = { p, t }; // "1+*" and "7-*" read as numbers: count them if the text says how
  if (p !== null && /\*/.test(f.power)) p = null;
  if (t !== null && /\*/.test(f.toughness)) t = null;
  // Colossal Clone Master: a copy that "has 'This creature's power and toughness are each equal to …'" (granted CDA wins over the copied numbers)
  if (G.s && inst.extraText && /power and toughness are each equal to/i.test(inst.extraText)) {
    const c = cda(inst);
    if (c && c.p !== null && c.t !== null) return { p: c.p, t: c.t };
  }
  if ((p === null || t === null) && (f.power !== undefined || f.toughness !== undefined)) {
    const c = G.s ? cda(inst) : null;
    if (c) {
      if (p === null && c.p !== null) p = c.p;
      if (t === null && c.t !== null) t = c.t;
    }
    const plus = (v) => {
      const m = String(v || '').match(/^\*\+(\d+)$/);
      return m ? +m[1] : 0;
    };
    if (p === null) p = c && c.p !== null ? c.p : (loose.p !== null ? loose.p : 1 + plus(f.power));
    if (t === null) t = c && c.t !== null ? c.t : (loose.t !== null ? loose.t : 1 + plus(f.toughness));
  }
  return { p: p || 0, t: t || 0 };
}

const counterPT = (c) => {
  let p = 0;
  let t = 0;
  for (const [k, v] of Object.entries(c || {})) {
    const m = k.match(/^([+-]\d+)\/([+-]\d+)$/);
    if (m) {
      p += +m[1] * v;
      t += +m[2] * v;
    }
  }
  return { p, t };
};
// Auras/Equipment buffs; "gets +1/+1 for each artifact you control" is counted live (Adaptive Omnitool, Lashwrithe)
// "As long as enchanted creature is red, it gets +1/+1 and has double strike"
const COLOR_CODE = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
export function auraCondOk(inst, c, src) {
  const x = G.s && G.s.cards[src];
  return !!x && hostCondOk(c, x, inst);
}
const auraSum = (inst, k) =>
  Object.entries(inst.auraBuffs || {}).reduce((a, [src, b]) => {
    for (const c of b.conds || []) if (c[k] && auraCondOk(inst, c, src)) a += c[k] * (c.each ? hostCount(c.each, G.s.cards[src], inst) : 1);
    if (!b.each) return a + b[k];
    const sc = G.s && G.s.cards[src];
    const v = sc ? hostCount(b.each, sc, inst) : 0;
    const v2 = sc && b.each2 ? hostCount(b.each2.each, sc, inst) : 0;
    return a + (k === 'p' ? b.perP : b.perT) * v + (b.each2 ? (k === 'p' ? b.each2.perP : b.each2.perT) * v2 : 0);
  }, 0) + (inst.eot ? inst.eot[k] : 0);

// Layer 7: base (7a CDAs, 7b setting effects) + adjustments (7c: counters, pumps, Auras, anthems), then 7d switching
function rawPower(inst) {
  const st = inst.zone === 'battlefield' ? staticMods(inst, helpers) : { p: 0 };
  return basePT(inst).p + counterPT(inst.counters).p + (inst.ptMod ? inst.ptMod.p : 0) + auraSum(inst, 'p') + st.p;
}
function rawToughness(inst) {
  const st = inst.zone === 'battlefield' ? staticMods(inst, helpers) : { t: 0 };
  return basePT(inst).t + counterPT(inst.counters).t + (inst.ptMod ? inst.ptMod.t : 0) + auraSum(inst, 't') + st.t;
}
const fixedPT = (inst, k, fn) => {
  const m = readCache.pt || (readCache.pt = new WeakMap());
  let v = m.get(inst);
  if (!v) m.set(inst, (v = {}));
  return v[k] ?? (v[k] = fn(inst));
};
export function power(inst) {
  if (inst.fixed && readCache.on) return fixedPT(inst, 'p', powerNow);
  return powerNow(inst);
}
function powerNow(inst) {
  return inst.switchPT && inst.zone === 'battlefield' ? rawToughness(inst) : rawPower(inst);
}
export function toughness(inst) {
  if (inst.fixed && readCache.on) return fixedPT(inst, 't', toughnessNow);
  return toughnessNow(inst);
}
function toughnessNow(inst) {
  return inst.switchPT && inst.zone === 'battlefield' ? rawPower(inst) : rawToughness(inst);
}

export function cardValue(inst) {
  const d = DB[inst.def];
  let v = d.cmc || 0;
  if (isCreature(inst)) {
    v += (power(inst) + toughness(inst)) / 2;
    for (const k of ['flying', 'trample', 'deathtouch', 'lifelink', 'double strike', 'first strike', 'hexproof', 'indestructible', 'menace', 'infect'])
      if (hasKw(inst, k)) v += 1;
  }
  if (isType(inst, 'Planeswalker')) v += 3 + ((inst.counters || {}).loyalty || 0) / 2;
  if (inst.isCommander) v += 4;
  if (inst.token && !isCreature(inst)) v -= 1;
  return v;
}

// ------------------------------------------------------------ mana
// Returns {generic, pips:[[colors...]], x}
export function parseCost(cost) {
  const out = { generic: 0, pips: [], x: 0, snow: 0 };
  for (const m of String(cost || '').matchAll(/\{([^}]+)\}/g)) {
    const s = m[1].toUpperCase();
    if (/^\d+$/.test(s)) out.generic += parseInt(s, 10);
    else if (s === 'X') out.x++;
    else if (s === 'C') out.pips.push(['C']);
    else if (COLORS.includes(s)) out.pips.push([s]);
    else if (s.includes('/')) {
      const parts = s.split('/');
      if (parts.includes('P')) out.pips.push(parts.filter((p) => p !== 'P')); // pay with mana; ignore the life option
      else if (parts.some((p) => /^\d$/.test(p))) out.pips.push([...parts.filter((p) => !/^\d$/.test(p)), '2GEN']);
      else out.pips.push(parts);
    } else if (s === 'S') out.pips.push(['ANY']);
  }
  return out;
}

export function manaValueOf(cost) {
  const c = parseCost(cost);
  return c.generic + c.pips.length;
}

// What a permanent can tap for: {colors, amount, sac?} or null.
// Pain lands, Talismans, horizon lands, Mana Confluence: some of the colors cost 1 life to make.
// Forsaken Monument: "Whenever you tap a permanent for {C}, add an additional {C}." / Ultima: "Whenever you tap a land for {C}, …"
function withExtraC(inst, r) {
  if (G.s && inst.zone === 'battlefield' && (r.colors || []).length === 1 && r.colors[0] === 'C') {
    const land = isLand(inst);
    const extra = G.s.players[inst.controller].zones.battlefield.filter((i) => { const x = G.s.cards[i]; if (!x || x.phasedOut || abilitiesGone(x)) return false; const o = oracle(x); return /Whenever you tap a permanent for \{C\}, add an additional \{C\}/i.test(o) || (land && /Whenever you tap a land for \{C\}, add an additional \{C\}/i.test(o)); }).length;
    if (extra) r = { ...r, amount: (r.amount || 1) + extra, ...(r.each ? { each: [...r.each, ...Array(extra).fill('C')] } : {}), ...(r.alts ? { alts: r.alts.map((a) => ({ ...a, amount: a.amount + extra })) } : {}) };
  }
  return r;
}
// creatures that can be tapped to pay a "Tap an untapped creature you control" cost — idle ones first
// (summoning-sick, no mana ability, not attacking, smallest)
export function tapFodder(pid, kind, exclude = []) {
  if (!G.s || !G.s.players[pid]) return [];
  const k = (kind || 'creature').toLowerCase();
  const sub = /creature$/.test(k) ? null : kind;
  const pool = G.s.players[pid].zones.battlefield.map((i) => G.s.cards[i]).filter((x) => x && !x.tapped && !x.phasedOut && isCreature(x) && !exclude.includes(x.iid) && (!sub || hasSubtype(x, sub)) && (!/legendary/.test(k) || /\bLegendary\b/.test(typeLine(x))));
  const busy = (x) => (x.attacking || x.blocking ? 4 : 0) + (manaAbilityRaw(x) ? 2 : 0) + (x.sick && !hasKw(x, 'haste') ? 0 : 1);
  return pool.sort((a, b) => busy(a) - busy(b) || power(a) - power(b));
}
// "Whenever you tap a creature for mana, add an additional {G}" (Badgermole Cub), "If you tap a permanent for mana, it produces three times as much …"
// (Nyxbloom Ancient), "If a land is tapped for mana, it produces {B} instead …" (Contamination): a card's text → what it does to mana
const manaRuleCache = new Map();
function manaRules(o) {
  let v = manaRuleCache.get(o);
  if (v) return v;
  v = [];
  for (const l0 of o.replace(/\([^)]*\)/g, '').replace(/"[^"]*"/g, '""').split('\n')) {
    const l = l0.replace(/^[A-Z][\w' -]* — /, '').trim();
    let m;
    if ((m = l.match(/^If (?:(you) tap an? (.+?)|an? (.+?) (you control )?is tapped) for (two or more )?mana, it produces (twice|three times|\{[WUBRGC]\}|colorless|mana of a color of your choice)(.*)$/i))) {
      const who = m[1] || m[4] ? 'you' : 'any', what = (m[2] || m[3]).toLowerCase() === 'permanent' ? '' : m[2] || m[3];
      if (/^(?:twice|three)/i.test(m[6])) v.push({ who, what, times: /^twice/i.test(m[6]) ? 2 : 3 });
      else v.push({ who, what, instead: /^\{/.test(m[6]) ? m[6][1].toUpperCase() : /^colorless/i.test(m[6]) ? 'C' : 'any', one: /and amount/.test(m[7]), min: m[5] ? 2 : 0 });
      continue;
    }
    m = l.match(/^Whenever (you tap|a player taps) an? (.+?) for mana(?: while (.+?))?, (?:if (.+?), )?(?:that player adds|add) (.+?)\.?$/i);
    let who = m && (/^you/i.test(m[1]) ? 'you' : 'any'), what = m && m[2], cond = m && (m[3] || m[4]), add = m && m[5];
    if (!m) {
      m = l.match(/^Whenever (?!enchanted|fortified|equipped)an? (.+?)( you control)? is tapped for mana, (?:its controller adds|add) (.+?)\.?$/i);
      if (!m) continue;
      who = m[2] ? 'you' : 'any'; what = m[1]; add = m[3]; cond = null;
    }
    if (/^while|for each other|chosen color|may add/i.test(add) || (cond && /this turn, that|not that player/i.test(cond))) continue;
    if (/mana of any type (?:that|the) .+? produced/i.test(add)) v.push({ who, what, cond, same: true });
    else if (/^(?:an additional )?(?:one|two) mana (?:of any color|in any combination)/i.test(add)) v.push({ who, what, cond, any: /two mana/i.test(add) ? 2 : 1 });
    else { const syms = (add.split(/\. |, and /)[0].match(/\{([WUBRGC])\}/g) || []).map((x) => x[1]); if (syms.length) v.push({ who, what, cond, add: syms }); }
  }
  manaRuleCache.set(o, v);
  return v;
}
// Summoning sick for abilities with {T}, unless "You may activate abilities of creatures you control as though those creatures had haste" (Thousand-Year Elixir)
export function tapSick(c) {
  if (!c.sick || !isCreature(c) || hasKw(c, 'haste')) return false;
  if (!G.s || c.zone !== 'battlefield') return true;
  return !G.s.players[c.controller].zones.battlefield.some((i) => { const x = G.s.cards[i], m = x && !x.phasedOut && /You may activate abilities of/.test(oracle(x)) && oracle(x).match(/You may activate abilities of (other )?creatures you control as though those creatures had haste/); return m && !abilitiesGone(x) && (!m[1] || x.iid !== c.iid); });
}
// Mana with strings attached (Ancient Ziggurat, Delighted Halfling, Mishra's Workshop, Plaza of Heroes …): what its other lines make is free to
// spend, and each limited line is kept apart with its limit in the card's own words (cast.js: spendFits)
const LIMITED = /^\{T\}: Add ([^.]+)\. Spend this mana only ((?:to|on) [^.]+)\.(?: Activate only if (.+)\.)?$/;
const limitedOf = new Map();
function makes(what) {
  const t = what.trim(), all = ['W', 'U', 'B', 'R', 'G'], N = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  let m;
  if (/^(?:\{[WUBRGC]\})+$/.test(t)) { const s = t.match(/[WUBRGC]/g); return { colors: [...new Set(s)], amount: s.length, ...(new Set(s).size > 1 ? { each: s } : {}) }; }
  if (/^\{[WUBRGC]\}(?:(?:, |, or | or )\{[WUBRGC]\})+$/.test(t)) return { colors: t.match(/[WUBRGC]/g), amount: 1 };
  if ((m = t.match(/^(one|two|three|four|five) mana (?:of any (?:one )?color|in any combination of colors)$/))) return { colors: all, amount: N[m[1]], ...(/one color/.test(t) && N[m[1]] > 1 ? { oneColor: true } : {}) };
  return null;
}
function limitMana(inst, r) {
  if (!r || r.onlyFor || (r.alts || []).some((a) => a.onlyFor) || inst.zone !== 'battlefield') return r;
  const f = face(inst);
  let ls = limitedOf.get(f.oracle);
  if (ls === undefined) { ls = /Spend this mana only/.test(f.oracle || '') ? (f.oracle || '').replace(/ ?\([^)]*\)/g, '').split('\n') : null; if (ls && !ls.some((l) => LIMITED.test(l.trim()))) ls = null; limitedOf.set(f.oracle, ls); }
  if (!ls || /\bAdd\b/.test(grantedManaText(inst))) return r;
  const free = [], alts = [];
  for (const l0 of ls) {
    const l = l0.trim(), m = l.match(LIMITED);
    if (m) {
      const what = makes(m[1]);
      if (!what || (m[3] && !(condHook() && condHook()(m[3].toLowerCase(), { me: inst.controller, src: inst, did: [], unknown: [] }) === true))) continue;
      const ty = inst.chosenType || 'no such type';
      alts.push({ ...what, onlyFor: `if:${m[2].replace(/ (creature )?(spell|source)s? of the chosen type/g, (x, c, w) => ` ${ty} ${c || ''}${w}`).replace(/, and that spell can't be countered$/, '')}` });
      continue;
    }
    const a = l.match(/^\{T\}: Add ([^.]+)\.$/);
    if (!a) { if (/: Add\b|\bAdd one mana\b/.test(l) && !/^\{T\}, |^\{\d\}, \{T\}/.test(l)) return r; continue; }
    const what = makes(a[1]);
    if (what) free.push(what);
    else if (/^one mana of any color among legendary permanents you control$/.test(a[1])) { const cs = [...new Set(G.s.players[inst.controller].zones.battlefield.map((i) => G.s.cards[i]).filter((x) => x && /\bLegendary\b/.test(typeLine(x))).flatMap((x) => colorsOf(x)))]; if (cs.length) free.push({ colors: cs, amount: 1 }); } // Plaza of Heroes
    else return r;
  }
  if (!alts.length) return r;
  const one = free.filter((x) => x.amount === 1), big = free.filter((x) => x.amount > 1).sort((x, y) => y.amount - x.amount)[0];
  const base = big || (one.length ? { colors: [...new Set(one.flatMap((x) => x.colors))], amount: 1 } : null);
  const keep = r.filterAlt ? { filterAlt: r.filterAlt } : {};
  if (!base) return alts.length === 1 ? { ...alts[0], ...keep } : { colors: [], amount: 0, alts, ...keep };
  // (a limited line that makes one mana can be passed over for the free one, so it offers both)
  return { ...base, ...keep, alts: alts.map((a) => (a.amount === 1 && base.amount === 1 ? { ...a, colors: [...new Set([...base.colors, ...a.colors])] } : a)) };
}
export function manaAbility(inst) {
  const m = limitMana(inst, manaAbilityHere(inst));
  // Stony Silence, Cursed Totem, Arrest; Yasharn (no Treasures), Angel of Jubilation
  if (m && inst.zone === 'battlefield' && !isLand(inst) && manaBanned(inst)) return null;
  if (m && m.sac && (costBan('sacrifice', inst, true) || treasureKept(inst))) return null;
  return m;
}
function manaAbilityHere(inst) {
  if (readCache.on && inst && inst.zone === 'battlefield') {
    const t = cacheTwin(inst);
    if (t && t.grants === inst.grants && t.eotGrants === inst.eotGrants && t.auraBuffs === inst.auraBuffs) {
      const m = readCache.mana || (readCache.mana = new Map()), k = `${t.iid}|${inst.tapped ? 1 : 0}${inst.sick ? 1 : 0}${inst.phasedOut ? 1 : 0}`;
      let v = m.get(k);
      if (v === undefined) m.set(k, (v = manaAbilityNow(inst) || null));
      return v && { ...v, colors: v.colors && [...v.colors] };
    }
  }
  return manaAbilityNow(inst);
}
function manaAbilityNow(inst) {
  // Yedora, Grave Gardener: a face-down Forest land
  if (inst.faceDown && inst.faceDownTypes && /\bLand\b/.test(inst.faceDownTypes)) { const cols = Object.entries(BASIC_COLOR).filter(([k]) => inst.faceDownTypes.includes(k)).map(([, v]) => v); return inst.tapped || inst.phasedOut || !cols.length ? null : { colors: cols, amount: 1 }; }
  if (inst.becameLand && inst.zone === 'battlefield') return inst.tapped || inst.phasedOut ? null : withExtraC(inst, { colors: ['C'], amount: 1 });
  if (inst.onlyColorless) return inst.tapped || inst.phasedOut ? null : withExtraC(inst, { colors: ['C'], amount: 1 });
  if (blighted(inst)) return inst.tapped || inst.phasedOut ? null : withExtraC(inst, { colors: ['C'], amount: 1 });
  // an effect that gave it a mana ability (Imprisoned in the Moon: "{T}: Add {C}")
  for (const e of inst.layerFx || []) if (e.mana) return tapSick(inst) ? null : { colors: e.mana, amount: 1 };
  // it lost all abilities: no mana abilities of its own (Vraska's Treasure keeps the one it was given) — but a land with a
  // basic land type taps for that color (Blood Moon's Mountains, Song of the Dryads' Forest)
  if ((inst.lostAbilities && !treasured(inst)) || (!treasured(inst) && abilitiesGone(inst)) || (inst.layerFx || []).some((e) => e.types && e.types.set)) {
    const tl = typeLine(inst);
    if (/\bLand\b/.test(tl.split('—')[0])) {
      const cols = Object.entries(BASIC_COLOR).filter(([k]) => new RegExp('\\b' + k + '\\b').test(tl.split('—')[1] || '')).map(([, v]) => v);
      if (cols.length && (abilitiesGone(inst) || (inst.layerFx || []).some((e) => e.types && e.types.set))) return { colors: cols, amount: 1 };
    }
    if (inst.lostAbilities && !treasured(inst)) return null;
    if (abilitiesGone(inst)) {
      const given = globalLayerFx().filter((g) => g.k === 'are' && g.r.gains && areCovers(g, inst, printedTypes(inst))).flatMap((g) => g.r.gains).join('\n'); // Alpine Moon, Toxicrene
      return /Add one mana of any color/.test(given) ? { colors: ['W', 'U', 'B', 'R', 'G'], amount: 1 } : null;
    }
  }
  // Chrome Mox: "{T}: Add one mana of any of the exiled card's colors." — nothing exiled (or a colorless card): no mana
  if (/(?:^|\n)\{T\}: Add one mana of any of the exiled card's colors\./.test(oracle(inst)) && !abilitiesGone(inst)) {
    if (inst.tapped || inst.phasedOut) return null;
    const cols = [...new Set(Object.values(G.s.cards).filter((x) => x.zone === 'exile' && (x.exiledLinked === inst.iid || x.imprintedOn === inst.iid || x.exiledWith === inst.iid)).flatMap((x) => colorsOf(x)))].filter((x) => 'WUBRG'.includes(x));
    return cols.length ? { colors: cols, amount: 1 } : null;
  }
  // The Eternity Elevator (20+): "{T}: Add X mana of any one color, where X is the number of charge counters on ~."
  // Queen's Diamond: "{T}: Choose a color. Add one mana of that color for each charge counter on ~. Spend this mana only to cast your commander."
  {
    const o2 = oracle(inst);
    const ex = /\{T\}: Add X mana of any one color, where X is the number of charge counters on /.test(o2);
    const qd = /\{T\}: Choose a color\. Add one mana of that color for each charge counter on [^.]+\. Spend this mana only to cast your commander/.test(o2);
    // Astral Cornucopia: the same, with no restriction
    const ac = !qd && /(?:^|\n)\{T\}: Choose a color\. Add one mana of that color for each charge counter on [^.\n]+\.(?:$|\n)/.test(o2);
    if (ex || qd || ac) {
      if (inst.tapped || inst.phasedOut || (tapSick(inst))) return null;
      const k = (inst.counters || {}).charge || 0;
      const big = { colors: ['W', 'U', 'B', 'R', 'G'], amount: k, oneColor: true, ...(qd ? { onlyFor: 'commander' } : {}) };
      const base = /(?:^|\n)\{T\}: Add \{C\}\{C\}\{C\}\./.test(o2) ? { colors: ['C'], amount: 3 } : null;
      if (base) return k > 0 ? { ...base, alts: [big] } : base;
      return k > 0 ? big : null;
    }
  }
  // The Beacon of Kahless: "{T}: Add one mana of any color." / "Battlefront — {T}: Choose a color. Add an amount of mana of that color
  // equal to the number of opponents you attacked this turn."
  if (/(?:^|\n)Battlefront — \{T\}: Choose a color\. Add an amount of mana of that color equal to the number of opponents you attacked this turn\./.test(oracle(inst))) {
    if (inst.tapped || inst.phasedOut) return null;
    const base = { colors: ['W', 'U', 'B', 'R', 'G'], amount: 1 };
    const al = G.s && (G.s.attackLog || {})[inst.controller];
    const k = al && al.turn === G.s.turn ? al.targets.filter((t) => t && t !== inst.controller && G.s.players[t]).length : 0;
    return k > 1 ? { ...base, alts: [{ colors: ['W', 'U', 'B', 'R', 'G'], amount: k, oneColor: true }] } : base;
  }
  // Shadowmoor/Eventide filter lands (Rugged Prairie, Cascade Bluffs, Mystic Gate…): "{T}: Add {C}." and
  // "{R/W}, {T}: Add {R}{R}, {R}{W}, or {W}{W}." — the second spends one mana of either color to make two
  {
    const fm = oracle(inst).match(/(?:^|\n)\{([WUBRG])\/([WUBRG])\}, \{T\}: Add \{\1\}\{\1\}, \{\1\}\{\2\}, or \{\2\}\{\2\}\./);
    if (fm) {
      if (inst.tapped || inst.phasedOut || (tapSick(inst))) return null;
      const base = /(?:^|\n)\{T\}: Add \{C\}\./.test(oracle(inst));
      return { colors: base ? ['C'] : [], amount: base ? 1 : 0, filterAlt: { colors: [fm[1], fm[2]], amount: 2, activation: 1 }, filterPair: [fm[1], fm[2]] };
    }
  }
  // Loot, the Pathfinder: "Exhaust — {G}, {T}: Add three mana of any one color." — pay {G} from the pool, once per game, by hand
  {
    const xm = oracle(inst).match(/(?:^|\n)Exhaust\s*[—-]\s*\{([WUBRG])\}, \{T\}: Add (two|three|four|five) mana of any one color\./);
    if (xm) {
      const key = 'mana:' + xm[0].trim();
      if (inst.tapped || inst.phasedOut || (inst.usedAbilities && inst.usedAbilities[key] === 'ever') || (tapSick(inst))) return null;
      return { colors: ['W', 'U', 'B', 'R', 'G'], amount: { two: 2, three: 3, four: 4, five: 5 }[xm[2]], oneColor: true, actColor: xm[1], exhaustKey: key, manualOnly: true };
    }
  }
  // Springleaf Drum: "{T}, Tap an untapped creature you control: Add one mana of any color."
  {
    const dm = oracle(inst).match(/(?:^|\n)\{T\}, Tap an untapped ([a-z ]*?creature|[A-Z][\w-]+) you control: Add (one mana of any color|\{[WUBRGC]\})\./);
    if (dm && !manaAbilityRaw(inst)) {
      if (inst.tapped || inst.phasedOut || (tapSick(inst)) || !tapFodder(inst.controller, dm[1], [inst.iid]).length) return null;
      return withExtraC(inst, { colors: /any color/.test(dm[2]) ? ['W', 'U', 'B', 'R', 'G'] : [dm[2][1]], amount: 1, tapOther: dm[1] });
    }
  }
  let r = manaAbilityRaw(inst);
  // Mm'menon, the Right Hand: 'Artifacts you control have "{T}: Add {U}. Spend this mana only to cast a spell from anywhere other than your hand."'
  if (r && inst.zone === 'battlefield' && /\{T\}: Add \{([WUBRGC])\}\. Spend this mana only to cast a spell from anywhere other than your hand/.test(grantedManaText(inst))) {
    const col = grantedManaText(inst).match(/\{T\}: Add \{([WUBRGC])\}\. Spend this mana only to cast a spell from anywhere other than your hand/)[1];
    noGrantFor = inst.iid;
    let own = null;
    try { own = manaAbilityRaw(inst); } finally { noGrantFor = null; }
    const alt = { colors: [col], amount: 1, onlyFor: 'spellNotHand' };
    r = own ? { ...own, alts: [...(own.alts || []), alt] } : alt;
  }
  // Inga and Esika: a granted "Spend this mana only to cast a creature spell" ability mustn't replace the card's own
  // unrestricted one (Nightshade Dryad's any color, Llanowar Elves' {G}) — the restricted one becomes an alternative
  if (r && r.onlyFor && !r.alts && grantedManaText(inst)) {
    noGrantFor = inst.iid;
    let own = null;
    try { own = manaAbilityRaw(inst); } finally { noGrantFor = null; }
    if (own && !own.onlyFor && r.colors.every((x) => own.colors.includes(x)) && (r.amount || 1) <= (own.amount || 1)) r = own; // its own is at least as good
    else if (own && !own.onlyFor) r = { ...own, alts: [...(own.alts || []), { colors: r.colors, amount: r.amount, onlyFor: r.onlyFor, ...(r.abilitiesOf ? { abilitiesOf: r.abilitiesOf } : {}) }] };
  }
  // Haven of the Spirit Dragon: "{T}: Add {C}." plus "{T}: Add one mana of any color. Spend this mana only to cast a Dragon creature spell."
  if (r && !r.alts) {
    const o1 = oracle(inst);
    const rm = /(?:^|\n)\{T\}: Add \{C\}\.(?:\n|$)/.test(o1) && o1.match(/(?:^|\n)\{T\}: Add one mana of any color\. Spend this mana only to cast (?:an? )?([A-Z][\w-]+) (?:creature )?spells?\./);
    if (rm) r = { colors: ['C'], amount: 1, alts: [{ colors: ['C', 'W', 'U', 'B', 'R', 'G'], amount: 1, onlyFor: rm[1] }] };
  }
  // Rootcoil Creeper: "{T}: Add two mana of any one color. Spend this mana only to cast spells from your graveyard." (its 1-mana ability otherwise)
  if (r && !r.alts && /\{T\}: Add two mana of any one color\. Spend this mana only to cast spells from your graveyard/.test(oracle(inst)))
    r = { ...r, alts: [{ colors: ['W', 'U', 'B', 'R', 'G'], amount: 2, oneColor: true, onlyFor: 'fromGraveyard' }] };
  // Secluded Courtyard, Unclaimed Territory, Cavern of Souls: {C}, or any color only for creature spells of the chosen type
  if (r && !r.alts && inst.chosenType && /\{T\}: Add one mana of any color\. Spend this mana only to cast (?:a creature spell of the chosen type|an? [A-Z][\w-]* creature spell)/.test(oracle(inst)))
    r = { colors: /\{T\}: Add \{C\}/.test(oracle(inst)) ? ['C'] : [], amount: /\{T\}: Add \{C\}/.test(oracle(inst)) ? 1 : 0, alts: [{ colors: ['C', 'W', 'U', 'B', 'R', 'G'], amount: 1, onlyFor: inst.chosenType, ...(/or activate an ability of a creature source of (?:the chosen type|that type)|or activate an ability of an? [A-Z][\w-]* creature source|creature source of (?:the chosen type|[A-Z][\w-]*)/i.test(oracle(inst)) ? { abilitiesOf: inst.chosenType } : {}) }] };
  // Aether Hub, Servant of the Conduit: "{T}, Pay {E}: Add one mana of any color." — only with energy to spend
  {
    const o0 = oracle(inst);
    const em = o0.match(/\{T\}, Pay ((?:\{E\})+): Add ([^.\n]+)\./);
    if (em && !inst.tapped && !inst.phasedOut && !(tapSick(inst))) {
      const need = em[1].match(/\{E\}/g).length;
      const have = G.s && G.s.players[inst.controller] ? G.s.players[inst.controller].counters.energy || 0 : 0;
      const symsOf = (t) => (/mana of any color/i.test(t) ? ['W', 'U', 'B', 'R', 'G'] : (t.match(/\{[WUBRGC]\}/g) || []).map((x) => x[1]));
      const free = new Set();
      for (const fm of o0.matchAll(/(?:^|\n)\{T\}: Add ([^.\n]+)\./g)) symsOf(fm[1]).forEach((x) => free.add(x));
      const eCols = symsOf(em[2]);
      if (have < need) {
        // no energy: only what its free ability makes
        if (!free.size) return null;
        r = r ? { ...r, colors: (r.colors || []).filter((x) => free.has(x)) } : { colors: [...free], amount: 1 };
        if (!r.colors.length) r = { ...r, colors: [...free] };
      } else {
        const all = [...new Set([...free, ...eCols])];
        r = { ...(r || { amount: 1 }), colors: all, amount: 1, energy: eCols.filter((x) => !free.has(x)), energyNeed: need };
      }
    }
  }
  // Chromatic Lantern: 'Lands you control have "{T}: Add one mana of any color."'
  if (isLand(inst) && inst.zone === 'battlefield' && !inst.tapped && !inst.phasedOut && landsAnyColor(inst.controller)) r = { ...(r || { amount: 1 }), colors: [...new Set([...((r && r.colors) || []), 'W', 'U', 'B', 'R', 'G'])] };
  // Omo: a land with an everything counter is every basic land type too
  if (everythingCounter(inst) && isLand(inst) && !inst.tapped) r = { ...(r || { amount: 1 }), colors: [...new Set([...((r && r.colors) || []), 'W', 'U', 'B', 'R', 'G'])] };
  if (!r) return r;
  r = withExtraC(inst, r);
  // Goldspan Dragon: "Treasures you control have "{T}, Sacrifice this artifact: Add two mana of any one color.""
  if (r.sac && G.s && inst.zone === 'battlefield' && hasSubtype(inst, 'Treasure') && G.s.players[inst.controller].zones.battlefield.some((i) => {
    const x = G.s.cards[i];
    return x && !x.phasedOut && !abilitiesGone(x) && /Treasures you control have "\{T\}, Sacrifice this artifact: Add two mana of any one color\."/i.test(oracle(x));
  })) r = { ...r, colors: ['W', 'U', 'B', 'R', 'G'], amount: 2 };
  // Utopia Sprawl, Wild Growth, Fertile Ground, Wolfwillow Haven: "Whenever enchanted land is tapped for mana, its controller adds an additional …"
  if (G.s && isLand(inst)) {
    for (const a of Object.values(G.s.players).flatMap((P) => (P.zones.battlefield || []).map((i) => G.s.cards[i]).filter(Boolean))) {
      if (a.attachedTo !== inst.iid || a.zone !== 'battlefield') continue;
      const ao = oracle(a);
      const am = ao.match(/Whenever enchanted (?:land|[A-Z]\w+) is tapped for mana, its controller adds an additional ([^.]+?)( \(in addition to the mana the land produces\))?(?: during your turn)?\./i)
        || ao.match(/Whenever enchanted (?:land|[A-Z]\w+) is tapped for mana, its controller adds an additional (.+?)\./i);
      if (!am) continue;
      if (/during your turn/i.test(ao) && G.s.active !== inst.controller) continue;
      let extra;
      if (/one mana of any color/i.test(am[1])) extra = ['W', 'U', 'B', 'R', 'G'];
      else if (/one mana of the chosen color/i.test(am[1])) extra = a.chosenColor ? [a.chosenColor] : ['W', 'U', 'B', 'R', 'G'];
      else extra = (am[1].match(/\{([WUBRGC])\}/g) || []).map((x) => x[1]);
      if (!extra.length) continue;
      const fixed = r.each && extra.length === 1 ? [...r.each, extra[0]] : !r.each && (r.colors || []).length === 1 && extra.length === 1 ? [r.colors[0], extra[0]] : null;
      r = fixed ? { ...r, amount: (r.amount || 1) + 1, each: fixed, colors: [...new Set(fixed)] }
        : { ...r, amount: (r.amount || 1) + 1, each: undefined, colors: [...new Set([...(r.colors || []), ...extra])] };
    }
  }
  // Lavaleaper, Heartbeat of Spring, Mana Flare, Zendikar Resurgent, Mirari's Wake, Vorinclex, Crypt Ghast, Nissa, Gauntlet of
  // Power, Caged Sun, Mana Reflection: extra mana whenever a land (or permanent) is tapped for mana
  if (G.s && inst.zone === 'battlefield' && r.amount) {
    const isBasic = /\bBasic\b/.test(typeLine(inst));
    const land = isLand(inst);
    const same = (r_, k = 1) => {
      // k more of the same mana the permanent makes
      if (r_.each && r_.each.length) return { ...r_, amount: r_.each.length + k, each: [...r_.each, ...Array(k).fill(r_.each[0])] };
      if ((r_.colors || []).length === 1 && (r_.amount || 1) === 1) return { ...r_, amount: 1 + k, each: Array(1 + k).fill(r_.colors[0]) };
      return { ...r_, amount: (r_.amount || 1) + k };
    };
    const addColor = (r_, col) => {
      const base = r_.each || ((r_.colors || []).length === 1 ? Array(r_.amount || 1).fill(r_.colors[0]) : null);
      return base ? { ...r_, amount: base.length + 1, each: [...base, col], colors: [...new Set([...base, col])] } : { ...r_, amount: (r_.amount || 1) + 1, colors: [...new Set([...(r_.colors || []), col])], each: undefined };
    };
    let times = 1;
    const swaps = [];
    for (const i of seats().flatMap((k) => G.s.players[k].zones.battlefield)) {
      const x = G.s.cards[i];
      if (!x || x.phasedOut) continue;
      const xr = DB[x.def].faces[x.face || 0].oracle || DB[x.def].faces[0].oracle || '';
      if (!/\btap(?:s|ped)? [^.]*?for (?:two or more )?mana|ability causes you to add/i.test(xr) || abilitiesGone(x)) continue; // cheap check on the printed text first
      const xo = oracle(x);
      const mine = x.controller === inst.controller;
      for (const b of manaRules(xo)) {
        if (b.who === 'you' && !mine) continue;
        if (b.what && !(b.what === 'land with the same name as the exiled card' ? land && Object.values(G.s.cards).some((e) => e.zone === 'exile' && (e.exiledWith === x.iid || e.exiledLinked === x.iid) && DB[e.def].name === DB[inst.def].name) : b.what.split(/, or |, | or /).some((w) => G.thing && G.thing(inst, w, x, x.controller)))) continue;
        if (b.cond && !(condHook() && condHook()(b.cond.toLowerCase(), { me: x.controller, src: x, did: [], unknown: [] }) === true)) continue;
        // Kinnan and Roxanne: mana dorks, Sol Ring, Treasures; not an ability without {T}
        if (b.what && !land && !/\{T\}[^:\n]*: Add/.test(oracle(inst) + (r.text || ''))) continue;
        if (b.times) times *= b.times;
        else if (b.instead) swaps.push(b);
        else if (b.same) r = same(r);
        else if (b.any) for (let k = 0; k < b.any; k++) r = { ...r, amount: (r.amount || 1) + 1, each: undefined, colors: ['W', 'U', 'B', 'R', 'G', ...((r.colors || []).includes('C') ? ['C'] : [])] };
        else for (const col of b.add) r = addColor(r, col);
      }
      if (land && isBasic && x.chosenColor && /Whenever a basic land is tapped for mana of the chosen color, its controller adds an additional one mana of that color/i.test(xo) && (r.colors || []).includes(x.chosenColor)) r = addColor(r, x.chosenColor);
      if (land && mine && x.chosenColor && /Whenever a land's ability causes you to add one or more mana of the chosen color, add an additional one mana of that color/i.test(xo) && (r.colors || []).includes(x.chosenColor)) r = addColor(r, x.chosenColor);
    }
    // Molten Tide / High Tide: until end of turn
    for (const b of G.s.eotLandBonus || []) if (land && b.turn === G.s.turn && (!b.pid || b.pid === inst.controller) && hasSubtype(inst, b.type)) r = addColor(r, b.col);
    if (times > 1) r = same(r, (r.amount || 1) * (times - 1));
    // Naked Singularity, Reality Twist: "If tapped for mana, Plains produce {R}, Islands produce {G}, … instead of any other type."
    if (land) for (const p of seats()) for (const i of G.s.players[p].zones.battlefield) {
      const x = G.s.cards[i], t = x && !x.phasedOut && ((DB[x.def].faces[0] || {}).oracle || '').match(/(?:^|\n)If tapped for mana, ([^.]+) instead of any other type\./);
      if (!t || abilitiesGone(x)) continue;
      const to = [...t[1].matchAll(/(Plains|Island|Swamp|Mountain|Forest)s? produce \{([WUBRG])\}/g)].filter((q) => hasSubtype(inst, q[1])).map((q) => q[2]);
      if (to.length) r = { ...r, colors: to, each: to.length === 1 && (r.amount || 1) > 1 ? Array(r.amount).fill(to[0]) : undefined };
    }
    // Contamination, Infernal Darkness, Damping Sphere: "it produces {B} instead of any other type and amount"
    for (const b of swaps) {
      const n = r.amount || 1;
      if (b.min && n < b.min) continue;
      const k = b.one ? 1 : n, cols = b.instead === 'any' ? ['W', 'U', 'B', 'R', 'G'] : [b.instead];
      r = { ...r, amount: k, colors: cols, each: cols.length === 1 && k > 1 ? Array(k).fill(cols[0]) : undefined };
    }
  }
  const o = oracle(inst);
  if (/Mana abilities of this land cost an additional 1 life to activate/i.test(o)) return { ...r, pain: r.colors || [] }; // Thran Portal
  const painful = new Set();
  const symsOf = (t) => (/one mana of any color/i.test(t) ? ['W', 'U', 'B', 'R', 'G'] : (t.match(/\{[WUBRGC]\}/g) || []).map((x) => x[1]));
  for (const m of o.matchAll(/\{T\}: Add ([^.\n]+)\. [^.\n]*?deals 1 damage to you/g)) symsOf(m[1]).forEach((x) => painful.add(x));
  for (const m of o.matchAll(/\{T\}, Pay 1 life: Add ([^.\n]+)\./g)) symsOf(m[1]).forEach((x) => painful.add(x));
  // Vivid lands: "{T}: Add {R}." plus "{T}, Remove a charge counter from this land: Add one mana of any color." — any color only
  // while it has a counter, and using a color it can't make by itself costs a counter (applyPayment removes it)
  {
    const vm = o.match(/\{T\}, Remove an? ([a-z]+) counter from (?:this land|~|this artifact|this permanent): Add one mana of any color\./);
    if (vm) {
      const base = [...new Set([...o.matchAll(/(?:^|\n)\{T\}: Add ([^.\n]+)\./g)].flatMap((x) => symsOf(x[1])))];
      const have = ((inst.counters || {})[vm[1]] || 0) > 0;
      if (!have) return base.length ? { ...r, colors: base } : null;
      return { ...r, colors: [...new Set([...base, 'W', 'U', 'B', 'R', 'G'])], pain: ['W', 'U', 'B', 'R', 'G'].filter((x) => !base.includes(x)), painCounter: vm[1] };
    }
  }
  if (!painful.size) return r;
  return { ...r, pain: (r.colors || []).filter((x) => painful.has(x)) };
}
// Command Tower, Arcane Signet, Commander's Sphere: "any color in your commander's color identity"
function commanderIdentity(pid) {
  const cols = new Set();
  if (!G.s) return ['W', 'U', 'B', 'R', 'G'];
  for (const c of Object.values(G.s.cards)) if (c.isCommander && c.owner === pid) for (const x of (DB[c.def].ci && DB[c.def].ci.length ? DB[c.def].ci : DB[c.def].colors) || []) cols.add(x);
  return ['W', 'U', 'B', 'R', 'G'].filter((x) => cols.has(x));
}
let noGrantFor = null; // manaAbility: look at a permanent's own mana abilities without the granted ones
// Mana abilities other permanents give this one: "Creatures you control have "{T}: Add {G}."" (Citanul Hierophants),
// "Enchanted land has "{T}: Add one mana of any color."" (Abundant Growth), "All Slivers have …", "Equipped creature … has …"
function grantedManaText(inst) {
  if (!G.s || inst.zone !== 'battlefield' || noGrantFor === inst.iid) return '';
  const out = [];
  const sing = (w) => w.replace(/ves$/, 'f').replace(/ies$/, 'y').replace(/(?<!s)s$/, '');
  const fits = (words) => words.every((w) => {
    if (!w) return true;
    if (/^(?:permanents?)$/.test(w)) return true;
    if (/^creatures?$/.test(w)) return isCreature(inst);
    if (/^lands?$/.test(w)) return isLand(inst);
    if (/^artifacts?$/.test(w)) return isType(inst, 'Artifact');
    if (/^basic$/.test(w)) return /\bBasic\b/.test(typeLine(inst));
    if (/^tokens?$/.test(w)) return !!inst.token;
    if (/^nontoken$/.test(w)) return !inst.token;
    if (/^(?:legendary|snow)$/.test(w)) return new RegExp(`\\b${w}\\b`, 'i').test(typeLine(inst)); // Esika: "Other legendary creatures you control"
    if (/^enchantments?$/.test(w)) return isType(inst, 'Enchantment');
    if (/^nonland$/.test(w)) return !isLand(inst);
    if (/^noncreature$/.test(w)) return !isCreature(inst);
    if (COLOR_WORDS[w]) return colorsOf(inst).includes(COLOR_WORDS[w]);
    return hasSubtype(inst, w[0].toUpperCase() + w.slice(1)) || hasSubtype(inst, sing(w[0].toUpperCase() + w.slice(1)));
  });
  // the permanents that grant mana abilities: the same for every card being checked, so worked out once per read pass
  // (scanning the whole battlefield for each card made big boards slow to draw)
  let sources = readCache.on ? readCache.manaGrants : null;
  if (!sources) {
    sources = [];
    for (const pid of seats()) for (const i of G.s.players[pid].zones.battlefield) {
      const x = G.s.cards[i];
      if (!x || x.phasedOut || x.faceDown) continue;
      const raw = ((DB[x.def].faces[x.face || 0] || DB[x.def].faces[0]).oracle || '') + (x.extraText ? '\n' + x.extraText : ''); // (a Saga can gain one: Roar of the Fifth People)
      if (!/(?:has|have)[^".]*"[^"]*\bAdd\b/i.test(raw) || abilitiesGone(x)) continue;
      sources.push({ x, raw });
    }
    if (readCache.on) readCache.manaGrants = sources;
  }
  for (const { x, raw } of sources) {
    for (const m of raw.matchAll(/(?:^|\n|\. )((?:[A-Z][^.\n"]*?)) (?:has|have)(?: [a-z ,]+? and)? "([^"]*\bAdd\b[^"]*)"/g)) {
      let subj = m[1].trim().toLowerCase().replace(/^(?!as long as)[a-z][a-z' ]+ — /, '');
      const aslong = subj.match(/^as long as ([^,]+), (.+)$/); // The World Tree: "As long as you control six or more lands, lands you control have …"
      if (aslong) { if (!(condHook() && condHook()(aslong[1], { me: x.controller, src: x, did: [], unknown: [] }) === true)) continue; subj = aslong[2]; }
      if (aslong && /^(?:it|this creature|he|she|~)$/.test(subj) && !/enchanted|equipped/.test(aslong[1])) { if (x.iid === inst.iid) out.push(m[2]); continue; } // Honored Hierarch, Mul Daya Channelers
      if (/^(?:it|they|the token|the tokens)\b/.test(subj) || /\btreasures you control\b/.test(subj)) continue; // tokens it makes; Treasures are handled above
      let ok = false;
      if (/^(?:enchanted|equipped) (?:land|creature|permanent|artifact)\b/.test(subj)) ok = x.attachedTo === inst.iid;
      else {
        const mine = /\byou control\b/.test(subj);
        if (mine && x.controller !== inst.controller) continue;
        const other = /\bother\b/.test(subj);
        if (other && x.iid === inst.iid) continue;
        // Rishkar: "Each creature you control with a counter on it"; Great Divide Guide: "Each land and Ally you control"
        const cn = subj.match(/ with an? (?:(\S+) )?counter on (?:it|them)$/);
        if (cn && !Object.entries(inst.counters || {}).some(([k, v]) => v > 0 && (!cn[1] || k.toLowerCase() === cn[1]))) continue;
        const rest = (cn ? subj.slice(0, cn.index) : subj).replace(/\byou control\b|\bother\b|^all\b|^each\b/g, ' ').trim();
        ok = rest.split(/ and /).some((p) => { const words = p.trim().split(/\s+/).filter(Boolean); return words.length > 0 && fits(words); });
      }
      // Katilda, Dawnhart Prime: "{T}: Add one mana of any of this creature's colors."
      if (ok && /one mana of any of (?:this creature|this permanent|its)(?:'s)? ?colors/i.test(m[2])) { const cs = colorsOf(inst); if (cs.length) out.push(m[2].replace(/Add one mana of any of (?:this creature|this permanent|its)(?:'s)? ?colors/i, `Add ${cs.length > 1 ? cs.slice(0, -1).map((k) => `{${k}}`).join(', ') + ' or ' : ''}{${cs[cs.length - 1]}}`)); continue; }
      if (ok) out.push(m[2]);
    }
  }
  // Riftstone Portal: "As long as this card is in your graveyard, lands you control have "{T}: Add {G} or {W}.""
  if (isLand(inst)) for (const i of G.s.players[inst.controller].zones.graveyard) { const x = G.s.cards[i], q = x && ((DB[x.def].faces[0] || {}).oracle || '').match(/As long as this card is in your graveyard, lands you control have "([^"]*\bAdd\b[^"]*)"/); if (q) out.push(q[1]); }
  // Alpine Moon: "… and they gain "{T}: Add one mana of any color.""
  for (const g of globalLayerFx()) if (g.k === 'are' && g.r.gains && areCovers(g, inst, printedTypes(inst))) for (const t of g.r.gains) if (/\bAdd\b/.test(t) && !out.includes(t)) out.push(t);
  // Song of Freyalise / Rain of Filth: mana abilities granted for a while ("Until your next turn, creatures you control gain …")
  for (const g of G.s.tempManaGrants || []) {
    if (g.pid !== inst.controller) continue;
    const live = g.until === 'eot' ? G.s.turn === g.turn : ((G.s.turns || {})[g.pid] || 0) === g.turnsAt;
    if (!live) continue;
    if (g.kind === 'creature' ? isCreature(inst) : g.kind === 'land' ? isLand(inst) : g.kind === 'artifact' ? isType(inst, 'Artifact') : true) out.push(g.text);
  }
  return out.join('\n');
}
// Reads "{T}: Add …" lines one by one: which are free now (conditions met), which cost mana first (a filter), which cost something
// else (a sacrifice, tapping a creature: the player uses those by hand). null = nothing to correct, or a line it can't read.
function usableMana(inst) {
  if (!G.s || inst.zone !== 'battlefield' || grantedManaText(inst).trim() || /\b(?:Plains|Island|Swamp|Mountain|Forest)\b/.test(typeLine(inst).split('—')[1] || '') || /\b(?:Saga|Class)\b/.test(typeLine(inst))) return null;
  const nm = DB[inst.def].name.split(' // ')[0], ALL = ['W', 'U', 'B', 'R', 'G'];
  const lines = oracle(inst).replace(/"[^"]*"/g, '""').replace(/\([^)]*\)/g, '').split('\n').map((l) => l.trim()).filter((l) => /^[^:]*:[^"]*\bAdd\b/.test(l));
  if (!lines.length) return null;
  const colors = new Set(), dropped = []; let any = false, filter = null, odd = false;
  for (const l of lines) {
    const m = l.match(/^(?:[A-Z][\w' ]*? — )?([^:]+): (.+)$/); if (!m) return null;
    const cost = m[1].trim(), eff = m[2], add = (eff.match(/\bAdd ([^.]+)\./) || [])[1]; if (!add) return null;
    const cond = (eff.match(/Activate only if ([^.]+)\./) || [])[1];
    const off = cond && condHook() && condHook()(cond.replace(/\bthis (?:creature|land|artifact|enchantment|permanent)\b/gi, '~'), { me: inst.controller, src: inst, did: [], unknown: [] }) === false;
    const syms = (add.match(/\{[WUBRGC]\}/g) || []).map((x) => x[1]);
    let cols = /any color|any one color|combination of colors|different colors/i.test(add) && !/ among /.test(add) ? ALL : syms;
    const amb = add.match(/^one mana of any color among (legendary creatures and planeswalkers|legendary permanents|permanents) you control$/);
    if (amb) { const set = new Set(); for (const i of G.s.players[inst.controller].zones.battlefield) { const x = G.s.cards[i]; if (!x || x.phasedOut) continue; const tl = typeLine(x); if (/^permanents/.test(amb[1]) || (/Legendary/.test(tl) && (/permanents/.test(amb[1]) || /Creature|Planeswalker/.test(tl)))) for (const k of colorsOf(x)) set.add(k); } cols = [...set]; }
    if (/^\{T\}$/.test(cost) || /^\{T\}, (?:Pay |Remove an? [a-z]+ counter from (?:this|~))/.test(cost) || cost.split(nm).join('~').replace(/this [a-z]+/i, '~').replace(/^\{T\}, /, '') === 'Sacrifice ~') {
      if (off || (amb && !cols.length) || (/Sacrifice/.test(cost) && lines.length > 1) || (/Remove/.test(cost) && /Spend this mana only/.test(eff))) { dropped.push(l); continue; }
      if (!cols.length || /could produce|any type|chosen|commander|that color/i.test(add)) return null; // read elsewhere
      if (/\bfor each\b|\bX\b|equal to|twice/.test(add)) { odd = true; continue; }
      any = true;
      if (/^\{T\}$/.test(cost) && /^If you played a land this turn, add \{([WUBRG])\} instead/.test((eff.split('. ')[1] || ''))) { const alt = eff.split('. ')[1].match(/add \{([WUBRG])\}/)[1]; colors.add(G.s.active === inst.controller && (G.s.landsPlayed || 0) > 0 ? alt : cols[0]); continue; }
      cols.forEach((x) => colors.add(x)); continue;
    }
    if (/\bfor each\b|\bX mana\b|equal to/.test(add)) { odd = true; if (/^(?:\{\d\}, )?\{T\}$/.test(cost) && /for each/.test(add)) continue; }
    dropped.push(l);
    const g = cost.match(/^\{(\d)\}, \{T\}$/);
    if (!g || off || filter || !cols.length || /Spend this mana only/.test(eff) || /\bX\b|for each|equal to/.test(add)) continue;
    const word = (add.match(/^(one|two|three|four|five) mana/) || [])[1], n = word ? { one: 1, two: 2, three: 3, four: 4, five: 5 }[word] : /\bor\b/.test(add) ? 1 : syms.length;
    filter = { colors: [...new Set(cols)], amount: n, activation: +g[1], ...(n > 1 && !word ? { each: syms } : n > 1 ? { combo: true } : {}) };
  }
  if (odd && !any) return null;
  return { any, colors, dropped, filter };
}
let rawUse = null;
function manaAbilityRaw(inst) {
  rawUse = null;
  const r = manaAbilityRaw0(inst), use = rawUse;
  rawUse = null;
  return r && use && use.any && use.filter && r.amount === 1 && !r.filterAlt && !r.activation && !r.sac ? { ...r, filterAlt: use.filter } : r;
}
function manaAbilityRaw0(inst) {
  if (inst.tapped || inst.faceDown || inst.phasedOut) return null;
  const d = DB[inst.def];
  // quoted text is an ability something else has (Warren Soultrader's Treasure reminder: "{T}, Sacrifice this token: Add …"), not this card's
  let o = grantedManaText(inst) + '\n' + oracle(inst).replace(/"[^"]*"/g, '""'); // granted ones first: "any color" beats a Forest's {G}
  // Resonating Lute: lands also have "{T}: Add two mana of any one color. Spend this mana only to cast instant and sorcery spells."
  const lute = o.match(/\{T\}: Add two mana of any one color\. Spend this mana only to cast instant and sorcery spells\./);
  if (lute && noGrantFor !== inst.iid) {
    let base = null;
    noGrantFor = inst.iid;
    try { base = manaAbilityRaw(inst); } finally { noGrantFor = null; }
    const alt = { colors: ['W', 'U', 'B', 'R', 'G'], amount: 2, oneColor: true, onlyFor: 'instant or sorcery' };
    return base ? { ...base, alts: [...(base.alts || []), alt] } : { ...alt, onlyFor: 'instant or sorcery' };
  }
  // Nyx Lotus, Karametra's Acolyte-likes: "{T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color."
  if (/\{T\}: Choose a color\. Add an amount of mana of that color equal to your devotion to that color/i.test(o)) {
    if (tapSick(inst)) return null;
    const dev = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
    const vals = Object.entries(dev).map(([k, w]) => [k, (G.s && countPhrase(inst.controller, `your devotion to ${w}`, helpers, inst.iid)) || 0]);
    const best = Math.max(...vals.map((v) => v[1]));
    if (best <= 0) return null;
    return { colors: vals.filter((v) => v[1] === best).map((v) => v[0]), amount: best, oneColor: true, byColor: Object.fromEntries(vals.filter((v) => v[1] > 0)) };
  }
  // Harold and Bob's Forest: "{T}: Add three mana of any one color. You get two rad counters." (better than its {G})
  if (/\{T\}: Add three mana of any one color\. You get two rad counters\./i.test(o)) return { colors: ['W', 'U', 'B', 'R', 'G'], amount: 3, oneColor: true };
  // Discreet Retreat, Gilded Lotus-style grants: "{T}: Add two/three mana of any one color." (a spending limit after it isn't enforced)
  {
    // (not Overgrown Zealot / Rootcoil Creeper's "Spend this mana only to turn permanents face up / cast spells from your graveyard")
    const gm = o.match(/(?:^|\n)\{T\}: Add (two|three) mana of any one color\.(?! Activate only| Spend this mana only)/i);
    if (gm) return { colors: ['W', 'U', 'B', 'R', 'G'], amount: gm[1].toLowerCase() === 'three' ? 3 : 2, oneColor: true };
  }
  // Sceptre of Eternal Glory: "{T}: Add three mana of any one color. Activate only if you control three or more lands with the same name."
  {
    const sm = o.match(/\{T\}: Add (two|three) mana of any one color\. Activate only if you control (two|three|four) or more lands with the same name/i);
    if (sm && G.s) {
      const need = { two: 2, three: 3, four: 4 }[sm[2].toLowerCase()];
      const names = {};
      for (const i of G.s.players[inst.controller].zones.battlefield) {
        const x = G.s.cards[i];
        if (x && isLand(x)) names[DB[x.def].name] = (names[DB[x.def].name] || 0) + 1;
      }
      if (Object.values(names).some((k) => k >= need)) return { colors: ['W', 'U', 'B', 'R', 'G'], amount: sm[1].toLowerCase() === 'three' ? 3 : 2 };
    }
  }
  // Urza's Tower / Mine / Power-Plant: "If you control an Urza's Mine and an Urza's Power-Plant, add {C}{C}{C} instead."
  {
    const um = o.match(/\{T\}: Add \{C\}\. If you control an (Urza's [\w-]+) and an (Urza's [\w-]+), add ((?:\{C\})+) instead/i);
    if (um) {
      const mine = G.s ? G.s.players[inst.controller].zones.battlefield.map((i) => G.s.cards[i]).filter((x) => x && !x.phasedOut) : [];
      const has = (t) => mine.some((x) => typeLine(x).toLowerCase().includes(t.toLowerCase().replace('power plant', 'power-plant')));
      const k = has(um[1]) && has(um[2]) ? (um[3].match(/\{C\}/g) || []).length : 1;
      return { colors: ['C'], amount: k };
    }
  }
  // Temple of the False God: "{T}: Add {C}{C}. Activate only if you control five or more lands." (its only mana ability)
  {
    const tg = o.match(/(?:^|\n)\{T\}: Add ((?:\{[WUBRGC]\})+)\. Activate only if you control (\w+) or more lands\./i);
    if (tg && (o.match(/\{T\}: Add/g) || []).length === 1) {
      const lands = G.s ? G.s.players[inst.controller].zones.battlefield.filter((i) => G.s.cards[i] && isLand(G.s.cards[i])).length : 0;
      const need = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 }[tg[2].toLowerCase()] || +tg[2] || 5;
      if (lands < need || inst.tapped || inst.phasedOut) return null;
      const each = (tg[1].match(/\{([WUBRGC])\}/g) || []).map((x) => x[1]);
      return { colors: [...new Set(each)], amount: each.length, each };
    }
  }
  // Heraldic Banner, Gate to the Afterlife-likes: "{T}: Add one mana of the chosen color."
  {
    const cc = /(?:^|\n)\{T\}: Add one mana of the chosen color\./.test(o) && !/\{T\}: Add \{/.test(o);
    if (cc && inst.chosenColor) {
      if (inst.tapped || inst.phasedOut || (tapSick(inst))) return null;
      return withExtraC(inst, { colors: [inst.chosenColor], amount: 1 });
    }
  }
  // Shrine of the Forsaken Gods: "{T}: Add {C}." plus "{T}: Add {C}{C}. Spend this mana only to cast colorless spells. Activate only if you control seven or more lands."
  {
    const rm = o.match(/\{T\}: Add ((?:\{C\})+)\. Spend this mana only to cast colorless spells\. Activate only if you control (\w+) or more lands/i);
    if (rm && /(?:^|\n)\{T\}: Add \{C\}\.(?:\n|$)/.test(o)) {
      const lands = G.s ? G.s.players[inst.controller].zones.battlefield.filter((i) => G.s.cards[i] && isLand(G.s.cards[i])).length : 0;
      const need = { five: 5, six: 6, seven: 7, eight: 8 }[rm[2].toLowerCase()] || +rm[2] || 7;
      const big = (rm[1].match(/\{C\}/g) || []).length;
      return lands >= need ? { colors: ['C'], amount: 1, alts: [{ colors: ['C'], amount: big, onlyFor: 'colorless' }] } : { colors: ['C'], amount: 1 };
    }
  }
  {
    const km = o.match(/\{T\}: Add an amount of \{([WUBRG])\} equal to your devotion to (white|blue|black|red|green)/i);
    if (km) {
      if (tapSick(inst)) return null;
      const k = (G.s && countPhrase(inst.controller, `your devotion to ${km[2].toLowerCase()}`, helpers, inst.iid)) || 0;
      return k > 0 ? { colors: [km[1].toUpperCase()], amount: k } : null;
    }
  }
  // Prismatic Lens, Manalith-likes with a paid upgrade: "{T}: Add {C}." plus "{1}, {T}: Add one mana of any color."
  {
    const fm = o.match(/(?:^|\n)\{T\}: Add (\{[WUBRGC]\})\.(?:\n|$)/);
    const pm = o.match(/(?:^|\n)\{(\d)\}, \{T\}: Add (one mana of any color|\{[WUBRGC]\}(?: or \{[WUBRGC]\})*)\.(?:\n|$)/);
    if (fm && pm && !(tapSick(inst))) {
      const paid = /any color/.test(pm[2]) ? ['W', 'U', 'B', 'R', 'G'] : pm[2].match(/\{([WUBRGC])\}/g).map((x) => x[1]);
      return { colors: [fm[1][1]], amount: 1, filterAlt: { colors: paid, amount: 1, activation: +pm[1] } };
    }
  }
  // what its printed lines can really make right now (Mox Opal's metalcraft, Study Hall's {1}, Phyrexian Tower's sacrifice)
  const use = usableMana(inst);
  rawUse = use;
  if (use) {
    if (tapSick(inst)) return null;
    if (!use.any) return use.filter ? { ...use.filter } : null;
    for (const l of use.dropped) o = o.replace(l, '');
  }
  // Signets and other filters: "{1}, {T}: Add {W}{U}." — pay {1} from another source, get both colors
  {
    const sg = o.match(/(?:^|\n)\{(\d)\}, \{T\}: Add ((?:\{[WUBRGC]\}){2,3})\./);
    if (sg && !/\{T\}: Add/.test(o.replace(sg[0], ''))) {
      const each = sg[2].match(/\{([WUBRGC])\}/g).map((x) => x[1]);
      return { colors: [...new Set(each)], amount: each.length, each, activation: +sg[1] };
    }
  }
  // Opal Palace: "{T}: Add {C}." and "{1}, {T}: Add one mana of any color in your commander's color identity." — a paid filter
  {
    const om = o.match(/(?:^|\n)\{(\d)\}, \{T\}: Add one mana of any color in your commander's color identity\./i);
    if (om) {
      if (tapSick(inst)) return null;
      const cols = commanderIdentity(inst.controller);
      const base = /(?:^|\n)\{T\}: Add \{C\}\./.test(o);
      if (!cols.length) return base ? { colors: ['C'], amount: 1 } : null;
      return { colors: base ? ['C'] : [], amount: base ? 1 : 0, filterAlt: { colors: cols, amount: 1, activation: +om[1] } };
    }
  }
  if (/(?:^|\n)\{T\}: Add one mana of any color in your commander's color identity/i.test(o)) {
    const cols = commanderIdentity(inst.controller);
    if (tapSick(inst)) return null;
    return cols.length ? { colors: cols, amount: 1 } : null;
  }
  // Orb of Dragonkind: "{1}, {T}: Add two mana in any combination of colors. Spend this mana only to cast Dragon spells or activate abilities of Dragons."
  {
    const om = o.match(/(?:^|\n)\{(\d)\}, \{T\}: Add (two|three) mana in any combination of colors\. Spend this mana only to cast ([A-Z][\w-]+) spells( or activate abilities of \3s)?\./);
    if (om) {
      if (tapSick(inst)) return null;
      return { colors: ['W', 'U', 'B', 'R', 'G'], amount: om[2] === 'three' ? 3 : 2, combo: true, activation: +om[1], onlyFor: om[3], ...(om[4] ? { abilitiesOf: om[3] } : {}) };
    }
  }
  // Interdimensional Web Watch: "{T}: Add two mana in any combination of colors. Spend this mana only to cast spells from exile."
  {
    const am = o.match(/(?:^|\n)\{T\}: Add (two|three) mana in any combination of colors\.(?: Spend this mana only to cast spells from exile\.)?/);
    if (am && !/Spend this mana only to cast (?:creature|[A-Z])/.test(o)) {
      if (tapSick(inst)) return null;
      return { colors: ['W', 'U', 'B', 'R', 'G'], amount: am[1] === 'three' ? 3 : 2, combo: true, ...(/only to cast spells from exile/.test(am[0]) ? { onlyFor: 'fromExile' } : {}) };
    }
  }
  // Thriving lands & co.: "{T}: Add {R} or one mana of the chosen color."
  {
    const tc = o.match(/(?:^|\n)\{T\}: Add \{([WUBRGC])\} or one mana of the chosen color\./);
    if (tc) {
      if (tapSick(inst)) return null;
      return { colors: [...new Set([tc[1], ...(inst.chosenColor ? [inst.chosenColor] : [])])], amount: 1 };
    }
  }
  // what it can make: from the card data, or read off its own "Add …" text when the data has none
  const produced0 = d.produced.length ? d.produced : (() => {
    const adds = (o.match(/Add [^.\n]*/g) || []).join(' ');
    const set = new Set((adds.match(/\{[WUBRGC]\}/g) || []).map((x) => x[1]));
    if (/mana of any (?:one )?color|any combination of colors/i.test(adds)) ['W', 'U', 'B', 'R', 'G'].forEach((x) => set.add(x));
    return [...set];
  })();
  // mana abilities other permanents give it (Abundant Growth on a Forest: {G} or any color)
  let produced = (() => {
    const g = grantedManaText(inst);
    if (!g) return produced0;
    const adds = (g.match(/Add [^.\n]*/g) || []).join(' ');
    const set = new Set([...produced0, ...(adds.match(/\{[WUBRGC]\}/g) || []).map((x) => x[1])]);
    if (/mana of any (?:one )?color|any combination of colors/i.test(adds)) ['W', 'U', 'B', 'R', 'G'].forEach((x) => set.add(x));
    return [...set];
  })();
  if (use) produced = produced.filter((x) => use.colors.has(x));
  // Selvala, Heart of the Wilds: "{G}, {T}: Add X mana in any combination of colors, where X is the greatest power among creatures you control."
  {
    const xm = o.match(/(?:^|\n)((?:\{[^}]+\})*),? ?\{T\}: Add X mana in any combination of colors, where X is ([^.]+)\./);
    if (xm && G.s) {
      if (tapSick(inst)) return null;
      const k = countPhrase(inst.controller, xm[2].replace(/^the /, ''), helpers, inst.iid) || 0;
      const act = (xm[1].match(/\{\d+\}/g) || []).reduce((a, x) => a + +x.slice(1, -1), 0) + (xm[1].match(/\{[WUBRGC]\}/g) || []).length;
      return k > act ? { colors: ['W', 'U', 'B', 'R', 'G'], amount: k, combo: true, ...(act ? { activation: act } : {}) } : null;
    }
  }
  if (tapSick(inst) && /\{T\}/.test(o)) {
    if (!isLand(inst)) return null;
  }
  // Gaea's Cradle, Priest of Titania, Cabal Coffers: "{T}: Add {G} for each …" (a {N} activation cost comes off the total)
  {
    const fe = o.match(/(?:^|\n)(?:\{(\d+)\}, )?\{T\}: Add (\{[WUBRGC]\}) for each ([^.]+)\./);
    if (fe && G.s) {
      const k = (countPhrase(inst.controller, fe[3], helpers, inst.iid) || 0) - (+fe[1] || 0);
      if (k > 0 || !(use && use.any)) return k > 0 ? { colors: [fe[2][1]], amount: k } : null;
    }
  }
  // Exotic Orchard, Fellwar Stone, Reflecting Pool: "Add one mana of any color that a land an opponent controls could produce."
  {
    const cp = o.match(/\{T\}: Add one mana of any (color|type) that a land (an opponent controls|you control|your opponents control) could produce/i);
    if (cp) {
      if (!G.s) return { colors: produced, amount: 1 };
      // what a land could produce — another Exotic Orchard included (it can produce whatever its opponents' lands could)
      const couldMake = (land, visiting) => {
        const cq = oracle(land).match(/\{T\}: Add one mana of any (?:color|type) that a land (an opponent controls|you control|your opponents control) could produce/i);
        const out = new Set();
        if (!cq) {
          const r = manaAbility({ ...land, tapped: false, sick: false });
          if (r) for (const v of [r, ...(r.alts || []), ...(r.filterAlt ? [r.filterAlt] : [])]) for (const col of v.colors || []) out.add(col);
          return out;
        }
        const ps = /you control/.test(cq[1]) && !/opponent/.test(cq[1]) ? [land.controller] : opponents(land.controller);
        for (const iid of ps.flatMap((k) => G.s.players[k].zones.battlefield)) {
          const x = G.s.cards[iid];
          if (!x || x.phasedOut || !isLand(x) || visiting.has(x.iid)) continue;
          for (const col of couldMake(x, new Set([...visiting, x.iid]))) out.add(col);
        }
        return out;
      };
      const set = couldMake(inst, new Set([inst.iid]));
      const cols = ['W', 'U', 'B', 'R', 'G', ...(cp[1] === 'type' ? ['C'] : [])].filter((x) => set.has(x));
      return cols.length ? { colors: cols, amount: 1 } : null;
    }
  }
  if (isLand(inst) && inst.eotManaGrant && G.s && inst.eotManaGrant.turn === G.s.turn) return { colors: inst.eotManaGrant.colors, amount: inst.eotManaGrant.amount }; // Glorious Sunrise
  if (isLand(inst)) {
    // bounce lands, Sol lands: "{T}: Add {W}{U}." makes both
    {
      const two = o.match(/(?:^|\n)\{T\}: Add ((?:\{[WUBRGC]\}){2,3})\./);
      if (two) {
        const each = two[1].match(/\{([WUBRGC])\}/g).map((x) => x[1]);
        return { colors: [...new Set(each)], amount: each.length, each };
      }
    }
    if (produced.length) {
      // a land that gained a basic land type (Eluge's flood counters make it an Island) taps for that color too
      const tl = typeLine(inst);
      const extra = Object.entries({ Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' }).filter(([k, v]) => tl.includes(k) && !produced.includes(v)).map(([, v]) => v);
      return { colors: [...produced, ...extra], amount: 1 };
    }
    {
      const tm = o.match(/(?:^|\n)\{T\}: Add ((?:\{[WUBRGC]\})+)\./);
      if (tm) {
        const syms = tm[1].match(/\{([WUBRGC])\}/g).map((x) => x[1]);
        return { colors: [...new Set(syms)], amount: syms.length };
      }
    }
    const t = typeLine(inst);
    const map = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
    const cs = Object.keys(map).filter((k) => t.includes(k)).map((k) => map[k]);
    return cs.length ? { colors: cs, amount: 1 } : null;
  }
  // Faeburrow Elder, Bloom Tender: one mana of each color among your permanents
  if (/\{T\}: For each color among permanents you control, add one mana of that color/i.test(o)) {
    const set = new Set();
    for (const iid of (G.s ? G.s.players[inst.controller].zones.battlefield : [])) {
      const x = G.s.cards[iid];
      if (x && !x.phasedOut) for (const col of DB[x.def].colors || []) set.add(col);
    }
    const each = ['W', 'U', 'B', 'R', 'G'].filter((x) => set.has(x));
    return each.length ? { colors: each, amount: each.length, each } : null;
  }
  // Black Lotus, Lion's Eye Diamond style: "Sacrifice <name>: Add three mana of any one color."
  {
    const nm = DB[inst.def].name.split(' // ')[0];
    const sm = o.split(nm).join('~').match(/(?:\{T\}, )?Sacrifice (?:this (?:artifact|token|permanent)|~): Add (one|two|three|\w+) mana of any (?:one )?color/);
    if (sm && !/Discard your hand/.test(o)) return { colors: ['W', 'U', 'B', 'R', 'G'], amount: { one: 1, two: 2, three: 3 }[sm[1]] || 1, sac: true };
  }
  if (!produced.length) return null;
  if (/\{T\}: Add [^.]+\. Spend this mana only to activate abilities/.test(o)) {
    const r = manaAbilityPlain(inst, o, produced);
    return r ? { ...r, onlyFor: 'abilities' } : r;
  }
  // Powerstone: "This mana can't be spent to cast a nonartifact spell." (artifact spells and any ability are fine)
  if (/\{T\}: Add [^.]+\. This mana can't be spent to cast (?:a )?nonartifact spells?/.test(o)) {
    const r = manaAbilityPlain(inst, o, produced);
    return r ? { ...r, onlyFor: 'artifactOrAbility' } : r;
  }
  // Freya Crescent: "{T}: Add {R}. Spend this mana only to cast an Equipment spell or activate an equip ability."
  if (/\{T\}: Add [^.]+\. Spend this mana only to cast (?:an )?Equipment spells? or activate (?:an )?equip abilit(?:y|ies)/.test(o)) {
    const r = manaAbilityPlain(inst, o, produced);
    return r ? { ...r, onlyFor: 'equipSpellOrAbility' } : r;
  }
  // Giada: "Spend this mana only to cast an Angel spell."
  // Vedalken Engineer: "Spend this mana only to cast artifact spells or activate abilities of artifacts."
  const only = o.match(/\{T\}: Add [^.]+\. Spend this mana only to cast (?:an? )?([A-Z][\w-]+|creature|artifact|instant or sorcery|noncreature) (?:creature )?spells?( or activate abilities of (?:artifacts|\1s))?/);
  if (only) {
    const r = manaAbilityPlain(inst, o, produced);
    return r ? { ...r, onlyFor: only[1], ...(only[2] ? { abilitiesOf: only[1] } : {}) } : r;
  }
  // any other limit, in the card's own words, when that's its only way of making mana (cast.js: spendFits)
  const lim = o.match(/(?:^|\n)\{T\}: Add [^.\n]+\. Spend this mana only ((?:to|on) [^.\n]+)/);
  if (lim && (o.replace(/"[^"]*"/g, '').match(/(?:^|\n)[^\n:]*: Add\b/g) || []).length === 1) {
    const r = manaAbilityPlain(inst, o, produced);
    return r && !r.onlyFor ? { ...r, onlyFor: `if:${lim[1]}` } : r;
  }
  return manaAbilityPlain(inst, o, produced);
}
function manaAbilityPlain(inst, o, produced) {
  let m = o.match(/\{T\}: Add ([^.]+)\./);
  // Ilysian Caryatid: "If you control a creature with power 4 or greater, add two mana of any one color instead."
  {
    const im = o.match(/If you control a creature with power (\d+) or greater, add (two|three) mana of any one color instead/i);
    if (im && G.s && G.s.players[inst.controller].zones.battlefield.some((i) => G.s.cards[i] && isCreature(G.s.cards[i]) && power(G.s.cards[i]) >= +im[1]))
      return { colors: produced.length ? produced : ['W', 'U', 'B', 'R', 'G'], amount: im[2] === 'three' ? 3 : 2 };
  }
  // Whisperer of the Wilds, Marwyn-likes: "Ferocious — {T}: Add {G}{G}. Activate only if you control a creature with power 4 or greater."
  {
    const fm = o.match(/(?:^|\n)(?:Ferocious — )?\{T\}: Add ((?:\{[WUBRGC]\}){2,})\. Activate only if you control a creature with power (\d+) or greater/);
    if (fm && G.s && G.s.players[inst.controller].zones.battlefield.some((i) => G.s.cards[i] && isCreature(G.s.cards[i]) && power(G.s.cards[i]) >= +fm[2])) {
      const syms = fm[1].match(/[WUBRGC]/g);
      return { colors: [...new Set(syms)], amount: syms.length };
    }
    // otherwise use the plain "{T}: Add {G}." line, not the conditional one
    if (fm) m = o.replace(fm[0], '').match(/\{T\}: Add ([^.]+)\./);
  }
  if (m) {
    let amount = 1;
    // "{T}: Add two mana of any one color." (Vedalken Engineer, Gilded Lotus-style)
    const am = m[1].match(/^(two|three|four|five) mana of any one color$/i);
    if (am) return { colors: produced.length ? produced : ['W', 'U', 'B', 'R', 'G'], amount: { two: 2, three: 3, four: 4, five: 5 }[am[1].toLowerCase()] };
    // Rivaz of the Claw: "{T}: Add two mana in any combination of colors."
    const cm = m[1].match(/^(two|three|four|five) mana in any combination of colors$/i);
    if (cm) return { colors: ['W', 'U', 'B', 'R', 'G'], amount: { two: 2, three: 3, four: 4, five: 5 }[cm[1].toLowerCase()] };
    const syms = m[1].match(/\{[WUBRGC]\}/g);
    if (syms && !/\bor\b/.test(m[1]) && /^(\{[WUBRGC]\})+$/.test(m[1].replace(/\s/g, ''))) amount = syms.length;
    // Timeless Lotus, Jegantha: "{T}: Add {W}{U}{B}{R}{G}." — one of each, not five of any
    const noGeneric = /This mana can't be spent to pay generic mana costs/i.test(o) ? { noGeneric: true } : {};
    if (amount > 1 && syms && new Set(syms).size > 1) return { colors: produced, amount, each: syms.map((x) => x[1]), ...noGeneric };
    // The Eternity Elevator: "{T}: Add {C}{C}{C}." is colorless even if a station section makes colors (Scryfall's produced list has both)
    if (syms && new Set(syms).size === 1 && (o.match(/: Add /g) || []).length === 1 && /^(\{[WUBRGC]\})+$/.test(m[1].replace(/\s/g, ''))) return { colors: [syms[0][1]], amount, ...noGeneric };
    return { colors: produced, amount, ...noGeneric };
  }
  // Signets and filters: "{1}, {T}: Add {R}{G}." nets one extra mana of those colors
  if ((m = o.match(/\{1\}, \{T\}: Add (\{[WUBRGC]\})(\{[WUBRGC]\})/))) return { colors: produced, amount: 1 };
  // Treasure-like: "{T}, Sacrifice this artifact: Add one mana of any color."
  if (/\{T\}, Sacrifice (?:this (?:artifact|token|permanent)|~|it): Add/.test(o) || /^Sacrifice (?:this (?:artifact|token|permanent)|~): Add/m.test(o)) return { colors: produced, amount: 1, sac: true };
  return null;
}

// Pay a cost with sources [{iid, colors, amount, sac?}]. Returns {payers:[iid], x} or null.
// Signets cost {1} to activate: try paying with no signets, then with more of them switched on
// Auto-tapping that keeps your other spells castable: if the cheapest way to pay would strand a card in your hand
// (or your commander) that you could otherwise also cast, pick a payment that leaves it castable.
// Mycosynth Lattice: "Players may spend mana as though it were mana of any color." Colored symbols become generic.
function latticeMana(who) {
  if (!G.s) return false;
  for (const pid of Object.keys(G.s.players)) for (const i of grantSources(pid, 'latticeMana')) {
    const x = G.s.cards[i];
    if (x && !x.phasedOut && !x.faceDown && PRINTED_RE.latticeMana.test((DB[x.def].faces[x.face || 0] || {}).oracle || '') && !abilitiesGone(x) && (x.controller === who || /Players may spend mana as though/i.test((DB[x.def].faces[x.face || 0] || {}).oracle || ''))) return true;
  }
  return false;
}
function anyColorCost(cost) {
  let gen = 0;
  const keep = [];
  for (const sym of String(cost || '').match(/\{[^}]+\}/g) || []) {
    const v = sym.slice(1, -1);
    if (/^\d+$/.test(v)) gen += +v;
    else if (/^[WUBRG](?:\/[WUBRG])?$|^2\/[WUBRG]$/.test(v)) gen += /^2\//.test(v) ? 2 : 1;
    else keep.push(sym);
  }
  return keep.join('') + (gen ? `{${gen}}` : '');
}
const payerOf = (sources) => { for (const x of sources || []) { const c = G.s && G.s.cards[x.iid]; if (c) return c.controller || c.owner; } return null; };
export function payCostKeep(cost, sources, opts = {}, pid) {
  if (cost && latticeMana(pid || payerOf(sources))) cost = anyColorCost(cost);
  const best = payCost(cost, sources, opts);
  if (!best || !G.s || !pid) return best;
  const seen = new Set();
  const others = [];
  for (const z of ['hand', 'command']) {
    for (const iid of G.s.players[pid].zones[z]) {
      const h = G.s.cards[iid];
      if (!h || iid === opts.self || isLand(h)) continue;
      const mc = (DB[h.def].manaCost || '').replace(/\{X\}/g, '');
      if (!mc || seen.has(mc)) continue;
      seen.add(mc);
      others.push({ mc, cmc: DB[h.def].cmc || 0 });
    }
  }
  if (!others.length || !best.payers) return best;
  const both = (h) => !!payCost(cost + h.mc, sources, { ...opts, nodeCap: 6000 });
  const keepable = others.filter(both);
  if (!keepable.length) return best;
  const score = (P) => {
    const used = new Set(P.payers || []);
    const rest = sources.filter((m) => !used.has(m.iid));
    return keepable.reduce((a, h) => a + (payCost(h.mc, rest, { nodeCap: 6000 }) ? 10 + h.cmc : 0), 0);
  };
  let pick = best;
  let top = score(best);
  const max = keepable.reduce((a, h) => a + 10 + h.cmc, 0);
  // try leaving out each source the cheapest payment used, twice over
  for (let round = 0; round < 3 && top < max; round++) {
    let improved = false;
    for (const u of new Set(pick.payers)) {
      const alt = payCost(cost, sources.filter((m) => m.iid !== u && !(pick.avoid || []).includes(m.iid)), opts);
      if (!alt) continue;
      const sc = score(alt);
      if (sc > top) {
        pick = { ...alt, avoid: [...(pick.avoid || []), u] };
        top = sc;
        improved = true;
      }
    }
    if (!improved) break;
  }
  return pick;
}

function signetChainOk(on, genericUnits) {
  const ids = new Set(on.map((s) => s.iid));
  let spendable = genericUnits.filter((u) => !ids.has(u)).length;
  const left = on.map((s) => ({ act: s.activation, gives: genericUnits.filter((u) => u === s.iid).length }));
  left.sort((a, b) => b.gives - a.gives);
  for (const s of left) {
    if (spendable < s.act) return false;
    spendable += s.gives - s.act;
  }
  return true;
}
// Phyrexian mana ({U/P}): paid with mana when possible, otherwise with 2 life each (cheapest first)
export function payCost(cost, sources, opts = {}) {
  if (cost && latticeMana(payerOf(sources))) cost = anyColorCost(cost);
  const r = payCostMana(cost, sources, opts);
  const phy = String(cost || '').match(/\{[WUBRGC]\/P\}|\{P\/[WUBRGC]\}/gi) || [];
  if (r || !phy.length || opts.noPhyLife) return r;
  let life = opts.life;
  if (life === undefined && G.s) {
    const owner = sources.map((s) => (s.iid && !String(s.iid).startsWith('pool:') ? G.s.cards[s.iid] : null)).find(Boolean);
    const pid = opts.pid || (owner && owner.controller);
    if (pid && G.s.players[pid]) life = G.s.players[pid].life;
  }
  for (let k = 1; k <= phy.length; k++) {
    if (life !== undefined && life - 2 * k < 1) break; // never pay yourself to 0
    let rest = String(cost);
    for (let i = 0; i < k; i++) rest = rest.replace(phy[i], '');
    const rr = payCostMana(rest, sources, opts);
    if (rr && !costBan('life')) return { ...rr, phyLife: 2 * k };
  }
  return null;
}
function payCostMana(cost, sources, opts = {}) {
  const filters = sources.filter((s) => s.activation || s.filterAlt).map((s) => (s.filterAlt ? { ...s, ...s.filterAlt, filterAlt: undefined, kind: '' } : s));
  const plain = sources.filter((s) => !s.activation);
  let best = payCostRaw(cost, plain, opts);
  if (!filters.length) return best;
  // Signets and filter lands ({1}, {T}: Add two mana) are worth using when they mean tapping no more permanents than
  // paying without them would (they turn one land's mana into two, or fix colors): ties go to them, since the lands
  // they leave untapped are the more flexible mana. Treasures and pain count against a payment.
  const tapScore = (r) => new Set([...(r.payers || []), ...(r.filtersOn || [])]).size + 10 * (r.sacs || []).length + 0.5 * (r.pains || []).length;
  const plainOk = !!best;
  let bestScore = best ? tapScore(best) : Infinity;
  const n = Math.min(filters.length, plainOk ? 4 : 6);
  for (let mask = 1; mask < 1 << n && !(best && !plainOk); mask++) {
    const on = filters.filter((_, k) => mask & (1 << k));
    const plainHere = plain.filter((p) => !on.some((o) => o.iid === p.iid));
    const extra = on.reduce((a, s) => a + s.activation, 0);
    const tryPay = (strict) => payCostRaw(cost, [...plainHere, ...on.map((s) => ({ ...s, kind: '', ...(strict ? { noGeneric: true } : {}) }))], { ...opts, extraGeneric: (opts.extraGeneric || 0) + extra, signets: on.map((s) => s.iid), nodeCap: 4000 });
    // filter lands: their activation has to come from another source, so first try keeping their own mana off the generic part
    const fixLeft = (r0) => (r0 && !sources.some((s0) => s0.noGeneric) ? { ...r0, leftover: (r0.leftover || []).map((l) => l.replace(/@nogeneric$/, '')) } : r0);
    let r = fixLeft(tryPay(true)); // signets and filter lands: their activation has to come from other mana, so first keep their own mana off the generic part
    if (!r || !signetChainOk(on, r.genericUnits || [])) r = tryPay(false);
    if (!r) continue;
    // a signet can't pay for its own activation, but it can pay for another one: a land pays signet A, A's mana pays
    // signet B, and so on. Activate them in order, paying each from the generic mana of lands and signets already on.
    if (!signetChainOk(on, r.genericUnits || [])) continue;
    const cand = { ...r, filtersOn: on.map((s2) => s2.iid) }; // Opal Palace: which sources were used in their paid (colored) mode
    // every switched-on filter has to actually be used, or it's just a wasted tap
    if (on.some((s2) => !(r.payers || []).includes(s2.iid))) continue;
    const sc = tapScore(cand);
    if (!best || sc <= bestScore) { best = cand; bestScore = sc; }
  }
  return best;
}
// Mana payment, optimised: colored pips are matched by a small search that minimises a "cost" of tapping each
// source (keep dual lands, rocks with other uses, creatures and Treasures for later; avoid pain), then generic mana
// is paid with whatever is least valuable to keep, saving the colors still needed for the rest of the hand.
function payCostRaw(cost, sources, opts = {}) {
  const c = parseCost(cost);
  const extra = opts.extraGeneric || 0;
  const units = [];
  for (const s of sources) {
    if (s.each) for (const col of s.each) units.push({ iid: s.iid, colors: [col], sac: !!s.sac, kind: s.kind || '', act: !!s.activation, multi: true, noGeneric: !!s.noGeneric });
    else for (let k = 0; k < s.amount; k++) units.push({ iid: s.iid, colors: s.colors, sac: !!s.sac, kind: s.kind || '', pain: s.pain || null, energy: s.energy || null, energyNeed: s.energyNeed || 0, multi: s.amount > 1, restricted: !!s.restricted, noGeneric: !!s.noGeneric });
  }
  // quick no: not enough mana at all, or a color nobody makes
  if (units.length < c.pips.length + c.generic + extra + (opts.minX || 0) * c.x) return null;
  for (const pip of c.pips) if (!pip.includes('ANY') && !pip.includes('2GEN') && !units.some((u) => u.colors.some((col) => pip.includes(col)))) return null;
  const pains = [];
  const ALL = ['C', 'W', 'U', 'B', 'R', 'G'];
  const hurts = (u, want) => !!(u.pain && u.pain.length && !u.colors.some((col) => want.includes(col) && !u.pain.includes(col)));
  // energy-powered mana (Aether Hub's colored mana, Servant of the Conduit): which units have to spend {E}
  const energies = [];
  const needsE = (u, want) => !!(u.energy && u.energy.length && !u.colors.some((col) => want.includes(col) && !u.energy.includes(col)));
  const cardOf = (iid) => (G.s && !String(iid).startsWith('pool:') ? G.s.cards[iid] : null);
  // colors the controller still needs for other cards in hand (keep those sources for later)
  const owner = (units.map((u) => cardOf(u.iid)).find(Boolean) || {}).controller;
  const need = {};
  if (owner && G.s) {
    for (const iid of G.s.players[owner].zones.hand) {
      const h = G.s.cards[iid];
      if (!h || h.iid === opts.self) continue;
      for (const m of (DB[h.def].manaCost || '').matchAll(/\{([WUBRG])\}/g)) need[m[1]] = (need[m[1]] || 0) + 1;
    }
  }
  const supply = {};
  for (const u of units) for (const col of u.colors) supply[col] = (supply[col] || 0) + 1;
  // what it costs to spend this unit (lower is better)
  const srcCost = new Map();
  const needTotal = c.pips.length + c.generic + extra + (opts.minX || 0) * c.x;
  const perSrc = new Map();
  for (const u of units) perSrc.set(u.iid, (perSrc.get(u.iid) || 0) + 1);
  const baseCost = (u) => {
    if (srcCost.has(u.iid)) return srcCost.get(u.iid);
    let v = 0;
    if (u.kind === 'pool') v = -100;
    else if (u.kind === 'convoke') v = 30;
    else if (u.kind === 'improvise') v = 25;
    else if (u.kind === 'delve') v = 35;
    else if (u.kind === 'lifeC') v = 60; // Channel (Yavimaya Bloomsage): life is the last resort
    else if (u.kind === 'waterbend') v = cardOf(u.iid) && isCreature(cardOf(u.iid)) ? 9 : 5;
    else {
      const cc = cardOf(u.iid);
      if (u.sac) v += 40; // Treasures, Lotus Petal
      // mana creatures: kept back by default (they can still attack or block); the setting can make them go first
      if (cc && isCreature(cc)) v += G.settings && G.settings.dorks === 'first' && cc.controller === 'p' ? -2 : 6;
      if (cc && !isLand(cc)) v += 0.5;
      // sources with other things to do (utility lands, rocks with abilities)
      if (cc && /(?:^|\n)[^\n:]*\{[^}]+\}[^\n:]*: (?!Add\b)/.test(oracle(cc))) v += 3;
      if (!u.restricted) v += (u.colors.length - 1) * 1.2; // keep flexible sources
      if (u.colors.every((col) => col === 'C')) v -= 1; // colorless rocks pay generic first
      if (u.multi) v -= (perSrc.get(u.iid) || 1) > needTotal ? -1.5 : 0.6; // one tap, several mana (Sol Ring, bounce lands) — unless most of it would go to waste
      if (u.restricted) v -= 8; // mana that can only pay for some things: spend it whenever it's allowed
      if (u.act) v -= 4;
      if (u.noGeneric) v -= 10; // mana that can't pay generic (Jegantha, a filter land's own output) goes to colored pips first
    }
    srcCost.set(u.iid, v);
    return v;
  };
  const unitCost = (u, want, tapped) => {
    if (tapped.has(u.iid) && u.multi) return -50; // the source already made this mana
    let v = baseCost(u);
    if (want && hurts(u, want)) v += 12;
    if (want && needsE(u, want)) v += 8;
    return v;
  };
  // --- colored pips: search for the cheapest assignment
  const pips = c.pips.filter((p) => !p.includes('ANY'));
  const anyPips = c.pips.length - pips.length;
  const cands = pips.map((pip) => {
    const want = pip.filter((p) => p !== '2GEN');
    return units.map((u, k) => k).filter((k) => units[k].colors.some((col) => want.includes(col)));
  });
  const orderIdx = pips.map((_, i) => i).sort((a, b) => cands[a].length - cands[b].length);
  let best = null;
  let nodes = 0;
  const used = new Array(units.length).fill(false);
  const pick = new Array(pips.length).fill(-1);
  const tapped = new Map();
  const dfs = (d, acc, gen2) => {
    if (++nodes > (opts.nodeCap || 40000)) return;
    if (best && acc >= best.cost) return;
    if (d === orderIdx.length) {
      best = { cost: acc, pick: [...pick], gen2 };
      return;
    }
    const pi = orderIdx[d];
    const want = pips[pi].filter((p) => p !== '2GEN');
    const opts2 = cands[pi].filter((k) => !used[k]).map((k) => ({ k, v: unitCost(units[k], want, tapped) })).sort((a, b) => a.v - b.v);
    for (const { k, v } of opts2) {
      used[k] = true;
      pick[pi] = k;
      tapped.set(units[k].iid, (tapped.get(units[k].iid) || 0) + 1);
      dfs(d + 1, acc + v, gen2);
      if (tapped.get(units[k].iid) === 1) tapped.delete(units[k].iid);
      else tapped.set(units[k].iid, tapped.get(units[k].iid) - 1);
      used[k] = false;
      pick[pi] = -1;
    }
    // {2/W}: pay two generic instead
    if (pips[pi].includes('2GEN')) dfs(d + 1, acc + 4, gen2 + 2);
  };
  dfs(0, 0, 0);
  if (!best) return null;
  const finalUsed = new Array(units.length).fill(false);
  const tappedSet = new Set();
  const paidAs = new Map(); // source -> the color one of its units paid a colored pip with
  best.pick.forEach((k, pi) => {
    if (k < 0) return;
    finalUsed[k] = true;
    tappedSet.add(units[k].iid);
    paidAs.set(units[k].iid, units[k].colors.find((col) => pips[pi].includes(col)));
    if (hurts(units[k], pips[pi].filter((p) => p !== '2GEN'))) pains.push(units[k].iid);
    if (needsE(units[k], pips[pi].filter((p) => p !== '2GEN'))) energies.push({ iid: units[k].iid, n: units[k].energyNeed || 1 });
  });
  // --- generic (and snow/any pips), then X
  const remaining = new Set(units.map((u, k) => k).filter((k) => !finalUsed[k]));
  const genericCost = (k) => {
    const u = units[k];
    if (tappedSet.has(u.iid) && u.multi) return -50;
    let v = baseCost(u) + (hurts(u, ALL) ? 12 : 0) + (needsE(u, ALL) ? 8 : 0);
    // keep colors that the rest of the hand needs and are in short supply
    for (const col of u.colors) if (col !== 'C' && need[col]) v += Math.min(3, need[col] / Math.max(1, supply[col])) / u.colors.length;
    return v;
  };
  let wbLeft = opts.waterbend || 0;
  const takeCheapest = () => {
    let bk = -1;
    let bv = Infinity;
    for (const k of remaining) {
      if (units[k].kind === 'waterbend' && wbLeft <= 0) continue;
      if (units[k].noGeneric) continue; // Jegantha
      const v = genericCost(k);
      if (v < bv) {
        bv = v;
        bk = k;
      }
    }
    if (bk < 0) return -1;
    remaining.delete(bk);
    if (units[bk].kind === 'waterbend') wbLeft--;
    finalUsed[bk] = true;
    tappedSet.add(units[bk].iid);
    if (hurts(units[bk], ALL)) pains.push(units[bk].iid);
    if (needsE(units[bk], ALL)) energies.push({ iid: units[bk].iid, n: units[bk].energyNeed || 1 });
    for (const col of units[bk].colors) supply[col] = Math.max(0, (supply[col] || 0) - 1);
    return bk;
  };
  const generic = Math.max(0, c.generic + best.gen2 + extra) + anyPips;
  const genericUnits = [];
  for (let k = 0; k < generic; k++) {
    const bk = takeCheapest();
    if (bk < 0) return null;
    genericUnits.push(units[bk].iid);
  }
  let x = 0;
  if (c.x && opts.maxX) {
    const left = remaining.size;
    x = Math.floor(Math.min(left, opts.maxX * c.x) / c.x);
    for (let k = 0; k < x * c.x; k++) takeCheapest();
  }
  if (c.x && x < (opts.minX ?? 1) && opts.maxX) return null;
  const payers = [];
  const sacs = [];
  const special = [];
  finalUsed.forEach((u, k) => {
    if (!u) return;
    if (units[k].kind) special.push({ iid: units[k].iid, kind: units[k].kind });
    else payers.push(units[k].iid);
    if (units[k].sac) sacs.push(units[k].iid);
  });
  const unitsUsed = units.filter((u, k) => finalUsed[k]).map((u) => u.iid);
  if (opts.signets && opts.signets.some((i) => !unitsUsed.includes(i))) return null;
  // Mana a tapped source made but this cost didn't need (Sol Ring for a one-drop): it goes to the mana pool.
  // A source whose units can each be any of several colors (Gilded Lotus) leaves mana of the color it was used for.
  const leftover = [];
  const usedSrc = new Set(payers);
  units.forEach((u, k) => {
    if (finalUsed[k] || u.kind || u.restricted || u.sac || !usedSrc.has(u.iid)) return;
    if (u.noGeneric) return void leftover.push(u.colors[0] + '@nogeneric'); // Jegantha's mana keeps its restriction
    if (u.colors.length === 1) return void leftover.push(u.colors[0]);
    const spent = units.find((v, j) => finalUsed[j] && v.iid === u.iid);
    leftover.push(paidAs.get(u.iid) || (spent && spent.colors.length === 1 ? spent.colors[0] : 'ANY'));
  });
  return { payers, x, sacs: [...new Set(sacs)], special, pains: [...new Set(pains)], energies, unitsUsed, genericUnits, leftover };
}

export function totalMana(sources) {
  // a signet nets one mana (two out, one in)
  return sources.reduce((a, s) => a + s.amount - (s.activation || 0), 0);
}

// ------------------------------------------------------------ combat
const LANDWALK = { swampwalk: 'Swamp', islandwalk: 'Island', forestwalk: 'Forest', mountainwalk: 'Mountain', plainswalk: 'Plains', desertwalk: 'Desert' };

// Space sculptor (Space Beleren): creatures live in the alpha, beta or gamma sector.
export const SECTORS = ['alpha', 'beta', 'gamma'];
export const SECTOR_SIGN = { alpha: 'α', beta: 'β', gamma: 'γ' };
export function sculptors() {
  if (!G.s) return [];
  const out = [];
  for (const pid of seats()) for (const i of G.s.players[pid].zones.battlefield) {
    const c = G.s.cards[i];
    if (c && !c.phasedOut && /(?:^|\n)Space sculptor\b/i.test(oracle(c))) out.push(c);
  }
  return out;
}

// "can't be blocked this turn except by artifact creatures and/or red creatures / by Walls / by black creatures / by creatures with flying"
function blockerFits(b, phrase) {
  if (hasKw(b, phrase)) return true;
  return String(phrase).split(/\s*(?:and\/or|,|\bor\b)\s*/).filter(Boolean).some((p) => {
    if (/^creature tokens?$/.test(p.trim())) return !!b.token;
    const q = p.trim().replace(/^(?:creatures? with )/, '').replace(/\s*creatures?$/, '').trim();
    const col = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[q];
    if (col) return colorsOf(b).includes(col);
    if (/^(?:artifact|enchantment|legendary|snow)$/.test(q)) return new RegExp('\\b' + q + '\\b', 'i').test(typeLine(b));
    return hasKw(b, q) || hasSubtype(b, (q[0] || '').toUpperCase() + q.slice(1).replace(/s$/, ''));
  });
}
// While a plan is being made the same pairs are asked about hundreds of times
export function canBlock(blocker, attacker) {
  if (readCache.on && blocker && attacker) {
    const b = cacheTwin(blocker), a = cacheTwin(attacker);
    const same = (x, y) => x === y || (x.grants === y.grants && x.eotGrants === y.eotGrants && x.ntGrants === y.ntGrants && x.auraBuffs === y.auraBuffs && x.eot === y.eot);
    if (b && a && same(b, blocker) && same(a, attacker)) {
      const m = readCache.block || (readCache.block = new Map()), k = `${b.iid}|${a.iid}|${blocker.tapped ? 1 : 0}${blocker.attacking ? 1 : 0}${attacker.attacking ? 1 : 0}${attacker.tapped ? 1 : 0}`;
      let v = m.get(k);
      if (v === undefined) m.set(k, (v = canBlockRaw(blocker, attacker)));
      return v;
    }
  }
  return canBlockRaw(blocker, attacker);
}
const NO_BLOCKS = /(?:^|\n)(?:All )?creatures( your opponents control| you control)? can't block(?: this turn)?\.?(?:$|\n)/i;
// Bedlam & co. on the battlefield (worked out once per plan)
function blockBans() {
  if (readCache.on && readCache.bans) return readCache.bans;
  const l = [];
  for (const P of Object.values(G.s.players)) for (const i of P.zones.battlefield || []) {
    const x = G.s.cards[i];
    if (!x || x.phasedOut) continue;
    const o = oracle(x);
    if (!o.includes("can't block")) continue;
    const bm = o.match(NO_BLOCKS);
    if (bm && !abilitiesGone(x)) l.push({ x, who: bm[1] ? (/opponents/i.test(bm[1]) ? 'foes' : 'mine') : 'all' });
  }
  if (readCache.on) readCache.bans = l;
  return l;
}
function canBlockRaw(blocker, attacker) {
  if (!isCreature(blocker) || held(blocker) || (blocker.tapped && !(G.s && G.s.players[blocker.controller] && G.s.players[blocker.controller].zones.battlefield.some((i) => { const x = G.s.cards[i]; return x && !x.phasedOut && /(?:^|\n)Tapped creatures you control can block as though they were untapped/.test((DB[x.def].faces[0] || {}).oracle || '') && !abilitiesGone(x); }))) || blocker.pacifiedBy || blocker.phasedOut) return false;
  if (G.s && hostLock(blocker, 'block', attacker || null)) return false;
  if (G.s && blocker.detainedUntil && blocker.detainedUntil > G.s.turn) return false;
  if (G.s && G.s.sectorBlockTurn === G.s.turn && attacker && blocker.sector !== attacker.sector) return false;
  if (G.s && blocker.noBlockUntil && blocker.noBlockUntil > G.s.turn) return false;
  if (blocker.cantBlockTurn === (G.s && G.s.turn)) return false;
  if (G.s && attacker && attacker.onlyDefendersBlock === G.s.turn && !hasKw(blocker, 'defender')) return false;
  if (G.s && attacker && blocker.noBlockIids && blocker.noBlockIids.turn === G.s.turn && blocker.noBlockIids.ids.includes(attacker.iid)) return false;
  { const rv = G.s && G.s.river; if (rv && rv.turn === G.s.turn && attacker && rv.pick[attacker.iid] && !hasKw(blocker, 'flying') && !rv[rv.pick[attacker.iid]].includes(blocker.iid)) return false; } // Raging River
  if (blocker.cantBlockWhile && G.s && G.s.cards[blocker.cantBlockWhile] && G.s.cards[blocker.cantBlockWhile].zone === 'battlefield') return false; // There and Back Again
  if (attacker && blocker.dutyVs && (blocker.counters || {}).duty > 0 && attacker.controller === blocker.dutyVs) return false; // Immortal Obligation
  if (G.s && G.s.noBlocksTurn === G.s.turn) return false;
  const bo = oracle(blocker);
  if ((/(?:^|\n|\. )(?:~|This creature|[A-Z][^.\n]*?) can't block\.?/.test(bo) && !/can't block (?:creatures with|unless|if|alone|[a-z]+ creatures|[A-Z][a-z]+s\b)/i.test(bo)) || hasKw(blocker, 'decayed') || blocker.suspected) return false;
  if ((blocker.grants || []).includes('unleashed') && (blocker.counters || {})['+1/+1']) return false;
  // Bedlam: "Creatures can't block." (also "Creatures your opponents control can't block", "Creatures you control can't block")
  if (G.s && blockBans().some((q) => q.who === 'all' || (q.who === 'foes' ? blocker.controller !== q.x.controller : blocker.controller === q.x.controller))) return false;
  if (/can't (?:attack or )?block/.test(bo)) {
    if (/can't (?:attack or )?block (?:unless|if)/i.test(bo) && G.blockUnless && !G.blockUnless(blocker)) return false;
    if (/(?:^|\n)(?:~|This creature|[A-Z][^.\n]*?) can't attack or block\.?(?:$|\n)/.test(bo) && !/(?:^|\n)(?:Enchanted|Equipped|Each|Creatures) [^.\n]*can't attack or block/.test(bo)) return false;
    // Gibbering Hyenas: "can't block black creatures"; Spitfire Handler: "can't block creatures with power greater than its power"
    const nb = attacker && bo.match(/(?:^|\n)(?:~|This creature|[A-Z][^.\n]*?) can't block (white|blue|black|red|green|artifact) creatures(?: with power (\d+) or greater)?/);
    if (nb && (COLOR_WORDS[nb[1]] ? colorsOf(attacker).includes(COLOR_WORDS[nb[1]]) : isType(attacker, 'Artifact')) && (!nb[2] || power(attacker) >= +nb[2])) return false;
    const np = attacker && bo.match(/(?:^|\n)(?:~|This creature|[A-Z][^.\n]*?) can't block creatures with power (?:(\d+) or (greater|less)|(greater) than)/);
    if (np && (np[3] ? power(attacker) > power(blocker) : np[2] === 'greater' ? power(attacker) >= +np[1] : power(attacker) <= +np[1])) return false;
  }
  if (/(?:^|\n)(?!Creatures with )[^\n]*can block only creatures with flying/i.test(bo) && !hasKw(attacker, 'flying')) return false;
  if (G.s && hasKw(blocker, 'flying') && !hasKw(attacker, 'flying') && standing(/^creatures with flying can block only creatures with flying/i).length) return false; // Dense Canopy
  if (hasKw(blocker, 'shadow') && !hasKw(attacker, 'shadow')) return false;
  const ao = oracle(attacker);
  if (hasKw(attacker, 'flying') && !hasKw(blocker, 'flying') && !hasKw(blocker, 'reach') && !((bo.match(/can block ([A-Z][a-z]+?)s as though it had reach/) || [])[1] && hasSubtype(attacker, bo.match(/can block ([A-Z][a-z]+?)s as though it had reach/)[1]))) return false;
  if (hasKw(attacker, 'shadow') && !hasKw(blocker, 'shadow') && !/can block creatures with shadow as though/i.test(bo)) return false; // (Wall of Diffusion, Aetherflame Wall)
  if (hasKw(attacker, 'horsemanship') && !hasKw(blocker, 'horsemanship')) return false;
  if (hasKw(attacker, 'fear') && !isType(blocker, 'Artifact') && !colorsOf(blocker).includes('B')) return false;
  if (hasKw(attacker, 'intimidate') && !isType(blocker, 'Artifact') && !colorsOf(blocker).some((c) => colorsOf(attacker).includes(c))) return false;
  if (hasKw(attacker, 'skulk') && power(blocker) > power(attacker)) return false;
  if (ringLevel(attacker) >= 1 && power(blocker) > power(attacker)) return false;
  // Herald of Secret Streams: "Creatures you control with +1/+1 counters on them can't be blocked."
  if (G.s && attacker.controller && G.s.players[attacker.controller].zones.battlefield.some((i) => {
    const x = G.s.cards[i];
    if (!x || x.phasedOut || abilitiesGone(x)) return false;
    if (!((attacker.counters || {})['+1/+1'] > 0)) return false;
    const um = oracle(x).match(/(?:^|\n)(Other )?creatures you control with (?:a |one or more )?\+1\/\+1 counters? on (?:them|it) can't be blocked/i);
    return !!um && !(um[1] && x.iid === attacker.iid) && ((attacker.counters || {})['+1/+1'] || 0) > 0;
  })) return false; // the Ring: can't be blocked by creatures with greater power
  for (const [kw, land] of Object.entries(LANDWALK)) {
    if (hasKw(attacker, kw) && G.s && standing(/^creatures with (\w+walk|landwalk abilities) can be blocked as though they didn't have (?:\1|those abilities)/i).some((r) => r.m[1].toLowerCase() === kw || /^landwalk/i.test(r.m[1]))) continue; // Great Wall, Lord Magnus, Gosta Dirk
    if (hasKw(attacker, kw) && G.s && G.s.players[blocker.controller].zones.battlefield.some((i) => G.s.cards[i] && typeLine(G.s.cards[i]).includes(land))) return false;
  }
  // Magnigoth Treefolk
  if (G.s && /For each basic land type among lands you control, this creature has landwalk of that type/i.test(oracle(attacker))) { const has = (p, t) => G.s.players[p] && G.s.players[p].zones.battlefield.some((i) => G.s.cards[i] && isLand(G.s.cards[i]) && hasSubtype(G.s.cards[i], t)); if (BASICS.some((t) => has(attacker.controller, t) && has(blocker.controller, t))) return false; }
  // snow landwalk, snow swampwalk (Zombie Musher, Legions of Lim-Dûl)
  if (G.s && /(?:^|\n)Snow (?:land|swamp|island|forest|mountain|plains)walk/i.test(oracle(attacker))) { const t = oracle(attacker).match(/(?:^|\n)Snow (\w+?)walk/i)[1].toLowerCase(); if (G.s.players[blocker.controller].zones.battlefield.some((i) => { const x = G.s.cards[i], tl = x ? typeLine(x) : ''; return /\bSnow\b/.test(tl) && new RegExp(`\\b${t}\\b`, 'i').test(tl); })) return false; }
  // legendary landwalk, nonbasic landwalk
  if (G.s && (hasKw(attacker, 'legendary landwalk') || hasKw(attacker, 'nonbasic landwalk'))) {
    const leg = hasKw(attacker, 'legendary landwalk');
    if (G.s.players[blocker.controller].zones.battlefield.some((i) => { const x = G.s.cards[i]; if (!x) return false; const tl = typeLine(x); return /\bLand\b/.test(tl) && (leg ? /\bLegendary\b/.test(tl) : !/\bBasic\b/.test(tl)); })) return false;
  }
  // Security Bypass: "As long as enchanted creature is attacking alone, it can't be blocked."
  if (G.s && G.s.combat && (G.s.combat.attackers || []).length === 1 && G.s.combat.attackers[0] === attacker.iid && Object.values(G.s.cards).some((x) => x.attachedTo === attacker.iid && x.zone === 'battlefield' && !abilitiesGone(x) && /(?:^|\n)As long as enchanted creature is attacking alone, it can't be blocked/i.test(oracle(x)))) return false;
  // Whispersilk Cloak, Rogue's Passage-style grants: "Equipped creature can't be blocked and has shroud." / "Enchanted creature can't be blocked."
  if (G.s && Object.values(G.s.cards).some((x) => x.attachedTo === attacker.iid && x.zone === 'battlefield' && !abilitiesGone(x) && /(?:^|\n)(?:Equipped|Enchanted) creature (?:gets [+-]\d+\/[+-]\d+,? (?:and )?)?can't be blocked(?:\.| and )/i.test(oracle(x)))) return false;
  // Steel of the Godhead: "As long as enchanted creature is blue, it gets +1/+1 and can't be blocked."
  if (G.s && Object.values(G.s.cards).some((x) => { if (x.attachedTo !== attacker.iid || x.zone !== 'battlefield' || abilitiesGone(x)) return false; const q = oracle(x).match(/(?:^|\n)As long as enchanted creature is (white|blue|black|red|green), it (?:gets [+-]\d+\/[+-]\d+ and )?can't be blocked\./i); return !!q && colorsOf(attacker).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[q[1].toLowerCase()]); })) return false;
  if (attacker.unblockableUntil && G.s && attacker.unblockableUntil > G.s.turn) return false; // Sly Instigator: until your next turn
  if (G.s && attacker.notBlockedBy && attacker.notBlockedBy.turn === G.s.turn && blockerFits(blocker, attacker.notBlockedBy.by)) return false; // Legion Loyalist
  if (attacker.unblockableTurn === (G.s && G.s.turn) && !(attacker.unblockableExcept && blockerFits(blocker, attacker.unblockableExcept))) return false;
  if (attacker.unblockableColor && G.s && attacker.unblockableColor.turn === G.s.turn && colorsOf(blocker).includes({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[attacker.unblockableColor.color])) return false; // Skrelv
  if (attacker.unblockableBy && G.s && attacker.unblockableBy.turn === G.s.turn && attacker.unblockableBy.pid === blocker.controller) return false; // The Black Gate
  let m;
  // "can't be blocked as long as it's attacking alone" (Yuan-Ti Malison), "... as long as you're the monarch / have the initiative"
  if ((m = ao.match(/can't be blocked as long as ([^.\n]+)/i))) {
    const cond = m[1].toLowerCase();
    const atk = (G.s && G.s.combat && G.s.combat.attackers) || [];
    if (/(?:it's|it is) attacking alone/.test(cond) && atk.length === 1 && atk[0] === attacker.iid) return false;
    if (/you(?:'re| are) the monarch/.test(cond) && G.s && G.s.monarch === attacker.controller) return false;
    if (/you have the initiative/.test(cond) && G.s && G.s.initiative === attacker.controller) return false;
  }
  // Geordi La Forge: "~ can't be blocked if you control a Spacecraft."
  if (G.s && (m = ao.match(/can't be blocked if you control an? ([A-Z][\w-]+)\./)) && G.s.players[attacker.controller].zones.battlefield.some((i) => G.s.cards[i] && !G.s.cards[i].phasedOut && (hasSubtype(G.s.cards[i], m[1]) || isType(G.s.cards[i], m[1])))) return false;
  if ((m = ao.match(/can't be blocked by creatures with power (\d+) or less/i)) && power(blocker) <= +m[1]) return false;
  if ((m = ao.match(/can't be blocked by creatures with power (\d+) or greater/i)) && power(blocker) >= +m[1]) return false;
  if (G.s && G.mayBlock && !G.mayBlock(blocker, attacker)) return false; // "by artifact creatures", "except by Walls", "Cowards can't block Warriors"… (blockrules.js)
  if (/can't be blocked except by artifact creatures and\/or (\w+) creatures/i.test(ao)) {
    const col = COLOR_WORDS[ao.match(/and\/or (\w+) creatures/i)[1]];
    if (!isType(blocker, 'Artifact') && !colorsOf(blocker).includes(col)) return false;
  }
  if ((m = ao.match(/can't be blocked by (\w+) creatures/i)) && COLOR_WORDS[m[1]] && colorsOf(blocker).includes(COLOR_WORDS[m[1]])) return false;
  if ((m = ao.match(/can't be blocked by ([A-Z]\w+)s\b/)) && hasSubtype(blocker, m[1])) return false;
  if (/(?:~|This creature) can't be blocked by creature tokens/.test(ao) && blocker.token) return false;
  if ((m = ao.match(/can't be blocked by non-([A-Z]\w+) creatures/)) && !hasSubtype(blocker, m[1])) return false;
  if ((m = ao.match(/can't be blocked by (\w+) and\/or (\w+) creatures/i)) && [m[1], m[2]].some((k) => COLOR_WORDS[k] && colorsOf(blocker).includes(COLOR_WORDS[k]))) return false;
  if (isProtectedFrom(attacker, blocker)) return false;
  return true;
}

export function canAttack(inst) {
  if (inst.cantAttackWhile && G.s && G.s.cards[inst.cantAttackWhile] && G.s.cards[inst.cantAttackWhile].zone === 'battlefield' && G.s.cards[inst.cantAttackWhile].controller === inst.cantAttackWhileCtl) return false; // Possession Engine
  if (!isCreature(inst) || inst.tapped || inst.pacifiedBy || held(inst) || inst.phasedOut) return false;
  if (G.s && Object.keys(inst.counters || {}).length && standing(/^creatures with (\w+) counters on them can't attack\b/i).some((r) => (inst.counters[r.m[1].toLowerCase()] || 0) > 0)) return false; // Gwafa Hazid
  if (G.s && (inst.cantAttackTurn === G.s.turn || G.s.peaceTalks >= G.s.turn)) return false;
  { const sk = G.s && (G.s.skipPart || {})[inst.controller]; if (sk && sk.turn === G.s.turn && sk.part === 'combat') return false; }
  { const lc = G.s && G.s.landCombat; if (lc && lc.turn === G.s.turn && lc.pid === inst.controller && lc.n === (G.s.combatNo || {})[inst.controller] && !isLand(inst)) return false; } // Bumi, Unleashed
  // Lovestruck Beast: "This creature can't attack unless you control a 1/1 creature."
  if (G.s && /(?:^|\n)(?:~|This creature) can't attack unless you control a 1\/1 creature\./.test(oracle(inst).replace(new RegExp(DB[inst.def].faces[inst.face || 0].name.split(' // ')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '~')) && !G.s.players[inst.controller].zones.battlefield.some((i) => { const x = G.s.cards[i]; return x && isCreature(x) && power(x) === 1 && toughness(x) === 1; })) return false;
  // Call for Aid: "You can't attack that player this turn" (with one opponent, that's no attacks at all)
  if (G.s && (G.s.cantAttack || []).some((x) => x.turn === G.s.turn && x.by === inst.controller) && seats().filter((p) => p !== inst.controller && G.s.players[p] && !G.s.players[p].lost).every((p) => (G.s.cantAttack || []).some((x) => x.turn === G.s.turn && x.by === inst.controller && x.player === p))) return false;
  if (G.s && inst.detainedUntil && inst.detainedUntil > G.s.turn) return false;
  if (G.s && inst.noAttackUntil && inst.noAttackUntil > G.s.turn) return false;
  if (G.s && G.s.noAttackTurn && G.s.noAttackTurn.turn === G.s.turn && G.s.noAttackTurn.pid === inst.controller) return false; // Overencumbered
  { // Immortal Obligation (duty), Promise of Loyalty (vow), Lightning Rager: can't attack that player — with nobody else to attack, it can't attack
    const vs = [((inst.counters || {}).duty > 0) && inst.dutyVs, ((inst.counters || {}).vow > 0) && inst.vowVs, inst.raggerVs].filter(Boolean);
    if (G.s && vs.length && seats().filter((p) => p !== inst.controller && G.s.players[p] && !G.s.players[p].lost).every((p) => vs.includes(p))) return false;
  }
  if (G.s && G.s.onlyAttackers && G.s.onlyAttackers.turn === G.s.turn && (G.s.combatNo || {})[inst.controller] >= 1 && !G.s.onlyAttackers.ids.includes(inst.iid) && (G.s.ts[inst.controller] || {}).attacked) return false; // Last Night Together
  if (hasKw(inst, 'defender') && inst.ignoreDefenderTurn !== (G.s && G.s.turn) && !(G.defenderLifted ? G.s && G.defenderLifted(inst) : /can attack as though it didn't have defender/i.test(oracle(inst))) && !defenderAttackFrom(inst)) return false;
  if (/(?:^|\n|\. )[^.\n]*can't attack\.?(?:$|\n)/.test(oracle(inst)) && !/can't attack (?:alone|unless)/i.test(oracle(inst))) return false;
  if (/(?:^|\n)(?:~|This creature|[A-Z][^.\n]*?) can't attack or block\.?(?:$|\n)/.test(oracle(inst)) && !/(?:^|\n)(?:Enchanted|Equipped|Each|Creatures) [^.\n]*can't attack or block/.test(oracle(inst))) return false;
  if (inst.sick && !hasKw(inst, 'haste') && !(G.s && G.attackHaste && G.attackHaste(inst))) return false;
  if (G.s && wornBanned(inst)) return false; // "Enchanted permanent can't attack"
  if (G.s && G.attackBanned && G.attackBanned(inst)) return false; // Moat, Blazing Archon, Ensnaring Bridge
  if (G.s && G.attackUnless && !G.attackUnless(inst)) return false; // "can't attack unless defending player controls an Island"
  return true;
}

export function mustAttack(inst) {
  const all = G.s && G.s.mustAttackAll;
  if (all && (all.pids || [all.pid]).includes(inst.controller) && G.s.turn < all.until && (!all.from || G.s.turn >= all.from)) return true;
  { const l = G.s && G.s.lureTo && G.s.lureTo[inst.controller]; if (l && G.s.active === inst.controller && G.s.turn > l.after && (!l.turn || l.turn === G.s.turn) && G.s.cards[l.iid] && G.s.cards[l.iid].zone === 'battlefield') { l.turn = G.s.turn; return true; } } // Gideon Jura
  if (G.s && inst.mustAttackTurn === G.s.turn) return true; // Legion Warboss: "That token … attacks this combat if able"
  return !!inst.goaded || /attacks each (?:combat|turn) if able/i.test(oracle(inst)) || !!(G.s && G.mustAttackBy && G.mustAttackBy(inst));
}

// how much damage each source has marked on a creature this turn (Ogre Enforcer)
export function hitBy(c, src, n) {
  if (!src || !src.iid || !G.s || !/unless lethal damage dealt by a single source/.test(oracle(c))) return;
  if (!c.hitMarks || c.hitMarks.turn !== G.s.turn) c.hitMarks = { turn: G.s.turn, by: {} };
  c.hitMarks.by[src.iid] = (c.hitMarks.by[src.iid] || 0) + n;
}
export function isDead(inst) {
  if (!isCreature(inst)) return false;
  if (toughness(inst) <= 0) return true;
  if (hasKw(inst, 'indestructible')) return false;
  // Zilortha: "Lethal damage dealt to creatures you control is determined by their power rather than their toughness."
  if (inst.damage > 0 && !inst.deathtouched && G.s && Object.values(G.s.cards).some((x) => x.zone === 'battlefield' && x.controller === inst.controller && !x.phasedOut && /(?:^|\n)Lethal damage dealt to creatures you control is determined by their power/.test((DB[x.def].faces[0] || {}).oracle || '') && !abilitiesGone(x))) return inst.damage >= power(inst);
  if (inst.hitMarks && !inst.deathtouched && inst.damage > 0 && /can't be destroyed by lethal damage unless lethal damage dealt by a single source/.test(oracle(inst))) return inst.hitMarks.turn === (G.s && G.s.turn) && Math.max(...Object.values(inst.hitMarks.by)) >= toughness(inst); // Ogre Enforcer
  return inst.damage >= toughness(inst) || inst.deathtouched;
}

/**
 * Combat damage.
 * attackers: [iid], blocks: {attackerIid: [blockerIid]}, targets: {attackerIid: pid | permanent iid}
 * Returns events: {type:'player'|'permanent'|'creature', from, to, amount, ...}
 * Applies damage, -1/-1 counters, shield counters and protection to creatures; caller applies the rest.
 */
// Damage replacement: Fiery Emancipation & co. (sources you control), Gisela (double to opponents, half to you),
// The Wanderer (no noncombat damage to you or your other permanents).
// Heroic Sacrifice: damage to a player or their other creatures is dealt to the chosen creature instead
export function redirectTarget(victimPid, victimIid, from, combat) {
  const r = G.s && G.s.redirect;
  if (!r || r.turn !== G.s.turn || r.pid !== victimPid || victimIid === r.iid || (r.playerOnly && victimIid) || (r.from && r.from !== from)) return damageTaker(victimPid, victimIid, from ? G.s.cards[from] : null, combat); // Pariah, Palisade Giant
  const c = G.s.cards[r.iid];
  return c && c.zone === 'battlefield' && !c.phasedOut ? c : null;
}
function shieldVictim(to, victimPid, victim) {
  if (!to) return true;
  if (to.iid) return !!victim && victim.iid === to.iid;
  if (to.pid) return !victim && victimPid === to.pid;
  if (to.youAndCreatures) return victim ? isCreature(victim) && victim.controller === to.youAndCreatures : victimPid === to.youAndCreatures;
  if (to.creaturesOf) return !!victim && isCreature(victim) && victim.controller === to.creaturesOf;
  if (to.allCreatures) return !!victim && isCreature(victim);
  if (to.player) return !victim;
  return false;
}
function shieldSource(from, src, srcCtl) {
  if (!from) return true;
  if (!src) return false;
  if (from.iid) return src.iid === from.iid;
  if (from.colors) return (colorsOf(src) || []).some((c) => from.colors.includes(c));
  if (from.notCtl) return !!srcCtl && srcCtl !== from.notCtl;
  if (from.creatures) return isCreature(src) && (!from.ctl || srcCtl === from.ctl) && (!from.notCtlC || srcCtl !== from.notCtlC) && (!from.attacking || !!(G.s.combat && (G.s.combat.attackers || []).includes(src.iid))) && (!from.notIid || src.iid !== from.notIid);
  if (from.artifact) return isType(src, 'Artifact');
  return false;
}
// Selfless Squire: remember damage to a player that got prevented (flushed by state.inkshieldFlush)
export function damageMods(amount, src, victimPid, opts = {}) {
  let r = damageModsRaw(amount, src, victimPid, opts);
  // Lymph Sliver: "All Sliver creatures have absorb 1" (each instance prevents its own amount)
  if (r > 0 && opts.victim && G.s && G.s.noPreventTurn !== G.s.turn && hasSubtype(opts.victim, 'Sliver') && isCreature(opts.victim)) for (const p of seats()) for (const i of G.s.players[p].zones.battlefield) { const x = G.s.cards[i]; if (r > 0 && x && !x.phasedOut && /All Sliver creatures have absorb 1/.test(face(x).oracle || '') && !abilitiesGone(x)) r--; }
  if (r < amount && G.s && !(src && src.dealsNoDamage) && noPreventing(src, opts.combat)) r = amount; // Leyline of Punishment, Questing Beast
  if (opts.real && !opts.victim && victimPid && amount > 0 && r < amount && G.s) G.s.preventedQ = [...(G.s.preventedQ || []), { pid: victimPid, n: amount - r }];
  return r;
}
function damageModsRaw(amount, src, victimPid, opts = {}) {
  if (!G.s || amount <= 0) return amount;
  const srcCtl = src ? src.controller || src.owner : null;
  if (!opts.combat) for (const x of G.s.noncombatPlus || []) if (x.turn === G.s.turn && x.pid === srcCtl) amount += x.n; // Taii Wakeen
  // general prevention shields ("prevent the next 3 damage that would be dealt to target creature this turn",
  // "prevent all damage target creature would deal this turn", "prevent all combat damage that would be dealt to you…")
  if (G.s.shields && G.s.shields.length) {
    let a = amount;
    for (const sh of G.s.shields) {
      if (sh.turn !== G.s.turn || !(sh.n > 0) || (sh.combat && !opts.combat)) continue;
      if (!shieldVictim(sh.to, victimPid, opts.victim) || !shieldSource(sh.from, src, srcCtl)) continue;
      const used = Math.min(a, sh.n);
      if (opts.real && sh.n !== Infinity) sh.n -= used;
      if (opts.real && sh.once) sh.n = 0; // "the next time … would deal damage, prevent that damage": one event
      a -= used;
      if (a <= 0) return 0;
    }
    if (a < amount) amount = a;
  }
  // Judgment of Alexander: "Prevent all damage that would be dealt to you this turn by sources your opponents control."
  const po = victimPid && !opts.victim && G.s.preventOppDmg && G.s.preventOppDmg[victimPid];
  if (po && po.turn === G.s.turn && srcCtl && srcCtl !== victimPid) {
    return 0;
  }
  if (opts.victim && opts.victim.preventDmgTurn === G.s.turn) return 0; // Mutational Advantage
  // Blinding Fog / Safe Passage / Eerie Interference: "Prevent all damage that would be dealt to creatures [you control] (and you) this turn [by creatures]"
  for (const r of G.s.preventRules || []) {
    if (r.turn !== G.s.turn) continue;
    if (r.byCreatures && !(src && isCreature(src))) continue;
    if (opts.victim ? isCreature(opts.victim) && (r.creatures === 'all' || (r.creatures === 'yours' && opts.victim.controller === r.pid)) : r.you && victimPid === r.pid) return 0;
  }
  // Surge of Salvation: "Prevent all damage that black and/or red sources would deal to creatures you control this turn."
  if (opts.victim && src && isCreature(opts.victim) && (G.s.preventColorsTo || []).some((x) => x.turn === G.s.turn && x.pid === opts.victim.controller && (DB[src.def] ? DB[src.def].colors || [] : []).some((col) => x.colors.includes(col)))) return 0;
  if (victimPid && !opts.victim && G.s.preventAllTo && G.s.preventAllTo[victimPid] === G.s.turn) { if (opts.real && G.s.inkshield && G.s.inkshield.pid === victimPid && G.s.inkshield.turn === G.s.turn) G.s.inkshield.n = (G.s.inkshield.n || 0) + amount; return 0; } // Inkshield, Selfless Squire
  if (opts.combat && G.s.preventCombatTo && victimPid && G.s.preventCombatTo[victimPid] === G.s.turn && (!opts.victim || isType(opts.victim, 'Planeswalker'))) { if (opts.real && !opts.victim && G.s.inkshield && G.s.inkshield.pid === victimPid && G.s.inkshield.turn === G.s.turn) G.s.inkshield.n = (G.s.inkshield.n || 0) + amount; return 0; } // Take the Bait, Inkshield
  // Obscuring Haze: "Prevent all damage that would be dealt this turn by creatures your opponents control."
  if (G.s.hazePrevent && src && srcCtl && isCreature(src) && Object.entries(G.s.hazePrevent).some(([p, t]) => t === G.s.turn && p !== srcCtl)) return 0;
  let a = amount;
  if (victimPid && !opts.victim && G.s.shieldUntil && G.s.shieldUntil[victimPid] > G.s.turn && !(G.s.noPreventTurn === G.s.turn)) return 0; // Morningtide's Light
  if (src && G.s.hushBy && G.s.hushBy.turn === G.s.turn && !(G.s.noPreventTurn === G.s.turn) && (G.s.hushBy.not ? !hasSubtype(src, G.s.hushBy.not) : isCreature(src))) { if (G.s.hushBy.gain && opts.real && amount > 0) G.s.hushGain = (G.s.hushGain || 0) + amount; return 0; } // Repel the Abominable, Chant of Vitu-Ghazi
  if (src && G.s.colorHush && G.s.colorHush.turn === G.s.turn && !(G.s.noPreventTurn === G.s.turn) && (src.zone === 'battlefield' ? colorsOf(src) : DB[src.def] ? DB[src.def].colors || [] : []).some((k) => k === G.s.colorHush.color || k === G.s.colorHush.also)) return 0; // Prismatic Strands
  if ((G.s.hushes || []).length && src && amount > 0 && G.s.noPreventTurn !== G.s.turn && G.s.hushes.some((h) => (h.until ? h.until > G.s.turn : h.turn === G.s.turn) && (!h.combat || opts.combat) && (!h.player || (victimPid === h.player && !opts.victim)) && (!h.iid || (opts.victim && opts.victim.iid === h.iid)) && (!h.src || src.iid === h.src)
    && (!h.color || colorsOf(src).includes(h.color)) && (!h.colors || colorsOf(src).some((k) => h.colors.includes(k))) && (!h.fly || hasKw(src, 'flying')) && (!h.noFly || (src.attacking && !hasKw(src, 'flying'))) && (!h.notType || !hasSubtype(src, h.notType)))) return 0;
  if (G.s.tripleDmg && G.s.tripleDmg.turn === G.s.turn && src && src.controller === G.s.tripleDmg.pid && (victimPid || (opts.victim && opts.victim.controller)) !== src.controller) amount *= 3; // Isengard Unleashed
  if (G.s.equalTreatment === G.s.turn && amount > 0) amount = 2; // Equal Treatment
  if (src && src.dealsNoDamage) return 0;
  if (opts.combat && opts.victim && src && src.dblVsCreatures === G.s.turn && isCreature(opts.victim)) a *= 2; // Blind Fury
  for (const x of G.s.colorPlus || []) if (x.turn === G.s.turn && x.pid === srcCtl && src && ((DB[src.def] || {}).colors || []).includes(x.color)) a += x.n; // The Flame of Keld
  if (src && src.dblDmgTurn === G.s.turn) a *= 2; // Overblaze
  if (srcCtl && G.s.players[srcCtl] && G.s.players[srcCtl].doubleDamageTurn === G.s.turn) a *= 2;
  if (srcCtl && G.s.players[srcCtl] && G.s.players[srcCtl].doubleOppTurn === G.s.turn && victimPid && victimPid !== srcCtl && !(typeof opts === 'object' && opts && opts.victim)) a *= 2; // Goblin Goliath // Quest for Pure Flame
  // Jeska, Thrice Reborn: "if that creature would deal combat damage to one of your opponents, it deals triple that damage"
  if (opts.combat && src && src.tripleVs && src.tripleVs.until > G.s.turn && victimPid && !opts.victim && victimPid !== src.tripleVs.pid) a *= 3;
  // Lightning, Army of One (Stagger): damage to that player or their permanents is doubled until your next turn
  if ((G.s.doubleTo || []).some((x) => x.until > G.s.turn && x.pid === (opts.victim ? opts.victim.controller : victimPid))) a *= 2;
  return damageInstead(a, src, victimPid, opts); // Torbran, Furnace of Rath, Gisela, Iroas …
}

// Excess damage (rule 120.10): damage beyond what's lethal — for a creature, beyond its toughness minus damage already marked (1 is
// lethal from a deathtouch source); for a planeswalker, beyond its loyalty; for a battle, beyond its defense.
export function excessOf(c, amount, src) {
  if (!c || amount <= 0) return 0;
  let left;
  if (isCreature(c)) { left = Math.max(0, toughness(c) - (c.damage || 0)); if (src && hasKw(src, 'deathtouch')) left = Math.min(left, (c.damage || 0) > 0 ? 0 : 1); }
  else if (isType(c, 'Planeswalker')) left = (c.counters || {}).loyalty || 0;
  else if (isType(c, 'Battle')) left = (c.counters || {}).defense || 0;
  else return 0;
  return Math.max(0, amount - left);
}
// remember it on the permanent and tell triggers (Magmatic Galleon, Fall of Cair Andros, Toralf, Aegar, Rith, Maarika)
export function noteExcess(c, ex, combat, src) {
  if (!c || !(ex > 0) || !G.s) return;
  if (c.excessTurn !== G.s.turn) c.excessN = 0;
  c.excessTurn = G.s.turn;
  c.excessN = (c.excessN || 0) + ex;
  c.excessCtl = c.controller;
  queueEvent({ type: 'excessDamage', iid: c.iid, amount: ex, controller: c.controller, combat: !!combat, src: src && src.iid });
}
// Creatures that prevent damage dealt to themselves (rule 615): Protean Hydra, Polukranos, Anti-Venom, Jared Carthalion, Sekki,
// Khârn, the Phantoms, Phyrexian Hydra, Phyrexian Vindicator. Returns true when the damage is prevented (and applies what replaces it).
// `real` is false for the AI's combat simulations (copies of cards): only the counters on the copy change then.
export const SELF_PREVENT = /(?:^|\n)(?:[^\n—]{1,40} — )?If damage would be dealt to (?:~|this creature)( while it has a \+1\/\+1 counter on it| while you're the monarch)?, prevent that damage(| and remove that many \+1\/\+1 counters from it| and put that many \+1\/\+1 counters on (?:it|him|her)|, remove that many \+1\/\+1 counters from ~, and create that many 1\/1 colorless Spirit creature tokens| and an opponent of your choice gains control of it)\.([^\n]*)/;
export function selfPreventDamage(t, amount, real) {
  if (!t || amount <= 0 || !isCreature(t) || abilitiesGone(t)) return false;
  const nm = (DB[t.def] && DB[t.def].name.split(' // ')[0]) || '';
  const short = nm.split(',')[0];
  let o = oracle(t);
  if (!/If damage would be dealt to/.test(o)) return false;
  if (nm) o = o.split(nm).join('~');
  if (short && short !== nm) o = o.split(short).join('~');
  const m = o.match(SELF_PREVENT);
  if (!m) return false;
  if (m[1] && /counter/.test(m[1]) && !((t.counters || {})['+1/+1'] > 0)) return false;
  if (m[1] && /monarch/.test(m[1]) && !(G.s && G.s.monarch === t.controller)) return false;
  const ctr = (kind, k) => {
    if (real) return addCountersFn(t, kind, k);
    t.counters = { ...(t.counters || {}) };
    t.counters[kind] = Math.max(0, (t.counters[kind] || 0) + k);
  };
  const r = m[2];
  if (/remove that many/.test(r)) ctr('+1/+1', -Math.min(amount, (t.counters || {})['+1/+1'] || 0));
  if (/put that many/.test(r)) ctr('+1/+1', amount);
  if (real && /Spirit creature tokens/.test(r)) queueEvent({ type: 'selfPrevented', iid: t.iid, amount, kind: 'spirits', controller: t.controller });
  if (real && /gains control of it/.test(r)) queueEvent({ type: 'selfPrevented', iid: t.iid, amount, kind: 'kharn', controller: t.controller });
  const next = m[3].trim();
  if (/^Remove a \+1\/\+1 counter from (?:it|~|this creature)\./.test(next)) ctr('+1/+1', -Math.min(1, (t.counters || {})['+1/+1'] || 0));
  if (/^Put a -1\/-1 counter on (?:it|~|this creature) for each 1 damage prevented this way\./.test(next)) ctr('-1/-1', amount);
  if (real && /^When damage is prevented this way, (?:~|this creature) deals that much damage to any other target\./.test(next)) queueEvent({ type: 'selfPrevented', iid: t.iid, amount, kind: 'reflect', controller: t.controller });
  return true;
}
export function combatDamage(cards, attackers, blocks, defender, ownerOf, targets = {}) {
  const events = [];
  const fs = (i) => hasKw(i, 'first strike') || hasKw(i, 'double strike');
  const ds = (i) => hasKw(i, 'double strike');
  const alive = (iid) => cards[iid] && cards[iid].zone === 'battlefield' && !isDead(cards[iid]);
  const fog = G.s && G.s.fogTurn === G.s.turn;
  // Moonmist: combat damage from creatures other than Werewolves and Wolves is prevented
  const fogEx = G.s && G.s.fogExcept && G.s.fogExcept.turn === G.s.turn ? G.s.fogExcept.types : null;
  const anyFirst = attackers.some((a) => cards[a] && fs(cards[a])) || Object.values(blocks).flat().some((b) => cards[b] && fs(cards[b]));
  const steps = anyFirst ? ['first', 'regular'] : ['regular'];
  for (const step of steps) {
    const deals = (i) => (step === 'first' ? fs(i) : !fs(i) || ds(i));
    const pending = [];
    // a creature blocking several attackers divides its damage: enough to kill each in turn, the rest to the last
    const facing = {}, leftOf_ = {};
    for (const aid of attackers) if (alive(aid)) for (const bid of blocks[aid] || []) (facing[bid] = facing[bid] || []).push(aid);
    for (const aid of attackers) {
      const a = cards[aid];
      if (!alive(aid)) continue;
      const bl = (blocks[aid] || []).filter(alive);
      const wasBlocked = (blocks[aid] || []).length > 0 || !!(G.s && G.s.combat && G.s.combat.blocks === blocks && (G.s.combat.wasBlocked || {})[aid]) ;
      const tgt = targets[aid] || defender;
      const toPlayer = isPlayer(tgt);
      const dest = (amount) => (toPlayer ? { type: 'player', from: aid, to: tgt, amount } : { type: 'permanent', from: aid, to: tgt, amount });
      if (deals(a)) {
        let dmg = Math.max(0, combatDmgOf(a));
        const plan = G.s && G.s.combat && G.s.combat.blocks === blocks && (G.s.combat.assign || {})[aid];
        if (!wasBlocked || (G.s && a.asUnblockedTurn === G.s.turn)) {
          if (dmg > 0) pending.push(dest(dmg));
        } else if (plan && bl.length) {
          // the attacking player's own division (blockers that are gone pass their share on)
          const tr = hasKw(a, 'trample');
          const parts = bl.map((bid) => ({ bid, n: Math.max(0, plan[bid] || 0) }));
          let toPl = tr ? Math.max(0, plan.player || 0) : 0;
          let extra = Object.entries(plan).filter(([k]) => k !== 'player' && !bl.includes(k)).reduce((x, [, v]) => x + (v || 0), 0);
          let total = parts.reduce((x, p) => x + p.n, 0) + toPl + extra;
          // the damage changed since you divided it: trim or add (player first with trample, else the first blocker)
          while (total > dmg) {
            if (extra > 0) extra--;
            else if (toPl > 0) toPl--;
            else {
              const last = [...parts].reverse().find((p) => p.n > 0);
              if (!last) break;
              last.n--;
            }
            total--;
          }
          if (total < dmg || extra > 0) {
            const more = dmg - total + extra;
            if (tr) toPl += more;
            else parts[0].n += more;
          }
          for (const p of parts) if (p.n > 0) pending.push({ type: 'creature', from: aid, to: p.bid, amount: p.n });
          if (toPl > 0) pending.push(dest(toPl));
        } else {
          for (const bid of bl) {
            if (dmg <= 0) break;
            const b = cards[bid];
            const lethal = hasKw(a, 'deathtouch') ? 1 : Math.max(0, toughness(b) - b.damage);
            const give = bl.length === 1 && !hasKw(a, 'trample') ? dmg : Math.min(dmg, lethal);
            pending.push({ type: 'creature', from: aid, to: bid, amount: give });
            dmg -= give;
          }
          if (dmg > 0 && hasKw(a, 'trample')) pending.push(dest(dmg));
          else if (dmg > 0 && bl.length) pending.push({ type: 'creature', from: aid, to: bl[0], amount: dmg });
        }
      }
      for (const bid of bl) {
        const b = cards[bid];
        if (!deals(b) || !(combatDmgOf(b) > 0)) continue;
        if ((facing[bid] || []).length < 2) { pending.push({ type: 'creature', from: bid, to: aid, amount: combatDmgOf(b) }); continue; }
        if (leftOf_[bid] === undefined) leftOf_[bid] = combatDmgOf(b);
        const last = facing[bid][facing[bid].length - 1] === aid;
        const need = hasKw(b, 'deathtouch') ? 1 : Math.max(0, toughness(a) - (a.damage || 0));
        const give = last ? leftOf_[bid] : Math.min(leftOf_[bid], need);
        leftOf_[bid] -= give;
        if (give > 0) pending.push({ type: 'creature', from: bid, to: aid, amount: give });
      }
    }
    // Nomads en-Kor: the next N damage to it goes to another creature
    if (cards === (G.s && G.s.cards)) for (const x of G.s.nextDmgTo || []) for (const ev of [...pending]) {
      if (x.turn !== G.s.turn || !(x.n > 0) || ev.type !== 'creature' || ev.to !== x.from || !(x.toPlayer || alive(x.to))) continue;
      const k = Math.min(x.n, ev.amount);
      x.n = x.once ? 0 : x.n - k; ev.amount -= k;
      if (x.toPlayer) { pending.push({ type: 'player', from: ev.from, to: x.toPlayer, amount: k }); continue; }
      pending.push({ type: 'creature', from: ev.from, to: x.to, amount: k });
    }
    for (const ev of pending) {
      if (ev.amount <= 0) continue;
      const src = cards[ev.from];
      if (!src) continue;
      {
        const vp = ev.type === 'player' ? ev.to || defender : cards[ev.to] ? cards[ev.to].controller : null;
        // Sivvi's Valor: damage to the chosen creature is dealt to its protector instead
        const tf = ev.type === 'creature' && (G.s.takeFor || []).find((x) => x.iid === ev.to && x.turn === G.s.turn);
        const lk = ev.type === 'creature' && !tf && damagePid(G.s.cards[ev.to]);
        if (tf || lk) { ev.type = 'player'; ev.to = tf ? tf.pid : lk; }
        const rd = !tf && vp && (ev.type === 'player' || (cards[ev.to] && isCreature(cards[ev.to]))) ? redirectTarget(vp, ev.type === 'player' ? null : ev.to, ev.from, true) : null;
        if (rd && G.s.redirect && G.s.redirect.once && cards === G.s.cards) G.s.redirect = null;
        if (rd) {
          ev.type = 'creature';
          ev.to = rd.iid;
          ev.redirected = true;
        }
      }
      {
        const victim = ev.type === 'player' ? ev.to || defender : cards[ev.to] ? cards[ev.to].controller : null;
        ev.amount = damageMods(ev.amount, src, victim, { combat: true, real: cards === G.s.cards, victim: ev.type === 'player' ? null : cards[ev.to] });
        if (ev.amount <= 0) continue;
      }
      const noPrevent = playerFlag(src.controller, 'noPrevent') || noPreventing(src, true);
      if (ev.type === 'player' && ev.amount > 1 && !noPrevent && (G.s.allButOne || []).some((x) => x.turn === G.s.turn && x.iid === ev.from && x.pid === (ev.to || defender))) ev.amount = 1; // Forcefield
      if (ev.type === 'player' && cards === G.s.cards) { const g = (G.s.guerrilla || []).findIndex((x) => x.turn === G.s.turn && x.from === ev.from && cards[x.to] && cards[x.to].zone === 'battlefield'); if (g >= 0) { ev.type = 'creature'; ev.to = G.s.guerrilla[g].to; G.s.guerrilla.splice(g, 1); } } // Soltari Guerrillas
      if (ev.type === 'player' && !noPrevent && cards === G.s.cards) { const mp = (G.s.mitePrevent || []).findIndex((x) => x.turn === G.s.turn && x.iid === ev.from); if (mp >= 0) { const [x] = G.s.mitePrevent.splice(mp, 1); G.s.miteMake = [...(G.s.miteMake || []), { pid: x.pid, n: ev.amount }]; continue; } } // Ria Ivor
      if (fog && !noPrevent) continue;
      if (fogEx && !noPrevent && !fogEx.some((t) => hasSubtype(src, t))) continue;
      if (!noPrevent && G.s.fogs && G.fogStops && G.fogStops(src, ev.type === 'player' ? null : cards[ev.to])) continue; // Arachnogenesis, Fog of War
      if (ev.type === 'player' && !noPrevent && playerProtectedFrom(ev.to || defender, src)) continue;
      if (ev.type === 'creature') {
        const t = cards[ev.to];
        if (!t) continue;
        if (!noPrevent && isProtectedFrom(t, src)) continue;
        if (!noPrevent && (t.counters || {}).shield) {
          t.counters.shield -= 1;
          if (!t.counters.shield) delete t.counters.shield;
          continue;
        }
        if (!noPrevent && selfPreventDamage(t, ev.amount, cards === G.s.cards)) continue;
        if (G.s.dmgShield && t === G.s.cards[t.iid]) { for (const sh of G.s.dmgShield) if (sh.turn === G.s.turn && sh.iid === t.iid && sh.n > 0 && ev.amount > 0) { const k = Math.min(sh.n, ev.amount); sh.n -= k; ev.amount -= k; } if (ev.amount <= 0) continue; }
        if (t.dmgToCounters === G.s.turn) { // Gatta and Luzzu
          t.counters = t.counters || {};
          t.counters['+1/+1'] = (t.counters['+1/+1'] || 0) + ev.amount;
          if (t === G.s.cards[t.iid]) queueEvent({ type: 'counterPut', iid: t.iid, kind: '+1/+1', n: ev.amount, controller: t.controller, by: t.controller });
          continue;
        }
        if (cards === G.s.cards) noteExcess(t, excessOf(t, ev.amount, src), true, src);
        t.damage = (t.damage || 0) + ev.amount; hitBy(t, src, ev.amount);
        if (hasKw(src, 'deathtouch')) t.deathtouched = true;
        if (hasKw(src, 'infect') || hasKw(src, 'wither')) {
          t.counters = t.counters || {};
          t.counters['-1/-1'] = (t.counters['-1/-1'] || 0) + ev.amount;
          t.damage -= ev.amount;
          queueEvent({ type: 'counterPut', iid: t.iid, kind: '-1/-1', n: ev.amount, controller: t.controller, by: src.controller });
        }
      }
      ev.commander = !!src.isCommander;
      ev.infect = hasKw(src, 'infect') || (ev.type === 'player' && infectedTo(ev.to || defender));
      ev.lifelink = hasKw(src, 'lifelink');
      ev.controller = ownerOf(ev.from);
      events.push(ev);
    }
  }
  return events;
}

// handed to statics.js so it can test types without importing this module's state
export const helpers = { typeLine, hasSubtype, isCreature, power, toughness, hasKw, colorsOf, basePT };

// another permanent's static: "Each creature [you control] [with defender] assigns combat damage equal to its toughness rather than its power"
function toughnessDamageFrom(c) {
  if (!G.s || !isCreature(c)) return null;
  for (const x of Object.values(G.s.cards)) {
    if (x.zone !== 'battlefield' || x.phasedOut ) continue;
    const xr = (DB[x.def].faces[x.face || 0] || {}).oracle || '';
    if (!/combat damage equal to (?:its|their) toughness rather than/i.test(xr) || abilitiesGone(x)) continue;
    const m = oracle(x).match(/(?:^|\n)(During your turn, )?(?:[Ee]ach creature|[Cc]reatures)( you control)?( with defender)?( with toughness greater than its power)? assigns? combat damage equal to (?:its|their) toughness rather than (?:its|their) power/i);
    if (!m) continue;
    if (m[1] && G.s.active !== x.controller) continue; // Baldin
    if (m[2] && x.controller !== c.controller) continue;
    if (m[3] && !hasKw(c, 'defender')) continue;
    if (m[4] && toughness(c) <= power(c)) continue; // Bedrock Tortoise
    return x;
  }
  return null;
}
// another permanent lets c attack despite defender: Arcades ("each creature you control with defender … can attack as though it
// didn't have defender"), High Alert ("Creatures you control can attack as though they didn't have defender"), Rolling Stones (Walls)
function defenderAttackFrom(c) {
  if (!G.s) return null;
  for (const x of Object.values(G.s.cards)) {
    if (x.zone !== 'battlefield' || x.phasedOut) continue;
    const xr = (DB[x.def].faces[x.face || 0] || {}).oracle || '';
    if (!/as though (?:it|they) didn't have defender/i.test(xr) || abilitiesGone(x)) continue;
    const o = oracle(x);
    if (x.controller === c.controller && /(?:^|\n)Each creature you control with defender [^.\n]*can attack as though it didn't have defender/i.test(o)) return x;
    if (x.controller === c.controller && /(?:^|\n)Creatures you control(?: with defender)? can attack as though they didn't have defender/i.test(o)) return x;
    if (/(?:^|\n)Wall creatures can attack as though they didn't have defender/i.test(o) && hasSubtype(c, 'Wall')) return x;
  }
  return null;
}

// combat damage a creature assigns: its power, or its toughness (Kingpin of Crime, "assigns combat damage equal to its toughness")
export function combatDmgOf(c) {
  if (c && (c.noCombatDamageTurn === (G.s && G.s.turn) || c.dealsNoDamage)) return 0; // Master of Cruelties
  if (c && G.s && c.doubleCombatTurn === G.s.turn) return 2 * power(c); // Impulsive Maneuvers
  if (/assigns combat damage equal to its toughness/i.test(oracle(c))) return toughness(c);
  if (toughnessDamageFrom(c)) return toughness(c); // Doran, Arcades, High Alert, Assault Formation, Belligerent Brontodon
  if (c.toughDmgTurn === (G.s && G.s.turn)) return toughness(c); // Walking Bulwark
  const td = G.s && G.s.toughDmg && G.s.toughDmg[c.controller];
  if (td === G.s.turn && toughness(c) > power(c)) return toughness(c);
  return power(c);
}

// ------------------------------------------------------------ "choose a card name" (Pithing Needle, Disruptor Flute, Meddling Mage…)
function namesOfCard(c) {
  const d = c && DB[c.def];
  if (!d) return [];
  return [d.name, ...(d.faces || []).map((f) => f.name)].filter(Boolean);
}
function namers(re) {
  const out = [];
  if (!G.s || !G.s.namedAny) return out; // set once anything has chosen a name: keeps this off the hot path otherwise
  for (const x of Object.values(G.s.cards)) {
    if (x.zone !== 'battlefield') continue;
    if (!x.chosenName || x.phasedOut || abilitiesGone(x)) continue;
    const m = oracle(x).match(re);
    if (m) out.push({ x, m });
  }
  return out;
}
// Pithing Needle / Phyrexian Revoker / Sorcerous Spyglass: can this ability of c be activated?
export function nameLockedAbility(c, ab) {
  if (!c || c.faceDown) return null;
  if (c.noActTapped) { if (c.tapped) return c; delete c.noActTapped; } // Braided Net
  if (c.noActivateEver) return c;
  if (c.noActivateTurn === G.s.turn && !(ab && ab.kind === 'mana')) return c; // Trickbind
  if (G.s.fences) for (const p of seats()) for (const i of G.s.players[p].zones.battlefield) { const x = G.s.cards[i]; if (x && x.fenceOf === c.iid && !x.phasedOut && !abilitiesGone(x)) return x; } // Scheming Fence
  const names = namesOfCard(c);
  for (const { x, m } of namers(/Activated abilities of sources with the chosen name can't be activated( unless they're mana abilities)?/i)) {
    if (!names.includes(x.chosenName)) continue;
    if (m[1] && ab && ab.kind === 'mana') continue;
    return x;
  }
  return null;
}
// Disruptor Flute: "Spells with the chosen name cost {3} more to cast."
export function nameSpellTax(c) {
  const names = namesOfCard(c);
  return namers(/Spells with the chosen name cost \{(\d+)\} more to cast/i).reduce((a, { x, m }) => a + (names.includes(x.chosenName) ? +m[1] : 0), 0);
}
// Meddling Mage, Nevermore: "Spells with the chosen name can't be cast."
export const nameLandBanned = (c) => { const names = namesOfCard(c); return namers(/lands with the chosen names? can't be played/i).some(({ x }) => names.includes(x.chosenName) || (x.chosenNames2 || []).some((n) => names.includes(n))); };
export function nameSpellBanned(c, pid) {
  const names = namesOfCard(c);
  // Null Chamber (two names), Alhammarret (only its controller's opponents)
  const named = (x) => names.includes(x.chosenName) || (x.chosenNames2 || []).some((n) => names.includes(n));
  return (namers(/Spells with the chosen names? can't be cast/i).find(({ x }) => named(x))
    || namers(/Your opponents can't cast spells with the chosen name/i).find(({ x }) => named(x) && x.controller !== (c.zone === 'battlefield' ? c.controller : pid || c.owner))) || null;
}
