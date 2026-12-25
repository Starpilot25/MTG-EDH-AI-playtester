// Turns the test games of tests/games/rate-decks.mjs into public/js/ratings.js: a score for every deck, and the estimate for other lists.
//   node tools/dev/fit-strength.mjs results1.txt results2.txt [--write]
import fs from 'node:fs';
import * as T from '../../tests/lib.mjs';
const files = process.argv.slice(2).filter((a) => !a.startsWith('--')), write = process.argv.includes('--write');
if (!fs.existsSync(new URL('../../public/js/ratings.js', import.meta.url))) fs.writeFileSync(new URL('../../public/js/ratings.js', import.meta.url), 'export const RATINGS = {};\nexport const MODEL = { base: 50, scale: 20, traits: {} };\n');
const { traits } = await import('../../public/js/strength.js');
T.loadPool();
const { D } = T;
const games = files.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')).filter((l) => l && l[0] !== '#').map((l) => l.split('\t')).filter((g) => g[2] === '1' || g[2] === '2');
const ids = [...new Set(games.flatMap((g) => [g[0], g[1]]))], at = Object.fromEntries(ids.map((k, i) => [k, i]));
// Bradley-Terry with a pull to the middle: 20 games say something, not everything
function fit(gs, prior) {
  const r = ids.map(() => 0), mu = prior || ids.map(() => 0), pull = prior ? 1.6 : 1.1;
  for (let it = 0; it < 400; it++) {
    const g = r.map((x, i) => -(x - mu[i]) * pull), h = r.map(() => pull);
    for (const [a, b, w] of gs) { const i = at[a], j = at[b], p = 1 / (1 + Math.exp(r[j] - r[i])), y = w === '1' ? 1 : 0; g[i] += y - p; g[j] -= y - p; h[i] += p * (1 - p); h[j] += p * (1 - p); }
    r.forEach((_, i) => (r[i] += 0.7 * g[i] / h[i]));
  }
  return r;
}
const decks = ids.map((k) => { const [kind, key] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)], q = D.parseDecklist((kind === 'sample' ? D.SAMPLE_DECKS : D.PRECON_DECKS)[key].text); return { commanders: q.commanders.map((e) => T.id(e.name)), cards: q.main.flatMap((e) => Array(e.qty || 1).fill(e.name)).map((n) => T.id(n)) }; });
const F = decks.map(traits), names = Object.keys(F[0]);
const stat = Object.fromEntries(names.map((n) => { const v = F.map((f) => f[n]), m = v.reduce((a, b) => a + b, 0) / v.length; return [n, [m, Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1]]; }));
const X = F.map((f) => names.map((n) => (f[n] - stat[n][0]) / stat[n][1]));
// never a minus: a person gets more out of these than the AI in the test games does
const GOOD = new Set(['fastMana', 'tutors', 'counters', 'draw', 'ramp', 'removal']);
// ridge regression, straight on the games: the difference in traits predicts the winner
function regress(gs, lam) {
  const w = names.map(() => 0);
  for (let it = 0; it < 600; it++) {
    const g = w.map((x) => -lam * x), h = w.map(() => lam);
    for (const [a, b, y] of gs) { const xa = X[at[a]], xb = X[at[b]]; let s = 0; for (let k = 0; k < w.length; k++) s += w[k] * (xa[k] - xb[k]); const p = 1 / (1 + Math.exp(-s)), e = (y === '1' ? 1 : 0) - p; for (let k = 0; k < w.length; k++) { const d = xa[k] - xb[k]; g[k] += e * d; h[k] += p * (1 - p) * d * d; } }
    w.forEach((_, k) => { w[k] += 0.15 * g[k] / h[k]; if (GOOD.has(names[k]) && w[k] < 0) w[k] = 0; });
  }
  return w;
}
const dot = (w, x) => w.reduce((a, v, k) => a + v * x[k], 0);
// honest check: hide a fifth of the decks, learn from the rest, then predict the hidden decks' games
for (const lam of [10, 40, 120, 300]) {
  let ok = 0, n = 0, ll = 0;
  for (let f = 0; f < 5; f++) { const hid = (k) => at[k] % 5 === f, w = regress(games.filter((g) => !hid(g[0]) && !hid(g[1])), lam); for (const g of games.filter((x) => hid(x[0]) || hid(x[1]))) { const p = 1 / (1 + Math.exp(dot(w, X[at[g[1]]]) - dot(w, X[at[g[0]]]))), y = g[2] === '1'; n++; ok += (p > 0.5) === y ? 1 : 0; ll -= Math.log(y ? p : 1 - p); } }
  console.log(`estimate for unseen decks, pull ${lam}: right winner ${(100 * ok / n).toFixed(1)}% of ${n}, log loss ${(ll / n).toFixed(4)} (a coin flip: 0.6931)`);
}
const lam = Number((process.argv.find((a) => a.startsWith('--pull=')) || '--pull=40').slice(7)), w = regress(games, lam), guess = X.map((x) => dot(w, x));
{ // measured scores: learn from three quarters of the games, predict the rest
  let ok = 0, n = 0, ll = 0; for (let f = 0; f < 4; f++) { const r = fit(games.filter((_, i) => i % 4 !== f), guess); games.forEach((g, i) => { if (i % 4 !== f) return; const p = 1 / (1 + Math.exp(r[at[g[1]]] - r[at[g[0]]])); n++; ok += (p > 0.5) === (g[2] === '1') ? 1 : 0; ll -= Math.log(g[2] === '1' ? p : 1 - p); }); }
  console.log(`measured scores on games they haven't seen: right winner ${(100 * ok / n).toFixed(1)}%, log loss ${(ll / n).toFixed(4)}`); }
const r = fit(games, guess), sd = Math.sqrt(r.reduce((a, x) => a + x * x, 0) / r.length), mid = r.reduce((a, x) => a + x, 0) / r.length, per = 17 / sd; // 17 points per standard deviation: precons spread over about 10 to 90
const score = r.map((x) => Math.max(1, Math.min(99, 50 + (x - mid) * per)));
const order = ids.map((k, i) => [k, score[i]]).sort((a, b) => b[1] - a[1]);
const line = ([k, v]) => `${v.toFixed(0).padStart(3)} ${k}`;
console.log(`${games.length} games, ${ids.length} decks, one e-fold = ${per.toFixed(1)} points`);
console.log('strongest\n' + order.slice(0, 12).map(line).join('\n') + '\nweakest\n' + order.slice(-10).map(line).join('\n') + '\nbuilt-in\n' + order.filter(([k]) => /^sample/.test(k)).map(line).join('\n'));
console.log(names.map((n, k) => `${n} ${(w[k] * per).toFixed(1)}`).join(', '));
if (write) {
  fs.writeFileSync(new URL('../../public/js/ratings.js', import.meta.url), `// Made by tools/dev/fit-strength.mjs from ${games.length} test games. Don't edit by hand.\nexport const RATINGS = {\n${order.map(([k, v]) => `  '${k}': ${v.toFixed(0)},`).join('\n')}\n};\n// trait: [average, spread, points per spread]; scale: this many points make a deck e (2.7) times as likely to win\nexport const MODEL = {\n  base: ${(50 - mid * per).toFixed(1)}, scale: ${per.toFixed(1)},\n  traits: {\n${names.map((n, k) => `    ${n}: [${stat[n][0].toFixed(2)}, ${stat[n][1].toFixed(2)}, ${(w[k] * per).toFixed(2)}],`).join('\n')}\n  },\n};\n`);
  console.log('wrote public/js/ratings.js');
}
process.exit(0);
