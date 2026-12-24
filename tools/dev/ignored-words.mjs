// Words in "target …" that the code doesn't read: on a big mixed board, taking a word (or a "with …", "that …" part) out of the phrase
// should change what can be targeted. When it doesn't, the word is probably ignored.
//   node --no-warnings tools/dev/ignored-words.mjs           (about a minute)
import * as T from '../../tests/lib.mjs';
T.loadPool();
console.error = () => {};
const { S, E, R, put } = T;
T.fresh({ pod: 3, active: 'ai' });
const G = S.G;
const NAMES = ['Hill Giant', 'Serra Angel', 'Elvish Mystic', 'Grizzly Bears', 'Goblin Guide', 'Universal Automaton', 'Ornithopter', 'Darksteel Myr', 'Colossal Dreadmaw', 'Wall of Omens', 'Vampire Nighthawk', 'Baneslayer Angel',
  'Emrakul, the Aeons Torn', 'Kozilek, Butcher of Truth', 'Dryad Arbor', 'Ajani\'s Pridemate', 'Snow-Covered Forest', 'Forest', 'Island', 'Swamp', 'Mountain', 'Plains', 'Command Tower', 'Maze of Ith', 'Wastes', 'Ancient Den',
  'Sol Ring', 'Mind Stone', 'Smuggler\'s Copter', 'Bonesplitter', 'Rancor', 'Pacifism', 'Jace Beleren', 'Karn Liberated', 'Omen of the Sea', 'Bident of Thassa', 'History of Benalia', 'Icehide Golem', 'Niv-Mizzet, Parun',
  'Delver of Secrets', 'Bloodghast', 'Reassembling Skeleton', 'Blighted Agent', 'Isamaru, Hound of Konda', 'Curse of Exhaustion', 'Oubliette', 'Blood Artist', 'Adeline, Resplendent Cathar',
  'Rhystic Study', 'Mox Ruby', 'Esper Sentinel', 'Goblin Token', 'Archangel Avacyn', 'Tarmogoyf', 'Phyrexian Obliterator', 'Storm Crow', 'Giant Spider', 'Wind Drake', 'Phantom Warrior', 'Sengir Vampire', 'Typhoid Rats', 'Boros Swiftblade', 'Thornweald Archer',
  'Halana and Alena, Partners', 'Darksteel Colossus', 'Blightsteel Colossus', 'Invasion of Zendikar', 'Clue Token', 'Dragon Hatchling', 'Shivan Dragon', 'Merfolk Looter', 'Kitchen Finks', 'Human Soldier Token'];
let k = 0;
for (const pid of S.seats()) for (const n of NAMES) for (const st of [['', 'tapped', 'attacking', 'blocking', 'token', 'p1', 'dmg', 'old'][(k * 5 + (k >> 3)) % 8], '']) {
  k++; if (!st && pid === 'ai3') continue;
  let c; try { c = put(n, pid); } catch { break; }
  c.enteredTurn = st === 'old' ? 0 : G.s.turn - (k % 2); c.sick = false;
  if (st === 'tapped') c.tapped = true;
  if (st === 'attacking' && R.isCreature(c)) c.attacking = true;
  if (st === 'blocking' && R.isCreature(c)) c.blocking = true;
  if (st === 'token') c.token = true;
  if (st === 'p1') c.counters['+1/+1'] = 1 + (k % 3);
  if (st === 'dmg') { c.damage = 1; c.damagedTurn = G.s.turn; }
}
for (const pid of S.seats()) { const cs = S.cardsIn(pid, 'battlefield'), host = cs.filter((c) => R.isCreature(c)), eq = cs.filter((c) => S.cardName(c) === 'Bonesplitter'), au = cs.filter((c) => S.cardName(c) === 'Rancor'); eq.slice(0, 3).forEach((c, i) => E.attachTo(c, host[i * 5 + 2])); au.slice(0, 3).forEach((c, i) => E.attachTo(c, host[i * 7 + 3])); cs.filter((c) => R.isCreature(c)).slice(4, 6).forEach((c) => { c.isCommander = true; }); }
G.s.bfv = (G.s.bfv || 0) + 1;
const T0 = Date.now(); process.stderr.write(`${S.seats().map((p) => S.cardsIn(p, 'battlefield').length)}\n`);
const src = put('Hill Giant', 'ai');
const phrases = new Map();
const STOP = / (?:gets?|gains?|becomes?|deals?|fights?|until|and (?!(?:\w+ )*you control)|to |on |into |unless|phases|is |are |loses?|has |have |can't|blocks?|attacks?|to$)|[.,:;"]|$/;
for (const q of T.pool) for (const f of q.card_faces || [q]) for (const m of (f.oracle_text || '').replace(/\([^)]*\)/g, '').matchAll(/target (?!player|opponent|spell|instant|sorcery|activated|triggered|noncreature spell|creature spell)([a-z][^\n]*)/gi)) {
  if (/ card|graveyard|spell/.test(m[1].split(/[.,]/)[0])) continue;
  let p = m[1]; const e = p.search(STOP); p = p.slice(0, e).trim().toLowerCase().split(q.name.toLowerCase()).join('~');
  if (!p || p.split(' ').length > 16) continue;
  const key = p; if (!phrases.has(key)) phrases.set(key, []); phrases.get(key).push(f.name || q.name);
}
const memo = new Map();
const set = (p) => { if (!memo.has(p)) memo.set(p, S.withReadCache(() => set0(p))); return memo.get(p); };
const set0 = (p) => { try { return E.legalTargets('target ' + p, 'ai', src).map((c) => c.iid).sort().join(); } catch (e) { return 'ERR ' + e.message; } };
const FREE = new Set(['a', 'an', 'the', 'of', 'or', 'and', 'you', 'control', 'controls', 'don\'t', 'that', 'player', 'opponent', 'it', 'its', 'other', 'another', 'each', 'with', 'than', 'defending', 'permanent', 'target', 'by', 'to']);
const out = [];
let done = 0;
for (const [p, cards] of phrases) {
  if (++done % 200 === 0) process.stderr.write(`${done}/${phrases.size} ${Date.now() - T0}ms\n`);
  const full = set(p), ws = p.split(' '), bad = [];
  if (full.startsWith('ERR')) { out.push([cards.length, p, full, cards[0]]); continue; }
  if (ws.length < 2) continue;
  const clause = p.match(/^(.*?)( (?:with|without|that|named|of|from|which|who|if|among|other than|attached|blocking|blocked|dealt|enchanted by|attacking) .*)$/);
  if (clause && set(clause[1]) === full) bad.push(clause[2].trim());
  else ws.forEach((w, i) => { if (FREE.has(w) || (i === ws.length - 1)) return; const q = ws.filter((_, j) => j !== i).join(' '); if (/^[a-z-]+$/.test(w) && set(q) === full) bad.push(w); });
  if (!full) bad.push('(nothing at all)');
  if (bad.length) out.push([cards.length, p, bad.join(' / '), cards.slice(0, 3).join('; ')]);
}
out.sort((a, b) => b[0] - a[0]);
for (const o of out) console.log(o.join(' | '));
console.log(`${phrases.size} phrases, ${out.length} to look at`);
process.exit(0);
