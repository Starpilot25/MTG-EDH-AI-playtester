// Plays a card through the situations its text talks about and prints what happened, to read next to the card's text.
//   node --no-warnings tools/dev/trace.mjs 0 40             the 40 most played cards (pool order), then 40 40, 80 40 …
//   node --no-warnings tools/dev/trace.mjs "Card Name" …
import * as T from '../../tests/lib.mjs';
T.loadPool();
const { S, E, R, C, GM, put } = T;
const G = () => S.G.s, args = process.argv.slice(2);
const plain = (c) => /^Basic|^(?:Land)$/.test(c.type_line) && /^(?:\{T\}: Add \{?.{1,40}\.?|)$/.test((c.oracle_text || '').trim());
const list = /^\d+$/.test(args[0] || '') ? T.pool.filter((c) => !plain(c)).slice(+args[0], +args[0] + (+args[1] || 20)) : args.map((n) => T.pool.find((c) => c.name === n || c.name.split(' // ')[0] === n) || console.log('?? ' + n)).filter(Boolean);
const bump = () => { G().bfv++; };
const yes = (p) => { const e = T.env(p), ch = Object.create(e.choosers[p]); ch.confirm = async () => true; ch.budget = 4; return { ...e, choosers: { ...e.choosers, [p]: ch } }; };
let me;
const table = (n) => {
  T.fresh({ active: 'ai', library: 0 }); G().step = 'main1'; G().turn = 9;
  for (const p of ['p', 'ai']) { for (let i = 0; i < 5; i++) for (const x of ['Forest', 'Hill Giant', 'Opt', 'Serra Angel', 'Island', 'Sol Ring', 'Pacifism']) put(x, p, 'library'); for (const x of ['Craw Wurm', 'Shock', 'Forest']) put(x, p, 'graveyard'); }
  for (const l of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) for (let i = 0; i < 4; i++) put(l);
  for (const l of ['Swamp', 'Island', 'Forest']) put(l, 'p');
  for (const x of ['Grizzly Bears', 'Wind Drake', 'Mind Stone']) put(x); for (const x of ['Hill Giant', 'Serra Angel', 'Mind Stone', 'Glorious Anthem']) put(x, 'p');
  for (const x of ['Elvish Mystic', 'Shock', 'Plains']) put(x, 'ai', 'hand'); for (const x of ['Elvish Mystic', 'Shock']) put(x, 'p', 'hand');
  for (const p of ['p', 'ai']) for (const c of S.cardsIn(p, 'battlefield')) { c.sick = false; c.enteredTurn = 1; }
  bump();
};
const show = (c) => `${S.cardName(c)}${c.token ? '*' : ''}${R.isCreature(c) ? ` ${R.power(c)}/${R.toughness(c)}` : ''}${c.tapped && !R.isLand(c) ? ' tapped' : ''}${Object.entries(c.counters || {}).filter(([, v]) => v).map(([k, v]) => ` ${v}×${k}`).join('')}${c.attachedTo ? ` →${S.cardName(S.card(c.attachedTo) || {})}` : ''}`;
const snap = () => { const o = {}; for (const p of ['ai', 'p']) { const P = G().players[p]; o[p + ' life'] = P.life; for (const z of ['hand', 'library', 'graveyard', 'exile']) o[`${p} ${z}`] = P.zones[z].length; o[p + ' board'] = S.cardsIn(p, 'battlefield').filter((c) => !R.isLand(c)).map(show); o[p + ' lands'] = S.cardsIn(p, 'battlefield').filter(R.isLand).length; o[p + ' untapped lands'] = S.cardsIn(p, 'battlefield').filter((c) => R.isLand(c) && !c.tapped).length; for (const c of S.cardsIn(p, 'battlefield')) if (R.isCreature(c)) o['kw ' + c.iid] = `${S.cardName(c)}: ${['flying', 'trample', 'haste', 'vigilance', 'hexproof', 'indestructible', 'lifelink', 'deathtouch', 'first strike', 'double strike', 'menace', 'reach', 'shroud', 'ward'].filter((k) => R.hasKw(c, k)).join(' ')}`; } o.pool = JSON.stringify(G().pool.ai || {}); return o; };
const minus = (a, b) => { const r = [...a]; for (const x of b) { const i = r.indexOf(x); if (i >= 0) r.splice(i, 1); } return r; };
const diff = (a, b) => Object.keys(b).flatMap((k) => { if (/^kw/.test(k)) return b[k] === a[k] || !(k in a) && /: $/.test(b[k]) ? [] : [`{${b[k]}}`]; if (Array.isArray(a[k])) { const g = minus(b[k], a[k]), l = minus(a[k], b[k]); return g.length || l.length ? [`${k}${l.length ? ` -[${l.join(', ')}]` : ''}${g.length ? ` +[${g.join(', ')}]` : ''}`] : []; } return a[k] === b[k] ? [] : typeof a[k] === 'number' ? [`${k} ${b[k] - a[k] > 0 ? '+' : ''}${b[k] - a[k]}`] : [`${k} ${b[k]}`]; }).join('; ');
const base = {}, quiet = []; let learning = false;
const step = async (label, f) => {
  bump(); const a = snap(), n = T.logs().length; let err = '';
  try { await T.withTimeout(f(), 15000); await T.settle(); } catch (e) { err = ' !! ' + String((e && e.message) || e).slice(0, 160); }
  bump(); const logs = T.logs().slice(n).filter((l) => !/^(?:You|AI|The AI) casts? |^AI activates|life \d+ → /.test(l)).map((l) => l.replace(/^The AI /, '')).join(' | '), d = diff(a, snap());
  if (learning) { base[label] = d + logs; return; }
  if (!err && base[label] === d + logs) return void quiet.push(label);
  console.log(`  ${label}: ${d || '-'}${logs ? `  «${logs.slice(0, 420)}»` : ''}${err}`);
};
const cast = (c, p = 'ai', re) => { bump(); const os = C.castOptions(p, c), o = (re && os.find((x) => re.test(x.mode))) || os[0]; if (!o) throw new Error('no way to cast'); return C.castSpell(p, c.iid, o, yes(p)); };
const swing = async (cs, by = 'ai', d = 'p') => { const s = G(); s.active = by; s.step = 'combat'; for (const c of cs) { c.tapped = false; c.sick = false; } s.combat = { by, attackers: cs.map((c) => c.iid), blocks: {}, targets: Object.fromEntries(cs.map((c) => [c.iid, d])) }; GM.declareAttack ? GM.declareAttack(s.combat, by) : cs.forEach((c) => { c.attacking = true; c.tapped = !R.hasKw(c, 'vigilance'); }); S.queueEvent({ type: 'beginCombat', active: by }); for (const c of cs) S.queueEvent({ type: 'attacks', iid: c.iid, defender: d, controller: by, target: d, count: cs.length }); S.queueEvent({ type: 'youAttack', controller: by, defender: d }); await T.settle(); bump(); GM.applyCombat(s.combat.attackers, {}, d, s.combat.targets); await T.settle(); for (const c of cs) c.attacking = false; s.combat = null; s.active = 'ai'; s.step = 'main2'; };

async function one(pc) {
  const faces = pc.card_faces && pc.card_faces.length ? pc.card_faces : [pc], text = faces.map((f) => f.oracle_text || '').join('\n//\n').replace(/ ?\([^)]*\)/g, '');
  if (!learning) console.log(`\n### ${pc.name} ${pc.mana_cost || faces[0].mana_cost || ''} ${pc.type_line}${pc.power ? ` ${pc.power}/${pc.toughness}` : ''}\n${text}`);
  table(); me = put(pc.name, 'ai', 'hand'); const land = /Land/.test(faces[0].type_line || pc.type_line);
  if (land) await step('enters', async () => { S.toBattlefield ? S.toBattlefield(me.iid, 'ai') : S.move(me.iid, 'battlefield'); });
  else {
    const os = (bump(), C.castOptions('ai', me)); if (os.length > 1) if (!learning) console.log('  options: ' + os.map((o) => o.label || o.mode).join(' / '));
    await step('cast', async () => { if (/counter target|copy target (?:instant|sorcery|spell)/i.test(text) && /Instant/.test(pc.type_line)) { const x = put('Craw Wurm', 'p', 'hand'); G().stack = { iid: x.iid, by: 'p', kind: 'spell' }; } await cast(me); });
  }
  const live = () => me.zone === 'battlefield'; if (!live()) return;
  me.sick = false; const o = R.oracle(me);
  const abs = () => (bump(), E.activatedAbilities(me)), n = abs().length;
  for (let i = 0; i < n && live(); i++) { const ab = abs()[i]; if (!ab) break; me.tapped = false; me.usedTurn = undefined; await step(`ability ${i + 1} [${(ab.costText || ab.kind || '')}: ${(ab.text || '').slice(0, 40)}]`, () => C.activateAbility('ai', me, ab, yes('ai'))); }
  const mana = R.manaAbility({ ...me, tapped: false, sick: false }); if (mana && !learning) console.log('  mana: ' + JSON.stringify({ colors: mana.colors, amount: mana.amount, each: mana.each }).slice(0, 160));
  if (/costs? .{0,30}(?:less|more)/i.test(o)) for (const x of ['Craw Wurm', 'Sol Ring', 'Cultivate', 'Serra Angel', 'Pacifism']) { const h = put(x, 'ai', 'hand'); bump(); const op = C.castOptions('ai', h)[0]; const k = op && C.effectiveCost('ai', h, op); if (k && k.generic) console.log(`  cost of ${x}: ${k.generic > 0 ? '+' : ''}${k.generic}`); S.move(h.iid, 'library'); }
  const has = (re) => learning || (live() && re.test(o));
  if (has(/upkeep/i)) await step('your upkeep', async () => { S.queueEvent({ type: 'upkeep', active: 'ai' }); });
  if (has(/each (?:player's|opponent's|other player's) upkeep|each upkeep/i)) await step('their upkeep', async () => { G().active = 'p'; S.queueEvent({ type: 'upkeep', active: 'p' }); await T.settle(); G().active = 'ai'; });
  if (has(/draw step|draws? (?:a|their|one or more|an additional)|you draw/i)) { await step('you draw 2', async () => { S.draw('ai', 2); }); await step('they draw 2', async () => { S.draw('p', 2); }); }
  if (has(/first main|main phase/i)) await step('main phase', async () => { S.queueEvent({ type: 'main1', active: 'ai' }); });
  if (has(/land.{0,30}enters|landfall|play.{0,20}lands?|lands? .{0,20}(?:from|additional)/i)) await step('land enters', async () => { const l = S.cardsIn('ai', 'hand').find((x) => S.cardName(x) === 'Plains') || put('Plains', 'ai', 'hand'); S.move(l.iid, 'battlefield'); });
  if (has(/cast|creature.{0,40}enters|enters.{0,30}under/i)) { await step('you cast Elvish Mystic', () => cast(put('Elvish Mystic', 'ai', 'hand'))); if (has(/cast|noncreature|instant|spell/i)) { await step('you cast Opt', () => cast(put('Opt', 'ai', 'hand'))); await step('you cast Sol Ring', () => cast(put('Sol Ring', 'ai', 'hand'))); } }
  if (has(/opponent.{0,30}cast|player.{0,20}casts|target of a spell/i)) await step('they cast Elvish Mystic', async () => { G().active = 'p'; for (const l of S.cardsIn('p', 'battlefield')) l.tapped = false; await cast(S.cardsIn('p', 'hand').find((x) => S.cardName(x) === 'Elvish Mystic') || put('Elvish Mystic', 'p', 'hand'), 'p'); await T.settle(); G().active = 'ai'; });
  if (has(/opponent.{0,40}casts?|player.{0,20}casts/i)) await step('they cast Opt', async () => { G().active = 'p'; for (const l of S.cardsIn('p', 'battlefield')) l.tapped = false; await cast(put('Opt', 'p', 'hand'), 'p'); await T.settle(); G().active = 'ai'; });
  if (has(/token/i) && has(/enter|would/i)) await step('you make a token', async () => { await T.resolve('Create a 1/1 white Soldier creature token.', put('Opt', 'ai', 'graveyard')); });
  if (has(/gain(?:s|ed)? life|lifelink|life total/i)) await step('you gain 3', async () => { S.changeLife('ai', 3, 'test'); });
  if (has(/discard/i)) await step('they discard', async () => { await T.resolve('Target opponent discards a card.', put('Opt', 'ai', 'graveyard')); });
  if (has(/equip|attached|enchanted/i) && !me.attachedTo && /Equipment/.test(pc.type_line)) { E.attachTo(me, S.cardsIn('ai', 'battlefield').find((x) => S.cardName(x) === 'Grizzly Bears')); bump(); }
  if (has(/attack|combat|equipped creature|deals? damage/i)) await step('attack', () => { const at = S.cardsIn('ai', 'battlefield').filter((c) => R.isCreature(c) && (c.iid === me.iid || c.iid === me.attachedTo || S.cardName(c) === 'Wind Drake')); return swing(at); });
  if (has(/attack/i) && has(/opponent|you're attacked|attacks you|attacking you/i)) await step('they attack', () => swing(S.cardsIn('p', 'battlefield').filter((c) => R.isCreature(c)), 'p', 'ai'));
  if (has(/end step/i)) { await step('your end step', async () => { G().step = 'end'; S.queueEvent({ type: 'endStep', active: 'ai' }); await T.settle(); await GM.endStepThings('ai'); }); if (has(/each (?:player's )?end step/i)) await step('their end step', async () => { G().active = 'p'; S.queueEvent({ type: 'endStep', active: 'p' }); await T.settle(); G().active = 'ai'; }); }
  if (has(/dies|die|put into (?:a|your|an opponent's) graveyard|leaves the battlefield|sacrifice/i)) { await step('your Bears die', async () => { const x = S.cardsIn('ai', 'battlefield').find((c) => S.cardName(c) === 'Grizzly Bears'); if (x) S.destroy(x.iid); }); await step('their Giant dies', async () => { const x = S.cardsIn('p', 'battlefield').find((c) => S.cardName(c) === 'Hill Giant'); if (x) S.destroy(x.iid); }); }
  if (live() && /Whenever equipped creature dies/i.test(o) && me.attachedTo) await step('equipped creature dies', async () => { S.destroy(me.attachedTo); });
  if (live() && /dies|leaves the battlefield|put into a graveyard from/i.test(o)) await step('it dies', async () => { S.move(me.iid, 'graveyard'); });
}

// what each situation does by itself, on a table without the card: only differences are printed
learning = true; await one({ name: 'Mind Stone', type_line: 'Artifact', oracle_text: '' }); learning = false; quiet.length = 0;
const seen = new Set();
for (const pc of list) {
  const key = (pc.oracle_text || pc.name).replaceAll(pc.name, '~').replace(/\([^)]*\)/g, '').replace(/\b(?:Plains|Island|Swamp|Mountain|Forest)\b|\{[WUBRG]\}/g, '#');
  if (args.length <= 2 && /^\d+$/.test(args[0]) && seen.has(key)) continue; seen.add(key);
  quiet.length = 0; await one(pc); if (quiet.length) console.log('  no reaction: ' + quiet.join(', '));
}
process.exit(0);
