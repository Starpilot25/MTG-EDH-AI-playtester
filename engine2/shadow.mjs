// Shadow run: resolve every card's effects in the pool on a standard board with the current engine, and each time the
// engine picks objects ("target creature an opponent controls", "each nonland permanent"), compute the same with the new
// filter and compare. Reports phrases by outcome.   node engine2/shadow.mjs [--show N] [--limit N]
import * as T from '../tests/lib.mjs';
import { parseFilter, parseObjects, matches } from '../public/js/e2/filter.js';

const BOARD = ['Grizzly Bears', 'Serra Angel', 'Llanowar Elves', 'Sol Ring', 'Ornithopter', 'Mind Stone', 'Assault Formation', 'Chandra, Torch of Defiance', 'Forest', 'Command Tower', 'Krenko, Mob Boss', 'Gray Merchant of Asphodel', 'Goblin Rabblemaster', 'Kinnan, Bonder Prodigy', 'Rhystic Study', 'Wall of Omens'];
function board() {
  T.fresh({ pod: 1, active: 'ai', library: 8 });
  for (const p of ['ai', 'p']) {
    for (const n of BOARD) T.put(n, p);
    for (const n of ['Lightning Bolt', 'Island', 'Serra Angel']) T.put(n, p, 'graveyard');
    for (const n of ['Grizzly Bears', 'Forest', 'Lightning Bolt']) T.put(n, p, 'hand');
  }
  T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Grizzly Bears').tapped = true;
  for (const p of ['ai', 'p']) T.S.createToken(T.S.genericTokenDef(1, 1, 'Goblin', 'R'), p, 1);
}

const stats = new Map(); // phrase → { kind, n, match, differ, unparsed, ex }
function record(kind, phrase, oldOut, me, src) {
  const key = kind + ' | ' + phrase;
  const st = stats.get(key) || { kind, phrase, n: 0, match: 0, differ: 0, unparsed: 0, ex: null };
  stats.set(key, st);
  st.n++;
  let f = null;
  phrase = phrase.replace(/ and (?:put|untap|tap|it|they|gain|create|draw|you)\b.*$/, '').replace(/ each$/, '').replace(/^up to any number of /, 'any number of ');
  if (kind === 'target') f = parseFilter(phrase.replace(/^(?:(?:up to (?:one|two|three|four|five|x|\d+)|any number of|one|two|three|four|five|x|\d+) )?(?:other |another )?(?:target )?/, ''));
  else { const o = parseObjects(phrase); f = o && o.quant === 'all' ? o.filter : null; }
  // not comparable here: X (depends on the spell), "that player/opponent" (depends on context), off-battlefield objects
  if (/\bx\b|that (?:player|opponent)/.test(phrase) || (f && (f.zone !== 'battlefield' || f.any.some((g) => g.types.includes('spell') || g.types.includes('card'))))) { st.skip = (st.skip || 0) + 1; return; }
  if (!f) { st.unparsed++; return; }
  if (/\b(?:other|another)\b/.test(phrase)) f.other = true;
  const ctx = { me, src, R: T.R, S: T.S, DB: T.D.DB, defending: T.S.opponents(me)[0], thatPlayer: T.S.opponents(me)[0] };
  const all = T.S.seats().flatMap((p) => T.S.cardsIn(p, 'battlefield'));
  const neu = all.filter((c) => matches(f, c, ctx) && (kind !== 'target' || T.E.canTarget(c, me, src)));
  const a = new Set(oldOut.map((c) => c.iid)), b = new Set(neu.map((c) => c.iid));
  const same = a.size === b.size && [...a].every((x) => b.has(x));
  if (same) st.match++;
  else {
    st.differ++;
    if (!st.ex) {
      const nm = (c) => `${c.controller}:${T.S.cardName(c)}`;
      st.ex = { oldOnly: oldOut.filter((c) => !b.has(c.iid)).map(nm), newOnly: neu.filter((c) => !a.has(c.iid)).map(nm) };
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  T.loadPool();
  const lim = process.argv.includes('--limit') ? +process.argv[process.argv.indexOf('--limit') + 1] : T.pool.length;
  globalThis.__e2off = true; // compare against the old matcher
  globalThis.__objectsHook = (kind, phrase, out, me, src) => { try { record(kind, String(phrase).toLowerCase(), out, me, src); } catch (e) {} };
  const oe = console.error; console.error = () => {};
  let done = 0;
  for (const rc of T.pool.slice(0, lim)) {
    if (!rc.type_line || /Basic Land/.test(rc.type_line)) continue;
    board();
    let c;
    try { c = T.put(rc.name, 'ai', /Instant|Sorcery/.test(rc.type_line) ? 'hand' : 'battlefield'); } catch (e) { continue; }
    const texts = [];
    try {
      if (c.zone === 'hand') texts.push(T.E.spellText(c));
      for (const t of T.TR.triggersOf(c)) texts.push(t.text);
      for (const a of T.E.activatedAbilities(c)) if (a.kind !== 'mana' && a.text) texts.push(a.text);
    } catch (e) {}
    for (const tx of texts.filter(Boolean)) {
      try { await T.withTimeout(T.E.resolveEffects(tx, c, T.env('ai', { unknownOut: [] })), 3000); } catch (e) {}
    }
    done++;
  }
  console.error = oe;
  const rows = [...stats.values()];
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  console.log(`cards run: ${done}; distinct object phrases: ${rows.length}; uses: ${sum('n')}`);
  console.log(`  match ${sum('match')}, differ ${sum('differ')}, unparsed ${sum('unparsed')}`);
  console.log(`  phrases: all-match ${rows.filter((r) => r.match && !r.differ).length}, some-differ ${rows.filter((r) => r.differ).length}, unparsed ${rows.filter((r) => r.unparsed && !r.match && !r.differ).length}`);
  const show = process.argv.includes('--show') ? +process.argv[process.argv.indexOf('--show') + 1] : 20;
  for (const r of rows.filter((r) => r.differ).sort((a, b) => b.differ - a.differ).slice(0, show)) {
    console.log(`\n[${r.kind}] "${r.phrase}"  differ ${r.differ}/${r.n}`);
    console.log('   old only:', (r.ex.oldOnly.join(', ') || '-').slice(0, 300));
    console.log('   new only:', (r.ex.newOnly.join(', ') || '-').slice(0, 300));
  }
  if (process.argv.includes('--unparsed')) for (const r of rows.filter((r) => r.unparsed).sort((a, b) => b.unparsed - a.unparsed).slice(0, 60)) console.log(`U ${r.unparsed} [${r.kind}] ${r.phrase}`);
  process.exit(0);
}
