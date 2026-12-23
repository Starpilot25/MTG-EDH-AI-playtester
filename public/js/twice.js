// "That ability triggers an additional time": how many more times a triggered ability triggers, read from the permanents that say so.
//   by its cause:  "If a creature dying causes a triggered ability of a permanent you control to trigger, …" (Teysa Karlov, Panharmonicon, Isshin …)
//   by its source: "If a triggered ability of another creature you control of the chosen type triggers, …"   (Roaming Throne, Harmonic Prodigy …)
import { DB } from './data.js';
import { card, cardsIn, opponents } from './state.js';
import { oracle, abilitiesGone, isCreature, power } from './rules.js';
import { evalCond, stripName } from './effects.js';
import { thing } from './replace.js';

const parsed = new Map();
function linesOf(src) {
  const o = oracle(src);
  if (!/triggers an additional time/i.test(o)) return [];
  let v = parsed.get(src.def + '|' + o);
  if (!v) {
    v = [];
    for (const l0 of stripName(o, src).replace(/\([^)]*\)/g, '').split('\n')) {
      let l = l0.replace(/^[A-Z][\w' -]* — /, '').trim(), cond = null, m;
      if (/^(?:When|Whenever|At |\{)|^[^"]*: |^[^"]* ha(?:s|ve) "/.test(l)) continue;
      if ((m = l.match(/^As long as ([^,]+), (.+)$/i))) { cond = m[1].toLowerCase(); l = m[2]; }
      if ((m = l.match(/^if (?:a |an )?(.+?) causes a triggered ability of (.+?) to trigger, (?:it|that ability) triggers an additional time/i))) v.push({ cond, cause: m[1], of: m[2] });
      else if ((m = l.match(/^if a triggered ability of (.+?) triggers(?: while (.+?))?, (?:it|that ability) triggers an additional time/i))) v.push({ cond: cond || (m[2] ? m[2].toLowerCase() : null), of: m[1] });
    }
    parsed.set(src.def + '|' + o, v);
  }
  return v;
}
// did this event happen because of "a land or Bird you control entering", "you casting or copying an instant or sorcery spell" …?
function causedBy(cause, ev, x, ctl) {
  const c0 = cause.toLowerCase().replace(/ the battlefield$/, '');
  const live = ev.iid && card(ev.iid);
  const obj = live && live.zone === 'battlefield' ? live : ev.def ? { iid: ev.iid, def: ev.def, face: ev.face || 0, zone: 'battlefield', controller: ev.controller, owner: ev.controller, counters: {}, token: ev.token } : live ? { ...live, zone: 'battlefield' } : null;
  let m;
  if ((m = cause.replace(/ the battlefield$/i, '').match(/^(.+?) (entering or leaving|entering|dying|attacking|being dealt damage)(?: under your control)?$/i))) {
    const how = m[2].toLowerCase();
    const types = { entering: ['enters', 'landfall'], dying: ['dies'], 'entering or leaving': ['enters', 'landfall', 'leaves', 'dies'], attacking: ['attacks', 'attacksAlone', 'youAttack'], 'being dealt damage': ['dealtDamage'] }[how];
    if (!types.includes(ev.type)) return false;
    const mine = / under your control$/i.test(cause), words = m[1];
    if (mine && (obj ? obj.controller : ev.controller) !== ctl) return false;
    if (ev.type === 'youAttack') return !/ you control$/i.test(words) || ev.controller === ctl; // some attacking creature is behind it
    if (!obj) return false;
    if (how === 'dying' && /^creature$/i.test(words)) return true;
    // "an artifact or creature", "a land or Bird you control", "a legendary permanent or an artifact"
    const you = / you control$/i.test(words) ? ' you control' : '';
    return words.replace(/ you control$/i, '').split(/ or (?:an? )?|, /).some((w) => thing(obj, `${w.trim()}${you}`, x, ctl));
  }
  if (/^you casting(?: or copying)? an instant or sorcery spell$/.test(c0)) return (ev.type === 'cast' || (ev.type === 'copySpell' && /copying/.test(c0))) && (ev.controller || ev.pid) === ctl && /\b(?:Instant|Sorcery)\b/.test(((DB[ev.def || (live || {}).def] || {}).typeLine || '').split(' // ')[0]);
  if (/^creature you control dealing combat damage to a player$/.test(c0)) return (ev.type === 'combatDamagePlayer' || ev.type === 'combatDamageOnce') && ev.controller === ctl;
  if (/^player drawing a card$/.test(c0)) return ev.type === 'draw';
  if (/^you gaining life$/.test(c0)) return ev.type === 'lifeGained' && ev.pid === ctl;
  if (/^turning a face-down permanent face up$/.test(c0)) return ev.type === 'turnedFaceUp' || ev.type === 'turnedUp';
  return false;
}
export function extraTriggers(h, ev) {
  if (!h.src || (h.trig && h.trig.asEnters)) return 0;
  const ctl = h.controller || h.src.controller, live = h.src.iid ? card(h.src.iid) : null;
  // a triggered ability of something that just left counts as it last was
  const was = live && live.zone === 'battlefield' ? live : h.src.def ? { ...h.src, zone: h.src.zone === 'emblem' ? 'emblem' : 'battlefield', controller: h.src.controller || ctl } : null;
  if (!was) return 0;
  let n = 0;
  const from = cardsIn(ctl, 'battlefield').concat(opponents(ctl).flatMap((p) => cardsIn(p, 'battlefield')).filter((x) => x.attachedTo && was.iid === x.attachedTo)); // an Equipment only works for its controller
  for (const x of from) {
    if (x.controller !== ctl || x.phasedOut || x.faceDown || abilitiesGone(x)) continue;
    for (const r of linesOf(x)) {
      if (r.cond && evalCond(r.cond, { me: ctl, src: x, did: [], unknown: [] }) !== true) continue;
      if (r.cause) {
        if (/^(?:~|this creature) or an emblem you own$/i.test(r.of) ? !(was.zone === 'emblem' || was.iid === x.iid) : was.zone === 'emblem') continue;
        if (causedBy(r.cause, ev, x, ctl)) n++;
        continue;
      }
      if (was.zone === 'emblem') continue;
      if (/^equipped creature$/i.test(r.of)) { if (x.attachedTo === was.iid && isCreature(was)) n++; continue; }
      if (/^(?:~|this creature) or an equipment attached to it$/i.test(r.of)) { if (was.iid === x.iid || (was.attachedTo === x.iid && /\bEquipment\b/.test(DB[was.def].typeLine || ''))) n++; continue; }
      // "a colorless spell you control or another colorless permanent you control"
      if (/ spell you control or /i.test(r.of)) { const spell = ev.type === 'castSelf' || (live && ['stack', 'hand', 'exile', 'graveyard'].includes(live.zone) && !h.src.wasOnField); if (spell ? thing({ ...was, zone: 'stack', controller: ctl }, r.of.split(/ or (?=another )/i)[0], x, ctl) : thing(was, r.of.split(/ or (?=another )/i)[1], x, ctl)) n++; continue; }
      if (/ but don't own$/i.test(r.of)) { if (was.controller === ctl && was.owner && was.owner !== ctl) n++; continue; }
      const pw = r.of.match(/ with power (\d+) or (less|greater)$/i), of = pw ? r.of.slice(0, pw.index) : r.of;
      if (pw) { const v = power(was); if (pw[2] === 'less' ? v > +pw[1] : v < +pw[1]) continue; }
      const you = / you control(?: of the chosen type)?$/i.test(of) ? (of.match(/ you control(?: of the chosen type)?$/i) || [''])[0] : '';
      if (of.slice(0, of.length - you.length).split(/ or (?=an? |another )| or /).some((w) => thing(was, `${w}${/of the chosen type/.test(you) ? ' of the chosen type you control' : you}`, x, ctl))) n++;
    }
  }
  return n;
}
