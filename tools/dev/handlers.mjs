// Which handlers in effects.js match a sentence (use ~ for the card's name): node tools/dev/handlers.mjs "destroy target creature"
import * as T from '../../tests/lib.mjs';
T.fresh({ pod: 2 });
for (const l of process.argv.slice(2)) {
  console.log('#', l);
  for (const h of T.E.handlerSources(l.toLowerCase())) console.log('   ', h.src.slice(0, 200), h.first ? '(first)' : '');
}
process.exit(0);
