// Second opinion on the coverage meter: the meter is a quick static check and can flag text the engine actually handles.
// This resolves every flagged effect for real on a busy board and keeps only those where the engine says "do it by hand"
// (or crashes). Writes tests/pool/real-gaps.json.     node tests/pool/verify.mjs [--top N]
import { readFileSync, writeFileSync } from 'node:fs';
import * as T from '../lib.mjs';

const BOARD = ['Grizzly Bears', 'Serra Angel', 'Sol Ring', 'Ornithopter', 'Assault Formation', 'Forest', 'Island', 'Swamp', 'Mountain', 'Plains', 'Krenko, Mob Boss', 'Wall of Omens', 'Chandra, Torch of Defiance'];
function board() {
  T.fresh({ pod: 1, active: 'ai', library: 12 });
  for (const p of ['ai', 'p']) {
    for (const n of BOARD) T.put(n, p);
    for (const n of ['Lightning Bolt', 'Serra Angel', 'Island', 'Sol Ring']) T.put(n, p, 'graveyard');
    for (const n of ['Grizzly Bears', 'Forest', 'Counterspell']) T.put(n, p, 'hand');
  }
}
const base = JSON.parse(readFileSync(new URL('./baseline.json', import.meta.url), 'utf8'));
T.loadPool();
const rank = Object.fromEntries(T.pool.map((c, i) => [c.name, i]));
const top = process.argv.includes('--top') ? +process.argv[process.argv.indexOf('--top') + 1] : Infinity;
const out = {};
let checked = 0, real = 0, staticOnly = 0;
const oe = console.error; console.error = () => {};
for (const [name, probs] of Object.entries(base).sort((a, b) => rank[a[0]] - rank[b[0]])) {
  if (rank[name] >= top) continue;
  checked++;
  const gaps = [];
  for (const p of probs) if (/^missing-trigger|crash/.test(p)) gaps.push(p); // never registered: real by definition
  // the card's full effect texts (the baseline keeps only the first 160 characters of each)
  board();
  let probe;
  try { probe = T.put(name, 'ai', /^spell/.test(probs.join('|')) || /Instant|Sorcery/.test(((T.pool.find((c) => c.name === name) || {}).type_line || '').split('//')[0]) ? 'hand' : 'battlefield'); } catch (e) { gaps.push('crash-put'); }
  const texts = [];
  if (probe) {
    try {
      if (probe.zone === 'hand') texts.push(['spell', T.E.spellText(probe)]);
      for (const tr of T.TR.triggersOf(probe)) texts.push(['trigger', tr.text]);
      for (const a of T.E.activatedAbilities(probe)) if (a.kind !== 'mana' && a.kind !== 'unlock' && a.text) texts.push(['ability', a.text]);
    } catch (e) {}
  }
  for (const [kind, text] of texts) {
    if (!text || !probs.some((p) => p.startsWith(kind) && text.startsWith(p.replace(/^[^:]+: /, '').slice(0, 40)))) continue; // only the flagged ones
    board();
    let src;
    try { src = T.put(name, 'ai', kind === 'spell' ? 'hand' : 'battlefield'); } catch (e) { continue; }
    try {
      const r = await T.resolve(text, src, 'ai');
      if (r.byHand.length) gaps.push(`${kind}: ${text.slice(0, 160)} → by hand: ${r.byHand.join(' | ').slice(0, 160)}`);
    } catch (e) { gaps.push(`${kind}: ${text.slice(0, 120)} [error: ${String(e.message).slice(0, 80)}]`); }
  }
  if (gaps.length) { out[name] = { rank: rank[name] + 1, gaps }; real++; } else staticOnly++;
}
console.error = oe;
writeFileSync(new URL('./real-gaps.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
console.log(`flagged cards checked: ${checked}; real gaps: ${real}; handled after all: ${staticOnly}`);
process.exit(0);
