// "Match my deck": how strong is a deck (0-100), and which AI decks make a close game?
// Built-in decks and precons have measured scores (ratings.js, made by tests/games/rate-decks.mjs and tools/dev/fit-strength.mjs).
// Any other list gets an estimate from the same games: which traits did the winning decks have? Your own results then correct it.
import { DB, SAMPLE_DECKS, PRECON_DECKS, parseDecklist } from './data.js';
import { RATINGS, MODEL } from './ratings.js';

const text = (d) => (d.faces || []).map((f) => f.oracle || '').join('\n');
const tl = (d) => (d.faces && d.faces[0] && d.faces[0].typeLine) || d.typeLine || '';
const isLandCard = (d) => /\bLand\b/.test(tl(d));
const makesMana = (o) => /\{T\}[^:\n]*: Add |Add one mana|Add \{/.test(o);

// What the estimate looks at. Every trait is a plain number per deck, so it can be explained.
export function traits(deck) {
  const all = [...deck.cards, ...deck.commanders].map((id) => DB[id]).filter(Boolean);
  const spells = all.filter((d) => !isLandCard(d)), n = Math.max(1, spells.length), scale = 99 / Math.max(40, all.length); // short lists count as if they were full
  const count = (f) => spells.filter(f).length * scale;
  const cmd = deck.commanders.map((id) => DB[id]).filter(Boolean);
  return {
    cost: spells.reduce((a, d) => a + (d.cmc || 0), 0) / n,
    cheap: count((d) => (d.cmc || 0) <= 2),
    lands: all.filter(isLandCard).length * scale,
    slowLands: all.filter((d) => isLandCard(d) && /enters tapped(?! unless)/.test(text(d))).length * scale,
    ramp: count((d) => (d.cmc || 0) <= 3 && (makesMana(text(d)) || /search your library for (?:a|up to two) basic land/i.test(text(d)))),
    fastMana: count((d) => (d.cmc || 0) <= 1 && makesMana(text(d))),
    draw: count((d) => /\bdraws? (?:a|two|three|four|X|that many|cards)/i.test(text(d))),
    engines: count((d) => /(?:^|\n)(?:Whenever|At the beginning)/.test(text(d)) && !/Instant|Sorcery/.test(tl(d))),
    removal: count((d) => /(?:destroy|exile) (?:up to one )?target|deals? \d+ damage to (?:any|target)|target creature gets -/i.test(text(d))),
    wipes: count((d) => /(?:destroy|exile) all|each creature gets -|damage to each creature/i.test(text(d))),
    counters: count((d) => /counter target (?:[a-z ]+ )?spell/i.test(text(d))),
    tutors: count((d) => /search your library for an? (?!basic|land|plains|island|swamp|mountain|forest)/i.test(text(d))),
    creatures: count((d) => /\bCreature\b/.test(tl(d))),
    tokens: count((d) => /create .*creature token/i.test(text(d))),
    boost: count((d) => /creatures you control (?:get \+|have )|other [A-Z]\w+ (?:creatures )?you control get \+/i.test(text(d))),
    evasion: count((d) => /\bCreature\b/.test(tl(d)) && /(?:^|\n|, )(?:flying|trample|menace)|can't be blocked/i.test(text(d))),
    haste: count((d) => /\bhaste\b/i.test(text(d))),
    commander: cmd.length ? Math.min(...cmd.map((d) => d.cmc || 0)) : 5,
  };
}
// The test games are nearly all precons, so they can't teach what a tuned deck looks like. These cards say it plainly.
const POWER = new Set(`Mana Crypt|Mana Vault|Grim Monolith|Chrome Mox|Mox Diamond|Mox Opal|Mox Amber|Lotus Petal|Lion's Eye Diamond|Jeweled Lotus|Ancient Tomb|Gaea's Cradle|Serra's Sanctum|Mishra's Workshop
Demonic Tutor|Vampiric Tutor|Imperial Seal|Mystical Tutor|Enlightened Tutor|Worldly Tutor|Survival of the Fittest|Natural Order|Gifts Ungiven|Intuition|Gamble|Crop Rotation
Rhystic Study|Mystic Remora|Smothering Tithe|Necropotence|Ad Nauseam|Bolas's Citadel|The One Ring|Consecrated Sphinx|Seedborn Muse|Jeska's Will|Dockside Extortionist|Esper Sentinel|Sylvan Library|Wheel of Fortune
Force of Will|Fierce Guardianship|Deflecting Swat|Mana Drain|Pact of Negation|Force of Negation|Cyclonic Rift|Teferi's Protection|Toxic Deluge|Deadly Rollick
Thassa's Oracle|Demonic Consultation|Tainted Pact|Underworld Breach|Food Chain|Isochron Scepter|Dramatic Reversal|Kiki-Jiki, Mirror Breaker|Splinter Twin|Mikaeus, the Unhallowed|Triskelion|Walking Ballista|Heliod, Sun-Crowned
Orcish Bowmasters|Opposition Agent|Drannith Magistrate|Grand Arbiter Augustin IV|Tergrid, God of Fright|Notion Thief|Narset, Parter of Veils|Winota, Joiner of Forces|Craterhoof Behemoth|Doubling Season|Time Warp|Expropriate`.split(/[|\n]/));
export const powerCards = (deck) => [...new Set([...deck.cards, ...deck.commanders])].map((id) => ((DB[id] || {}).name || '').split(' // ')[0]).filter((n) => POWER.has(n));
const tuning = (deck) => Math.min(45, powerCards(deck).length * 4); // about ten of them: a different league from a precon
const clamp = (x) => Math.round(Math.max(1, Math.min(99, x)));
// The strength of a loaded deck: { score, known, tuned }. known = measured in test games; tuned = moved by your own results.
// A saved copy of a precon remembers where it came from, but it may have been changed since: the score only counts for (nearly) the same list.
function sameList(deck, source) {
  const at = String(source || '').indexOf(':'), key = String(source || '').slice(at + 1), d = at > 0 && (/^sample/.test(source) ? SAMPLE_DECKS : PRECON_DECKS)[key];
  if (!d) return false;
  const q = parseDecklist(d.text), low = (n) => String(n).split(' // ')[0].toLowerCase(), was = new Set([...q.commanders, ...q.main].map((e) => low(e.name)));
  const now = [...new Set([...deck.cards, ...deck.commanders].map((id) => low((DB[id] || {}).name)))];
  return now.filter((n) => !was.has(n)).length <= 3;
}
// `you`: a person is playing it. The scores come from AI games, and the AI pilots combo decks badly, so a high-bracket deck doesn't count as weak in your hands.
export function strengthOf(deck, source, adj = 0, you = false) {
  const known = RATINGS[source] !== undefined && sameList(deck, source) ? RATINGS[source] : undefined;
  let s = known;
  if (known === undefined) {
    const t = traits(deck);
    s = MODEL.base;
    for (const [k, [mean, sd, w]] of Object.entries(MODEL.traits)) s += w * Math.max(-3.5, Math.min(3.5, (t[k] - mean) / sd));
    s += tuning(deck) * (you ? 1 : 0.5); // the AI gets less out of them
  }
  if (you && known !== undefined) s = Math.max(s, { 4: 72, 5: 88 }[(SAMPLE_DECKS[String(source || '').replace(/^sample:/, '')] || {}).bracket] || 0);
  return { score: clamp(s + adj), known: known !== undefined, tuned: Math.abs(adj) >= 1 };
}
// The chance a deck wins at this table, from the scores (points per factor e: MODEL.scale)
export function winChance(mine, others) {
  // at a bigger table the players even things out: 72 four-player test games fit best with 0.6 of the one-on-one difference
  const soft = others.length > 1 ? 0.6 : 1, e = (x) => Math.exp((soft * (x - mine)) / MODEL.scale);
  return 1 / (1 + others.reduce((a, x) => a + e(x), 0));
}
export const STEP = { easier: -14, even: 0, harder: 14 };
// n different decks around the wanted score: close first, with some luck so it isn't always the same table
export function pickOpponents(score, how, n, { not = [], rnd = Math.random } = {}) {
  const want = Math.max(6, Math.min(94, score + (STEP[how] || 0)));
  // (a bracket 4-5 deck the AI can't pilot is weak on paper, but it isn't an easy opponent anybody asked for)
  const odd = (k, v) => v < 50 && (SAMPLE_DECKS[k.replace(/^sample:/, '')] || {}).bracket >= 4;
  const pool = Object.entries(RATINGS).filter(([k, v]) => !not.includes(k) && !odd(k, v)).map(([k, v]) => ({ k, v, off: Math.abs(v - want) })).sort((a, b) => a.off - b.off);
  const near = pool.filter((x, i) => i < Math.max(n * 4, 12) || x.off <= 5), out = [];
  while (out.length < n && near.length) out.push(near.splice(Math.floor(rnd() * near.length), 1)[0].k);
  return out;
}
