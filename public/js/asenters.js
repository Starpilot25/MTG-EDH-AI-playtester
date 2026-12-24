// "As this permanent enters, …": what a permanent does or chooses while it enters, for cards that do more than name a
// type, colour or card. It happens before state-based actions look at the permanent and before its enters triggers, so
// Sutured Ghoul is never a 0/0 and The Mimeoplasm triggers as the creature it became. Each entry gets the card and a kit.
import { DB } from './data.js';
import { G, card, cardsIn, cardName, nameTag, log, move, sacrifice, addCounters, changeLife, discard, mill, seats, opponents, isAI, inGame, seatName, queueEvent } from './state.js';
import { colorsOf, power, toughness, isCreature, isLand, isType, hasSubtype, hasKw, cardValue } from './rules.js';

const faceOf = (c) => DB[c.def].faces[c.face || 0] || DB[c.def].faces[0];
const typesOf = (c) => faceOf(c).typeLine || DB[c.def].typeLine || '';
const isCreatureCard = (c) => /\bCreature\b/.test(typesOf(c));
const num = (v) => parseInt(v, 10) || 0;
const printed = (c, k) => num(faceOf(c)[k]);
const d6 = (pid) => { const r = 1 + Math.floor(Math.random() * 6); queueEvent({ type: 'dieRolled', pid, sides: 6, result: r }); return r; };
const bf = () => seats().flatMap((p) => cardsIn(p, 'battlefield')).filter((x) => !x.phasedOut);
const grant = (c, ...k) => { c.grants = [...(c.grants || []), ...k]; };
const total = (list, f) => list.reduce((a, x) => a + Math.max(0, f(x) || 0), 0);
const list = (cs) => cs.map((x) => nameTag(x)).join(', ');
// permanents an AI can spare: tokens and small creatures first
const spare = (cs, n) => [...cs].sort((a, b) => (b.token ? 1 : 0) - (a.token ? 1 : 0) || cardValue(a) - cardValue(b)).slice(0, n);

const shapes = (...opts) => async (c, k) => {
  const i = await k.option('enters as…', opts.map((o) => o.label), 0);
  const o = opts[i] || opts[0];
  c.setPT = { p: o.p, t: o.t };
  if (o.kw) grant(c, o.kw);
  if (o.type) c.addTypes = ((c.addTypes || '') + ' ' + o.type).trim();
  return `enters as a ${o.label}`;
};
const exileFor = (c, cards) => { for (const x of cards) { move(x.iid, 'exile'); const e = card(x.iid); if (e) e.exiledWith = c.iid; } };
const wipe = (x) => { const n = Object.values(x.counters || {}).reduce((a, v) => a + (v || 0), 0); x.counters = {}; return n; };
const hasCounters = (x) => Object.values(x.counters || {}).some((v) => v > 0);

const DO = {
  'Molten Sentry': async (c) => {
    const heads = Math.random() < 0.5;
    c.setPT = heads ? { p: 5, t: 2 } : { p: 2, t: 5 };
    grant(c, heads ? 'haste' : 'defender');
    return `flips ${heads ? 'heads: a 5/2 with haste' : 'tails: a 2/5 with defender'}`;
  },
  'Corrupted Shapeshifter': shapes({ label: '3/3 with flying', p: 3, t: 3, kw: 'flying' }, { label: '2/5 with vigilance', p: 2, t: 5, kw: 'vigilance' }, { label: '0/12 with defender', p: 0, t: 12, kw: 'defender' }),
  'Primal Clay': shapes({ label: '3/3', p: 3, t: 3 }, { label: '2/2 with flying', p: 2, t: 2, kw: 'flying' }, { label: '1/6 Wall with defender', p: 1, t: 6, kw: 'defender', type: 'Wall' }),
  'Primal Plasma': shapes({ label: '3/3', p: 3, t: 3 }, { label: '2/2 with flying', p: 2, t: 2, kw: 'flying' }, { label: '1/6 with defender', p: 1, t: 6, kw: 'defender' }),
  'Vedalken Squirrel-Whacker': async (c, k) => {
    const p = d6(k.me), t = d6(k.me);
    c.setPT = { p, t };
    return `rolls ${p} and ${t}: a ${p}/${t}`;
  },
  'Neverwinter Hydra': async (c, k) => {
    const r = Array.from({ length: c.xPaid || 0 }, () => d6(k.me)), sum = total(r, (v) => v);
    if (sum) addCounters(c, '+1/+1', sum, { silent: true });
    return `rolls ${r.join(', ') || 'no dice'}: ${sum} +1/+1 counters`;
  },
  'Deadpool, Trading Card': async (c, k) => {
    const pool = bf().filter((x) => x.iid !== c.iid && isCreature(x) && !x.faceDown);
    const best = pool.filter((x) => x.controller !== k.me && faceOf(x).oracle).sort((a, b) => cardValue(b) - cardValue(a))[0];
    const [t] = await k.pick('exchange text boxes with which creature? (or none)', pool, { max: 1, ai: best ? [best] : [] });
    if (!t) return null;
    const a = c.textIs ?? faceOf(c).oracle ?? '', b = t.textIs ?? faceOf(t).oracle ?? '';
    const own = (s, x) => String(s).split(cardName(x)).join('~').split(cardName(x).split(',')[0]).join('~');
    c.textIs = own(b, t);
    t.textIs = own(a, c);
    return `trades text boxes with ${nameTag(t)}`;
  },
  'Sin, Unending Cataclysm': async (c, k) => {
    const pool = bf().filter((x) => x.iid !== c.iid && hasCounters(x) && (isType(x, 'Artifact') || isCreature(x) || isType(x, 'Enchantment')));
    const got = await k.pick('remove all counters from which permanents?', pool, { max: pool.length, ai: pool.filter((x) => x.controller !== k.me || (x.counters || {})['-1/-1']) });
    const n = total(got, wipe);
    if (n) addCounters(c, '+1/+1', 2 * n, { silent: true });
    return `removes ${n} counters and enters with ${2 * n} +1/+1 counters`;
  },
  'Thief of Blood': async (c) => {
    c.counters = {};
    const n = total(bf().filter((x) => x.iid !== c.iid), wipe);
    if (n) addCounters(c, '+1/+1', n, { silent: true });
    return `removes ${n} counters from all permanents`;
  },
  "Sigarda's Splendor": async (c, k) => { c.notedLife = G.s.players[k.me].life; return `notes ${k.me === 'p' ? 'your' : seatName(k.me) + "'s"} life total (${c.notedLife})`; },
  'Indominus Rex, Alpha': async (c, k) => {
    const kws = ['flying', 'first strike', 'double strike', 'deathtouch', 'hexproof', 'haste', 'indestructible', 'lifelink', 'menace', 'reach', 'trample', 'vigilance'];
    const of = (x) => kws.filter((w) => hasKw(x, w));
    const pool = cardsIn(k.me, 'hand').filter(isCreatureCard);
    const seen = new Set(), ai = [];
    for (const x of [...pool].sort((a, b) => of(b).length - of(a).length)) { const fresh = of(x).filter((w) => !seen.has(w)); if (fresh.length) { ai.push(x); fresh.forEach((w) => seen.add(w)); } }
    const got = await k.pick('discard any number of creature cards', pool, { max: pool.length, ai, purpose: 'discard' });
    const have = kws.filter((w) => got.some((x) => of(x).includes(w)));
    for (const x of got) discard(x.iid);
    for (const w of have) addCounters(c, w, 1, { silent: true });
    return got.length ? `discards ${list(got)}${have.length ? ` and enters with ${have.join(', ')} counters` : ''}` : 'discards nothing';
  },
  'Arachne, Psionic Weaver': async (c, k) => {
    const foe = await k.foe('look at whose hand?', (p) => cardsIn(p, 'hand').length);
    const hand = foe ? cardsIn(foe, 'hand') : [];
    if (k.me === 'p' && foe) log('p', `${nameTag(c)}: you look at ${seatName(foe)}'s hand: ${hand.map((x) => cardName(x)).join(', ') || 'empty'}.`);
    const kinds = ['Artifact', 'Enchantment', 'Instant', 'Sorcery', 'Planeswalker', 'Battle', 'Land'];
    const n = kinds.map((t) => (t === 'Land' ? -1 : hand.filter((x) => typesOf(x).includes(t)).length));
    c.chosenCardType = kinds[await k.option('choose a card type', kinds, n.indexOf(Math.max(...n)))] || 'Instant';
    return `chooses ${c.chosenCardType.toLowerCase()}`;
  },
  'Scheming Fence': async (c, k) => {
    const lines = (x) => String(x.textIs ?? faceOf(x).oracle ?? '').replace(/\([^)]*\)/g, '').split('\n').filter((l) => /^[^"“]*?:/.test(l) && !/^(?:when|whenever|at|if|as|[+−-]?\d+:|[+−-]?x:)/i.test(l.trim())).map((l) => l.trim());
    const pool = bf().filter((x) => x.iid !== c.iid && !isLand(x) && !x.faceDown);
    const ai = pool.filter((x) => x.controller !== k.me && lines(x).length).sort((a, b) => cardValue(b) - cardValue(a)).slice(0, 1);
    const [t] = await k.pick('choose a nonland permanent (or none)', pool, { max: 1, ai });
    if (!t) return 'chooses nothing';
    c.fenceOf = t.iid;
    G.s.fences = true;
    // "you may spend mana as though it were mana of any color to activate those abilities": coloured costs become generic
    const own = lines(t).map((l) => l.replace(/^[^:]*:/, (cost) => cost.replace(/\{[WUBRG](?:\/[^}]+)?\}/g, '{1}'))).map((l) => l.split(cardName(t)).join('~').split(cardName(t).split(',')[0]).join('~'));
    if (own.length) c.extraText = [c.extraText, ...own].filter(Boolean).join('\n');
    return `chooses ${nameTag(t)}`;
  },
  'Mimeoplasm, Revered One': async (c, k) => {
    const pool = cardsIn(k.me, 'graveyard').filter(isCreatureCard), max = Math.min(c.xPaid || 0, pool.length);
    const got = await k.pick(`exile up to ${max} creature cards from your graveyard`, pool, { max, ai: [...pool].sort((a, b) => cardValue(b) - cardValue(a)).slice(0, max), purpose: 'exile' });
    exileFor(c, got);
    if (got.length) addCounters(c, '+1/+1', 3 * got.length, { silent: true });
    return `exiles ${got.length} creature card${got.length === 1 ? '' : 's'} and enters with ${3 * got.length} +1/+1 counters`;
  },
  'The Mimeoplasm': async (c, k) => {
    const pool = seats().flatMap((p) => cardsIn(p, 'graveyard')).filter(isCreatureCard);
    if (pool.length < 2) return null;
    const byVal = [...pool].sort((a, b) => cardValue(b) - cardValue(a));
    const [a] = await k.pick('enter as a copy of which creature card? (it is exiled; or none)', pool, { max: 1, ai: [byVal[0]], purpose: 'copy' });
    if (!a) return null;
    const rest = pool.filter((x) => x !== a);
    const [b] = await k.pick('exile which other creature card, for +1/+1 counters equal to its power?', rest, { min: 1, max: 1, ai: [[...rest].sort((x, y) => printed(y, 'power') - printed(x, 'power'))[0]], purpose: 'exile' });
    if (!b) return null;
    const n = Math.max(0, b.zone === 'graveyard' ? power(b) : 0);
    exileFor(c, [a, b]);
    c.origDef = c.origDef || c.def;
    c.origFace = c.origFace || c.face || 0;
    c.def = a.def;
    c.face = 0;
    c.copyDone = true;
    if (n) addCounters(c, '+1/+1', n, { silent: true });
    return `exiles ${nameTag(a)} and ${nameTag(b)}: enters as a copy of ${nameTag(a)} with ${n} +1/+1 counters`;
  },
  'Urborg Lhurgoyf': async (c, k) => { const n = typeof c.kicked === 'number' ? c.kicked : c.kicked ? 1 : 0; if (n) mill(k.me, 3 * n); return null; },
  'Monstrous War-Leech': async (c, k) => { if (c.kicked) mill(k.me, 4); return null; },
  'Callous Oppressor': async (c, k) => {
    const foe = await k.foe('which opponent chooses a creature type?', (p) => -cardsIn(p, 'battlefield').filter(isCreature).length);
    if (!foe) return null;
    const n = {};
    for (const x of cardsIn(foe, 'battlefield').filter(isCreature)) for (const t of (typesOf(x).split('—')[1] || '').trim().split(/\s+/).filter(Boolean)) n[t] = (n[t] || 0) + cardValue(x);
    const t = await k.creatureType(foe, `${cardName(c)}: choose a creature type (those creatures are safe)`, Object.keys(n).sort((a, b) => n[b] - n[a])[0]);
    c.chosenType = t || 'Human';
    return `${foe === 'p' ? 'you choose' : seatName(foe) + ' chooses'} ${c.chosenType}`;
  },
  'Phylactery Lich': async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => isType(x, 'Artifact') && !x.phasedOut);
    const score = (x) => (hasKw(x, 'indestructible') ? 20 : 0) + (isLand(x) ? 8 : 0) - (isCreature(x) ? 6 : 0) - (/sacrifice (?:~|this)/i.test(faceOf(x).oracle || '') ? 4 : 0);
    const [t] = await k.pick('put a phylactery counter on which artifact?', pool, { min: 1, max: 1, ai: [...pool].sort((a, b) => score(b) - score(a)).slice(0, 1) });
    if (!t) return 'has no artifact for its phylactery';
    addCounters(t, 'phylactery', 1);
    return `puts a phylactery counter on ${nameTag(t)}`;
  },
  'Alhammarret, High Arbiter': async (c, k) => {
    const cards = opponents(k.me).filter(inGame).flatMap((p) => { const h = cardsIn(p, 'hand'); log(p, `${p === 'p' ? 'You reveal' : seatName(p) + ' reveals'} ${h.map((x) => cardName(x)).join(', ') || 'an empty hand'}.`); return h; }).filter((x) => !/\bLand\b/.test(typesOf(x)));
    const names = [...new Set(cards.sort((a, b) => cardValue(b) - cardValue(a)).map((x) => DB[x.def].name))];
    if (!names.length) return 'names nothing';
    c.chosenName = names[await k.option('choose the name of a revealed card', names, 0)] || names[0];
    G.s.namedAny = true;
    return `chooses ${c.chosenName}`;
  },
  'Null Chamber': async (c, k) => {
    const foe = await k.foe('which opponent also chooses a card name?', () => 0), got = [];
    for (const p of [k.me, foe].filter(Boolean)) {
      const cards = Object.values(G.s.cards).filter((x) => x.owner !== p && !x.token && !x.faceDown && ['battlefield', 'graveyard', 'exile', 'command'].includes(x.zone) && !/\bBasic\b/.test(typesOf(x)));
      const names = [...new Set(cards.sort((a, b) => (b.isCommander ? 99 : 0) + cardValue(b) - (a.isCommander ? 99 : 0) - cardValue(a)).map((x) => DB[x.def].name))].slice(0, 24);
      const nm = await k.name(p, `${cardName(c)}: choose a card name`, names);
      if (nm) { got.push(nm); log(p, `${p === 'p' ? 'You name' : seatName(p) + ' names'} ${nm}.`); }
    }
    c.chosenName = got[0] || null;
    c.chosenNames2 = got.slice(1);
    G.s.namedAny = true;
    return null;
  },
  'Archangel of Strife': async (c, k) => {
    c.sides = {};
    G.s.strife = true;
    for (const p of seats().filter(inGame)) {
      const i = await k.optionFor(p, `${cardName(c)}: war (your creatures get +3/+0) or peace (+0/+3)?`, ['War', 'Peace'], 0);
      c.sides[p] = i === 1 ? 'peace' : 'war';
    }
    return seats().filter((p) => c.sides[p]).map((p) => `${p === 'p' ? 'you choose' : seatName(p) + ' chooses'} ${c.sides[p]}`).join(', ');
  },
  "Ulamog's Despoiler": async (c, k) => {
    const pool = Object.values(G.s.cards).filter((x) => x.zone === 'exile' && x.owner !== k.me && !x.token);
    if (pool.length < 2) return null;
    const got = await k.pick("put two cards your opponents own from exile into their graveyards? (choose two or none)", pool, { max: 2, ai: [...pool].sort((a, b) => cardValue(a) - cardValue(b)).slice(0, 2) });
    if (got.length < 2) return null;
    for (const x of got) move(x.iid, 'graveyard');
    addCounters(c, '+1/+1', 4, { silent: true });
    return `processes ${list(got)} and enters with four +1/+1 counters`;
  },
  Lich: async (c, k) => { const n = G.s.players[k.me].life; if (n > 0) changeLife(k.me, -n); return `${k.me === 'p' ? 'you lose' : seatName(k.me) + ' loses'} ${Math.max(0, n)} life`; },
  'Overlaid Terrain': async (c, k) => { const l = cardsIn(k.me, 'battlefield').filter(isLand); for (const x of l) sacrifice(x.iid); return `sacrifices ${l.length} lands`; },
  'Heightened Awareness': async (c, k) => { const h = cardsIn(k.me, 'hand'); for (const x of h) discard(x.iid); return `discards ${h.length} cards`; },
  'Rescuer Sphinx': async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => x.iid !== c.iid && !isLand(x) && !x.phasedOut);
    const ai = pool.filter((x) => !x.token && (DB[x.def].cmc || 0) <= 3 && /(?:^|\n)When [^.\n]*enters/.test(faceOf(x).oracle || '')).slice(0, 1);
    const [t] = await k.pick("return a nonland permanent to its owner's hand for a +1/+1 counter? (or none)", pool, { max: 1, ai });
    if (!t) return null;
    const nm = nameTag(t);
    move(t.iid, 'hand');
    addCounters(c, '+1/+1', 1, { silent: true });
    return `returns ${nm} and enters with a +1/+1 counter`;
  },
  'Living Lore': async (c, k) => {
    const pool = cardsIn(k.me, 'graveyard').filter((x) => /\b(?:Instant|Sorcery)\b/.test(typesOf(x)));
    const [t] = await k.pick('exile an instant or sorcery card from your graveyard', pool, { min: 1, max: 1, ai: [...pool].sort((a, b) => (DB[b.def].cmc || 0) - (DB[a.def].cmc || 0)).slice(0, 1), purpose: 'exile' });
    const v = t ? DB[t.def].cmc || 0 : 0;
    if (t) exileFor(c, [t]);
    c.setPT = { p: v, t: v };
    return t ? `exiles ${nameTag(t)}: a ${v}/${v}` : 'has nothing to exile';
  },
  'Sutured Ghoul': async (c, k) => {
    const pool = cardsIn(k.me, 'graveyard').filter(isCreatureCard);
    const got = await k.pick('exile any number of creature cards from your graveyard', pool, { max: pool.length, ai: pool, purpose: 'exile' });
    c.setPT = { p: total(got, power), t: total(got, toughness) };
    exileFor(c, got);
    return `exiles ${got.length} creature card${got.length === 1 ? '' : 's'}: a ${c.setPT.p}/${c.setPT.t}`;
  },
  Dracoplasm: async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => x.iid !== c.iid && isCreature(x) && !x.phasedOut);
    const tokens = pool.filter((x) => x.token && !hasKw(x, 'flying')), rest = pool.filter((x) => !tokens.includes(x) && !hasKw(x, 'flying'));
    const ai = tokens.length > 2 ? tokens : [...tokens, ...[...(rest.length ? rest : pool)].sort((a, b) => power(b) + toughness(b) - cardValue(b) - (power(a) + toughness(a) - cardValue(a))).slice(0, 2)];
    const got = await k.pick('sacrifice any number of creatures', pool, { max: pool.length, ai, purpose: 'sacrifice' });
    c.setPT = { p: total(got, power), t: total(got, toughness) };
    const l = list(got);
    for (const x of got) sacrifice(x.iid);
    return got.length ? `sacrifices ${l}: a ${c.setPT.p}/${c.setPT.t}` : 'sacrifices nothing';
  },
  'Devouring Hellion': async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => x.iid !== c.iid && (isCreature(x) || isType(x, 'Planeswalker')) && !x.phasedOut);
    const got = await k.pick('sacrifice any number of creatures and/or planeswalkers', pool, { max: pool.length, ai: pool.filter((x) => isCreature(x) && power(x) < 2 && (x.token || cardValue(x) < 2)), purpose: 'sacrifice' });
    for (const x of got) sacrifice(x.iid);
    if (got.length) addCounters(c, '+1/+1', 2 * got.length, { silent: true });
    return got.length ? `sacrifices ${got.length} and enters with ${2 * got.length} +1/+1 counters` : null;
  },
  'Shimatsu the Bloodcloaked': async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => x.iid !== c.iid && !x.phasedOut);
    const lands = pool.filter(isLand).sort((a, b) => (b.tapped ? 1 : 0) - (a.tapped ? 1 : 0)), tokens = pool.filter((x) => x.token);
    let ai = [...tokens, ...lands.slice(0, Math.max(0, lands.length - 4))];
    if (ai.length < 3) ai = [...ai, ...spare(pool.filter((x) => !ai.includes(x)), 3 - ai.length)];
    const got = await k.pick('sacrifice any number of permanents', pool, { max: pool.length, ai, purpose: 'sacrifice' });
    for (const x of got) sacrifice(x.iid);
    if (got.length) addCounters(c, '+1/+1', got.length, { silent: true });
    return `sacrifices ${got.length} and enters with ${got.length} +1/+1 counters`;
  },
  'Wood Elemental': async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => hasSubtype(x, 'Forest') && !x.tapped && !x.phasedOut);
    const got = await k.pick('sacrifice any number of untapped Forests', pool, { max: pool.length, ai: pool.slice(0, Math.max(1, Math.ceil(pool.length / 2))), purpose: 'sacrifice' });
    for (const x of got) sacrifice(x.iid);
    c.setPT = { p: got.length, t: got.length };
    return `sacrifices ${got.length} Forests`;
  },
  "Frankenstein's Monster": async (c, k) => {
    const x = c.xPaid || 0, pool = cardsIn(k.me, 'graveyard').filter(isCreatureCard);
    if (pool.length < x) { move(c.iid, 'graveyard'); return "can't exile enough creature cards and goes to the graveyard"; }
    const got = await k.pick(`exile ${x} creature cards from your graveyard`, pool, { min: x, max: x, ai: [...pool].sort((a, b) => cardValue(a) - cardValue(b)).slice(0, x), purpose: 'exile' });
    exileFor(c, got);
    const kinds = ['+2/+0', '+1/+1', '+0/+2'];
    for (let i = 0; i < got.length; i++) addCounters(c, kinds[await k.option('which counter?', kinds, 1)] || '+1/+1', 1, { silent: true });
    return `exiles ${got.length} creature cards`;
  },
  Ixidron: async (c) => {
    const got = bf().filter((x) => x.iid !== c.iid && isCreature(x) && !x.token && !x.faceDown && DB[x.def].faces.length < 2);
    for (const x of got) x.faceDown = true;
    G.s.bfv = (G.s.bfv || 0) + 1;
    return `turns ${got.length} creatures face down`;
  },
  "Theorist's Sanctum": async (c, k) => {
    const jace = (x) => /\bJace\b/.test(typesOf(x).split('—')[1] || '');
    if (cardsIn(k.me, 'battlefield').some((x) => jace(x) && !x.faceDown)) return 'beholds a Jace';
    const inHand = cardsIn(k.me, 'hand').filter(jace);
    if (inHand.length && (await k.option(`reveal ${cardName(inHand[0])}? If you don't, this land enters tapped`, ['Reveal it', 'Enter tapped'], 0)) !== 1) return `beholds ${nameTag(inHand[0])}`;
    c.tapped = true;
    return 'enters tapped';
  },
};

// the card's text with "~" for its own name, long or short
export function asName(o, c) {
  const nm = [faceOf(c).name, DB[c.def].name, String(faceOf(c).name || '').split(',')[0], String(DB[c.def].name).split(',')[0], (String(faceOf(c).name).match(/^(\S+) (?:the|of) /) || [])[1]].filter((x) => x && x.length > 2);
  return nm.reduce((t, x) => t.split(x).join('~'), String(o || ''));
}
const BASIC = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'], PIP = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
// the basic land type an AI wants: a colour its cards need and its lands lack
function wantedLand(me) {
  const need = {}, have = {};
  for (const x of [...cardsIn(me, 'hand'), ...cardsIn(me, 'library'), ...cardsIn(me, 'command')]) for (const p of (faceOf(x).manaCost || '').match(/[WUBRG]/g) || []) need[p] = (need[p] || 0) + 1;
  for (const x of cardsIn(me, 'battlefield').filter(isLand)) for (const t of BASIC) if (hasSubtype(x, t)) have[PIP[t]] = (have[PIP[t]] || 0) + 1;
  return BASIC.map((t, i) => [i, (need[PIP[t]] || 0) / (1 + 3 * (have[PIP[t]] || 0))]).sort((a, b) => b[1] - a[1])[0][0];
}
const COLORS = ['White', 'Blue', 'Black', 'Red', 'Green'], CODE = { White: 'W', Blue: 'U', Black: 'B', Red: 'R', Green: 'G' };
const colorNeed = (me) => { const n = {}; for (const x of [...cardsIn(me, 'hand'), ...cardsIn(me, 'library')]) for (const k of DB[x.def].colors || []) n[k] = (n[k] || 0) + 1; return COLORS.map((c, i) => i).sort((a, b) => (n[CODE[COLORS[b]]] || 0) - (n[CODE[COLORS[a]]] || 0)); };
const oddEven = (me) => { const v = opponents(me).flatMap((p) => [...cardsIn(p, 'battlefield'), ...cardsIn(p, 'graveyard')]).filter((x) => !isLand(x) && !x.token).map((x) => (DB[x.def].cmc || 0) % 2); return v.filter((x) => x).length >= v.length / 2 ? 0 : 1; };
// Choices that several cards word the same way. [what the sentence says after "As ~ enters, ", what to do]
const COMMON = [
  [/^choose a basic land type\b/, async (c, k) => {
    // on an opponent's land the AI takes a type that player can't use much; on its own lands, the colour it lacks
    const host = c.attachedTo && card(c.attachedTo), theirs = host && host.controller !== k.me;
    c.chosenType = BASIC[await k.option('choose a basic land type', BASIC, theirs ? BASIC.findIndex((t) => !hasSubtype(host, t)) : wantedLand(k.me))] || 'Plains';
    return `chooses ${c.chosenType}`;
  }],
  [/^choose two basic land types\b/, async (c, k) => { const a = await k.option('which basic lands change?', BASIC, 0), b = await k.option('what do they become?', BASIC, wantedLand(k.me)); c.chosenType = BASIC[a]; c.chosenType2 = BASIC[b]; return `chooses ${c.chosenType} and ${c.chosenType2}`; }],
  [/^choose a land type\b/, async (c, k) => { const l = [...BASIC, 'Desert', 'Gate', 'Cave', 'Town']; c.chosenType = l[await k.option('choose a land type', l, Math.max(0, BASIC.findIndex((t) => opponents(k.me).some((p) => cardsIn(p, 'battlefield').some((x) => hasSubtype(x, t))))))]; return `chooses ${c.chosenType}`; }],
  [/^choose ((?:[A-Z][a-z]+, )+or [A-Z][a-z]+)\./, async (c, k, m) => {
    const l = m[1].split(/, (?:or )?/), n = l.map((t) => [...cardsIn(k.me, 'battlefield'), ...cardsIn(k.me, 'library'), ...cardsIn(k.me, 'hand')].filter((x) => hasSubtype(x, t)).length);
    c.chosenType = l[await k.option('choose a creature type', l, n.indexOf(Math.max(...n)))] || l[0];
    return `chooses ${c.chosenType}`;
  }],
  [/^choose ((?:(?:white|blue|black|red|green) [A-Z][a-z]+, )+or (?:white|blue|black|red|green) [A-Z][a-z]+)/, async (c, k, m) => {
    const l = m[1].split(/, (?:or )?/), t = l[await k.option('choose the tokens', l, 0)] || l[0];
    c.chosenColor = CODE[t.split(' ')[0][0].toUpperCase() + t.split(' ')[0].slice(1)]; c.chosenType = t.split(' ')[1];
    return `chooses ${t}`;
  }],
  [/^choose two abilities from among ([^.]+)/, async (c, k, m) => {
    const l = m[1].split(/,? and |, /).map((x) => x.trim()).filter(Boolean), a = await k.option('choose the first ability', l, l.indexOf('lifelink') >= 0 ? l.indexOf('lifelink') : 0), rest = l.filter((x, i) => i !== a);
    c.chosenAbilities = [l[a], rest[await k.option('choose the second ability', rest, 0)]];
    return `chooses ${c.chosenAbilities.join(' and ')}`;
  }],
  [/^choose left or right\b/, async (c, k) => { const i = await k.option('choose a direction', ['Left', 'Right'], 0); c.chosenMode = i === 1 ? 'Right' : 'Left'; G.s.attackDir = { dir: i === 1 ? 'right' : 'left', src: c.iid }; return `chooses ${c.chosenMode.toLowerCase()}`; }],
  [/^choose a card type other than creature or land\b/, async (c, k) => {
    const l = ['Artifact', 'Enchantment', 'Instant', 'Sorcery', 'Planeswalker', 'Battle'], n = l.map((t) => [...cardsIn(k.me, 'hand'), ...cardsIn(k.me, 'library')].filter((x) => new RegExp(`\\b${t}\\b`).test(typesOf(x))).length);
    c.chosenCardType = l[await k.option('choose a card type', l, n.indexOf(Math.max(...n)))]; return `chooses ${c.chosenCardType.toLowerCase()}`;
  }],
  [/^choose two colors\b/, async (c, k) => { const o = colorNeed(k.me), a = await k.option('choose the first color', COLORS, o[0]), rest = COLORS.filter((x, i) => i !== a), b = rest[await k.option('choose the second color', rest, Math.max(0, rest.indexOf(COLORS[o.find((i) => i !== a)])))]; c.chosenColors = [CODE[COLORS[a]], CODE[b]]; return `chooses ${COLORS[a].toLowerCase()} and ${b.toLowerCase()}`; }],
  [/^choose (white|blue|black|red|green) or (white|blue|black|red|green)\b/, async (c, k, m) => { const l = [m[1], m[2]].map((x) => x[0].toUpperCase() + x.slice(1)), n = l.map((x) => opponents(k.me).flatMap((p) => cardsIn(p, 'battlefield')).filter((y) => (DB[y.def].colors || []).includes(CODE[x])).length); c.chosenColor = CODE[l[await k.option('choose a color', l, n[1] > n[0] ? 1 : 0)]]; return `chooses ${m[c.chosenColor === CODE[l[1]] ? 2 : 1]}`; }],
  [/^choose a planeswalker type\b/, async (c, k) => {
    const l = [...new Set(Object.values(G.s.cards).filter((x) => /\bPlaneswalker\b/.test(typesOf(x)) && (x.owner === k.me || ['battlefield', 'graveyard', 'exile'].includes(x.zone))).sort((a, b) => (b.zone === 'battlefield') - (a.zone === 'battlefield')).map((x) => (typesOf(x).split('—')[1] || '').trim().split(/\s+/)[0]).filter(Boolean))];
    if (!l.length) return null;
    c.chosenType = l[await k.option('choose a planeswalker type', l.slice(0, 24), 0)] || l[0]; return `chooses ${c.chosenType}`;
  }],
  [/^choose another creature you control\b/, async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => x.iid !== c.iid && isCreature(x) && !x.phasedOut);
    const [t] = await k.pick('choose another creature you control', pool, { min: 1, max: 1, ai: [...pool].sort((a, b) => cardValue(b) - cardValue(a)).slice(0, 1) });
    if (t) c.chosenCreature = t.iid;
    return t ? `chooses ${nameTag(t)}` : null;
  }],
  [/^choose odd or even\b/, async (c, k) => { c.chosenMode = (await k.option('choose odd or even', ['Odd', 'Even'], oddEven(k.me))) === 1 ? 'Even' : 'Odd'; return `chooses ${c.chosenMode.toLowerCase()}`; }],
  [/^choose (\d+), (\d+), or (\d+) at random\b/, async (c, k, m) => { c.chosenNumber = +m[1 + Math.floor(Math.random() * 3)]; return `chooses ${c.chosenNumber} at random`; }],
  [/^choose an? opponent\. ~ enters with a -1\/-1 counter on it for each creature that player controls|^choose an opponent\. This creature enters with a -1\/-1 counter/, async (c, k) => { const p = await k.foe('choose an opponent', (o) => -cardsIn(o, 'battlefield').filter(isCreature).length), n = p ? cardsIn(p, 'battlefield').filter(isCreature).length : 0; c.chosenPlayer = p; if (n) addCounters(c, '-1/-1', n, { silent: true }); return `enters with ${n} -1/-1 counter${n === 1 ? '' : 's'}`; }],
  [/^choose a color and an opponent\b/, async (c, k) => { // Call to Arms
    c.chosenPlayer = await k.foe('choose an opponent', (o) => cardsIn(o, 'battlefield').length);
    const cols = ['White', 'Blue', 'Black', 'Red', 'Green'], n = cols.map((w, i) => (c.chosenPlayer ? cardsIn(c.chosenPlayer, 'battlefield').filter((x) => !x.token && colorsOf(x).includes('WUBRG'[i])).length : 0));
    c.chosenColor = 'WUBRG'[await k.option('choose a color', cols, n.indexOf(Math.max(...n)))]; c.asked = true;
    return `chooses ${cols['WUBRG'.indexOf(c.chosenColor)].toLowerCase()} and ${c.chosenPlayer ? seatName(c.chosenPlayer) : 'nobody'}`;
  }],
  [/^secretly choose an opponent\b/, async (c, k) => { c.chosenPlayer = await k.foe('secretly choose an opponent', (o) => G.s.players[o].life); return 'secretly chooses an opponent'; }],
  [/^choose an opponent and a card name\b/, async (c, k) => {
    const p = await k.foe('choose an opponent', (o) => G.s.players[o].life); if (!p) return null;
    c.chosenPlayer = p;
    const l = [...new Set([...cardsIn(p, 'graveyard'), ...cardsIn(p, 'battlefield'), ...cardsIn(p, 'command')].filter((x) => !x.token && !/\bBasic\b/.test(typesOf(x))).map((x) => DB[x.def].name))];
    c.chosenName = await k.name(k.me, `${cardName(c)}: choose a card name`, l); G.s.namedAny = true;
    return `chooses ${seatName(p)} and ${c.chosenName || 'nothing'}`;
  }],
  [/^choose a creature\./, async (c, k) => {
    const pool = bf().filter((x) => isCreature(x) && x.iid !== c.attachedTo), host = c.attachedTo && card(c.attachedTo), theirs = host && host.controller !== k.me, s = [...pool].sort((a, b) => cardValue(b) - cardValue(a));
    const [t] = await k.pick('choose a creature to copy', pool, { min: 1, max: 1, ai: [theirs ? s[s.length - 1] : s[0]], purpose: 'copy' });
    if (!t || !host) return null;
    if (!host.origDef) { host.origDef = host.def; host.origFace = host.face || 0; }
    host.def = t.def; host.face = t.face || 0; host.copyUntil = 'aura';
    c.copyHost = host.iid;
    G.s.bfv = (G.s.bfv || 0) + 1;
    return `${cardName(c)} makes a copy of ${nameTag(t)}`;
  }],
  [/^choose a creature you control it could be attached to\b/, async (c, k) => {
    const pool = cardsIn(k.me, 'battlefield').filter((x) => isCreature(x) && !x.phasedOut);
    const [t] = await k.pick('enters attached to which creature? (or none)', pool, { max: 1, ai: [...pool].sort((a, b) => power(b) - power(a)).slice(0, 1) });
    if (t && k.attach) k.attach(c, t);
    return t ? `enters attached to ${nameTag(t)}` : null;
  }],
];
// Lotus Vale, Mox Diamond: could this player pay for it to stay? (for the AI)
export function entryPayable(c, pid) {
  const m = asName(faceOf(c).oracle, c).match(/If (?:~|this [a-z]+) would enter, (?:you may )?(discard a land card|sacrifice (an?|two)( untapped)? (\w+?)s?) instead\./i);
  if (!m) return true;
  if (/^discard/i.test(m[1])) return cardsIn(pid, 'hand').some((x) => x.iid !== c.iid && isLand(x));
  return cardsIn(pid, 'battlefield').filter((x) => isLand(x) && !x.phasedOut && (!m[3] || !x.tapped) && (/^land$/i.test(m[4]) || hasSubtype(x, m[4]))).length >= (/two/i.test(m[2]) ? 2 : 1);
}
async function payToEnter(c, k, m) {
  const drop = /^discard/i.test(m[1]), n = /two/i.test(m[1]) ? 2 : 1, kind = (m[1].match(/untapped (\w+)|sacrifice an? (\w+)/i) || []).slice(1).find(Boolean) || '', fresh = /untapped/i.test(m[1]);
  const pool = drop ? cardsIn(k.me, 'hand').filter((x) => x.iid !== c.iid && isLand(x)) : cardsIn(k.me, 'battlefield').filter((x) => x.iid !== c.iid && isLand(x) && !x.phasedOut && (!fresh || !x.tapped) && (/^lands?$/i.test(kind) || hasSubtype(x, kind)));
  const worst = [...pool].sort((a, b) => (/\bBasic\b/.test(typesOf(b)) ? 1 : 0) - (/\bBasic\b/.test(typesOf(a)) ? 1 : 0) || (b.tapped ? 1 : 0) - (a.tapped ? 1 : 0) || cardValue(a) - cardValue(b));
  const picks = pool.length >= n ? await k.pick(drop ? 'discard a land card (or none: it goes to the graveyard)' : `sacrifice ${n === 2 ? 'two untapped lands' : `an${fresh ? ' untapped' : ''} ${kind}`}`, pool, { min: drop ? 0 : n, max: n, ai: worst.slice(0, n), purpose: drop ? 'discard' : 'sacrifice' }) : [];
  if (picks.length === n) { for (const x of picks) if (drop) discard(x.iid); else sacrifice(x.iid); return `${drop ? 'discards' : 'sacrifices'} ${picks.map((x) => nameTag(x)).join(' and ')}`; }
  // it never entered: straight to the graveyard, with nothing leaving the battlefield
  const bfz = G.s.players[c.controller].zones.battlefield, i = bfz.indexOf(c.iid);
  if (i >= 0) bfz.splice(i, 1);
  c.zone = 'graveyard'; c.controller = c.owner; c.tapped = false; c.notEntered = true; c.notEnteredTurn = G.s.turn;
  G.s.players[c.owner].zones.graveyard.push(c.iid);
  G.s.bfv = (G.s.bfv || 0) + 1;
  return 'goes to the graveyard instead of entering';
}
const commonOf = new Map();
function common(c) {
  const key = `${c.def}|${c.face || 0}`;
  if (!commonOf.has(key)) {
    const o = asName(faceOf(c).oracle, c).replace(/\([^)]*\)/g, ''), l = o.match(/(?:^|\n)(?:[A-Z][\w' -]* — )?As (?:~|this [A-Za-z]+) enters(?: the battlefield)?, ([^\n]+)/);
    let hit = null;
    // Mox Diamond, Lotus Vale, Lake of the Dead …: "If ~ would enter, sacrifice two untapped lands instead. If you do, put ~ onto the battlefield. If you don't, …"
    const w = o.match(/(?:^|\n)If (?:~|this [a-z]+) would enter, (?:you may )?(discard a land card|sacrifice (?:an?|two) [^.]+?) instead\. If you do, put (?:~|this [a-z]+) onto the battlefield\. If you don't, put it into its owner's graveyard/i);
    if (w) hit = { fn: payToEnter, m: w };
    if (l && !hit) for (const [re, fn] of COMMON) { const m = l[1].match(re); if (m) { hit = { fn, m }; break; } }
    commonOf.set(key, hit);
  }
  return commonOf.get(key);
}

const nameOf = (c) => (DB[c.def] ? faceOf(c).name || DB[c.def].name : '');
export const hasAsEnters = (c) => !!c && !c.faceDown && !c.copyDone && (Object.prototype.hasOwnProperty.call(DO, nameOf(c)) || !!common(c));

// Runs it for a permanent whose enters event is being handled. T is the trigger module's table (the choosers live there).
export async function runAsEnters(c, T, helpers = {}) {
  if (c.chosenType && common(c) && !Object.prototype.hasOwnProperty.call(DO, nameOf(c))) return; // already chosen
  const me = c.controller, ch = (p) => (T.choosers && T.choosers[p]) || (T.choosers || {}).p, nm = cardName(c);
  const kit = {
    me,
    // choose from a list of cards; an AI takes the answer the card's entry worked out
    pick: async (prompt, pool, { min = 0, max = 1, ai = [], purpose = 'pick' } = {}) => {
      if (!pool.length || max < 1) return [];
      if (isAI(me) || !ch(me)) return ai.filter(Boolean).slice(0, max);
      const ids = await ch(me).pickCards({ prompt: `${nm}: ${prompt}`, cards: pool.map((x) => x.iid), min: Math.min(min, pool.length), max: Math.min(max, pool.length), purpose, src: c });
      return (ids || []).map((i) => card(i)).filter(Boolean);
    },
    optionFor: async (p, prompt, labels, ai) => (isAI(p) || !ch(p) ? ai : ch(p).choose({ prompt, options: labels.map((label) => ({ label })), aiPick: () => ai })),
    option: (prompt, labels, ai) => kit.optionFor(me, `${nm}: ${prompt}`, labels, ai),
    foe: async (prompt, score) => {
      const foes = opponents(me).filter(inGame);
      if (foes.length < 2) return foes[0];
      return foes[await kit.option(prompt, foes.map((p) => seatName(p)), foes.indexOf([...foes].sort((a, b) => score(b) - score(a))[0]))] || foes[0];
    },
    name: async (p, prompt, names) => {
      if (!isAI(p) && ch(p) && ch(p).chooseName) return ch(p).chooseName({ prompt, suggestions: names, src: c });
      return names.length ? names[await kit.optionFor(p, prompt, names, 0)] : null;
    },
    creatureType: async (p, prompt, ai) => (isAI(p) || !helpers.chooseCreatureType ? ai : helpers.chooseCreatureType(p, prompt)),
  };
  const own = Object.prototype.hasOwnProperty.call(DO, nameOf(c)) ? DO[nameOf(c)] : null, gen = own ? null : common(c);
  kit.attach = helpers.attach;
  const note = own ? await own(c, kit) : gen ? await gen.fn(c, kit, gen.m) : null;
  G.s.bfv = (G.s.bfv || 0) + 1;
  if (note) log(me, `${nm}: ${note}.`);
}
