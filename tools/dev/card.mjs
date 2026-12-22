// Print a card's text: node tools/dev/card.mjs "Mirage Mirror" "Sol Ring"
import * as T from '../../tests/lib.mjs';
T.loadPool();
for (const n of process.argv.slice(2)) {
  const c = T.pool.find((x) => x.name === n) || T.pool.find((x) => x.name.split(' // ')[0] === n);
  console.log(`# ${n}\n${c ? c.oracle_text || (c.card_faces || []).map((f) => f.oracle_text).join('\n//\n') : 'not in the test pool'}\n`);
}
process.exit(0);
