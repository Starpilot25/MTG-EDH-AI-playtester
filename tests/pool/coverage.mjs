// Coverage meter: checks every card in the test pool and lists the effects the engine can't read.
// For each card: its spell text, triggered abilities and activated abilities are checked with the engine's own
// "do I understand this?" test, and "When/Whenever/At" lines that never became a trigger are flagged.
//
//   node tests/pool/coverage.mjs            → prints a summary
//   node tests/pool/coverage.mjs --write    → also saves tests/pool/baseline.json (the snapshot the pool test compares with)
import { writeFileSync } from 'node:fs';
import * as T from '../lib.mjs';

const MODAL = /^([\s\S]*?)choose (?:one|two|three|four|five|x|one or more|one or both|any number|up to x, where x is [^\n—]+?|up to \w+|one that hasn't been chosen(?: this turn)?)(?: or more)?(?: at random)?\s*(?:—|\. you may choose the same mode more than once\.|\. if [^.\n]+, (?:you may )?choose (?:both|one or more)(?: instead)?\.|\. x is [^.\n]+\.|\. each mode must target a different player\.|and [^\n]+\.(?=\s*\n•))\s*([\s\S]+)$/i;
const WORDS = /(^|\. ?|\n)(?:(?:Ferocious|Threshold|Metalcraft|Morbid|Spell mastery|Delirium|Raid|Revolt|Hellbent|Formidable|Coven|Domain|Landfall|Fateful hour|Undergrowth|Adamant|Max speed|Void|Valiant|Eerie|Survival|Celebration|Descend \d+|Corrupted|Kicker) — |[A-Z][a-z]+(?: [a-z]+| \d+)? — (?=If |As long as ))/g;

export function scanCard(rc) {
  const bad = [];
  T.fresh({ pod: 1 });
  let c;
  try { c = T.put(rc.name, 'ai', /Instant|Sorcery/.test(rc.type_line) && !/\/\//.test(rc.type_line) ? 'hand' : 'battlefield'); }
  catch (e) { return [{ kind: 'crash-put', text: String(e.message) }]; }
  const chk = (kind, text) => {
    if (!text) return;
    if (T.E.readsWholeText(text, c)) return;
    // d20 tables: each row is its own effect
    if (/\n\d+(?:—\d+|\+) \| /.test(text)) { const [head, ...rows] = text.split(/\n(?=\d+(?:—\d+|\+) \| )/); chk(kind, head.replace(/\.? ?Roll a d20(?: and add [^.\n]+)?\.?\s*$/, '')); for (const r of rows) chk(kind + '-row', r.replace(/^\d+(?:—\d+|\+) \| /, '')); return; }
    const mm = text.match(MODAL);
    if (mm) {
      const pre = mm[1].trim().replace(/^(?:[A-Z][a-z]+(?: \d+)? —|haunt target creature:)$/, '');
      if (pre) chk(kind, pre);
      for (let mode of mm[2].split(/\s*•\s*/).filter(Boolean)) {
        mode = mode.replace(/^\+\{[^}]+\}\s*—\s*/, '').replace(/^[A-Z][A-Za-z' ,!-]{1,40} — (?=[A-Z~])/, '');
        chk(kind + '-mode', mode);
      }
      return;
    }
    text = text.replace(WORDS, '$1').replace(/ When you do,$/, '').replace(/^When you cast ~, copy it if [^\n]+\n/, '').replace(/ Activate (?:only|no more)[^.]*\.?$/, '');
    let ok = true;
    try { ok = T.E.understood(text, c); } catch (e) { bad.push({ kind: kind + '-crash', text: String(e.message) }); return; }
    if (!ok) bad.push({ kind, text });
  };
  try {
    if (c.zone === 'hand') chk('spell', T.E.spellText(c));
    for (const t of T.TR.triggersOf(c)) chk('trigger', t.text);
    for (const a of T.E.activatedAbilities(c)) if (a.kind !== 'mana' && a.kind !== 'unlock' && a.kind !== 'prepared') chk('ability', a.text);
    const o = T.R.oracle(c) || '';
    const lines = o.split('\n').filter((l) => /^(?:When|Whenever|At the beginning)\b/.test(l.replace(/^[A-Z][A-Za-z' ]+ — /, '')));
    // an instant or sorcery's "At the beginning of your next upkeep…" lines are delayed triggers inside the spell text (checked above)
    if (!/\b(?:Instant|Sorcery)\b/.test(T.R.typeLine(c)) && lines.length > T.TR.triggersOf(c).length) bad.push({ kind: 'missing-trigger', text: lines.join(' | ') });
  } catch (e) { bad.push({ kind: 'crash', text: String(e.stack).split('\n').slice(0, 2).join(' ') }); }
  return bad;
}

// { cardName: ['kind', …] } for every card with at least one problem
export function scanPool() {
  const pool = T.loadPool();
  const out = {};
  for (const rc of pool) {
    if (!rc.type_line || /Basic Land/.test(rc.type_line)) continue;
    const bad = scanCard(rc);
    if (bad.length) out[rc.name] = bad.map((b) => b.kind + ': ' + String(b.text).slice(0, 160));
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const t0 = Date.now();
  const res = scanPool();
  const n = T.pool.filter((c) => c.type_line && !/Basic Land/.test(c.type_line)).length;
  const kinds = {};
  for (const v of Object.values(res)) for (const k of v) { const kk = k.split(':')[0]; kinds[kk] = (kinds[kk] || 0) + 1; }
  const bad = Object.keys(res).length;
  console.log(`cards checked: ${n}`);
  console.log(`fully understood: ${n - bad} (${(100 * (n - bad) / n).toFixed(1)}%)`);
  console.log(`cards with something the engine can't read: ${bad}`);
  console.log('by kind:', kinds);
  console.log(`took ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (process.argv.includes('--write')) {
    const sorted = Object.fromEntries(Object.keys(res).sort().map((k) => [k, res[k]]));
    writeFileSync(new URL('./baseline.json', import.meta.url), JSON.stringify(sorted, null, 1) + '\n');
    console.log('saved tests/pool/baseline.json');
  }
  process.exit(0);
}
