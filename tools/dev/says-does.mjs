// Does each card do what it says? Plays cards on a full table, reads the plain sentences in their text ("draw three
// cards", "destroy all creatures", "create two … tokens") and lists the ones the board didn't bear out.
//   node --no-warnings tools/dev/says-does.mjs 0/2            every card, first half (run 1/2 beside it)
//   node --no-warnings tools/dev/says-does.mjs "Card Name" …  just these, with what changed
// A listed card is a suspect, not a verdict: the AI may have had no use for the effect, or the table lacked a target.
import * as T from '../../tests/lib.mjs';
T.loadPool();
console.error = () => {};
const { S, E, R } = T;
const args = process.argv.slice(2), part = /^(\d+)\/(\d+)$/.exec(args[0] || '');
const list = part ? T.pool.filter((c, i) => i % +part[2] === +part[1]) : T.pool.filter((c) => args.includes(c.name) || args.includes(c.name.split(' // ')[0]));
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const num = (w) => (w in NUM ? NUM[w] : /^\d+$/.test(w) ? +w : null);

// a table with something of everything: every creature type (changelings), counters, a token, Equipment, an Aura
const rich = () => {
  const [a, b] = [T.card(T.put('Universal Automaton', 'ai')), T.card(T.put('Universal Automaton', 'ai'))];
  a.counters = { '+1/+1': 1 };
  b.token = true;
  T.put('Universal Automaton', 'p');
  for (const p of ['ai', 'p']) { T.put('Universal Automaton', p, 'graveyard'); T.put('Lava Spike', p, 'graveyard'); }
  E.attachTo(T.card(T.put('Short Sword', 'ai')), a);
  for (const c of S.cardsIn('ai', 'battlefield')) c.sick = false;
};
// every creature attacks (for "whenever … attacks" and combat damage), or one attacker blocked by two
const attack = (event, c) => {
  const foe = S.cardsIn('p', 'battlefield').filter(R.isCreature);
  let by = 'ai', att = S.cardsIn('ai', 'battlefield').filter(R.isCreature), blocks = {};
  if (/^p:/.test(event) && /attack/.test(event) && !/Alone/.test(event)) att = att.filter((x) => x.iid !== c.iid);
  if (/^blocks/.test(event)) { by = 'p'; att = foe; blocks = { [foe[0].iid]: [c.iid] }; } else if (/block/i.test(event)) blocks = { [c.iid]: foe.slice(0, 2).map((x) => x.iid) };
  for (const x of att) { x.attacking = true; x.tapped = true; }
  for (const x of Object.values(blocks).flat()) T.card(x).blocking = true;
  S.G.s.combat = { by, attackers: att.map((x) => x.iid), blocks, targets: Object.fromEntries(att.map((x) => [x.iid, by === 'ai' ? 'p' : 'ai'])), stage: 'attack' };
  S.G.s.step = 'combat';
};
const setup = () => {
  T.fresh({ active: 'ai', library: 0 });
  for (const p of ['ai', 'p']) for (let i = 0; i < 5; i++) for (const x of ['Forest', 'Plains', 'Hill Giant', 'Shock', 'Mind Stone', 'Divination', 'Pacifism']) T.put(x, p, 'library');
  for (const x of ['Elvish Mystic', 'Serra Angel', 'Mind Stone', 'Goblin Guide', 'Glorious Anthem', 'Craw Wurm']) for (const p of ['p', 'ai']) T.put(x, p);
  for (const x of ['Forest', 'Island', 'Swamp', 'Mountain', 'Plains']) for (let i = 0; i < 4; i++) { T.put(x, 'ai'); if (!i) T.put(x, 'p'); }
  for (const x of ['Shock', 'Forest', 'Hill Giant', 'Mind Stone']) for (const p of ['p', 'ai']) { T.put(x, p, 'hand'); T.put(x, p, 'graveyard'); }
  for (const c of S.cardsIn('ai', 'battlefield')) c.sick = false;
  S.G.s.step = 'main1';
};
const snap = () => {
  const o = { on: {} };
  for (const p of ['ai', 'p']) {
    o[p] = { life: S.G.s.players[p].life, pc: JSON.stringify([S.G.s.players[p].counters || {}, S.G.s.players[p].poison, S.G.s.players[p].energy, S.G.s.players[p].experience, S.G.s.players[p].rad]), mana: JSON.stringify(S.G.s.players[p].mana || S.G.s.players[p].pool || {}) };
    for (const z of ['hand', 'library', 'graveyard', 'exile']) o[p][z] = [...S.G.s.players[p].zones[z]];
    for (const c of S.cardsIn(p, 'battlefield')) {
      const cr = R.isCreature(c);
      o.on[c.iid] = { p, n: S.cardName(c), cr, tl: R.typeLine(c), pw: cr ? R.power(c) : null, t: cr ? R.toughness(c) : null, tap: !!c.tapped, dmg: c.damage || 0, ct: Object.values(c.counters || {}).reduce((a, v) => a + (v || 0), 0), kw: [...(c.grants || []), ...(c.eotGrants || []), ...((c.eot || {}).grants || [])].length + JSON.stringify(c.layerFx || []).length + JSON.stringify(c.eot || c.pump || {}).length + (c.eotText || c.extraText || '').length, tok: !!c.token };
    }
  }
  return o;
};
const change = (a, b) => {
  const d = { ai: {}, p: {} };
  for (const p of ['ai', 'p']) {
    d[p].life = b[p].life - a[p].life;
    for (const z of ['hand', 'library', 'graveyard', 'exile']) { d[p][z] = b[p][z].length - a[p][z].length; d[p][z + 'In'] = b[p][z].filter((i) => !a[p][z].includes(i)).length; d[p][z + 'Out'] = a[p][z].filter((i) => !b[p][z].includes(i)).length; }
    d[p].pc = a[p].pc !== b[p].pc;
    d[p].mana = a[p].mana !== b[p].mana;
  }
  const A = a.on, B = b.on;
  d.added = Object.keys(B).filter((i) => !A[i]);
  d.gone = Object.keys(A).filter((i) => !B[i]);
  const both = Object.keys(B).filter((i) => A[i]);
  d.tokens = d.added.filter((i) => B[i].tok).length;
  d.stats = both.filter((i) => A[i].pw !== B[i].pw || A[i].t !== B[i].t).length;
  d.counters = both.reduce((n, i) => n + Math.abs(B[i].ct - A[i].ct), 0) + d.added.reduce((n, i) => n + B[i].ct, 0);
  d.tap = both.filter((i) => !A[i].tap && B[i].tap).length;
  d.untap = both.filter((i) => A[i].tap && !B[i].tap).length;
  d.control = both.filter((i) => A[i].p !== B[i].p).length;
  d.dmg = both.reduce((n, i) => n + Math.max(0, B[i].dmg - A[i].dmg), 0);
  d.kw = both.filter((i) => A[i].kw !== B[i].kw || A[i].tl !== B[i].tl).length;
  d.text = `ai ${JSON.stringify(Object.fromEntries(Object.entries(d.ai).filter(([k, v]) => v && !/In|Out/.test(k))))} p ${JSON.stringify(Object.fromEntries(Object.entries(d.p).filter(([k, v]) => v && !/In|Out/.test(k))))} +[${d.added.map((i) => B[i].n)}] -[${d.gone.map((i) => A[i].p + ':' + A[i].n)}] stats${d.stats} ct${d.counters} tap${d.tap} untap${d.untap} ctl${d.control} dmg${d.dmg} kw${d.kw}`;
  return d;
};
// each rule: a sentence it can read, and what has to be true afterwards
const N = '(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';
const RULES = [
  [new RegExp(`^(?:you )?draw ${N} cards?$`), (m, d) => d.ai.libraryOut >= num(m[1])],
  [new RegExp(`^each player draws ${N} cards?$`), (m, d) => d.ai.libraryOut >= num(m[1]) && d.p.libraryOut >= num(m[1])],
  [new RegExp(`^(?:target player|target opponent|each opponent) draws ${N} cards?$`), (m, d) => d.ai.libraryOut + d.p.libraryOut >= num(m[1])],
  [/^you gain (\d+) life$/, (m, d) => d.ai.life !== 0 || d.p.life !== 0],
  [/^(?:each opponent|target opponent|that player|target player) loses (\d+) life(?: and you gain (\d+) life)?$/, (m, d) => d.p.life <= -m[1] && (!m[2] || d.ai.life > 0)],
  [/^each player loses (\d+) life$/, (m, d) => d.p.life <= -m[1] && d.ai.life <= -m[1]],
  [new RegExp(`^(?:each opponent|target opponent|that player|target player) discards ${N} cards?$`), (m, d) => d.p.handOut >= Math.min(4, num(m[1]))],
  [new RegExp(`^each player discards ${N} cards?$`), (m, d) => d.p.handOut >= Math.min(4, num(m[1])) && d.ai.handOut >= Math.min(3, num(m[1]))],
  [new RegExp(`^(?:you )?(?:mill|mills) ${N} cards?$`), (m, d) => d.ai.libraryOut >= num(m[1])],
  [new RegExp(`^(?:each opponent|target opponent|that player|target player) mills ${N} cards?$`), (m, d) => d.p.libraryOut + d.ai.libraryOut >= num(m[1])],
  [new RegExp(`^(?:you )?create ${N} (?!.*\\bfor each\\b).*\\btokens?\\b.*$`), (m, d) => d.added.length >= num(m[1])],
  [/^create x .*\btokens?\b.*$/, (m, d) => d.added.length >= 1],
  [/^(?:each opponent|that player|target player|target opponent|each player) creates? .*\btokens?\b.*$/, (m, d) => d.added.length >= 1],
  [/^destroy (?:all|each) (?!.*\b(?:attack|block|dealt|tapped|token|black|red|green|white|blue|colou?r|without|with )).*$/, (m, d) => d.gone.length >= 1],
  [/^destroy (?:another )?target (?!.*\b(?:attack|block|dealt|tapped|token|nonbasic|vehicle|equipment|planeswalker$|battle$|aura|with |that |wall|colou?r)).*$/, (m, d) => d.gone.length >= 1],
  [/^exile (?:all|each) (?!.*\b(?:attack|block|dealt|tapped|token|graveyards?|hand|library|cards?|with )).*$/, (m, d) => d.gone.length >= 1],
  [/^exile (?:another )?target (?!.*\b(?:attack|block|dealt|tapped|token|nonbasic|vehicle|equipment|spell|aura|with |that |card|you control)).*$/, (m, d) => d.gone.length >= 1 || d.ai.exileIn + d.p.exileIn > 0],
  [/^exile target (?:player's graveyard|card from a graveyard|creature card from a graveyard|artifact card from a graveyard)$/, (m, d) => d.ai.exileIn + d.p.exileIn > 0],
  [/^return (?:another )?target (?!.*\b(?:attack|block|dealt|tapped|token|spell|you control|with |that |aura|equipment)).* to (?:its|their) owner's hand$/, (m, d) => d.gone.length >= 1],
  [/^return (?:all|each) (?!.*\b(?:attack|block|dealt|tapped|token|with )).* to (?:its|their) owners?'s? hands?$/, (m, d) => d.gone.length >= 1],
  [/^return (?:target|a|an) (?:creature |artifact |land |permanent |instant or sorcery |instant |sorcery )?card from your graveyard to (your hand|the battlefield).*$/, (m, d) => d.ai.graveyardOut >= 1],
  [/^~ deals (\d+) damage to (?:any target|target (?:creature|player|opponent|creature or planeswalker|player or planeswalker))$/, (m, d) => d.p.life + d.ai.life <= -m[1] || d.dmg >= m[1] || d.gone.length > 0],
  [/^~ deals (\d+) damage to each creature$/, (m, d) => d.gone.length >= 2 || d.dmg > 0],
  [/^~ deals (\d+) damage to each (?:creature and each player|opponent|player).*$/, (m, d) => d.p.life <= -m[1]],
  [/^(?:you )?search your library for (?:a|an|up to (?:one|two|three)) (?:basic land|land|creature|artifact|card|forest|instant or sorcery|instant|enchantment|green creature)( cards?)?\b(?!.*(?:mana value|named)).*$/, (m, d, x) => d.ai.libraryOut >= 1 || /reveal it$/.test(x)],
  [/^(?:~|this creature) gets \+\d+\/\+\d+ until end of turn$/, (m, d) => d.stats >= 1],
  [/^(?:creatures you control|target creature|target creature you control|another target creature you control|each creature you control|other creatures you control) gets? [+-]\d+\/[+-]\d+(?: and gains? .*)? until end of turn$/, (m, d) => d.stats >= 1 || d.gone.length > 0],
  [/^(?:creatures you control|other creatures you control|all creatures|~|target creature you control|target creature) gains? (?!control)[a-z ,]+ until end of turn$/, (m, d) => d.kw >= 1],
  [/^all creatures get -\d+\/-\d+ until end of turn$/, (m, d) => d.stats + d.gone.length >= 3],
  [new RegExp(`^put ${N} \\S+ counters? on (?:~|target creature|target creature you control|another target creature you control|this creature|this artifact|this enchantment|target permanent)$`), (m, d) => d.counters >= num(m[1]) || d.gone.length > 0],
  [new RegExp(`^put ${N} \\S+ counters? on each (?:other )?creature you control$`), (m, d) => d.counters >= 3 * num(m[1])],
  [new RegExp(`^put ${N} \\S+ counters? on each of (?:up to )?(two|three) (?:other )?target creatures$`), (m, d) => d.counters >= 2 * num(m[1]) || d.gone.length > 1],
  [/^(?:tap|untap) (all|each) (?!.*\b(?:attack|block|token|with )).*$/, (m, d, s) => (/^tap/.test(s) ? d.tap >= 1 : true)],
  [/^tap (?:another )?target (?:creature|permanent|nonland permanent|creature an opponent controls|creature you don't control|artifact|artifact or creature)$/, (m, d) => d.tap >= 1],
  [/^gain control of target (?!.*\b(?:attack|block|tapped|token|spell|with |that )).*$/, (m, d) => d.control >= 1],
  [/^(?:each opponent|target opponent|that player|target player) sacrifices (?:a|an|one|two) (?:nontoken )?(?:creature|permanent|artifact|enchantment|land|creature or planeswalker|nonland permanent)s?(?: of their choice)?$/, (m, d) => d.gone.length >= 1],
  [/^each player sacrifices .*$/, (m, d) => d.gone.length >= 2],
  [/^each opponent sacrifices .*$/, (m, d) => d.gone.length >= 1],
  [/^you get (?:an? |two |three )?(?:\{e\}|experience|energy).*$/, (m, d) => d.ai.pc],
  [/^(?:each opponent|target opponent|that player|target player) gets? (?:a|an|one|two|three) (?:poison|rad) counters?$/, (m, d) => d.p.pc || d.ai.pc],
  [/^exile the top (?:card|two cards|three cards|four cards|five cards|\w+ cards) of (?:your|each player's|target opponent's|that player's|their) library.*$/, (m, d) => d.ai.libraryOut + d.p.libraryOut >= 1],
  [/^look at the top (?:\w+) cards of your library, then put .* into your hand.*$/, (m, d) => d.ai.handIn >= 1],
  [/^put (?:one|two|three) of (?:them|those cards) into your hand.*$/, (m, d) => d.ai.handIn >= 1],
  [/^sacrifice (?:a|an|another|two|three) (?:creature|artifact|land|permanent|enchantment|forest)s?$/, (m, d) => d.gone.length >= 1],
  [/^discard (?:a|two|three) cards?$/, (m, d) => d.ai.handOut >= 1],
  [/^discard your hand$/, (m, d) => d.ai.handOut >= 3],
  [/^exchange control of .*$/, (m, d) => d.control >= 1],
  [/^take an extra turn after this one$/, (m, d, s, g) => JSON.stringify(g).includes('xtra')],
  [/^(?:it|~) fights .*$/, (m, d) => d.dmg > 0 || d.gone.length > 0],
  [/^target creature you control fights .*$/, (m, d) => d.dmg > 0 || d.gone.length > 0],
  [/^destroy (?:it|that creature|that permanent|that artifact)$/, (m, d) => d.gone.length >= 1],
  // looser readings of the same verbs ("it deals", "x", two things in one sentence): something of that kind has to happen
  [/^(?:it|~|he|she) deals (?:\d+|x) damage to (?:any target|target (?:creature|player|opponent|creature or planeswalker|player or planeswalker|creature an opponent controls|creature you don't control)|each opponent|each creature|each player|that player|you)(?:$|, where| and (?:you|each|to))/, (m, d) => d.p.life !== 0 || d.ai.life !== 0 || d.dmg > 0 || d.gone.length > 0],
  [/^you gain (?:\d+|x) life (?:and|for each|, where)/, (m, d) => d.ai.life > 0],
  [/^you gain life equal to /, (m, d) => d.ai.life > 0],
  [/^you gain \d+ life and draw a card$/, (m, d) => d.ai.life > 0 && d.ai.libraryOut >= 1],
  [/^you draw a card and (?:you )?lose 1 life$/, (m, d) => d.ai.life < 0 && d.ai.libraryOut >= 1],
  [/^you lose (\d+) life$/, (m, d) => d.ai.life <= -m[1] || d.ai.life > 0],
  [/^draw (?:x cards|cards equal to|a card for each) /, (m, d) => d.ai.libraryOut >= 1],
  [/^investigate$/, (m, d) => d.added.length >= 1 || d.gone.length > 0],
  [/^sacrifice (?:~|it)$/, (m, d) => d.gone.length >= 1 || d.added.length > 0],
  [/^exile ~$/, (m, d) => d.ai.exileIn >= 1 || d.gone.length > 0],
  [/^return ~ to its owner's hand$/, (m, d) => d.ai.handIn >= 1],
  [/^untap ~$/, () => true],
  [/^put (?:a|an|one|two|three|x) [+-]\d\/[+-]\d counters? on (?:it|each|that creature|target)/, (m, d) => d.counters >= 1 || d.gone.length > 0],
  [/^it gets \+[1-9x]\/\+\d+ until end of turn/, (m, d) => d.stats >= 1],
  [/^(?:target creature|target creature an opponent controls|~|it) gets [+-](?:\d+|x)\/[+-](?:\d+|x) until end of turn(?:, where|$)/, (m, d) => d.stats >= 1 || d.gone.length > 0],
  [/^it gains [a-z ]+ until end of turn$/, (m, d) => d.kw >= 1],
  [/^tap (?:up to \w+ )?target creatures?/, (m, d) => d.tap >= 1],
  [/^return (?:up to one )?target (?:creature |permanent )?cards? (?:with mana value \d or less )?from your graveyard to /, (m, d) => d.ai.graveyardOut >= 1],
  [/^search your library for (?:a|up to two|up to three) basic (?:plains|forest|island|swamp|mountain|land)? ?cards?/, (m, d) => d.ai.libraryOut >= 1],
  [/^reveal the top card of your library and put (?:it|that card) into your hand/, (m, d) => d.ai.handIn >= 1],
  [/^look at the top (?:two|three|four|five|six|seven) cards of your library$/, () => true],
  [/^~ deals (?:\d+|x) damage divided as you choose/, (m, d) => d.p.life < 0 || d.dmg > 0 || d.gone.length > 0],
  [/^target creature you control deals damage equal to its power to /, (m, d) => d.p.life < 0 || d.dmg > 0 || d.gone.length > 0],
  [/^it deals damage equal to (?:its|~'s) power to /, (m, d) => d.p.life + d.ai.life < 0 || d.dmg > 0 || d.gone.length > 0],
  [/^return it to the battlefield under /, (m, d) => true],
  [/^each (?:other )?player (?:draws|discards|mills|sacrifices|creates|gains|loses) /, (m, d) => d.p.life || d.p.libraryOut || d.p.handOut || d.gone.length || d.added.length],
];
const sentences = (text, name) => String(text || '').replace(/\([^)]*\)/g, '').replace(/"[^"]*"/g, '"…"').split(name).join('~').split(name.split(',')[0]).join('~').replace(/\bthis (?:creature|spell|artifact|enchantment|land|permanent|vehicle|token)\b/gi, '~').toLowerCase().split(/(?<=\.)\s+|\n|, then |(?<=\.") /).map((s) => s.trim().replace(/^then /, '').replace(/\.$/, '')).filter(Boolean);
// what follows an "if"/"may"/"choose one" depends on choices, so only the sentences that always happen are read
const plain = (text, name) => { const out = []; for (const s of sentences(text, name)) { if (/^(?:choose|if|otherwise|when|whenever|at the|unless|for each|repeat|•|[ivx]+ —)|\b(?:unless|may|instead|if|only)\b/.test(s)) { if (/^(?:choose|•|if you do|when you do)|\binstead\b/.test(s)) break; continue; } out.push(s); } return out; };
// ---- text that is always on: keywords, sizes, bonuses
const KW = ['flying', 'first strike', 'double strike', 'deathtouch', 'haste', 'hexproof', 'indestructible', 'lifelink', 'menace', 'reach', 'trample', 'vigilance', 'defender', 'shroud', 'flash', 'prowess', 'fear', 'intimidate', 'infect', 'wither', 'shadow', 'horsemanship', 'changeling'];
const kwIn = (t) => KW.filter((k) => new RegExp('(?:^|[ ,])' + k + '(?:$|[ ,.])').test(t));
const statics = async (q, name, tl, oracle) => {
  const out = [], bad = (what, got) => out.push(`${name} | always | ${what} | ${got}`);
  const lines = oracle.replace(/\([^)]*\)/g, '').split('\n').map((l) => l.trim().split(name).join('~').split(name.split(',')[0]).join('~').replace(/\bthis (?:creature|artifact|enchantment|land|permanent|vehicle|equipment)\b/gi, '~').replace(/^[A-Z][\w' -]+ — /, '')).filter(Boolean);
  setup();
  const c = T.card(T.put(name, 'ai'));
  S.eventQueue.length = 0;
  for (const raw of lines) {
    const l = raw.toLowerCase().replace(/\.$/, '');
    let m;
    if (/"/.test(l) || /\bif\b|unless/.test(l)) continue;
    if (R.isCreature(c) && l.split(/, /).every((x) => KW.includes(x))) for (const k of l.split(', ')) if (!R.hasKw(c, k)) bad(`has ${k}`, 'no');
    if ((m = l.match(/^(equipped|enchanted) creature (?:gets ([+-]\d+)\/([+-]\d+))?(?: and )?(?:has ([a-z ,]+?))?(?:, and (?:is|can't) .*)?$/)) && (m[2] || m[4])) {
      const who = m[2] && /^-/.test(m[2] + m[3]) ? 'p' : 'ai';
      setup();
      const g = T.card(T.put('Hill Giant', who)), e = T.card(T.put(name, 'ai'));
      E.attachTo(e, g);
      if (T.S.stateBased) T.S.stateBased();
      if (e.attachedTo !== g.iid) { bad(l, 'did not attach'); continue; }
      const alive = g.zone === 'battlefield';
      // Glorious Anthem on the table gives +1/+1
      if (m[2] && alive && (R.power(g) !== 4 + +m[2] || R.toughness(g) !== 4 + +m[3])) bad(l, `${R.power(g)}/${R.toughness(g)} instead of ${4 + +m[2]}/${4 + +m[3]}`);
      if (m[4] && alive) for (const k of kwIn(m[4])) if (!R.hasKw(g, k)) bad(l, `no ${k}`);
    } else if ((m = l.match(/^(other )?(creatures you control|all creatures|creature tokens you control|creatures your opponents control|legendary creatures you control|artifact creatures you control|each other creature you control|white creatures you control|red creatures you control|green creatures you control) (?:get ([+-]\d+)\/([+-]\d+))?(?: and )?(?:have ([a-z ,]+?))?$/)) && (m[3] || m[5])) {
      const side = /opponents/.test(m[2]) ? 'p' : 'ai', pick = /white/.test(m[2]) ? 'Serra Angel' : /red/.test(m[2]) ? 'Hill Giant' : /green/.test(m[2]) ? 'Craw Wurm' : /legendary/.test(m[2]) ? 'Isamaru, Hound of Konda' : /artifact/.test(m[2]) ? 'Ornithopter' : 'Craw Wurm';
      const build = (withIt) => { setup(); const g = T.card(T.put(pick, side)); if (/token/.test(m[2])) g.token = true; if (withIt) T.put(name, 'ai'); S.eventQueue.length = 0; return [R.power(g), R.toughness(g), kwIn(m[5] || '').map((k) => R.hasKw(g, k))]; };
      const a = build(false), b = build(true);
      if (m[3] && (b[0] - a[0] !== +m[3] || b[1] - a[1] !== +m[4])) bad(l, `${b[0] - a[0]}/${b[1] - a[1]}`);
      if (m[5]) kwIn(m[5]).forEach((k, i) => { if (!b[2][i]) bad(l, `no ${k}`); });
    } else if ((m = l.match(/^(other )?(?:nontoken )?([a-z]+)(?: creatures)? you control (?:get ([+-]\d+)\/([+-]\d+))?(?: and )?(?:have ([a-z ,]+?))?$/)) && (m[3] || kwIn(m[5] || '').length) && !/^(?:creatures|artifacts|lands|permanents|enchantments|tokens|planeswalkers|spells|legendary|equipped|enchanted|attacking|tapped|untapped|modified|multicolored|colorless|artifact|white|blue|black|red|green|nonland|historic|commander|commanders|vehicles|equipment|auras|treasures|foods|clues|snow|noncreature|forests|islands|swamps|mountains|plains|gates)$/.test(m[2])) {
      // a lord: a changeling is every type
      const build = (withIt) => { setup(); const g = T.card(T.put('Universal Automaton', 'ai')); if (withIt) T.put(name, 'ai'); S.eventQueue.length = 0; return [R.power(g), R.toughness(g), kwIn(m[5] || '').map((k) => R.hasKw(g, k))]; };
      const a = build(false), b = build(true);
      if (m[3] && (b[0] - a[0] !== +m[3] || b[1] - a[1] !== +m[4])) bad(l, `${b[0] - a[0]}/${b[1] - a[1]}`);
      if (m[5]) kwIn(m[5]).forEach((k, i) => { if (!b[2][i]) bad(l, `no ${k}`); });
    } else if ((m = l.match(/^(equipped|enchanted) creature gets ([+-]\d+)\/([+-]\d+) for each ([^,.]+?)(?: and has [a-z ,]+)?$/))) {
      setup();
      const g = T.card(T.put('Hill Giant', 'ai')), e = T.card(T.put(name, 'ai'));
      E.attachTo(e, g);
      if (e.attachedTo === g.iid && g.zone === 'battlefield' && R.power(g) === 4 && R.toughness(g) === 4) bad(l, 'no bonus');
    } else if ((m = l.match(/^~'s power(?: and toughness are each| is) equal to (.+)$/))) {
      setup();
      const g = T.card(T.put(name, 'ai'));
      S.eventQueue.length = 0;
      if (g.zone === 'battlefield' && R.power(g) - 1 <= 0) bad(l, `power ${R.power(g) - 1}`);
    } else if ((m = l.match(/^~ gets ([+-]\d+)\/([+-]\d+) for each (.+)$/))) {
      const base = [parseInt(q.power, 10) || 0, parseInt(q.toughness, 10) || 0];
      setup();
      const g = T.card(T.put(name, 'ai'));
      S.eventQueue.length = 0;
      if (R.power(g) - 1 === base[0] && R.toughness(g) - 1 === base[1]) bad(l, 'no bonus');
    } else if ((m = l.match(/^~ enters with (a|an|one|two|three|four|five|six|seven|eight|nine|ten|x) ([+-]\d\/[+-]\d|[a-z]+) counters? on it$/)) || l === '~ enters tapped') {
      setup();
      const h = T.card(T.put(name, 'ai', 'hand'));
      if (/Land/.test(tl)) { S.toBattlefield(h.iid, 'ai'); } else { const op = T.C.castOptions('ai', h)[0]; if (!op) continue; await T.withTimeout(T.C.castSpell('ai', h.iid, op, T.env('ai')), 4000); }
      const g = T.card(h.iid);
      if (g.zone !== 'battlefield') { if (!/enters|dies/.test(lines.filter((x) => x !== raw).join(' '))) bad(l, `went to ${g.zone}`); continue; }
      if (!m) { if (!g.tapped) bad(l, 'untapped'); } else if (((g.counters || {})[m[2]] || 0) < (m[1] === 'x' ? 1 : num(m[1]))) bad(l, JSON.stringify(g.counters || {}));
    }
  }
  return out;
};
const flags = [];
const judge = (card, label, text, d, show) => {
  for (const s of plain(text, card.name)) for (const [re, ok] of RULES) {
    const m = s.match(re);
    if (!m) continue;
    if (!ok(m, d, s, S.G.s)) flags.push(`${card.name} | ${label} | ${s} | ${d.text}`);
    break;
  }
  if (show) console.log(`  ${label}: ${d.text}`);
};
let done = 0;
for (const q of list) {
  if (/Token|Emblem|Scheme|Plane\b|Phenomenon|Conspiracy|Vanguard/.test(q.type_line || '')) continue;
  const name = q.name, tl = (q.type_line || '').split(' // ')[0], oracle = q.oracle_text || ((q.card_faces || [])[0] || {}).oracle_text || '';
  if (!oracle) continue;
  if (!part) console.log(`## ${name}`);
  try {
    if (/Instant|Sorcery/.test(tl)) {
      setup();
      rich();
      const a = snap(), h = T.card(T.put(name, 'ai', 'hand')), op = T.C.castOptions('ai', h)[0];
      if (op) {
        await T.withTimeout(T.C.castSpell('ai', h.iid, op, T.env('ai')), 4000);
        await T.settle();
        judge(q, 'cast', oracle.split('\n').filter((l) => !/^(?:[A-Z][a-z]+ ?(?:\{|—)|As an additional|This spell|Flashback|Cycling|Kicker)/.test(l)).join('\n'), change(a, snap()), !part);
      }
      continue;
    }
    flags.push(...(await statics(q, name, tl, oracle)));
    setup();
    const c0 = T.card(T.put(name, 'ai')), nT = T.TR.triggersOf(c0).length, nA = E.activatedAbilities(c0).filter((x) => x.kind !== 'mana').length;
    const seen = new Set();
    for (let i = 0; i < Math.min(nT, 6); i++) {
      setup();
      rich();
      const c = T.card(T.put(name, 'ai')), t = T.TR.triggersOf(c)[i];
      if (t && /attack|combatDamage|block|deals/i.test(t.event)) attack(t.event, c);
      if (!t || seen.has(t.text) || !plain(t.text, name).some((s) => RULES.some(([re]) => re.test(s)))) continue;
      seen.add(t.text);
      S.eventQueue.length = 0;
      const g = T.card(T.put('Hill Giant', 'ai')), a = snap();
      S.eventQueue.length = 0;
      await T.withTimeout(T.resolve(t.text, c, 'ai', { event: { iid: g.iid, type: t.event, amount: 2, pid: 'p' }, it: { iid: g.iid }, thatPlayer: 'p', defender: 'p' }), 4000);
      judge(q, `trigger ${t.event}`, t.text, change(a, snap()), !part);
    }
    for (let i = 0; i < Math.min(nA, 5); i++) {
      setup();
      rich();
      const c = T.card(T.put(name, 'ai'));
      c.sick = c.tapped = false;
      if (/Planeswalker/.test(tl)) c.counters = { ...(c.counters || {}), loyalty: 20 };
      if (/\{E\}/.test(oracle)) await T.resolve('You get {E}{E}{E}{E}{E}{E}{E}{E}.', c, 'ai', {});
      if (/Remove/.test(oracle)) c.counters = { ...(c.counters || {}), charge: 5, '+1/+1': 3, ...Object.fromEntries([...oracle.matchAll(/Remove (?:\w+|any number of) (\w+) counters?/g)].map((m) => [m[1], 5])) };
      S.eventQueue.length = 0;
      const ab = E.activatedAbilities(c).filter((x) => x.kind !== 'mana')[i];
      if (!ab || !plain(ab.text, name).some((s) => RULES.some(([re]) => re.test(s)))) continue;
      const a = snap();
      try { await T.withTimeout(T.C.activateAbility('ai', c, ab, T.env('ai')), 4000); await T.settle(); } catch (e) { if (!part) console.log('  could not pay', ab.costText || ''); continue; }
      judge(q, `ability ${(ab.costText || '').slice(0, 24)}`, ab.text, change(a, snap()), !part);
    }
  } catch (e) { flags.push(`${name} | ERROR | ${(e && e.message) || e} |`); }
  if (part && ++done % 1000 === 0) process.stderr.write(`${done}\n`);
}
console.log([...new Set(flags)].join('\n'));
console.log(`${flags.length} to look at`);
process.exit(0);
