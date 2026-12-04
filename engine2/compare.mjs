// Side-by-side check: for every destroy/exile sentence in the pool that the new parser reads, run the current engine and
// the new interpreter on the same board and compare.
//  - "target" sentences: the set of legal targets offered must match
//  - "all/each" sentences: the same cards must end up in the same zones
//   node engine2/compare.mjs [--show N]
import * as T from '../tests/lib.mjs';
import { parseSentence } from './parse.js';
import { candidates, run } from './run.js';

const BOARD = {
  battlefield: ['Grizzly Bears', 'Serra Angel', 'Llanowar Elves', 'Sol Ring', 'Ornithopter', 'Mind Stone', 'Assault Formation', 'Chandra, Torch of Defiance', 'Forest', 'Command Tower', 'Krenko, Mob Boss', 'Gray Merchant of Asphodel', 'Goblin Rabblemaster', 'Kinnan, Bonder Prodigy', 'Rhystic Study'],
  graveyard: ['Lightning Bolt', 'Serra Angel', 'Island', 'Sol Ring', 'Cultivate'],
};
function board() {
  T.fresh({ pod: 1, active: 'ai', library: 6 });
  for (const p of ['ai', 'p']) {
    for (const n of BOARD.battlefield) T.put(n, p);
    for (const n of BOARD.graveyard) T.put(n, p, 'graveyard');
  }
  // a tapped creature and a token on each side
  T.S.cardsIn('p', 'battlefield').find((c) => T.S.cardName(c) === 'Grizzly Bears').tapped = true;
  for (const p of ['ai', 'p']) T.S.createToken(T.S.genericTokenDef(1, 1, 'Goblin', 'R'), p, 1);
  T.G.s.log.length = 0;
}
const ctxFor = (src) => ({ me: 'ai', src, R: T.R, S: T.S, DB: T.D.DB, choosers: T.TR.T.choosers, defending: 'p', thatPlayer: 'p', pickPlayer: async () => 'p' });
const key = (c) => `${c.owner}:${T.S.cardName(c)}${c.token ? '(token)' : ''}${c.zone === 'battlefield' && c.tapped ? '(tapped)' : ''}@${c.zone}`;

export async function compareSentence(sentence, cardName) {
  const act = parseSentence(sentence);
  if (!act) return { status: 'unparsed' };
  if (act.obj && (act.obj.quant === 'self' || act.obj.quant === 'ref')) return { status: 'skip' };
  if (/\bx\b/i.test(sentence)) return { status: 'skip' }; // depends on X
  // the old engine, with the chooser recording what it offers
  board();
  const src = T.put('Wurmcoil Engine', 'ai'); // the source ("~"); not otherwise on the board
  const ch = T.TR.T.choosers.ai;
  const origPick = ch.pickCards, origTarget = ch.target;
  let offered = null;
  ch.pickCards = async (req) => { if (!offered) offered = (req.cards || []).map((i) => key(T.S.card(i))).sort(); return []; };
  ch.target = async (req) => { if (!offered) offered = (req.candidates || []).map((i) => key(T.S.card(i))).sort(); return null; };
  const before = Object.values(T.G.s.cards).map((c) => [c.iid, c.zone]);
  let oldErr = null;
  try { await T.withTimeout(T.E.resolveEffects(sentence, src, T.env('ai', { unknownOut: [] })), 5000); await T.settle(); } catch (e) { oldErr = String(e.message); }
  ch.pickCards = origPick;
  ch.target = origTarget;
  const oldMoved = Object.values(T.G.s.cards).filter((c) => before.find(([i, z]) => i === c.iid && z !== c.zone)).map(key).sort();
  // the new interpreter on an identical board
  board();
  const src2 = T.put('Wurmcoil Engine', 'ai');
  const ctx = ctxFor(src2);
  const newCands = !act.obj ? [] : candidates(act.obj, ctx).filter((c) => c.iid !== src2.iid || !act.obj.filter.other).map(key).sort();
  let newMoved = [];
  if (!act.obj || act.obj.quant === 'all') {
    const before2 = Object.values(T.G.s.cards).map((c) => [c.iid, c.zone]);
    await run(act, ctx);
    await T.settle();
    newMoved = Object.values(T.G.s.cards).filter((c) => before2.find(([i, z]) => i === c.iid && z !== c.zone)).map(key).sort();
  }
  if (act.obj && act.obj.quant === 'target') {
    const o = offered || [];
    const same = JSON.stringify(o) === JSON.stringify(newCands);
    return { status: same ? 'match' : 'differ', kind: 'targets', old: o, new: newCands, oldErr };
  }
  const same = JSON.stringify(oldMoved) === JSON.stringify(newMoved);
  return { status: same ? 'match' : 'differ', kind: 'all', old: oldMoved, new: newMoved, oldErr };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync } = await import('node:fs');
  T.loadPool();
  // corpus: every destroy/exile sentence in the pool, with the card it came from
  const sents = new Map();
  for (const rc of T.pool) {
    for (let t of [rc.oracle_text, ...(rc.card_faces || []).map((f) => f.oracle_text)].filter(Boolean)) {
      t = t.split(rc.name.split(' // ')[0]).join('~').replace(/\([^)]*\)/g, '');
      for (const line of t.split('\n')) {
        const body = line.replace(/^[^:"]*:\s*/, (m) => (/\{|Sacrifice|Pay|Tap|Exile|Discard|Remove|Return/.test(m) ? '' : m)).replace(/^(?:When|Whenever|At)[^,]*,\s*/, '');
        for (const s of body.split(/(?<=\.)\s+/)) if (/^(destroy|exile) /i.test(s.trim())) { const k = s.trim(); if (!sents.has(k)) sents.set(k, rc.name); }
      }
    }
  }
  const tally = {};
  const diffs = [];
  for (const [s, nm] of sents) {
    let r;
    try { r = await compareSentence(s, nm); } catch (e) { r = { status: 'crash', err: String(e.stack).split('\n').slice(0, 2).join(' ') }; }
    tally[r.status] = (tally[r.status] || 0) + 1;
    if (r.status === 'differ' || r.status === 'crash') diffs.push({ s, nm, ...r });
  }
  console.log(tally);
  const show = +(process.argv[process.argv.indexOf('--show') + 1] || 15);
  for (const d of diffs.slice(0, show)) {
    console.log(`\n[${d.status}] ${d.s}  (${d.nm})`);
    if (d.err) console.log('  ', d.err);
    else {
      const o = new Set(d.old), n = new Set(d.new);
      console.log('   old only:', d.old.filter((x) => !n.has(x)).join(', ') || '-');
      console.log('   new only:', d.new.filter((x) => !o.has(x)).join(', ') || '-');
      if (d.oldErr) console.log('   old error:', d.oldErr);
    }
  }
  process.exit(0);
}
