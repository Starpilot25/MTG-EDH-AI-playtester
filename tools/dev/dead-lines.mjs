// Ongoing rules text ("Creatures you control …", "You may play …", "If … would …") that changes nothing in play.
// Each permanent is put into a few busy boards twice, once with the line and once without it; everything the engine can say about the game
// (types, sizes, keywords, mana, costs, what may be cast, attacked, blocked or targeted) and the outcome of a scripted series of events is compared.
// A line that makes no difference probably does nothing. (Some need a situation these boards don't have, so read the card before changing code.)
//   node --no-warnings tools/dev/dead-lines.mjs 0/2          half of the pool (run 0/2 and 1/2 side by side)
//   node --no-warnings tools/dev/dead-lines.mjs 0/2 5000     the same, skipping the first 5000 cards (they are in order of popularity)
//   node --no-warnings tools/dev/dead-lines.mjs "Card Name"  one card, showing what the line changes
import * as T from '../../tests/lib.mjs';
import { DB } from '../../public/js/data.js';

const { S, E, R, C, TR, GM } = T;
T.loadPool();
console.error = () => {};
const G = () => S.G.s;
const KWS = ['flying', 'first strike', 'double strike', 'deathtouch', 'lifelink', 'trample', 'vigilance', 'haste', 'reach', 'menace', 'hexproof', 'indestructible', 'shroud', 'defender', 'infect', 'wither', 'flash', 'convoke', 'cascade', 'delve', 'improvise', 'storm', 'changeling', 'prowess', 'ward', 'plainswalk', 'islandwalk', 'swampwalk', 'mountainwalk', 'forestwalk', 'split second', 'affinity'];
const kwLine = (l, kws) => l.split(/[,;] /).every((x) => kws.some((k) => x.toLowerCase().startsWith(k.toLowerCase())));
const real = Math.random;
function seed(n) { let a = n; Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const FIELD = {
  ai: ['Grizzly Bears', 'Serra Angel', 'Llanowar Elves', 'Isamaru, Hound of Konda', 'Goblin Piker', 'Ornithopter', 'Sol Ring', 'Bonesplitter', 'Glorious Anthem', 'Forest', 'Plains', 'Swamp', 'Island', 'Mountain', 'Wasteland', 'Snow-Covered Forest', 'Jace Beleren', 'Universal Automaton', 'Bident of Thassa', 'Rancor'],
  p: ['Hill Giant', 'Black Knight', 'Elvish Mystic', 'Shivan Dragon', 'Mogg Fanatic', 'Wind Drake', 'Mind Stone', 'Howling Mine', 'Forest', 'Mountain', 'Plains', 'Island', 'Swamp', 'Azorius Guildgate', 'Chandra Nalaar', 'Universal Automaton'],
};
const HAND = ['Kozilek, Butcher of Truth', 'Woodland Changeling', 'Pacifism', 'Bonesplitter', 'Divination', 'Elvish Visionary', 'Grizzly Bears', 'Murder', 'Glorious Anthem', 'Mind Stone', 'Shivan Dragon', 'Forest', 'Wasteland', 'Elvish Mystic'];
const LIB = ['Forest', 'Opt', 'Hill Giant', 'Sol Ring', 'Serra Angel', 'Island', 'Lightning Bolt', 'Wind Drake', 'Shivan Dragon', 'Plains', 'Llanowar Elves', 'Pacifism', 'Forest', 'Murder', 'Goblin Piker', 'Swamp'];
const GY = ['Woodland Changeling', 'Grizzly Bears', 'Divination', 'Forest', 'Sol Ring', 'Serra Angel', 'Murder', 'Goblin Piker', 'Glorious Anthem'];

function board(ctl, active, rich) {
  const p0 = ctl;
  T.fresh({ active }); G().step = 'main1'; S.G.settings = { ...(S.G.settings || {}), autoDraw: true, autoUntap: true, everyStep: false };
  const all = [];
  for (const p of ['ai', 'p']) {
    const names = rich ? FIELD[p] : FIELD[p].filter((_, i) => i % 3 === 0);
    for (const n of names) all.push(T.put(n, p));
    for (const n of rich ? HAND : HAND.slice(0, 1)) all.push(T.put(n, p, 'hand'));
    for (const n of LIB) all.push(T.put(n, p, 'library'));
    for (const n of rich ? GY : []) all.push(T.put(n, p, 'graveyard'));
    all.push(T.put('Hill Giant', p, 'exile'));
    G().players[p].life = rich ? 40 : 7;
  }
  const by = (n, p) => S.cardsIn(p, 'battlefield').find((c) => S.cardName(c) === n);
  { const z = by(p0 === 'p' ? 'Shivan Dragon' : 'Isamaru, Hound of Konda', p0) || by('Llanowar Elves', p0); if (z) { z.isCommander = true; G().players[p0].commanders = [...(G().players[p0].commanders || []), z.iid]; } }
  if (rich) { by('Grizzly Bears', 'ai').counters['+1/+1'] = 2; by('Hill Giant', 'p').counters['+1/+1'] = 1; by('Black Knight', 'p').tapped = true; by('Goblin Piker', 'ai').tapped = true; E.attachTo(by('Bonesplitter', 'ai'), by('Serra Angel', 'ai')); by('Rancor', 'ai').attachedTo = by('Serra Angel', 'ai').iid; for (const p of ['ai', 'p']) for (const [i] of [[S.createToken(S.genericTokenDef(1, 1, 'Soldier', ['W']), p, 1)]]) void i; }
  return all;
}
const safe = (fn) => { try { return fn(); } catch (e) { return `!${String(e.message).slice(0, 40)}`; } };
function look(x) {
  const s = G(), out = [], cards = Object.values(s.cards);
  s.bfv = (s.bfv || 0) + 1;
  const bf = cards.filter((c) => c.zone === 'battlefield');
  const bolt = cards.find((c) => c.zone === 'hand' && c.owner === 'ai' && S.cardName(c) === 'Murder'), pb = cards.find((c) => c.zone === 'hand' && c.owner === 'p' && S.cardName(c) === 'Murder');
  for (const c of cards) {
    const me = c.iid === x.iid, r = [c.zone === 'battlefield' ? c.controller : c.owner, c.zone, safe(() => R.typeLine(c)), safe(() => R.hasSubtype(c, 'Kavu')), KWS.filter((k) => safe(() => R.hasKw(c, k))).join(), safe(() => R.colorsOf(c).join(''))];
    if (c.zone === 'battlefield') {
      r.push(c.tapped, JSON.stringify(c.counters), safe(() => (R.isCreature(c) ? `${R.power(c)}/${R.toughness(c)}` : '')), safe(() => R.protections(c).join()), safe(() => JSON.stringify(R.manaAbility(c))), safe(() => R.canAttack(c)), safe(() => R.mustAttack(c)), safe(() => E.canTarget(c, 'ai', bolt)), safe(() => E.canTarget(c, 'p', pb)), safe(() => E.canTarget(c, 'p', bf.find((y) => S.cardName(y) === 'Mogg Fanatic'))));
      r.push(safe(() => E.activatedAbilities(c).map((a) => `${me ? '' : a.kind}${me ? '' : C.reducedAbilityCost(c.controller, c, a, a.mana)}`).join('|')), me ? '' : safe(() => TR.triggersOf(c).map((t) => t.text).join('|')));
      if (R.isCreature(c)) for (const b of bf) if (b.controller !== c.controller && safe(() => R.isCreature(b))) r.push(safe(() => (R.canBlock(b, c) ? 1 : 0)));
    } else {
      for (const p of ['ai', 'p']) r.push(safe(() => C.castOptions(p, c).map((o) => `${o.mode}:${JSON.stringify(C.effectiveCost(p, c, o))}:${o.other || ''}:${o.payLife || ''}:${C.timingOk(p, c, o) ? 1 : 0}`).join('|')), safe(() => C.landsFrom(p, c) && C.landOptions(p, c).length));
      if (c.zone !== 'exile') r.push(safe(() => E.zoneAbilities(c).map((a) => a.kind + a.mana).join('|')));
    }
    out.push(r.join(';'));
  }
  for (const p of ['ai', 'p']) out.push([s.players[p].life, safe(() => C.landsAllowed(p)), safe(() => JSON.stringify(C.topAccess(p), (k, v) => (k === 'src' ? undefined : v))), safe(() => GM.attackOptions(p).length), safe(() => GM.attackTax(bf.filter((c) => c.controller === p && R.isCreature(c)).map((c) => c.iid), {}, p)), safe(() => C.loyaltyAllowed(p)), JSON.stringify(s.players[p].counters), safe(() => T.ST.maxHandSize(p))].join(';'));
  const src = (p) => bf.find((c) => c.controller === p && R.isCreature(c));
  for (const p of ['ai', 'p']) { const f = src(p === 'ai' ? 'p' : 'ai'); if (f) for (const combat of [true, false]) out.push(safe(() => R.damageMods(3, f, p, { combat }))); }
  return out;
}
const summary = () => { const s = G(); return [Object.values(s.cards).map((c) => `${S.cardName(c)}:${c.zone}:${c.controller || c.owner}:${c.tapped ? 1 : 0}:${JSON.stringify(c.counters)}:${c.damage || 0}`).sort().join('\n'), JSON.stringify(Object.fromEntries(Object.entries(s.players).map(([k, v]) => [k, [v.life, v.counters, v.lost]]))), s.step, s.active, s.winner].join('#'); };
async function events(x, out) {
  const looks = () => out.push(...look(x));
  const s0 = G(), on = (p, n) => S.cardsIn(p, 'battlefield').find((c) => S.cardName(c) === n);
  const doIt = async (nm, fn) => { if (G() !== s0) return; try { await fn(); S.stateBased(); await T.settle(2); } catch (e) { out.push(`!${nm}${String(e.message).slice(0, 30)}`); } out.push(`${nm}: ${summary()}`); };
  for (const p of ['ai', 'p']) {
    const o = p === 'ai' ? 'p' : 'ai', any = S.cardsIn(p, 'battlefield').find((c) => c.iid !== x.iid), run = (t, e = {}) => T.resolve(t, any, p, e);
    await doIt('gain', () => run('You gain 3 life.')); await doIt('lose', () => run('Each opponent loses 2 life.'));
    await doIt('draw', () => run('Draw two cards.')); await doIt('discard', () => run('Each opponent discards a card.')); await doIt('mill', () => run('Each player mills two cards.'));
    await doIt('token', () => run('Create two 1/1 white Soldier creature tokens.')); await doIt('treasure', () => run('Create a Treasure token.')); await doIt('counter', () => run('Put a +1/+1 counter on each creature you control.'));
    await doIt('bolt', () => run('~ deals 2 damage to each creature and each player.')); await doIt('scry', () => run('Scry 2.')); await doIt('search', () => run('Search your library for a basic land card, put it onto the battlefield, then shuffle.'));
    await doIt('enter', async () => { const h = S.cardsIn(p, 'hand').find((c) => /Creature/.test(R.typeLine(c))); if (h) S.toBattlefield(h.iid, p); });
    await doIt('cast', async () => { const h = S.cardsIn(p, 'hand').find((c) => S.cardName(c) === 'Divination' || /Creature|Artifact/.test(R.typeLine(c))); if (h) await T.castFree(p, h); });
    looks();
    await doIt('kill', async () => { const c = S.cardsIn(o, 'battlefield').find((y) => R.isCreature(y) && y.iid !== x.iid); if (c) S.destroy(c.iid); });
    await doIt('sac', async () => { const c = S.cardsIn(p, 'battlefield').find((y) => R.isCreature(y) && y.iid !== x.iid); if (c) S.sacrifice(c.iid); });
    await doIt('bounce', async () => { const c = on(o, 'Mind Stone') || on(o, 'Sol Ring'); if (c) S.move(c.iid, 'hand'); });
  }
  await doIt('attack', async () => {
    const atk = S.cardsIn('ai', 'battlefield').filter((c) => R.isCreature(c) && !c.tapped).slice(0, 4), def = S.cardsIn('p', 'battlefield').filter((c) => R.isCreature(c) && !c.tapped);
    const blocks = {}; if (atk[1] && def[0]) blocks[atk[1].iid] = [def[0].iid];
    for (const c of atk) c.attacking = true;
    out.push(safe(() => JSON.stringify(R.combatDamage(G().cards, atk.map((c) => c.iid), blocks, 'p'), (k, v) => (v instanceof Map ? [...v] : v))));
    for (const c of atk) c.attacking = false;
  });
  await doIt('untap', async () => { for (const q of ['p', 'ai']) for (const c of S.cardsIn(q, 'battlefield')) c.tapped = true; await T.withTimeout(GM.beginTurn('p'), 4000); });
}
const CTX = [['ai', 'ai', true], ['ai', 'ai', false], ['ai', 'p', true], ['p', 'p', true]];
async function sig(def, ctx, full) {
  const [ctl, active, rich] = ctx;
  seed(7);
  const all = board(ctl, active, rich);
  const iid = S.makeCard(def, ctl, null), x = S.card(iid), tl = DB[def].faces[0].typeLine || '';
  const host = all.find((c) => c.zone === 'battlefield' && (/enchant land/i.test(DB[def].faces[0].oracle) ? /Wasteland|Guildgate/.test(S.cardName(c)) : /enchant artifact/i.test(DB[def].faces[0].oracle) ? S.cardName(c) === 'Mind Stone' : S.cardName(c) === (rich ? 'Serra Angel' : 'Grizzly Bears')));
  if (/\bAura\b|\bEquipment\b/.test(tl) && host) { x.zone = 'battlefield'; x.controller = ctl; G().players[ctl].zones.battlefield.push(iid); if (/enchant (?:player|opponent)/i.test(DB[def].faces[0].oracle)) { x.enchantedPlayer = 'p'; x.attachedPlayer = 'p'; } else safe(() => (/Aura/.test(tl) ? E.attachAura ? E.attachAura(x, host) : E.attachTo(x, host) : E.attachTo(x, host))); if (!x.attachedTo && !x.enchantedPlayer) safe(() => E.attachTo(x, host)); } else S.toBattlefield(iid, ctl);
  x.sick = false;
  try { S.stateBased(); await T.settle(2); } catch { /* */ }
  // cards linked to it: exiled with it, a chosen type …
  for (const c of all) if (c.zone === 'exile') c.exiledWith = iid;
  if (rich) { const lk = DB[def].faces[0].oracle.match(/(\w+|[+-]\d\/[+-]\d) counters? on (?:it|this|~|him|her)/); x.counters[lk && !/^(?:more|or|a|an|the)$/.test(lk[1]) ? lk[1] : 'charge'] = 10; if (/\bClass\b/.test(tl)) x.level = x.classLevel = 3; if (/\bCase\b/.test(tl)) x.solved = true; if (/^STATION/m.test(DB[def].faces[0].oracle)) x.counters.charge = 20; G().players.ai.speed = 4; G().players.p.speed = 4; G().players.ai.counters.experience = 2; }
  const out = look(x);
  if (rich) { const sw = Object.values(G().cards).filter((c) => c.zone === 'battlefield' && safe(() => R.isCreature(c)) === true && c.controller === active).slice(0, 6); for (const c of sw) { c.attacking = true; c.tapped = true; c.attackedTurn = G().turn; } G().step = 'combat'; G().combat = { attackers: sw.map((c) => c.iid), blocks: {}, targets: Object.fromEntries(sw.map((c) => [c.iid, active === 'ai' ? 'p' : 'ai'])), by: active, stage: 'attackers' }; out.push(...look(x)); for (const c of sw) { c.attacking = false; c.tapped = false; } G().step = 'main1'; G().combat = null; }
  if (full) await events(x, out);
  if (full) out.push(...look(x));
  Math.random = real;
  return out;
}
function staticLines(f, kws) {
  const o = f.oracle || '';
  return o.split('\n').map((l, i) => [l, i]).filter(([l0]) => {
    const l = l0.replace(/\([^)]*\)/g, '').trim(), bare = l.replace(/"[^"]*"/g, '""').replace(/^(?!Max speed|Solved)[A-Z][\w' .!?-]{1,40} — /, '');
    return l && !kwLine(l.replace(/\.$/, ''), kws) && !/^(?:When|Whenever|At |As (?:this|[A-Z])[^,]* enters|•|\{|[+−-]?[\dX]+:|[IVX]+(?:, [IVX]+)* —|Enchant |Equip|Crew|Partner|Choose|Kicker|Level|LEVEL|\d+[-+]|Ward|Companion|Friends|Doctor|Station|Spree|Cumulative|Suspend|Madness|Morph|Flashback|Echo|Affinity|Craft|Casualty|Mutate|Devour|Hideaway|Bestow)/.test(bare) && !/^[^".]*(?:\{[^}]+\}|Sacrifice|Discard|Pay|Tap|Remove|Exile)[^".:]*: /.test(bare) && !/ enters? (?:the battlefield )?(?:tapped|with|prepared)|rather than pay (?:this|its)|This spell|To solve|deck (?:can|construction)|can be your commander|If this card is in your opening hand|^You may look at the top card of your library|can't be countered\\.?$/.test(bare);
  });
}
const arg = process.argv[2] || '0/1', one = !/^\d+\/\d+$/.test(arg), [pi, pn] = one ? [0, 1] : arg.split('/').map(Number);
const works = new Set(), from = +process.argv[3] || 0;
let k = 0, n = 0;
for (const q of T.pool) {
  if (one ? q.name !== arg : k++ % pn !== pi || k <= from) continue;
  const f0 = (q.card_faces || [q])[0];
  if (/Instant|Sorcery/.test(f0.type_line) || !f0.oracle_text) continue;
  const id = T.id(q.name), d = DB[id], lines = staticLines(d.faces[0], d.keywords || []);
  const whole = new Map(); // the card with all its text, one per board
  if (!one && k % 200 < pn) process.stderr.write(`card ${k}, ${n} lines\n`);
  for (const [l, i] of lines) {
    // the same sentence on a more popular card already works
    const same = `${/Creature/.test(d.faces[0].typeLine)}${l.split(d.faces[0].name).join('~').split(d.faces[0].name.split(',')[0]).join('~').replace(/\([^)]*\)/g, '').trim()}`;
    if (!one && works.has(same)) continue;
    const id2 = `${id}~${i}`;
    DB[id2] = { ...d, id: id2, faces: d.faces.map((f, j) => (j ? f : { ...f, oracle: (f.oracle || '').split('\n').filter((_, a) => a !== i).join('\n') })) };
    for (const key of Object.keys(DB[id2])) if (/^_/.test(key)) delete DB[id2][key];
    n++;
    let diff = null;
    for (const full of [false, true]) {
      for (const ctx of full ? CTX.filter((c) => c[2]) : CTX) {
        const wk = `${ctx}|${full}`; if (!whole.has(wk)) whole.set(wk, await sig(id, ctx, full));
        const a = whole.get(wk), b = await sig(id2, ctx, full);
        const norm = (v) => v.join('\n').split(id2).join(id);
        if (norm(a) !== norm(b)) { diff = [ctx, a, b]; break; }
      }
      if (diff) break;
    }
    if (diff) works.add(same);
    if (one) { console.log(l, '\n  ', diff ? `changes something (${diff[0].join()})` : 'NO DIFFERENCE'); if (diff) { const j = diff[1].findIndex((v, a) => v !== diff[2][a]); const A = String(diff[1][j]).split('\n'), B = String(diff[2][j]).split('\n'), z = A.findIndex((v, a) => v !== B[a]); console.log('   with:   ', A[z], '\n   without:', B[z]); } } else if (!diff) console.log(`${q.name} | ${l.slice(0, 260)}`);
    delete DB[id2];
  }
}
if (!one) console.log(`${n} lines checked`);
process.exit(0);
