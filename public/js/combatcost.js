// What stops creatures from attacking, makes them attack, or makes attacking and blocking cost something, when another card says so:
// "Creatures without flying can't attack" (Moat), "Creatures can't attack you" (Blazing Archon), "Goblin creatures attack each combat if able",
// "Creatures can't attack you unless their controller pays {2} for each …" (Propaganda), "This creature can't attack unless you sacrifice a land".
import { DB } from './data.js';
import { G, card, cardsIn, seats, opponents, inGame, cardName, isPlayer } from './state.js';
import { hasKw, isCreature, isType, power, colorsOf, helpers, oracle, abilitiesGone } from './rules.js';
import { countPhrase } from './statics.js';
import { inGroup } from './blockrules.js';
import { rules } from './bans.js';
import { thing } from './replace.js';
import { fogStops } from './effects.js';

const wearsAura = (c, ctl) => seats().some((p) => cardsIn(p, 'battlefield').some((a) => a.attachedTo === c.iid && isType(a, 'Enchantment') && (!ctl || a.controller === ctl)));
// is this creature one the sentence talks about?
function fits(c, subj, x, ctl) {
  const s = subj.toLowerCase().replace(/^(?:each|all) /, '').trim();
  let q;
  if (/^(?:~|this [a-z]+)$/.test(s)) return !!x && c.iid === x.iid;
  if (/^(?:enchanted|equipped) creature$/.test(s)) return !!x && x.attachedTo === c.iid;
  if (/^creatures?$/.test(s)) return true;
  if (/^creatures with power greater than the number of cards in your hand$/.test(s)) return power(c) > G.s.players[ctl].zones.hand.length;
  if ((q = s.match(/^creatures( of the chosen color)? without ([a-z]+)(?: or ([a-z]+))?$/))) return !hasKw(c, q[2]) && !(q[3] && hasKw(c, q[3])) && (!q[1] || (!!x && !!x.chosenColor && colorsOf(c).includes(x.chosenColor)));
  if (/^creatures that attacked during their controller's last turn$/.test(s)) return !!c.attackedTurn && c.attackedTurn < G.s.turn && G.s.turn - c.attackedTurn <= seats().filter(inGame).length;
  if (/^creatures that are enchanted$/.test(s)) return wearsAura(c);
  if (/^creature that's enchanted by an aura you control$/.test(s)) return wearsAura(c, ctl);
  if (/^creatures enchanted player controls$/.test(s)) return !!x && [x.enchantedPlayer, x.attachedPlayer, x.attachedTo].includes(c.controller);
  if ((q = s.match(/^creatures named (.+)$/))) return DB[c.def].name.toLowerCase() === q[1];
  if (/^creature with one or more counters on it$/.test(s)) return Object.values(c.counters || {}).some((v) => v > 0);
  if (/^except for creatures named ~ and artifact creatures, creatures you control$/.test(s)) return c.controller === ctl && !isType(c, 'Artifact') && !(x && DB[c.def].name === DB[x.def].name);
  if (/^other /.test(s) && x && c.iid === x.iid) return false;
  return x ? inGroup(c, subj, x) || (!/ with(?:out)? /.test(s) && thing(c, subj, x, ctl)) : false;
}
const BAN = /^(.+?)(?: can't block, and they)? can't attack(?: or block)?((?: you or planeswalkers you control| you| planeswalkers you control)?)(?: or block .+|, and their activated abilities.*)?\.?$/i;
// The card that keeps this creature from attacking `def` (a player; null = from attacking at all). pw: it's their planeswalker or battle
// "… can attack as though it had haste": its own text (Chaos Lord), an Aura (Instill Energy), Frenzied Saddlebrute (only at that player's opponents)
const says = new Map(); // by card: does it mention this at all? (big boards)
const mentions = (x) => { let v = says.get(x.def); if (v === undefined) says.set(x.def, (v = DB[x.def].faces.some((f) => /as though (?:it|those creatures) had haste/.test(f.oracle || '')))); return v; };
const field = () => seats().flatMap((p) => cardsIn(p, 'battlefield')).filter((x) => mentions(x) && !x.phasedOut && !x.faceDown);
const brutes = () => field().filter((x) => /All creatures can attack your opponents and planeswalkers your opponents control as though those creatures had haste/.test(oracle(x)) && !abilitiesGone(x));
function ownHaste(c) {
  const m = oracle(c).match(/(?:^|\n)[^\n"]*? can attack as though it had haste( unless it entered this turn)?/);
  if (m && !/^(?:Enchanted|Equipped)/.test(m[0].trim()) && !abilitiesGone(c) && !(m[1] && c.enteredTurn === G.s.turn)) return true;
  return field().some((x) => x.attachedTo === c.iid && /(?:Enchanted|Equipped) creature [^\n.]*?can attack as though it had haste/.test(oracle(x)));
}
export const attackHaste = (c) => ownHaste(c) || brutes().some((x) => opponents(x.controller).some((o) => o !== c.controller && inGame(o)));
export function attackBan(c, def = null, pw = false) {
  if (!G.s || !isCreature(c)) return null;
  if (def && c.sick && !hasKw(c, 'haste') && !ownHaste(c)) { const b = brutes(); if (b.length && !b.some((x) => opponents(x.controller).includes(def))) return b[0]; }
  if (G.s.inExtraTurn && /can't attack during extra turns/i.test(oracle(c))) return c; // Medomai
  // Port Razer: "can't attack a player it has already attacked this turn"
  if (!pw && c.attackedPids && c.attackedPids.turn === G.s.turn && /can't attack a player it has already attacked this turn/i.test(oracle(c))) { const seen = c.attackedPids.pids; if (def ? seen.includes(def) : opponents(c.controller).filter(inGame).every((o) => seen.includes(o) && !cardsIn(o, 'battlefield').some((w) => isType(w, 'Planeswalker')))) return c; }
  if (def && !pw) {
    if ((G.s.sanctuary || {})[def] && !hasKw(c, 'flying') && !hasKw(c, 'islandwalk')) return cardsIn(def, 'battlefield').find((x) => /^If you would draw a card during your draw step, instead you may skip that draw/m.test(DB[x.def].faces[0].oracle || '')) || true; // Island Sanctuary
    if ((G.s.cantAttack || []).some((x) => x.turn === G.s.turn && x.by === c.controller && x.player === def)) return true; // Chronomantic Escape
  }
  for (const { x, ctl, m, line } of rules(BAN)) {
    if (/^(?:~|this |your opponents|players|target|you$)/i.test(m[1]) || / unless | if |\btarget\b/i.test(line)) continue; // (its own limits: rules.js and blockrules.js)
    const who = m[1].replace(/ (?:have|has|get|gets) .*$/i, ''), at = m[2].trim();
    if (at && (def !== ctl || (pw ? !/planeswalkers/.test(at) : !/^you/.test(at)))) continue;
    if (/^each opponent who cast a spell this turn$/i.test(who)) continue;
    if (fits(c, who, x, ctl)) return x || true;
  }
  for (const { x, ctl } of rules(/^each opponent who cast a spell this turn can't attack with creatures/i)) if (opponents(ctl).includes(c.controller) && (((G.s.ts || {})[c.controller] || {}).spells || 0) > 0) return x || true;
  if (def && !pw) for (const { x } of rules(/^creatures can't attack a player unless that player cast a spell or put a nontoken permanent/i)) if ((G.s.idleTurn || {})[def]) return x || true;
  return null;
}
// is there nobody (no player, no planeswalker, no battle) it may attack?
export function attackBanned(c) {
  if (attackBan(c)) return true;
  if (!rules(/can't attack (?:you|a player|planeswalkers)/i).length && !(c.sick && brutes().length) && !Object.keys(G.s.sanctuary || {}).length) return false;
  return opponents(c.controller).filter(inGame).every((o) => attackBan(c, o) && (attackBan(c, o, true) || !cardsIn(o, 'battlefield').some((w) => isType(w, 'Planeswalker'))));
}
// "Goblin creatures attack each combat if able", "Creatures you control have haste and attack each combat if able"
export function mustAttackBy(c) {
  if (!G.s) return false;
  // Public Enemy: "All creatures attack enchanted creature's controller each combat if able."
  if (rules(/^all creatures attack enchanted creature's controller each combat if able/i).some(({ x }) => { const h = x && x.attachedTo && G.s.cards[x.attachedTo]; return h && h.controller !== c.controller; })) return true;
  // Galactus: "attacks an opponent with the most life among your opponents each combat if able unless you control a creature named …"
  { const q = oracle(c).match(/attacks an opponent with the most life among your opponents each combat if able(?: unless you control a creature named ([^.\n]+))?/i); if (q && !(q[1] && cardsIn(c.controller, 'battlefield').some((x) => q[1].startsWith(DB[x.def].name)))) return true; }
  // Viashino Bey: "If this creature attacks, all creatures you control attack if able."; Ekundu Cyclops: "If a creature you control attacks, this creature also attacks if able."
  if (G.s.step === 'combat' || G.s.combat) {
    const off = cardsIn(c.controller, 'battlefield').filter((x) => x.iid !== c.iid && (x.attacking || ((G.s.combat || {}).attackers || []).includes(x.iid)));
    if (off.length && (/If a creature you control attacks, this creature also attacks if able/.test(oracle(c)) || off.some((x) => /If this creature attacks, all creatures you control attack if able/.test(oracle(x))))) return true;
  }
  // War's Toll: "If a creature an opponent controls attacks, all creatures that opponent controls attack if able."
  if (G.s.step === 'combat' && cardsIn(c.controller, 'battlefield').some((x) => x.attacking || ((G.s.combat || {}).attackers || []).includes(x.iid)) && opponents(c.controller).some((o) => cardsIn(o, 'battlefield').some((x) => !x.phasedOut && !abilitiesGone(x) && /(?:^|\n)If a creature an opponent controls attacks, all creatures that opponent controls attack if able/i.test(DB[x.def].faces[0].oracle || '')))) return true;
  return rules(/^(.+?)(?: (?:have|has) .+?,?)?(?: and|,)? attacks? each (?:combat|turn) if able/i).some(({ x, ctl, m }) => !/^(?:~|this |enchanted|equipped|target|until)/i.test(m[1]) && fits(c, m[1], x, ctl));
}

// ---- costs to attack or block
const COST = /^(.+?) can't (attack|block|attack or block)(?: (you or planeswalkers you control|you|planeswalkers you control|creatures you control|creatures with power (\d+) or greater))? unless (?:you|its controller|their controller) (?:pays? ((?:\{[^}]+\})+|\d+ life)|(.+?))(?: for each (.+?))?(?:, where x is (?:the )?(.+?))?\.?$/i;
const costRules = () => rules(COST).filter((r) => !/^(?:control|have|cast|own|you )/i.test(r.m[6] || ''));
// what these creatures cost to attack (targets: who each one attacks) or to block (targets: what each one blocks): [{ iid, n, sym, life, text, x }]
export function combatCosts(ids, targets, pid, what = 'attack') {
  const out = [], list = costRules().filter((r) => r.m[2].toLowerCase().includes(what));
  if (!list.length) return out;
  for (const i of ids) {
    const c = card(i);
    if (!c) continue;
    const t = (targets || {})[i], tc = t && !isPlayer(t) ? card(t) : null, def = tc ? tc.protector || tc.controller : t || opponents(pid)[0];
    for (const { x, ctl, m } of list) {
      const at = (m[3] || '').toLowerCase();
      if (what === 'attack' && at && (def !== ctl || (/^you$/.test(at) ? !!tc : /^planes/.test(at) ? !(tc && isType(tc, 'Planeswalker')) : tc && !isType(tc, 'Planeswalker')))) continue;
      if (what === 'block' && at && !(/^creatures you control$/.test(at) ? tc && tc.controller === ctl : m[4] ? tc && power(tc) >= +m[4] : false)) continue;
      if (/^(?:you|~|this )/i.test(m[1]) && x && x.iid !== c.iid) continue;
      if (!fits(c, m[1], x, ctl)) continue;
      const each = (m[7] || '').toLowerCase(), k = !each || /^of those creatures$|^creature they control that's|^(?:attacking|blocking) creature they control$/.test(each) ? 1 : number(each, c, x, ctl);
      if (m[6]) { out.push({ iid: i, n: 0, sym: '', life: 0, text: m[6], x }); continue; }
      const amt = m[5], w = { iid: i, n: 0, sym: '', life: 0, x };
      if (/life/i.test(amt)) w.life = parseInt(amt, 10) * k;
      else if (/^\{\d+\}$/.test(amt)) w.n = +amt.slice(1, -1) * k;
      else if (/^\{x\}$/i.test(amt)) w.n = number(String(m[8] || '').toLowerCase(), c, x, ctl) * k;
      else w.sym = amt.toUpperCase().repeat(k);
      if (w.n || w.sym || w.life) out.push(w);
    }
  }
  return out;
}
function number(phrase, c, x, ctl) {
  let q;
  const p = phrase.replace(/^number of /, '');
  if (/^counters on that creature$/.test(p)) return Object.values(c.counters || {}).reduce((a, v) => a + Math.max(0, v), 0);
  if ((q = p.match(/^(\S+) counters? on (?:it|~)$/))) return (c.counters || {})[q[1]] || 0;
  if (/^cards? in your hand$/.test(p)) return G.s.players[ctl].zones.hand.length;
  if ((q = p.match(/^([a-z]+) on the battlefield$/))) return seats().flatMap((s) => cardsIn(s, 'battlefield')).filter((y) => !y.phasedOut && thing(y, q[1], x, ctl)).length;
  return countPhrase(ctl, p, helpers, x && x.iid) || 0;
}
// "{4}{W/P} and 2 life"
export const costSum = (costs) => ({ mana: (costs.reduce((a, w) => a + w.n, 0) ? `{${costs.reduce((a, w) => a + w.n, 0)}}` : '') + costs.map((w) => w.sym).join(''), life: costs.reduce((a, w) => a + w.life, 0), other: costs.filter((w) => w.text) });
// what one card charges for each attacker, for its badge: { per: 2, label: '{2}', andPws }
export function attackTaxOf(x) {
  const r = costRules().find((q) => q.x && q.x.iid === x.iid && /attack/i.test(q.m[2]) && q.m[3] && /^you|^planes/i.test(q.m[3]));
  if (!r) return null;
  const amt = r.m[5] || '', per = /^\{\d+\}$/.test(amt) ? +amt.slice(1, -1) : /^\{x\}$/i.test(amt) && !/that creature/.test(r.m[8] || '') ? number(String(r.m[8]).toLowerCase(), x, x, r.ctl) : 0;
  return { per, label: /^\{x\}$/i.test(amt) && per ? `{${per}}` : amt, andPws: /planeswalkers/i.test(r.m[3]) };
}

// rules.js asks these through G (it loads first)
G.attackBanned = attackBanned;
G.attackHaste = attackHaste;
G.thing = thing; // (rules.js asks which permanents a mana sentence is about)
G.mustAttackBy = mustAttackBy;
export const banName = (x) => (x && x.iid ? cardName(x) : 'An effect');
G.fogStops = (a, b) => fogStops(a, b); // "prevent all combat damage … by non-Spider creatures" (rules.js)
